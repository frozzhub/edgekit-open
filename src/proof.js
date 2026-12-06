// Proof cards (/api/proof/*, T28): a trader proves a PnL without showing their wallet. The wallet signs a message
// naming this site (nonce + time + optional X handle), we check the ed25519 signature, read the PnL the same way the
// PnL card does (/api/wallet/swaps: last 100 swaps, pnl()), and store a card with NO wallet address: an HMAC of wallet +
// trade window under PROOF_SALT (one card per window) and an HMAC of the wallet alone (to count its cards).
// Privacy (money review 5, B1): by default the card holds coarse totals only. Exact per-coin results, cost, exact swap
// counts and exact times let anyone find the wallet in the coins' public trade lists, so they are never stored or
// shown. Coins are opt-in (names and whole-percent returns), and the signer is warned that this makes the wallet findable.
// Operator side (N3): Workers Logs keep request metadata for a few days, and /api/wallet/swaps is cached for 30 s, so
// someone with dashboard access could line a card's day up with a wallet's request. The make page says so.
import { PublicKey } from "@solana/web3.js";
import { HttpError, addr } from "./http.js";
import { wallet, MAX_SWAPS } from "./wallet.js";

export const MAX_AGE = 300, MAX_AHEAD = 60, NONCE_KEEP = 600; // seconds
const DAY = 86400, WEEK = 7 * DAY, MONDAY = 4 * DAY; // 1 Jan 1970 was a Thursday
const ID = /^[0-9a-f]{24}$/, NONCE = /^[0-9a-f]{32}$/, LABEL = /^@[A-Za-z0-9_]{1,31}$/;
export const COINS_WARNING = "Listing coins lets anyone find your wallet from public trade lists.";

// The exact text the wallet signs. public/tools/proof.js builds the same string: keep them identical.
// host binds the signature to this site (S1); label is the signer's X handle shown on the card (S2).
export const proofMessage = (nonce, ts, host, label = null, coins = false) =>
  `edgekit proof card\nSite: ${host}\nSign to prove this wallet's trading results. The card shows totals, not your address.\n` +
  (coins ? `List my coins: yes. ${COINS_WARNING}\n` : "") +
  (label ? `Card for: ${label}\n` : "") +
  `This doesn't send a transaction or move coins.\nNonce: ${nonce}\nTime: ${new Date(ts * 1000).toISOString()}`;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (s) => { try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return null; } };

export async function verifySig(address, message, sigB64) {
  const sig = typeof sigB64 === "string" && sigB64.length <= 100 ? b64(sigB64) : null;
  if (!sig || sig.length !== 64) return false;
  let key;
  try { key = await crypto.subtle.importKey("raw", new PublicKey(address).toBytes(), { name: "Ed25519" }, false, ["verify"]); } catch { return false; }
  return crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(message));
}

// Round half away from zero to 0.001 SOL, as a lamport string.
const LAMPORT_STEP = 1_000_000n;
export function roundLamports(v) {
  const n = BigInt(v), h = LAMPORT_STEP / 2n;
  return (n >= 0n ? ((n + h) / LAMPORT_STEP) * LAMPORT_STEP : -(((-n + h) / LAMPORT_STEP) * LAMPORT_STEP)).toString();
}
// Round half away from zero to 2 significant figures (10.71 SOL → 11 SOL), as a lamport string.
export function sig2(v) {
  const n = BigInt(v), a = n < 0n ? -n : n, digits = a.toString().length;
  if (digits <= 2) return n.toString();
  const step = 10n ** BigInt(digits - 2), r = ((a + step / 2n) / step) * step;
  return (n < 0n ? -r : r).toString();
}
const whole = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x));
const weekOf = (t) => (Number.isFinite(t) ? Math.floor((t - MONDAY) / WEEK) * WEEK + MONDAY : null);
const dayOf = (t) => Math.floor(t / DAY) * DAY;

// The /api/wallet/swaps answer → the card row we keep: coarse totals, what was left out, and coins only if asked.
export function cardFrom(d, { coins = false } = {}) {
  const t = d.totals;
  return {
    realised: sig2(t.realised), pct: whole(t.pct), wins: t.wins, closed: t.closed, winRate: t.winRate,
    coins: coins ? d.coins.filter((c) => c.realised != null).slice(0, 20).map((c) => ({ mint: c.mint, pct: whole(c.pct) })) : [],
    from: weekOf(d.from), to: weekOf(d.to), swaps: d.scanned >= MAX_SWAPS ? MAX_SWAPS : 0, // 0 = "fewer than 100" (N1)
    held: d.coins.filter((c) => c.held).length, unmatched: d.coins.filter((c) => c.unmatched).length, skipped: d.skipped ?? 0,
  };
}

async function hmac(salt, text) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)));
}
export const ownerKey = (salt, address, d) => hmac(salt, `${address}|${d.from}|${d.to}|${d.scanned}`);
export const walletKey = (salt, address) => hmac(salt, `wallet|${address}`);

