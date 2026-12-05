// Token flow routes (/api/flow/*): "Can I sell?" from live Jupiter quotes, and "Who's buying?" from a coin's
// recent trades on its top GeckoTerminal pool. Read-only: nothing here builds a transaction.
import { HttpError, addr } from "./http.js";
import { rpcCall, rpcUrl, SOL_MINT } from "./rpc.js";
import { order } from "./swap.js";
import { prices, solPrice } from "./feeds.js";

// USD sizes tried for the impact ladder; stops at the first size over 10% impact.
export const LADDER_USD = [100, 500, 2500, 10_000, 50_000, 250_000, 1_000_000];
export const LIMITS = [1, 5, 10];

// "1,234.5" + decimals → raw integer string (truncates, never rounds up); null when not a positive number.
export function toRaw(text, decimals) {
  const t = String(text ?? "").trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw.toString() : null;
}

// Raw token amount worth `usd`, or null when it can't be worked out or exceeds the supply.
export function rawForUsd(usd, price, decimals, supply) {
  if (!(price > 0) || !Number.isInteger(decimals)) return null;
  const tokens = usd / price;
  if (!isFinite(tokens)) return null;
  // Number → BigInt via a fixed string keeps very large amounts exact enough and avoids exponent notation.
  const raw = BigInt(Math.floor(tokens * 10 ** Math.min(decimals, 6))) * 10n ** BigInt(Math.max(0, decimals - 6));
  if (raw <= 0n || (supply != null && raw > BigInt(supply))) return null;
  return raw.toString();
}

// steps: [{ usd, impact|null }] in rising size; impact null = no route at that size.
// For each limit: atLeast = biggest tested size under it, under = first tested size over it (null = not reached).
export function limits(steps) {
  return Object.fromEntries(LIMITS.map((l) => {
    let atLeast = null, under = null;
    for (const s of steps) {
      if (s.impact != null && s.impact < l) { if (under == null) atLeast = s.usd; }
      else if (under == null) under = s.usd;
    }
    return [l, { atLeast, under }];
  }));
}

// Pick the pool with the most liquidity from GeckoTerminal's /tokens/{mint}/pools answer.
export function topPool(list) {
  let best = null;
  for (const p of Array.isArray(list) ? list : []) {
    const a = p?.attributes, r = Number(a?.reserve_in_usd);
    if (!a?.address || !isFinite(r)) continue;
    if (!best || r > best.reserve) best = { address: a.address, name: a.name || null, reserve: r, h24: a.transactions?.h24 || null, volume24h: Number(a.volume_usd?.h24) || null };
  }
  return best;
}

// GeckoTerminal trades → buy/sell totals and the biggest wallets in and out, from the coin's side of each trade.
export function flow(trades, mint, top = 5) {
  let buys = 0, sells = 0, buyUsd = 0, sellUsd = 0, from = null, to = null;
  const buyers = new Set(), sellers = new Set(), by = new Map();
  for (const t of Array.isArray(trades) ? trades : []) {
    const a = t?.attributes;
    if (!a || a.is_anomalous) continue;
    const side = a.to_token_address === mint ? "buy" : a.from_token_address === mint ? "sell" : null;
    const usd = Number(a.volume_in_usd), who = a.tx_from_address;
    if (!side || !isFinite(usd) || usd < 0 || !who) continue;
    const time = Date.parse(a.block_timestamp);
    if (isFinite(time)) { from = from == null ? time : Math.min(from, time); to = to == null ? time : Math.max(to, time); }
    const w = by.get(who) || { wallet: who, in: 0, out: 0, trades: 0 };
    w.trades++;
    if (side === "buy") { buys++; buyUsd += usd; buyers.add(who); w.in += usd; }
    else { sells++; sellUsd += usd; sellers.add(who); w.out += usd; }
    by.set(who, w);
  }
  const ws = [...by.values()].map((w) => ({ ...w, net: w.in - w.out }));
  return {
    trades: buys + sells, buys, sells, buyers: buyers.size, sellers: sellers.size, buyUsd, sellUsd, from, to,
    verdict: verdict(buyUsd, sellUsd),
    topIn: ws.filter((w) => w.net > 0).sort((a, b) => b.net - a.net).slice(0, top),
    topOut: ws.filter((w) => w.net < 0).sort((a, b) => a.net - b.net).slice(0, top),
  };
}

