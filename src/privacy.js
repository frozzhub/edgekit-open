// privacy routes (/api/privacy/*, T29): Privacy check (Rings linkability from RingScan + doxx risk from public data)
// and Rings activity (RingScan's 24 h overview, top assets, size bands). Read-only.
// The Helius key comes out of SOLANA_RPC_URL as in wallet.js: never returned, logged or put in an error detail.
import { PublicKey } from "@solana/web3.js";
import { HttpError, addr } from "./http.js";
import { rpcUrl, rpcCall } from "./rpc.js";

// RingScan base URL from the RINGSCAN_URL var; unset = the Rings part of the check reads as not checked.
let RINGSCAN = "";
export const MAX_SIG_PAGES = 5; // 5 x 1,000 signatures back to find a wallet's first transaction
const TTL = 60;

// Known exchange wallets. Small on purpose; Helius identity (paid plans) labels the rest when the key allows it.
export const EXCHANGES = {
  HXsKP7wrBWaQ8T2Vtjry3Nj3oUgwYcqq9vrHDM12G664: { name: "Binance 1", source: "helius.dev/docs/wallet-api/identity" },
  is6MTRHEgyFLNTfYcuV4QBWLjrZBfmhVNYR6ccgr8KV: { name: "OKX Hot Wallet 1", source: "orbmarkets.io" },
  P2r5JoyVT5tAUZxtkL7h3XC8nZwbhmAUXtqNPX8bA7Y: { name: "Bithumb Hot Wallet", source: "orbmarkets.io" },
  "5SDrsMNTYdhmApjfqYHDvjoW92f2S42vcc7zNDVcQ9Ej": { name: "Ceffu Custody Hot Wallet", source: "orbmarkets.io" },
};

// ---------- SNS primary name (on chain, from the SNS SDK's layout: github.com/SolanaNameService/sns-sdk js/src) ----------
const NAME_PROGRAM = new PublicKey("namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX");
const NAME_OFFERS = new PublicKey("85iDfUvr3HJyLM2zcq5BXSiDvUWfw6cSE1FfNBo8Ap29");
const REVERSE_CLASS = new PublicKey("33m47vH6Eav6jr5Ry86XjhRft2jRBLDnDgPSHoquXi2Z");
export const SOL_ROOT = "58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx";
const ZERO = new Uint8Array(32);
const enc = new TextEncoder();

export const primaryKey = (owner) => PublicKey.findProgramAddressSync([enc.encode("favourite_domain"), new PublicKey(owner).toBytes()], NAME_OFFERS)[0].toBase58();
export async function reverseKey(nameAccount) {
  const hashed = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode("SPL Name Service" + nameAccount)));
  return PublicKey.findProgramAddressSync([hashed, REVERSE_CLASS.toBytes(), ZERO], NAME_PROGRAM)[0].toBase58();
}
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const key = (bytes, at) => new PublicKey(bytes.subarray(at, at + 32)).toBase58();
// Name registry: parent(32) owner(32) class(32), then data. A reverse record's data is u32 length + the name.
export function parseRegistry(bytes) {
  if (!bytes || bytes.length < 96) return null;
  return { parent: key(bytes, 0), owner: key(bytes, 32), data: bytes.subarray(96) };
}
export function parseReverse(data) {
  if (!data || data.length < 4) return null;
  const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
  if (n === 0 || n > 256 || 4 + n > data.length) return null;
  return new TextDecoder().decode(data.subarray(4, 4 + n)).replace(/^\0/, "") || null;
}
const acct = async (env, k) => { const v = (await rpcCall(env, "getAccountInfo", [k, { encoding: "base64" }]))?.value; return v ? b64(v.data[0]) : null; };

async function primaryName(env, wallet) {
  const p = await acct(env, primaryKey(wallet));
  if (!p || p.length < 33) return null;
  const nameAccount = key(p, 1);
  const reg = parseRegistry(await acct(env, nameAccount));
  // shortcut: root .sol names only; a subdomain set as primary shows as "a subdomain". Upgrade if people use them.
  if (!reg || reg.parent !== SOL_ROOT) return reg ? { name: null, subdomain: true, owned: reg.owner === wallet } : null;
  const name = parseReverse(parseRegistry(await acct(env, await reverseKey(nameAccount)))?.data);
  // owner differs when the name is wrapped as an NFT or the primary setting is out of date: still public, so still shown.
  return name ? { name: `${name}.sol`, owned: reg.owner === wallet } : null;
}