// Coarsened again on the way out, so cards made before 0103 don't publish exact figures either.
const rowOut = (r) => {
  const coins = r.listed ? JSON.parse(r.coins).map((c) => ({ mint: c.mint, pct: whole(c.pct) })) : [];
  return {
    id: r.id, realised: sig2(r.realised), pct: whole(r.pct), wins: r.wins, closed: r.closed, winRate: r.win_rate,
    coins, more: coins.length ? r.closed - coins.length : 0, from: weekOf(r.period_from), to: weekOf(r.period_to),
    swaps: r.swaps >= MAX_SWAPS ? MAX_SWAPS : null, created: dayOf(r.created), label: r.label ?? null,
    held: r.held, unmatched: r.unmatched, skipped: r.skipped, nth: r.nth,
  };
};

async function create(req, env, url, b, { limited, json }) {
  if (!env.DB || !env.PROOF_SALT) throw new HttpError(503, "Proof cards aren't set up on this site yet.", "proof: DB or PROOF_SALT missing");
  const address = addr(b?.address, "wallet address");
  const { nonce, ts, signature } = b;
  const label = b.label == null || b.label === "" ? null : b.label, coins = b.coins === true;
  if (typeof nonce !== "string" || !NONCE.test(nonce) || !Number.isInteger(ts)) throw new HttpError(400, "That proof request couldn't be read. Sign again.");
  if (label !== null && (typeof label !== "string" || !LABEL.test(label))) throw new HttpError(400, "An X handle is @ then up to 31 letters, digits or _.");
  const now = Math.floor(Date.now() / 1000);
  if (now - ts > MAX_AGE || ts - now > MAX_AHEAD) throw new HttpError(400, "That signature is too old. Sign again.");
  await limited(env, req, "wallet");
  // The message names the host this request came to: a signature given on another site (or another deploy) fails here.
  if (!(await verifySig(address, proofMessage(nonce, ts, url.host, label, coins), signature))) throw new HttpError(401, "The signature doesn't match this wallet and site. Sign again.");
  // Burn the nonce before the slow read, so a copied signature can't be replayed while we work.
  await env.DB.prepare("DELETE FROM proof_nonces WHERE at < ?").bind(now - NONCE_KEEP).run();
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO proof_nonces (nonce, at) VALUES (?, ?)").bind(nonce, now).run();
  if (!ins.meta.changes) throw new HttpError(409, "That signature was already used. Sign again.");

  const u = new URL(`/api/wallet/swaps?address=${address}`, url.origin);
  const d = await (await wallet(new Request(u), env, u, { limited, json })).json();
  if (!d?.totals?.closed) throw new HttpError(422, "This wallet has no closed trades in its last 100 swaps, so there's nothing to prove yet.");

  const key = await ownerKey(env.PROOF_SALT, address, d), wkey = await walletKey(env.PROOF_SALT, address);
  const have = () => env.DB.prepare("SELECT id FROM proof_cards WHERE owner_key = ?").bind(key).first("id");
  let id = await have();
  if (id) return json({ id, existing: true });
  const c = cardFrom(d, { coins });
  const nth = (await env.DB.prepare("SELECT COUNT(*) n FROM proof_cards WHERE wallet_key = ?").bind(wkey).first("n")) + 1;
  id = hex(crypto.getRandomValues(new Uint8Array(12)));
  try {
    // cost is no longer kept (B1): "0" fills the old NOT NULL column.
    await env.DB.prepare("INSERT INTO proof_cards (id, owner_key, realised, cost, pct, wins, closed, win_rate, coins, period_from, period_to, swaps, created, label, wallet_key, nth, listed, held, unmatched, skipped) VALUES (?, ?, ?, '0', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, key, c.realised, c.pct, c.wins, c.closed, c.winRate, JSON.stringify(c.coins), c.from, c.to, c.swaps, dayOf(now), label, wkey, nth, coins ? 1 : 0, c.held, c.unmatched, c.skipped).run();
  } catch (e) {
    // Two tabs at once: the other insert won the unique owner_key; hand back its card.
    const other = await have();
    if (other) return json({ id: other, existing: true });
    throw e;
  }
  return json({ id, existing: false });
}

export async function proof(req, env, url, { body, limited, json }) {
  const p = url.pathname;
  if (p === "/api/proof/card" && req.method === "POST") return create(req, env, url, await body(req), { limited, json });
  const m = p.match(/^\/api\/proof\/card\/([^/]+)$/);
  if (m && req.method === "GET") {
    if (!ID.test(m[1])) throw new HttpError(404, "There's no proof card with that link.");
    if (!env.DB) throw new HttpError(503, "Proof cards aren't set up on this site yet.", "proof: DB missing");
    const r = await env.DB.prepare("SELECT * FROM proof_cards WHERE id = ?").bind(m[1]).first();
    if (!r) throw new HttpError(404, "There's no proof card with that link.");
    return json(rowOut(r), 200, { "cache-control": "public, max-age=300" });
  }
  throw new HttpError(404, "Not found.");
}
