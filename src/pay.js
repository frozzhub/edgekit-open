// Payment request (T26, /api/pay/*): a Solana Pay link for SOL or USDC, priced in the token or in a fiat
// currency (rate locked when the request is made), and a status check that only says "paid" when a confirmed,
// successful transaction carrying the request's reference moved at least the amount of the right token INTO
// the recipient. Nothing is signed or sent here.
import { HttpError, addr } from "./http.js";
import { rpcCall, SOL_MINT } from "./rpc.js";
import * as F from "./feeds.js";

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKENS = { SOL: { mint: null, decimals: 9, dp: 5 }, USDC: { mint: USDC, decimals: 6, dp: 2 } }; // dp: fiat quotes round up to this
export const FIATS = ["USD", "EUR", "GBP", "THB", "JPY", "AUD", "CAD", "CHF", "SGD", "INR", "PHP", "IDR", "VND", "KRW", "BRL", "MXN", "AED", "TRY", "NGN"];
export const QR_MAX = 213; // bytes the site's QR encoder (public/lib/calc.js, versions 1-10) can hold
const U64 = 2n ** 64n - 1n;
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58(bytes) { let n = 0n, s = ""; for (const b of bytes) n = n * 256n + BigInt(b); while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b) break; s = "1" + s; } return s; }
export const newReference = () => b58(crypto.getRandomValues(new Uint8Array(32)));

// Exact decimal text → raw BigInt, or null (not a plain positive number, or more decimals than allowed).
// A comma is refused: "0,5" (decimal comma) and "1,000" (thousands) can't be told apart (MONEY-REVIEW-5 S1).
// exact: trailing zeros count as decimals too, so "150.000" in a 2-decimal fiat is refused, not read as 150.
export function toRaw(text, decimals, exact = false) {
  const t = String(text ?? "").trim();
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  if ((exact ? f : f.replace(/0+$/, "")).length > decimals) return null;
  const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw : null;
}
export function fromRaw(raw, decimals) {
  const base = 10n ** BigInt(decimals), frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (raw / base).toString() + (frac ? "." + frac : "");
}

// fiatAmount (text, up to 2 decimals) at usdPerFiat and tokenUsd → token raw amount, rounded UP to the token's dp
// so the seller is never short. Returns null on bad input.
export function fiatQuote(fiatText, usdPerFiat, tokenUsd, token) {
  const t = TOKENS[token], cents = toRaw(fiatText, 2, true);
  if (!t || cents == null || cents > 100_000_000_000n || !(usdPerFiat > 0) || !(tokenUsd > 0) || !isFinite(usdPerFiat) || !isFinite(tokenUsd)) return null;
  const perFiat = usdPerFiat / tokenUsd; // tokens for 1 unit of fiat
  const units = Math.ceil((Number(cents) / 100) * perFiat * 10 ** t.dp - 1e-6); // tolerance: float noise must not add a unit
  if (!(units > 0) || !Number.isSafeInteger(units)) return null;
  const raw = BigInt(units) * 10n ** BigInt(t.decimals - t.dp);
  return raw > U64 ? null : { raw, perFiat, perToken: tokenUsd / usdPerFiat };
}

// toWellFormed first (a pasted lone surrogate), then drop a high surrogate the cut left behind (N3: encodeURIComponent throws on it).
const clean = (s, max) => String(s ?? "").toWellFormed().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max).replace(/[\ud800-\udbff]$/, "");

// The Solana Pay transfer request link, plus the longest version that fits the QR (drops the note, then the label).
export function payLink({ recipient, amount, mint, reference, label, message }) {
  const q = (lab, msg) => `solana:${recipient}?amount=${amount}${mint ? `&spl-token=${mint}` : ""}&reference=${reference}` +
    (lab ? `&label=${encodeURIComponent(lab)}` : "") + (msg ? `&message=${encodeURIComponent(msg)}` : "");
  const bytes = (s) => new TextEncoder().encode(s).length;
  const link = q(label, message);
  const tries = [[link, []], [q(label, ""), message ? ["note"] : []], [q("", ""), [...(message ? ["note"] : []), ...(label ? ["label"] : [])]]];
  const [qr, dropped] = tries.find(([s]) => bytes(s) <= QR_MAX) || [null, []];
  return { link, qr, dropped };
}