// A gap under 5% of total volume counts as even.
export function verdict(buyUsd, sellUsd) {
  const total = buyUsd + sellUsd;
  if (!(total > 0)) return null;
  const d = (buyUsd - sellUsd) / total;
  return d > 0.05 ? "buying" : d < -0.05 ? "selling" : "even";
}

async function remember(url, key, ttl, make) {
  const ck = new Request(`${url.origin}/api/flow/_c/${key}`), hit = await caches.default.match(ck);
  if (hit) return hit.json();
  const v = await make();
  await caches.default.put(ck, new Response(JSON.stringify(v), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` } }));
  return v;
}

async function mintInfo(env, mint) {
  try {
    const s = await rpcCall(env, "getTokenSupply", [mint]);
    return { decimals: s.value.decimals, supply: s.value.amount };
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) throw new HttpError(400, "That isn't a coin's mint address.");
    throw e;
  }
}

async function walletBag(env, wallet, mint) {
  const r = await rpcCall(env, "getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
  let raw = 0n;
  for (const a of r?.value || []) {
    const v = a.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (/^\d+$/.test(String(v))) raw += BigInt(v);
  }
  return raw.toString();
}

// One sell quote into SOL; null when Jupiter has no route at this size.
async function quote(env, mint, raw) {
  try { return await order(env, { inputMint: mint, outputMint: SOL_MINT, amount: raw, metisOnly: true }); }
  catch (e) { if (e instanceof HttpError && e.status === 422) return null; throw e; }
}

async function ladder(env, mint, price, decimals, supply) {
  const steps = [];
  for (const usd of LADDER_USD) {
    const raw = rawForUsd(usd, price, decimals, supply);
    if (!raw) break;
    const q = await quote(env, mint, raw);
    steps.push({ usd, impact: q ? q.impact : null });
    if (!q || q.impact >= LIMITS[LIMITS.length - 1]) break;
  }
  return { steps, limits: limits(steps) };
}

async function gecko(path) {
  let res;
  try { res = await fetch(`https://api.geckoterminal.com/api/v2${path}`, { headers: { accept: "application/json;version=20230302" }, signal: AbortSignal.timeout(10_000) }); }
  catch { throw new HttpError(502, "Couldn't reach the trade data service. Try again in a moment.", "geckoterminal: network"); }
  if (res.status === 429) throw new HttpError(429, "The trade data service is busy. Try again in a minute.");
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(502, "Couldn't read this coin's trades right now. Try again in a moment.", `geckoterminal: HTTP ${res.status}`);
  return (await res.json().catch(() => null))?.data ?? null;
}

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// One Helius enhanced swap → a GeckoTerminal-shaped trade for flow(), from the fee payer's net change of this
// mint against SOL/wSOL or USDC. Null when the mint didn't move, or it didn't move against SOL/USDC (or no SOL price).
export function heliusTrade(tx, mint, solUsd) {
  const who = tx?.feePayer;
  if (!who || tx.transactionError) return null;
  let sol = BigInt(Math.trunc(Number((tx.accountData || []).find((a) => a.account === who)?.nativeBalanceChange || 0)));
  let tok = 0n, usdc = 0n;
  for (const a of tx.accountData || []) for (const c of a.tokenBalanceChanges || []) {
    if (c.userAccount !== who || !/^-?\d+$/.test(String(c.rawTokenAmount?.tokenAmount))) continue;
    const v = BigInt(c.rawTokenAmount.tokenAmount);
    if (c.mint === SOL_MINT) sol += v; else if (c.mint === USDC) usdc += v; else if (c.mint === mint) tok += v;
  }
  if (tok === 0n) return null;
  const buy = tok > 0n;
  let usd = null;
  if (buy ? usdc < 0n : usdc > 0n) usd = Math.abs(Number(usdc)) / 1e6;
  else if ((buy ? sol < 0n : sol > 0n) && solUsd > 0) usd = (Math.abs(Number(sol)) / 1e9) * solUsd;
  if (usd == null || !Number.isFinite(tx.timestamp)) return null;
  const q = usdc !== 0n && usd === Math.abs(Number(usdc)) / 1e6 ? USDC : SOL_MINT;
  return { attributes: { tx_from_address: who, volume_in_usd: String(usd), block_timestamp: new Date(tx.timestamp * 1000).toISOString(),
    from_token_address: buy ? q : mint, to_token_address: buy ? mint : q } };
}

// Up to 3 pages of swaps touching `address`, newest first, then parsed. The key never leaves this function.
async function heliusTrades(env, address, mint) {
  let key = null;
  try { key = new URL(rpcUrl(env)).searchParams.get("api-key"); } catch {}
  if (!key) throw new HttpError(503, "Trade data isn't available right now. Try again in a moment.");
  const sol = await solPrice(env).catch(() => null), out = [];
  let before = "";
  for (let page = 0; page < 3; page++) {
    const u = `https://api.helius.xyz/v0/addresses/${address}/transactions?type=SWAP&limit=100${before ? `&before=${before}` : ""}&api-key=${key}`;
    let res, b;
    try { res = await fetch(u, { signal: AbortSignal.timeout(15_000) }); b = await res.json().catch(() => null); }
    catch { throw new HttpError(502, "Couldn't reach the trade data service. Try again in a moment.", "helius enhanced: network"); }
    if (Array.isArray(b)) { out.push(...b); if (b.length === 0) break; before = b[b.length - 1].signature; continue; }
    const next = String(b?.error || "").match(/parameter set to ([1-9A-HJ-NP-Za-km-z]{64,90})/);
    if (next) { before = next[1]; continue; }
    if (res.status === 429) throw new HttpError(429, "The trade data service is busy. Try again in a minute.");
    throw new HttpError(502, "Couldn't read this coin's trades right now. Try again in a moment.", `helius enhanced: HTTP ${res.status}`);
  }
  return out.map((t) => heliusTrade(t, mint, sol)).filter(Boolean);
}

export async function tokenFlow(req, env, url, { limited, json }) {
  const sp = url.searchParams;

  if (url.pathname === "/api/flow/sell" && req.method === "GET") {
    const mint = addr(sp.get("mint") || "", "coin address");
    if (mint === SOL_MINT) throw new HttpError(400, "Pick a coin to sell, not SOL.");
    const wallet = sp.get("wallet") ? addr(sp.get("wallet"), "wallet address") : null;
    if (!wallet && !sp.get("amount")) throw new HttpError(400, "Enter an amount.");
    await limited(env, req, "search");
    const { decimals, supply } = await remember(url, `mint/${mint}`, 3600, () => mintInfo(env, mint));
    const amount = wallet ? await walletBag(env, wallet, mint) : toRaw(sp.get("amount"), decimals);
    if (!amount) throw new HttpError(400, "Enter an amount.");
    if (amount === "0") throw new HttpError(400, "This wallet doesn't hold this coin.");
    if (amount.length > 20) throw new HttpError(400, "That amount is too big.");
    const [q, px, sol] = await Promise.all([
      quote(env, mint, amount),
      prices(env, mint).then((p) => p[mint]?.usd ?? null).catch(() => null),
      solPrice(env).catch(() => null),
    ]);
    // The ladder doesn't depend on the amount: cache it per coin so new amounts cost one quote.
    const lad = px ? await remember(url, `ladder/${mint}`, 120, () => ladder(env, mint, px, decimals, supply)) : null;
    return json({
      mint, decimals, amount, wallet, sellable: !!q, usdPrice: px, solUsd: sol,
      quote: q && { outLamports: q.outAmount, impact: q.impact, route: q.route, feeBps: q.feeBps, ourFeeBps: q.ourFeeBps },
      ladder: lad,
    }, 200, { "cache-control": "public, max-age=20" });
  }

  if (url.pathname === "/api/flow/trades" && req.method === "GET") {
    const mint = addr(sp.get("mint") || "", "coin address");
    const ck = new Request(`${url.origin}/api/flow/trades?mint=${mint}`), hit = await caches.default.match(ck);
    if (hit) return hit;
    await limited(env, req, "search");
    // GeckoTerminal first; when it fails (429, network, non-OK) on the pool or the trades, read swaps from Helius.
    let pool = null, trades, source = "GeckoTerminal";
    try {
      pool = await remember(url, `pool/${mint}`, 86_400, async () => topPool(await gecko(`/networks/solana/tokens/${mint}/pools?page=1`)));
      if (!pool) throw new HttpError(404, "No trading pool found for this coin.");
      trades = await gecko(`/networks/solana/pools/${pool.address}/trades`);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status === 404 || e.status === 400) throw e;
      source = "Helius";
      trades = await heliusTrades(env, pool?.address || mint, mint);
      pool ||= { address: mint, name: null, reserve: null, h24: null, volume24h: null };
    }
    const res = json({ mint, pool, source, ...flow(trades, mint), checkedAt: Date.now() }, 200, { "cache-control": "public, max-age=120" });
    await caches.default.put(ck, res.clone());
    return res;
  }

  throw new HttpError(404, "Not found.");
}
