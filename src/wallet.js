// wallet routes (/api/wallet/*): a wallet's recent swaps from Helius enhanced transactions, with per-coin PnL.
// The Helius key comes out of SOLANA_RPC_URL here and is never returned, logged or put in an error detail.
import { HttpError, addr } from "./http.js";
import { rpcUrl, rpcCall, SOL_MINT } from "./rpc.js";

export const MAX_SWAPS = 100;

function heliusKey(env) {
  let k = null;
  try { k = new URL(rpcUrl(env)).searchParams.get("api-key"); } catch {}
  if (!k) throw new HttpError(503, "Swap history isn't set up on this site yet.");
  return k;
}

// One enhanced transaction → the wallet's SOL and token change, or null when it isn't a plain SOL ↔ coin swap.
// SOL = native change (fees included) plus any wrapped-SOL change; exactly one other mint must move, opposite way.
// Shared by the PnL card, Solana Wrapped and Proof cards.
export function parseSwap(tx, wallet) {
  if (!tx || tx.transactionError) return null;
  const me = (tx.accountData || []).find((a) => a.account === wallet);
  let sol = BigInt(Math.trunc(Number(me?.nativeBalanceChange || 0)));
  const tok = new Map();
  for (const a of tx.accountData || []) for (const c of a.tokenBalanceChanges || []) {
    if (c.userAccount !== wallet || !/^-?\d+$/.test(String(c.rawTokenAmount?.tokenAmount))) continue;
    const v = BigInt(c.rawTokenAmount.tokenAmount);
    if (c.mint === SOL_MINT) { sol += v; continue; }
    const p = tok.get(c.mint) || { raw: 0n, decimals: c.rawTokenAmount.decimals };
    p.raw += v; tok.set(c.mint, p);
  }
  const moved = [...tok].filter(([, p]) => p.raw !== 0n);
  if (moved.length !== 1) return null;
  const [mint, { raw, decimals }] = moved[0];
  if (!((raw > 0n && sol < 0n) || (raw < 0n && sol > 0n))) return null;
  const side = raw > 0n ? "buy" : "sell";
  let lamports = sol < 0n ? -sol : sol;
  // Balance changes include anything else that moved in the tx (a transfer from the trader's other wallet, a claim),
  // so check them against what the swap itself did. With Helius' swap event: the coin change must equal the event's,
  // the SOL change (fee added back) must be within RENT_SLACK of it, and we book whichever SOL figure is worse for the
  // trader. Without one: refuse any inflow from an account that didn't take the other side of the trade.
  const ev = tx.events?.swap;
  if (ev) {
    const e = swapLegs(ev, wallet, mint);
    if (!e || e.raw !== raw) return null;
    const fee = tx.feePayer === wallet && Number.isSafeInteger(tx.fee) ? BigInt(tx.fee) : 0n;
    const d = sol + fee - e.sol;
    if (d > RENT_SLACK || d < -RENT_SLACK) return null;
    const evL = side === "buy" ? fee - e.sol : e.sol - fee;
    if (evL <= 0n) return null;
    if (side === "buy" ? evL > lamports : evL < lamports) lamports = evL;
  } else if (foreignInflow(tx, wallet, mint, side)) return null;
  return { sig: tx.signature, time: tx.timestamp ?? null, mint, decimals: Number.isInteger(decimals) ? decimals : null,
    side, lamports: lamports.toString(), raw: (raw < 0n ? -raw : raw).toString() };
}

const RENT_SLACK = 10_000_000n; // 0.01 SOL: token-account rent opened or closed in the swap tx, tips
const int = (v) => (/^\d+$/.test(String(v)) ? BigInt(v) : null);

// Helius events.swap → this wallet's signed SOL and coin change by the swap, or null if it doesn't add up.
function swapLegs(ev, wallet, mint) {
  let sol = 0n, raw = 0n, mine = false;
  for (const [n, sign] of [[ev.nativeInput, -1n], [ev.nativeOutput, 1n]]) {
    if (n?.account !== wallet) continue;
    const v = int(n.amount); if (v == null) return null;
    sol += sign * v; mine = true;
  }
  // Token legs aren't filtered by userAccount: on Raydium Helius puts the pool authority there, not the trader (seen on
  // real txs 2026-12-05). The event describes this tx's swap, and the wallet's balance must still match it below.
  for (const [list, sign] of [[ev.tokenInputs, -1n], [ev.tokenOutputs, 1n]]) for (const t of list || []) {
    if (!t) continue;
    const v = int(t.rawTokenAmount?.tokenAmount); if (v == null) return null;
    if (t.mint === SOL_MINT) sol += sign * v; else if (t.mint === mint) raw += sign * v; else return null;
    mine = true;
  }
  return mine ? { sol, raw } : null;
}