// ---------- confirmation (the money path) ----------
const keysOf = (tx) => [...(tx?.transaction?.message?.accountKeys || []), ...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
const int = (v) => (typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : null);

// Net change of the recipient's native SOL in this tx (lamports), from pre/post balances.
export function solIn(tx, recipient) {
  const keys = keysOf(tx), i = keys.indexOf(recipient), m = tx?.meta;
  if (i < 0 || !m) return 0n;
  // N4: balances are read by key index, so the lists must line up with the keys, or nothing counts.
  if (m.preBalances?.length !== keys.length || m.postBalances?.length !== keys.length) return 0n;
  const pre = int(m.preBalances?.[i]), post = int(m.postBalances?.[i]);
  return pre == null || post == null ? 0n : post - pre;
}
// Net change of `mint` held in token accounts OWNED by the recipient (raw units), from pre/post token balances.
export function tokenIn(tx, recipient, mint) {
  const sum = (list) => (Array.isArray(list) ? list : []).reduce((s, b) =>
    b?.owner === recipient && b?.mint === mint && /^\d{1,20}$/.test(b?.uiTokenAmount?.amount ?? "") ? s + BigInt(b.uiTokenAmount.amount) : s, 0n);
  return sum(tx?.meta?.postTokenBalances) - sum(tx?.meta?.preTokenBalances);
}

// One transaction against the request → { ok, got } or { ok: false, reason }.
export function checkTx(tx, { reference, recipient, amount, mint }) {
  if (!tx?.meta || !tx?.transaction) return { ok: false, reason: "pending" };
  if (tx.meta.err != null) return { ok: false, reason: "failed" };
  const keys = keysOf(tx);
  if (!keys.includes(reference)) return { ok: false, reason: "pending" }; // the RPC listed it, but the tx doesn't carry it
  const got = mint ? tokenIn(tx, recipient, mint) : solIn(tx, recipient);
  if (got >= amount) return { ok: true, got };
  if (got > 0n) return { ok: false, reason: "short", got };
  const mints = new Set([...(tx.meta.postTokenBalances || [])].filter((b) => b?.owner === recipient).map((b) => b.mint));
  const other = (mint ? solIn(tx, recipient) > 0n : false) || [...mints].some((m) => m !== mint && tokenIn(tx, recipient, m) > 0n);
  return { ok: false, reason: other ? "token" : "elsewhere" };
}

export const REASONS = {
  failed: "A payment with this request failed on chain. Nothing was received from it.",
  short: "A payment came in, but it was less than the amount asked.",
  token: "A payment came in, but in a different token.",
  elsewhere: "A transaction with this request didn't send anything to this wallet.",
  claimed: "That payment was already counted for another request.",
  toomany: "Too many transactions on this reference, check your wallet.",
};

const SIG_PAGE = 1000, TX_CAP = 40; // shortcut: a reference spammed past these caps reads "too many", raise TX_CAP if real shops hit it
// N5: finalized txs by signature, per isolate. Only the tx is cached; checkTx and the claim run for every request.
const txCache = new Map();
async function getTx(env, s, rpc) {
  const useCache = rpc === rpcCall && s.confirmationStatus === "finalized"; // fakes in tests reuse signature names
  if (useCache && txCache.has(s.signature)) return txCache.get(s.signature);
  // v1 txs are live on mainnet (seen 2026-12-04) with the same json shape; a tx the RPC can't return is skipped, never paid.
  const tx = await rpc(env, "getTransaction", [s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 1, encoding: "json" }]).catch(() => null);
  if (useCache && tx?.meta) { if (txCache.size >= 500) txCache.delete(txCache.keys().next().value); txCache.set(s.signature, tx); }
  return tx;
}

