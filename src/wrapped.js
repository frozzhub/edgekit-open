// wrapped routes (/api/wrapped/*): a wallet's last 12 months on Solana from Helius enhanced transactions.
// The Helius key comes out of SOLANA_RPC_URL as in src/wallet.js and is never returned, logged or put in an error detail.
import { HttpError, addr } from "./http.js";
import { rpcUrl } from "./rpc.js";
import { parseSwap, pnl } from "./wallet.js";

export const MAX_TXS = 1000;
const PAGE = 100, YEAR = 365 * 86400;

function heliusKey(env) {
  let k = null;
  try { k = new URL(rpcUrl(env)).searchParams.get("api-key"); } catch {}
  if (!k) throw new HttpError(503, "Wallet history isn't set up on this site yet.");
  return k;
}

// The 12 calendar months (UTC) ending with the month of `now`, oldest first, as "YYYY-MM".
export function monthKeys(now) {
  const d = new Date(now * 1000), out = [];
  for (let i = 11; i >= 0; i--) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}

// Enhanced transactions (newest first) → the year in numbers. Only transactions at or after `since` count.
// Spam = coins sent to the wallet by someone else that the wallet never moved in any transaction it paid for.
// Coins people really get paid in: never spam, even if the wallet never moved them.
const REAL_COINS = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "So11111111111111111111111111111111111111112", "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]);

export function wrap(txs, wallet, now) {
  const since = now - YEAR, keys = monthKeys(now);
  const list = txs.filter((t) => Number.isFinite(t?.timestamp) && t.timestamp >= since && t.timestamp <= now + 600);
  const months = new Map(keys.map((k) => [k, 0])), days = new Set();
  let fees = 0n, paid = 0, swapTxs = 0;
  const touched = new Set(), gifts = new Map(), swaps = [];
  for (const t of list) {
    const iso = new Date(t.timestamp * 1000).toISOString();
    days.add(iso.slice(0, 10));
    if (months.has(iso.slice(0, 7))) months.set(iso.slice(0, 7), months.get(iso.slice(0, 7)) + 1);
    const mine = t.feePayer === wallet;
    if (mine) { paid++; if (Number.isSafeInteger(t.fee) && t.fee > 0) fees += BigInt(t.fee); }
    const s = parseSwap(t, wallet);
    if (s) swaps.push(s);
    if (s || t.type === "SWAP") swapTxs++;
    for (const x of t.tokenTransfers || []) {
      if (!x?.mint) continue;
      if (mine) touched.add(x.mint);
      else if (x.toUserAccount === wallet && x.fromUserAccount !== wallet) gifts.set(x.mint, (gifts.get(x.mint) || 0) + 1);
    }
  }
  const spam = [...gifts].filter(([m]) => !touched.has(m) && !REAL_COINS.has(m));
  const p = pnl(swaps), closed = p.coins.filter((c) => c.realised != null);
  const byRealised = [...closed].sort((a, b) => (BigInt(b.realised) > BigInt(a.realised) ? 1 : BigInt(b.realised) < BigInt(a.realised) ? -1 : 0));
  const top = [...p.coins].sort((a, b) => b.buys + b.sells - (a.buys + a.sells)).slice(0, 5)
    .map((c) => ({ mint: c.mint, trades: c.buys + c.sells, buys: c.buys, sells: c.sells, solIn: c.solIn, solOut: c.solOut }));
  const pick = (c) => c ? { mint: c.mint, realised: c.realised, pct: c.pct } : null;
  const monthList = keys.map((m) => ({ month: m, txs: months.get(m) }));
  const busiest = list.length ? monthList.reduce((a, b) => (b.txs > a.txs ? b : a)) : null;
  const times = list.map((t) => t.timestamp);
  return {
    since, txs: list.length, from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null,
    activeDays: days.size, months: monthList, busiest, paid, fees: fees.toString(),
    swaps: swapTxs, solSwaps: swaps.length, coinsTraded: p.coins.length, top, totals: p.totals,
    best: pick(byRealised[0]), worst: byRealised.length > 1 ? pick(byRealised[byRealised.length - 1]) : null,
    spam: { coins: spam.length, transfers: spam.reduce((n, [, c]) => n + c, 0), list: spam.sort((a, b) => b[1] - a[1]).slice(0, 10).map(([mint, n]) => ({ mint, n })) },
  };
}

// Newest first, up to MAX_TXS, stopping once a page reaches back past `since`. capped = we stopped at the limit.
async function fetchTxs(env, address, since) {
  const key = heliusKey(env), out = [];
  let before = "", reachedStart = false;
  // Helius may answer "not found, continue with before=<sig>" for an empty window: follow it, within the page budget.
  for (let page = 0; page < MAX_TXS / PAGE + 2 && out.length < MAX_TXS; page++) {
    const u = `https://api.helius.xyz/v0/addresses/${address}/transactions?limit=${PAGE}${before ? `&before=${before}` : ""}&api-key=${key}`;
    let res, b;
    try { res = await fetch(u, { signal: AbortSignal.timeout(15_000) }); b = await res.json().catch(() => null); }
    catch { throw new HttpError(502, "Couldn't reach the wallet history service. Try again in a moment.", "helius enhanced: network"); }
    if (Array.isArray(b)) {
      if (!b.length) { reachedStart = true; break; }
      out.push(...b); before = b[b.length - 1].signature;
      if (b.some((t) => Number.isFinite(t?.timestamp) && t.timestamp < since)) { reachedStart = true; break; }
      continue;
    }
    const next = String(b?.error || "").match(/parameter set to ([1-9A-HJ-NP-Za-km-z]{64,90})/);
    if (next) { before = next[1]; continue; }
    if (res.status === 429) throw new HttpError(429, "The wallet history service is busy. Try again in a minute.");
    throw new HttpError(502, "Couldn't read this wallet's history right now. Try again in a moment.", `helius enhanced: HTTP ${res.status}`);
  }
  return { txs: out.slice(0, MAX_TXS), capped: !reachedStart && out.length >= MAX_TXS };
}

export async function wrapped(req, env, url, { limited, json }) {
  if (url.pathname === "/api/wrapped/year" && req.method === "GET") {
    const address = addr(url.searchParams.get("address") || "", "wallet address");
    const cache = caches.default, ck = new Request(`${url.origin}/api/wrapped/year?address=${address}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    await limited(env, req, "wallet");
    const now = Math.floor(Date.now() / 1000);
    const { txs, capped } = await fetchTxs(env, address, now - YEAR);
    const res = json({ address, now, max: MAX_TXS, read: txs.length, capped, ...wrap(txs, address, now) }, 200, { "cache-control": "public, max-age=3600" });
    await cache.put(ck, res.clone());
    return res;
  }
  throw new HttpError(404, "Not found.");
}