// ---------- first funder ----------
// The wallet that sent this wallet its first SOL in its oldest transaction: a system transfer or account creation into it,
// else that transaction's fee payer.
export function funderOf(tx, wallet) {
  if (!tx) return null;
  const ixs = [...(tx.transaction?.message?.instructions || []), ...(tx.meta?.innerInstructions || []).flatMap((i) => i.instructions || [])];
  for (const ix of ixs) {
    const t = ix?.parsed?.type, i = ix?.parsed?.info || {};
    if (ix?.program !== "system") continue;
    if ((t === "transfer" || t === "transferWithSeed") && i.destination === wallet && i.source !== wallet) return i.source;
    if ((t === "createAccount" || t === "createAccountWithSeed") && i.newAccount === wallet && i.source !== wallet) return i.source;
  }
  const keys = tx.transaction?.message?.accountKeys || [];
  const payer = typeof keys[0] === "string" ? keys[0] : keys[0]?.pubkey;
  return payer && payer !== wallet ? payer : null;
}

async function firstFunder(env, wallet) {
  let before, oldest = null;
  for (let page = 0; page < MAX_SIG_PAGES; page++) {
    const sigs = await rpcCall(env, "getSignaturesForAddress", [wallet, { limit: 1000, ...(before ? { before } : {}) }]);
    if (!Array.isArray(sigs) || !sigs.length) break;
    oldest = sigs.filter((s) => !s.err).pop() || oldest;
    before = sigs[sigs.length - 1].signature;
    if (sigs.length < 1000) {
      if (!oldest) return { found: false, reason: "No successful transactions." };
      const tx = await rpcCall(env, "getTransaction", [oldest.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
      const address = funderOf(tx, wallet);
      return address ? { found: true, address, sig: oldest.signature, time: oldest.blockTime ?? null } : { found: false, reason: "Its first transaction has no funder we can read." };
    }
  }
  if (!oldest) return { found: false, reason: "No transactions yet." };
  return { found: false, reason: `More than ${(MAX_SIG_PAGES * 1000).toLocaleString("en-US")} transactions, so the first one wasn't read.` };
}

// ---------- counterparties ----------
// Plain TRANSFERs only (as walletscan does), so swap legs into pools don't show up as "people".
export function counterparties(txs, wallet) {
  const by = new Map();
  for (const tx of txs || []) {
    if (!tx || tx.transactionError || tx.type !== "TRANSFER") continue;
    const moves = [...(tx.nativeTransfers || []).map((n) => [n.fromUserAccount, n.toUserAccount, Number(n.amount) > 0]),
      ...(tx.tokenTransfers || []).map((n) => [n.fromUserAccount, n.toUserAccount, Number(n.tokenAmount) > 0])];
    const seen = new Set();
    for (const [from, to, value] of moves) {
      if (!value || typeof from !== "string" || typeof to !== "string" || from === to) continue;
      const other = from === wallet ? to : to === wallet ? from : null;
      if (!other || seen.has(other + (from === wallet))) continue;
      seen.add(other + (from === wallet));
      const r = by.get(other) || { address: other, sent: 0, received: 0 };
      if (from === wallet) r.sent++; else r.received++;
      by.set(other, r);
    }
  }
  return [...by.values()].map((r) => ({ ...r, total: r.sent + r.received })).filter((r) => r.total >= 2)
    .sort((a, b) => b.total - a.total || b.sent - a.sent).slice(0, 5);
}

function heliusKey(env) {
  try { return new URL(rpcUrl(env)).searchParams.get("api-key"); } catch { return null; }
}
async function recentTransfers(env, wallet) {
  const k = heliusKey(env);
  if (!k) return null;
  try {
    const res = await fetch(`https://api.helius.xyz/v0/addresses/${wallet}/transactions?type=TRANSFER&limit=100&api-key=${k}`, { signal: AbortSignal.timeout(15_000) });
    const b = await res.json().catch(() => null);
    return Array.isArray(b) ? b : null;
  } catch { return null; }
}
// Helius wallet identity needs a paid plan: anything but a list back means "no labels", never an error.
async function identities(env, addresses) {
  const k = heliusKey(env);
  if (!k || !addresses.length) return {};
  try {
    const res = await fetch(`https://api.helius.xyz/v1/wallet/batch-identity?api-key=${k}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addresses }), signal: AbortSignal.timeout(10_000) });
    const b = res.ok ? await res.json().catch(() => null) : null;
    return Object.fromEntries((Array.isArray(b) ? b : []).filter((r) => r?.address && r.name).map((r) => [r.address, { name: String(r.name).slice(0, 60), type: String(r.type || ""), category: String(r.category || "").slice(0, 60), source: "Helius wallet identity" }]));
  } catch { return {}; }
}
export function labelOf(address, ids = {}) {
  if (EXCHANGES[address]) return { ...EXCHANGES[address], exchange: true };
  const i = ids[address];
  return i ? { name: i.name, source: i.source, exchange: i.type === "exchange" || /exchange/i.test(i.category) } : null;
}

// ---------- RingScan ----------
// Workers on the same account can't always fetch each other over workers.dev, so use the RINGSCAN service binding when set.
let ringscanSvc = null;
async function ringscan(path) {
  if (!RINGSCAN) throw new Error("RINGSCAN_URL not set");
  const cache = caches.default, ck = new Request(`${RINGSCAN}${path}`);
  const hit = await cache.match(ck);
  if (hit) return hit.json();
  const res = await (ringscanSvc ? ringscanSvc.fetch(`${RINGSCAN}${path}`) : fetch(`${RINGSCAN}${path}`, { signal: AbortSignal.timeout(12_000) }));
  if (!res.ok) throw new Error(`ringscan ${res.status}`);
  const b = await res.json();
  await cache.put(ck, new Response(JSON.stringify(b), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${TTL}` } }));
  return b;
}