// B1: the first request a signature confirmed keeps it. D1's primary key makes two tills polling at once safe;
// re-polling the same request stays paid.
async function claim(env, signature, reference) {
  await env.DB.prepare("INSERT OR IGNORE INTO pay_claims (signature, reference, at) VALUES (?, ?, ?)").bind(signature, reference, Date.now()).run();
  return (await env.DB.prepare("SELECT reference FROM pay_claims WHERE signature = ?").bind(signature).first("reference")) === reference;
}

// Look up every transaction that carries the reference; "paid" only for one that passes checkTx and is not
// already claimed by another request.
export async function status(env, p, rpc = rpcCall) {
  // Without the claim record one payment could confirm two requests on two devices: never say paid.
  if (!env?.DB) throw new HttpError(503, "Payment checks aren't set up on this site yet.", "DB binding missing");
  const sigs = await rpc(env, "getSignaturesForAddress", [p.reference, { limit: SIG_PAGE, commitment: "confirmed" }]);
  const all = Array.isArray(sigs) ? sigs : [];
  const list = all.filter((s) => typeof s?.signature === "string" && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"));
  if (!list.length) return { status: "waiting" };
  let reason = null, fetched = 0, tooMany = all.length >= SIG_PAGE; // a full page: older txs weren't seen
  for (const s of list.slice().reverse()) { // oldest first, so the first request to pay claims the shared tx
    if (s.err != null) { reason ??= "failed"; continue; } // failed: never fetched
    if (fetched >= TX_CAP) { tooMany = true; break; }
    fetched++;
    const tx = await getTx(env, s, rpc);
    const r = checkTx(tx, p);
    if (r.ok) {
      if (await claim(env, s.signature, p.reference)) return { status: "paid", signature: s.signature, received: r.got.toString(), time: tx.blockTime ?? null };
      reason = "claimed"; continue;
    }
    if (r.reason !== "pending") reason = r.reason;
  }
  if (tooMany) reason = "toomany";
  return reason ? { status: "mismatch", reason, message: REASONS[reason] } : { status: "waiting" };
}

// ---------- fiat rates ----------
async function usdPer(env, url, fiat) {
  if (fiat === "USD") return { usdPerFiat: 1, at: Date.now() };
  const c = globalThis.caches?.default, key = new Request(`${url.origin}/api/pay/_fx`);
  let r = c && (await c.match(key).catch(() => null));
  let b = r ? await r.json().catch(() => null) : null;
  if (!b) {
    try { const res = await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(8_000) }); b = res.ok ? await res.json() : null; } catch { b = null; }
    if (b?.result !== "success" || !b.rates) throw new HttpError(502, "Couldn't get exchange rates right now. Try again, or price it in SOL or USDC.");
    if (c) await c.put(key, new Response(JSON.stringify(b), { headers: { "cache-control": "public, max-age=3600" } })).catch(() => {});
  }
  const per = Number(b.rates?.[fiat]);
  if (!(per > 0) || !isFinite(per)) throw new HttpError(502, `No exchange rate for ${fiat} right now.`);
  return { usdPerFiat: 1 / per, at: (b.time_last_update_unix || 0) * 1000 || Date.now() };
}

// S2: the price a request locks. SOL: Jupiter, cross-checked against pump.fun when pump.fun answers (refused
// when they are more than 2% apart); never pump.fun alone. USDC: Jupiter, only within 0.95-1.05.
const UNRELIABLE = "Couldn't get a reliable price right now. Try again in a moment.";
async function tokenUsd(env, token) {
  const jup = (mint) => F.prices(env, mint).then((p) => Number(p?.[mint]?.usd)).catch(() => NaN);
  if (token === "USDC") {
    const px = await jup(USDC);
    if (!(px >= 0.95 && px <= 1.05)) throw new HttpError(502, UNRELIABLE);
    return px;
  }
  const [j, pf] = await Promise.all([jup(SOL_MINT),
    fetch("https://frontend-api-v3.pump.fun/sol-price", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null)).then((b) => Number(b?.solPrice)).catch(() => NaN)]);
  if (!(j > 0) || !isFinite(j)) throw new HttpError(502, UNRELIABLE);
  if (pf > 0 && isFinite(pf) && Math.abs(pf - j) / j > 0.02) throw new HttpError(502, UNRELIABLE);
  return j;
}