// No swap event: true when SOL or coins reach the wallet from an account the wallet didn't pay in this tx with the
// other side of the trade (sell: who got the coin; buy: who got the SOL). A plain transfer from another wallet fails.
// shortcut: per-wallet only; a "trade" with the trader's own second wallet that really swaps can't be told apart.
// "Self" is the wallet plus its own token accounts: routers (OKX, PumpSwap) unwrap SOL by closing a wSOL account opened
// in the same tx, which Helius lists as a native transfer from that account (seen on real txs 2026-12-05). SOL sent
// into one of those accounts from outside counts as an inflow too.
function foreignInflow(tx, wallet, mint, side) {
  const nat = (tx.nativeTransfers || []).filter(Boolean), tok = (tx.tokenTransfers || []).filter(Boolean);
  const self = new Set([wallet]);
  for (const t of tok) { if (t.toUserAccount === wallet) self.add(t.toTokenAccount); if (t.fromUserAccount === wallet) self.add(t.fromTokenAccount); }
  for (const a of tx.accountData || []) for (const c of a.tokenBalanceChanges || []) if (c.userAccount === wallet) self.add(c.tokenAccount);
  self.delete(undefined);
  const paid = new Set();
  const isPay = (m) => (side === "sell" ? m === mint : m === SOL_MINT);
  for (const n of nat) if (side === "buy" && self.has(n.fromUserAccount) && !self.has(n.toUserAccount)) paid.add(n.toUserAccount);
  for (const t of tok) if (t.fromUserAccount === wallet && t.toUserAccount !== wallet && isPay(t.mint)) paid.add(t.toUserAccount);
  const from = new Set([...nat.filter((x) => self.has(x.toUserAccount)), ...tok.filter((x) => x.toUserAccount === wallet)]
    .map((x) => x.fromUserAccount).filter((f) => !self.has(f)));
  // shortcut: when no payment leg is listed (pay by burn or direct lamport debit) one source is let through.
  if (!paid.size) return from.size > 1;
  // Multi-hop routes (OKX: SOL → jupSOL → hSOL → coin) pay from a different pool than the one paid: accept a source
  // that value reaches from a paid account through this tx's own transfers, outside the wallet.
  const reach = new Set(paid);
  for (let grew = true; grew;) {
    grew = false;
    for (const x of [...nat, ...tok]) if (reach.has(x.fromUserAccount) && !self.has(x.toUserAccount) && !reach.has(x.toUserAccount)) { reach.add(x.toUserAccount); grew = true; }
  }
  return [...from].some((f) => !reach.has(f));
}

// Per coin, average cost: only the part of the sells matched by buys seen in this window counts as realised.
// Sells of coins bought before the window have no known cost and are left out of PnL (unmatched).
export function pnl(swaps) {
  const by = new Map();
  for (const s of swaps) {
    const c = by.get(s.mint) || { mint: s.mint, decimals: s.decimals, buys: 0, sells: 0, solIn: 0n, solOut: 0n, bought: 0n, sold: 0n };
    if (s.side === "buy") { c.buys++; c.solIn += BigInt(s.lamports); c.bought += BigInt(s.raw); }
    else { c.sells++; c.solOut += BigInt(s.lamports); c.sold += BigInt(s.raw); }
    by.set(s.mint, c);
  }
  let cost = 0n, realised = 0n, wins = 0, closed = 0;
  const coins = [...by.values()].map((c) => {
    const matched = c.bought < c.sold ? c.bought : c.sold;
    const costSold = c.bought > 0n ? (c.solIn * matched) / c.bought : 0n;
    const outMatched = c.sold > 0n ? (c.solOut * matched) / c.sold : 0n;
    const r = outMatched - costSold;
    if (matched > 0n) { closed++; cost += costSold; realised += r; if (r > 0n) wins++; }
    return {
      mint: c.mint, decimals: c.decimals, buys: c.buys, sells: c.sells,
      solIn: c.solIn.toString(), solOut: c.solOut.toString(), bought: c.bought.toString(), sold: c.sold.toString(),
      realised: matched > 0n ? r.toString() : null, pct: matched > 0n && costSold > 0n ? Number((r * 10000n) / costSold) / 100 : null,
      held: c.bought > c.sold, unmatched: c.sold > c.bought,
    };
  });
  const cmp = (a, b) => (a.realised == null) - (b.realised == null) || (a.realised == null ? 0 : BigInt(b.realised) > BigInt(a.realised) ? 1 : BigInt(b.realised) < BigInt(a.realised) ? -1 : 0);
  coins.sort(cmp);
  return { coins, totals: { realised: realised.toString(), cost: cost.toString(), pct: cost > 0n ? Number((realised * 10000n) / cost) / 100 : null, wins, closed, winRate: closed ? Math.round((wins / closed) * 100) : null } };
}