export function ringsOf(d) {
  if (!d) return { up: false };
  const links = (d.links || []).slice(0, 5).map((l) => ({ depositor: l.depositor, receiver: l.receiver, mint: l.mint, deposited: l.deposited, withdrawn: l.withdrawn, dt: l.dt, wt: l.wt, score: l.score, reasons: l.reasons || [] }));
  return { up: true, count: d.count || 0, deposits: d.sum?.deposits || 0, withdrawals: d.sum?.withdrawals || 0, private: d.sum?.private || 0, score: d.linkability ?? null, links };
}

// One line of what to do per finding.
export function advice(r) {
  const out = [];
  if (r.rings.up && r.rings.score != null) out.push(r.rings.score >= 50
    ? "Your ring moves can be matched: next time withdraw a different amount than you deposited, and wait hours, not minutes."
    : "Some ring moves could be matched: avoid withdrawing the exact amount you deposited, and spread withdrawals out.");
  else if (r.rings.up && r.rings.count) out.push("No deposit-withdraw pair stands out. Keep using common sizes and wait between moving in and out.");
  if (r.funder?.label?.exchange) out.push(`Funded from ${r.funder.label.name}: the exchange knows who you are. Fund new wallets from a Rings withdrawal instead.`);
  else if (r.funder?.found) out.push("Anyone can see the wallet that funded this one. Fund wallets you want kept apart from a Rings withdrawal, not from your main wallet.");
  if (r.name) out.push(`${r.name.name || "A .sol name"} is set as this wallet's name. Unset the primary name in your SNS settings if this wallet should stay anonymous.`);
  if (r.counterparties?.length) out.push("The wallets you move funds with most tie you together. Use a separate wallet for each group.");
  return out;
}