export async function pay(req, env, url, { body, limited, json }) {
  if (url.pathname === "/api/pay/request" && req.method === "POST") {
    const b = await body(req);
    const recipient = addr(String(b?.recipient || "").trim(), "wallet address");
    const token = String(b?.token || "");
    if (!TOKENS[token]) throw new HttpError(400, "Pick SOL or USDC.");
    const t = TOKENS[token], fiat = b?.fiat ? String(b.fiat) : null;
    if (String(b?.amount ?? "").includes(",")) throw new HttpError(400, "Use a dot for decimals and no commas: 0.5, not 0,5.");
    let raw, fx = null;
    if (fiat) {
      if (!FIATS.includes(fiat)) throw new HttpError(400, "That currency isn't supported.");
      if (toRaw(b.amount, 2, true) == null) throw new HttpError(400, `Enter an amount in ${fiat}, up to 2 decimals, with a dot for decimals.`);
      await limited(env, req, "search");
      const [{ usdPerFiat, at }, usd] = await Promise.all([usdPer(env, url, fiat), tokenUsd(env, token)]).catch((e) => { throw e instanceof HttpError ? e : new HttpError(502, "Couldn't get a price right now. Try again in a moment."); });
      const q = fiatQuote(b.amount, usdPerFiat, usd, token);
      if (!q) throw new HttpError(502, `Couldn't price ${token} right now. Try again in a moment.`);
      raw = q.raw; fx = { code: fiat, amount: fromRaw(toRaw(b.amount, 2, true), 2), perFiat: q.perFiat, perToken: q.perToken, ratesAt: at, lockedAt: Date.now() };
    } else {
      raw = toRaw(b?.amount, t.decimals);
      if (raw == null || raw > U64) throw new HttpError(400, `Enter an amount in ${token}, up to ${t.decimals} decimals, with a dot for decimals.`);
    }
    // N2: Solana Pay needs a wallet (system account). A brand-new address doesn't exist yet and is fine.
    // shortcut: best effort, an RPC outage skips the check (the seller's own typo guard, not an attacker's path).
    await limited(env, req, "wallet");
    const acct = await rpcCall(env, "getAccountInfo", [recipient, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" }]).catch(() => null);
    if (acct?.value && (acct.value.owner !== "11111111111111111111111111111111" || acct.value.executable))
      throw new HttpError(400, "That address isn't a wallet (it may be a token account). Enter your wallet address.");
    const reference = newReference(), amount = fromRaw(raw, t.decimals);
    const label = clean(b?.label, 32), message = clean(b?.message, 80);
    return json({ recipient, token, mint: t.mint, decimals: t.decimals, amount, raw: raw.toString(), reference, label, message, fiat: fx, ...payLink({ recipient, amount, mint: t.mint, reference, label, message }) });
  }
  if (url.pathname === "/api/pay/status" && req.method === "GET") {
    const sp = url.searchParams;
    const reference = addr(sp.get("reference") || "", "reference"), recipient = addr(sp.get("recipient") || "", "wallet address");
    const a = sp.get("amount") || "", m = sp.get("mint") || "";
    if (!/^\d{1,20}$/.test(a) || BigInt(a) === 0n || BigInt(a) > U64) throw new HttpError(400, "That isn't a valid amount.");
    if (m && m !== USDC && m !== SOL_MINT) throw new HttpError(400, "Only SOL and USDC requests can be checked.");
    await limited(env, req, "wallet");
    return json(await status(env, { reference, recipient, amount: BigInt(a), mint: m === USDC ? USDC : null }));
  }
  throw new HttpError(404, "Not found.");
}