async function fetchSwaps(env, address, max) {
  const key = heliusKey(env), out = [];
  let before = "";
  // Helius searches a window per call and may answer "not found, continue with before=<sig>": follow up to 4 pages.
  for (let page = 0; page < 4 && out.length < max; page++) {
    const u = `https://api.helius.xyz/v0/addresses/${address}/transactions?type=SWAP&limit=${max - out.length}${before ? `&before=${before}` : ""}&api-key=${key}`;
    let res, b;
    try { res = await fetch(u, { signal: AbortSignal.timeout(15_000) }); b = await res.json().catch(() => null); }
    catch { throw new HttpError(502, "Couldn't reach the swap history service. Try again in a moment.", "helius enhanced: network"); }
    if (Array.isArray(b)) { out.push(...b); if (b.length === 0) break; before = b[b.length - 1].signature; continue; }
    const next = String(b?.error || "").match(/parameter set to ([1-9A-HJ-NP-Za-km-z]{64,90})/);
    if (next) { before = next[1]; continue; }
    if (res.status === 429) throw new HttpError(429, "The swap history service is busy. Try again in a minute.");
    throw new HttpError(502, "Couldn't read this wallet's swaps right now. Try again in a moment.", `helius enhanced: HTTP ${res.status}`);
  }
  return out.slice(0, max);
}

// A wallet's coins that Helius DAS has a market price for, with name and icon. Big wallets are mostly airdropped
// coins with no price; this lets the page ask Jupiter for a few prices instead of one call per 50 coins.
export function pricedCoins(items) {
  return items
    .filter((a) => (a?.interface === "FungibleToken" || a?.interface === "FungibleAsset") && Number(a.token_info?.price_info?.price_per_token) > 0 && typeof a.id === "string")
    .map((a) => {
      const md = a.content?.metadata || {}, img = a.content?.links?.image || "";
      return { mint: a.id, name: md.name || null, symbol: md.symbol || a.token_info?.symbol || null, icon: /^https:\/\//.test(img) ? img : null, decimals: a.token_info?.decimals ?? null };
    });
}
const MAX_ASSET_PAGES = 5; // shortcut: past 5,000 assets the rest count as unpriced; page further if wallets that big matter

export async function wallet(req, env, url, { limited, json }) {
  if (url.pathname === "/api/wallet/priced" && req.method === "GET") {
    const address = addr(url.searchParams.get("address") || "", "wallet address");
    const cache = caches.default, ck = new Request(`${url.origin}/api/wallet/priced?address=${address}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    await limited(env, req, "wallet");
    const coins = [];
    for (let page = 1; page <= MAX_ASSET_PAGES; page++) {
      const r = await rpcCall(env, "getAssetsByOwner", { ownerAddress: address, page, limit: 1000, displayOptions: { showFungible: true } });
      const items = Array.isArray(r?.items) ? r.items : [];
      coins.push(...pricedCoins(items));
      if (items.length < 1000) break;
    }
    const res = json({ address, coins }, 200, { "cache-control": "public, max-age=60" });
    await cache.put(ck, res.clone());
    return res;
  }
  if (url.pathname === "/api/wallet/swaps" && req.method === "GET") {
    const address = addr(url.searchParams.get("address") || "", "wallet address");
    // n=10 is the watchlist's quick look (one Helius call); the PnL card reads 100.
    const n = url.searchParams.get("n") === "10" ? 10 : MAX_SWAPS;
    const cache = caches.default, ck = new Request(`${url.origin}/api/wallet/swaps?address=${address}&n=${n}`);
    const hit = await cache.match(ck);
    if (hit) return hit;
    await limited(env, req, "wallet");
    const txs = await fetchSwaps(env, address, n);
    const swaps = txs.map((t) => parseSwap(t, address)).filter(Boolean);
    const times = txs.map((t) => t.timestamp).filter(Number.isFinite);
    const res = json({ address, n, scanned: txs.length, skipped: txs.length - swaps.length, from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null, ...pnl(swaps), swaps: swaps.slice(0, 20) }, 200, { "cache-control": "public, max-age=30" });
    await cache.put(ck, res.clone());
    return res;
  }
  throw new HttpError(404, "Not found.");
}