// ---------- Rings activity ----------
// RingScan hours are unix hours (t / 3600); fold the last 24 into UTC hour of day.
export function hoursOfDay(hours, nowSec = Date.now() / 1000) {
  const now = Math.floor(nowSec / 3600), by = Array.from({ length: 24 }, (_, h) => ({ h, n: 0 }));
  for (const r of hours || []) if (r.h > now - 24 && r.h <= now && (r.kind === "deposit" || r.kind === "withdraw")) by[((r.h % 24) + 24) % 24].n += r.n;
  return by;
}
// The size band with the most moves is the easiest crowd to hide in; a band with one or two is easy to match.
export function bandsOf(sizes) {
  const rows = (sizes || []).map((s) => ({ band: s.band, deposit: s.deposit || 0, withdraw: s.withdraw || 0, n: (s.deposit || 0) + (s.withdraw || 0) })).filter((s) => s.n > 0);
  const best = rows.reduce((a, b) => (b.n > (a?.n || 0) ? b : a), null);
  return { rows, best: best?.band ?? null };
}

async function activity() {
  const o = await ringscan("/api/overview");
  const top = (o.tvl || []).filter((t) => t.usd > 0).sort((a, b) => b.usd - a.usd).slice(0, 5)
    .map((t) => ({ mint: t.mint, symbol: t.symbol, name: t.name, icon: t.icon, amount: t.amount, usd: t.usd }));
  // Size bands per asset come from RingScan's coin page; read the top 3 only.
  const bands = await Promise.all(top.slice(0, 3).map(async (t) => {
    const c = (await ringscan(`/api/address/${t.mint}`).catch(() => null))?.coin;
    return c ? { mint: t.mint, symbol: t.symbol, ...bandsOf(c.sizes), crowd: { day: c.crowd?.day ?? null, week: c.crowd?.week ?? null } } : null;
  }));
  return { ringscan: RINGSCAN || null, day: o.day || {}, wallets: o.wallets ?? null, top, bands: bands.filter(Boolean), hours: hoursOfDay(o.hours), since: o.since ?? null };
}

export async function privacy(req, env, url, { limited, json }) {
  if (req.method !== "GET") throw new HttpError(404, "Not found.");
  ringscanSvc = env.RINGSCAN || null;
  RINGSCAN = (env.RINGSCAN_URL || "").replace(/\/$/, "");
  const cache = caches.default;
  if (url.pathname === "/api/privacy/check") {
    const a = addr(url.searchParams.get("address") || "", "wallet address");
    const ck = new Request(`${url.origin}/api/privacy/check?address=${a}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    await limited(env, req, "wallet");
    const [rings, funder, name, txs] = await Promise.all([
      ringscan(`/api/address/${a}`).then(ringsOf, () => ({ up: false })),
      firstFunder(env, a).catch(() => ({ found: false, reason: "Couldn't read this wallet's history right now." })),
      primaryName(env, a).then((n) => n, () => ({ error: true })),
      recentTransfers(env, a),
    ]);
    const cps = txs ? counterparties(txs, a) : null;
    const ids = await identities(env, [...new Set([funder.address, ...(cps || []).map((c) => c.address)].filter(Boolean))]);
    if (funder.found) funder.label = labelOf(funder.address, ids);
    const r = { address: a, ringscan: RINGSCAN || null, rings, funder, name: name?.error ? null : name, nameError: !!name?.error,
      counterparties: cps && cps.map((c) => ({ ...c, label: labelOf(c.address, ids) })), counterpartiesScanned: txs ? txs.length : null, at: Math.floor(Date.now() / 1000) };
    r.advice = advice(r);
    const res = json(r, 200, { "cache-control": `public, max-age=${TTL}` });
    await cache.put(ck, res.clone());
    return res;
  }
  if (url.pathname === "/api/privacy/rings") {
    const ck = new Request(`${url.origin}/api/privacy/rings`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    await limited(env, req, "search");
    let d;
    try { d = await activity(); } catch { throw new HttpError(502, "RingScan isn't answering right now. Try again in a minute."); }
    const res = json(d, 200, { "cache-control": `public, max-age=${TTL}` });
    await cache.put(ck, res.clone());
    return res;
  }
  throw new HttpError(404, "Not found.");
}
