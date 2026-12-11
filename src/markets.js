// markets routes (/api/markets/*): fiat rates, "if I had bought" history, liquid staking yields, tokenized stocks.
// Reads only. Every upstream answer is cached in caches.default; free APIs fail with a plain message.
import { HttpError, addr } from "./http.js";
import { rpcCall, SOL_MINT } from "./rpc.js";
import { prices, tokens } from "./feeds.js";

const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const LL = "https://coins.llama.fi";
const DAY = 86400;

// ---------- small helpers ----------
async function getJson(u, what, headers = { accept: "application/json" }) {
  let res;
  try { res = await fetch(u, { headers, signal: AbortSignal.timeout(12_000) }); }
  catch { throw new HttpError(502, `Couldn't reach ${what}. Try again in a moment.`, `${what}: network`); }
  if (res.status === 429) throw new HttpError(429, `${what} is busy. Try again in a minute.`);
  if (!res.ok) throw new HttpError(502, `${what} didn't answer. Try again in a moment.`, `${what}: HTTP ${res.status}`);
  return res.json().catch(() => { throw new HttpError(502, `${what} sent something we couldn't read.`); });
}
// Cache a JSON value under a synthetic same-origin key; `make` only runs on a miss.
async function remember(url, key, seconds, make) {
  const ck = new Request(`${url.origin}/__markets/${key}`), hit = await caches.default.match(ck);
  if (hit) return hit.json();
  const v = await make();
  await caches.default.put(ck, new Response(JSON.stringify(v), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${seconds}` } }));
  return v;
}

// ---------- currency ----------
export function parseFx(b) {
  if (b?.result !== "success" || b.base_code !== "USD" || !b.rates) throw new HttpError(502, "The exchange rate service sent something we couldn't read.");
  const rates = Object.fromEntries(Object.entries(b.rates).filter(([k, v]) => /^[A-Z]{3}$/.test(k) && Number.isFinite(v) && v > 0));
  return { base: "USD", rates, updated: b.time_last_update_unix ? b.time_last_update_unix * 1000 : null };
}

// ---------- if I had bought ----------
// GeckoTerminal ids look like "solana_<address>".
const gtAddr = (id) => String(id || "").replace(/^solana_/, "");
// The pool with the most USD in it where the coin is one side.
export function topPool(list, mint) {
  const ps = (list || []).filter((p) => [p.relationships?.base_token?.data?.id, p.relationships?.quote_token?.data?.id].map(gtAddr).includes(mint));
  ps.sort((a, b) => Number(b.attributes?.reserve_in_usd || 0) - Number(a.attributes?.reserve_in_usd || 0));
  const created = (list || []).map((p) => Date.parse(p.attributes?.pool_created_at)).filter(Number.isFinite);
  return ps[0] ? { pool: gtAddr(ps[0].id), first: created.length ? Math.min(...created) : null } : null;
}
// "2025-03-01" → unix seconds at 00:00 UTC, or null.
export function dayOf(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return null;
  const t = Date.parse(text + "T00:00:00Z");
  return Number.isFinite(t) ? t / 1000 : null;
}
// From candles [ts, o, h, l, c, v] (any order): the close of the given day, or of the last day before it with
// trades (a quiet day has no candle). null when every candle is after the day.
export function closeOn(candles, day) {
  let best = null;
  for (const c of candles || []) if (Array.isArray(c) && c[0] <= day && Number(c[4]) > 0 && (!best || c[0] > best[0])) best = c;
  return best ? { day: best[0], close: Number(best[4]) } : null;
}
async function candle(pool, mint, day) {
  // limit=7 so a few quiet days before the date still find a close.
  const b = await getJson(`${GT}/pools/${pool}/ohlcv/day?limit=7&currency=usd&token=${mint}&before_timestamp=${day + DAY}`, "GeckoTerminal");
  return closeOn(b?.data?.attributes?.ohlcv_list, day);
}

// DefiLlama has prices for any date for coins it tracks; GeckoTerminal's free API only goes back 180 days but
// covers small new coins, so it fills in when DefiLlama has nothing.
async function pastPrice(mint, day) {
  const ts = Math.min(day + DAY - 1, Math.floor(Date.now() / 1000) - 60);
  const ll = (await getJson(`${LL}/prices/historical/${ts}/solana:${mint},coingecko:solana?searchWidth=12h`, "DefiLlama"))?.coins || {};
  const c = ll[`solana:${mint}`], s = ll["coingecko:solana"];
  const out = { coin: c?.price > 0 ? { day: c.timestamp, close: c.price } : null, solThen: s?.price > 0 ? s.price : null, symbol: c?.symbol || null, first: null, source: "DefiLlama" };
  if (!out.coin && Date.now() / 1000 - day < 179 * DAY) {
    const top = topPool((await getJson(`${GT}/tokens/${mint}/pools?page=1`, "GeckoTerminal"))?.data, mint);
    if (top) {
      out.first = top.first; out.source = "GeckoTerminal";
      if (!(top.first && day + DAY <= top.first / 1000)) out.coin = await candle(top.pool, mint, day);
    }
  }
  if (!out.coin && out.first == null) {
    const f = (await getJson(`${LL}/prices/first/solana:${mint}`, "DefiLlama").catch(() => null))?.coins?.[`solana:${mint}`];
    if (f?.timestamp) out.first = f.timestamp * 1000;
  }
  return out;
}

async function history(env, url, mint, day) {
  const [h, now, meta] = await Promise.all([
    remember(url, `hist/${mint}/${day}`, DAY, () => pastPrice(mint, day)),
    prices(env, `${mint},${SOL_MINT}`).catch(() => ({})),
    tokens(env, mint).then((l) => l.find((t) => t.mint === mint) || null).catch(() => null),
  ]);
  return {
    mint, name: meta?.name || null, symbol: meta?.symbol || h.symbol?.toUpperCase() || null, icon: meta?.icon || null, date: day * 1000,
    first: h.first, source: h.coin ? h.source : null,
    priceThen: h.coin?.close ?? null, priceDay: h.coin ? h.coin.day * 1000 : null, solThen: h.solThen,
    priceNow: now[mint]?.usd ?? meta?.price ?? null, solNow: now[SOL_MINT]?.usd ?? null,
  };
}

// ---------- staking ----------
// SPL stake pool programs (Solana's and Sanctum's two forks share one account layout).
const STAKE_PROGRAMS = new Set(["SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy", "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY", "SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn"]);
export const LSTS = [
  ["JitoSOL", "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb"],
  ["mSOL", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", "marinade"],
  ["jupSOL", "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", "8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr"],
  ["INF", "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", "infinity"],
  ["bSOL", "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", "stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi"],
  ["BNSOL", "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85", "Hr9pzexrBge3vgmBNRR8u42CNQgBXdHm4UkUN2DH4a7r"],
  ["dSOL", "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", "9mhGNSPArRMHpLDMSmxAvuoizBqtBGqYdT8WGuqgxNdn"],
  ["hSOL", "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A", "3wK2g8ZdzAH8FJ7PKr2RcvGh7V9VYson5hrVsJM5Lmws"],
  ["bbSOL", "Bybit2vBJGhPF52GBdNaQfUJ6ZpThSgHBobjWZpLPb4B", "2aMLkB5p5gVvCwKkdSo5eZAL1WwhZbxezQr1wxiynRhq"],
  ["JSOL", "7Q2afV64in6N6SeZsAAB81TJzwDoD6zpqmHkzi9Dcavn", "CtMyWsrUtAwXWiGr9WjHT5fC3p3fgV8cyGpLTo2LJzG1"],
  ["vSOL", "vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7", "Fu9BYC6tWBo1KMKaP3CFoKfRhqv9akmy3DuYwnCyWiyC"],
  ["bonkSOL", "BonK1YhkXEGLZzwtcvRTip3gAL9nCeQD7ppZBLXhtTs", "ArAQfbzsdotoKB5jJcZa3ajQrrPcWr2YQoDAEAiFxJAC"],
  ["compassSOL", "Comp4ssDzXcLeu2MnLuGNNFC4cmLPMng8qWHPvzAMU1h", "AwDeTcW6BovNYR34Df1TPm4bFwswa4CJY4YPye2LXtPS"],
  ["picoSOL", "picobAEvs6w7QEknPce34wAE4gknZA9v5tTonnmHYdX", "8Dv3hNYcEWEaa4qVx9BTN1Wfvtha1z8cWDUXb7KVACVe"],
  ["laineSOL", "LAinEtNLgpmCP9Rvsf5Hn8W6EhNiKLZQti1xfWMLy6X", "2qyEeSAWKfU18AFthrF7JA8z8ZCi1yt76Tqs917vwQTV"],
  ["strongSOL", "strng7mqqc1MBJJV6vMzYbEqnwVGvKKGKedeCvtktWA", "GZDX5JYXDzCEDL3kybhjN7PSixL4ams3M2G4CvWmMmm5"],
];

// SPL stake pool account → this epoch's and last epoch's SOL backing and token supply. null if it doesn't parse.
export function parseStakePool(buf) {
  if (!buf || buf.length < 300 || buf[0] !== 1) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 258;
  const u64 = () => { const v = dv.getBigUint64(o, true); o += 8; return v; };
  const future = () => { if (buf[o++]) o += 16; }; // FutureEpoch<Fee>: tag, then a Fee unless None
  const option = () => { if (buf[o++]) o += 32; }; // Option<Pubkey>
  try {
    const total = u64(), supply = u64(), epoch = u64();
    o += 48 + 16; // lockup, epoch fee
    future(); option(); option(); o += 32; future(); o += 1; option(); o += 17; option(); o += 16; future();
    const lastSupply = u64(), lastTotal = u64();
    return { total, supply, epoch: Number(epoch), lastTotal, lastSupply };
  } catch { return null; }
}
// SOL per token now and one epoch ago → yearly yield, compounded per epoch. null when it can't be read honestly.
// shortcut: assumes the pool updated last epoch too; a pool that skipped an update reads high. Upgrade with stored daily rates.
export function apyFrom(p, epochSecs) {
  if (!p || !p.supply || !p.lastSupply || !p.lastTotal || !(epochSecs > 0)) return null;
  const now = Number(p.total) / Number(p.supply), then = Number(p.lastTotal) / Number(p.lastSupply);
  const r = now / then;
  if (!(r > 0)) return null;
  const apy = Math.pow(r, (365.25 * DAY) / epochSecs) - 1;
  return apy > -0.5 && apy < 0.5 ? apy : null;
}
// Mint account → supply (u64 at byte 36, same in Token and Token-2022).
export const mintSupply = (buf) => (buf && buf.length >= 44 ? new DataView(buf.buffer, buf.byteOffset).getBigUint64(36, true) : null);
const b64 = (a) => (a?.data?.[0] ? Uint8Array.from(atob(a.data[0]), (c) => c.charCodeAt(0)) : null);

async function staking(env) {
  const spl = LSTS.filter((l) => l[2].length > 20);
  const keys = [...spl.map((l) => l[2]), LSTS[1][1], LSTS[3][1]];
  const [accs, perf, px, mar] = await Promise.all([
    rpcCall(env, "getMultipleAccounts", [keys, { encoding: "base64" }]),
    rpcCall(env, "getRecentPerformanceSamples", [60]).catch(() => null),
    prices(env, [LSTS[3][1], SOL_MINT].join(",")).catch(() => ({})),
    getJson("https://api.marinade.finance/msol/apy/30d", "Marinade").catch(() => null),
  ]);
  const vals = accs?.value || [];
  const slots = (perf || []).reduce((n, s) => n + (s.numSlots || 0), 0), secs = (perf || []).reduce((n, s) => n + (s.samplePeriodSecs || 0), 0);
  const epochSecs = slots > 0 ? (secs / slots) * 432000 : null;
  const out = spl.map(([symbol, mint], i) => {
    const a = vals[i], p = a && STAKE_PROGRAMS.has(a.owner) ? parseStakePool(b64(a)) : null;
    const value = p && p.supply ? Number(p.total) / Number(p.supply) : null;
    return { symbol, mint, value, apy: apyFrom(p, epochSecs), tvl: p ? Number(p.total) / 1e9 : null, source: "Stake pool account, last two epochs" };
  });
  const supply = (i) => { const s = mintSupply(b64(vals[spl.length + i])); return s == null ? null : Number(s) / 1e9; };
  const mValue = Number(mar?.end_price) > 0 ? Number(mar.end_price) : null, mS = supply(0);
  out.splice(1, 0, { symbol: "mSOL", mint: LSTS[1][1], value: mValue, apy: Number.isFinite(mar?.value) ? mar.value : null, tvl: mValue && mS ? mValue * mS : null, source: "Marinade's API, last 30 days" });
  const iUsd = px[LSTS[3][1]]?.usd, sUsd = px[SOL_MINT]?.usd, iValue = iUsd && sUsd ? iUsd / sUsd : null, iS = supply(1);
  out.splice(3, 0, { symbol: "INF", mint: LSTS[3][1], value: iValue, apy: null, tvl: iValue && iS ? iValue * iS : null, source: "Market price on Jupiter; yield not published" });
  return { lsts: out, epochHours: epochSecs ? epochSecs / 3600 : null, at: Date.now() };
}

// ---------- tokenized stocks ----------
export const XSTOCKS = {
  AAPLx: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", TSLAx: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
  NVDAx: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", SPYx: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
  QQQx: "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", MSTRx: "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ",
  COINx: "Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu", GOOGLx: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN",
  METAx: "Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu", AMZNx: "Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg",
  MSFTx: "XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX", CRCLx: "XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1",
  HOODx: "XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQDfHZ56bzpg", AMDx: "XsXcJ6GZ9kVnjqGsjBnktRcuwMBmvKWh8S93RefZ1rF",
  NFLXx: "XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL", PLTRx: "XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4",
  GLDx: "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
};
// Yahoo's spark answer → { AAPL: { price, time } }.
export function parseSpark(b) {
  const out = {};
  for (const r of b?.spark?.result || []) {
    const m = r?.response?.[0]?.meta;
    if (m?.symbol && Number(m.regularMarketPrice) > 0) out[m.symbol] = { price: Number(m.regularMarketPrice), time: m.regularMarketTime ? m.regularMarketTime * 1000 : null };
  }
  return out;
}
export const gap = (onchain, real) => (onchain > 0 && real > 0 ? (onchain / real - 1) * 100 : null);

async function stocks(env) {
  const syms = Object.keys(XSTOCKS), tickers = syms.map((s) => s.slice(0, -1));
  const ids = Object.values(XSTOCKS).join(",");
  // Jupiter search often returns nothing for a list of xStock mints, so the price comes from price v3.
  const [meta, px, real] = await Promise.all([
    tokens(env, ids).catch(() => []),
    prices(env, ids).catch(() => ({})),
    // Yahoo's chart API is unofficial and may refuse Cloudflare IPs: then the real price shows as unavailable.
    getJson(`https://query1.finance.yahoo.com/v7/finance/spark?symbols=${tickers.join(",")}&range=1d&interval=1d`, "Yahoo Finance", { accept: "application/json", "user-agent": "Mozilla/5.0" }).then(parseSpark).catch(() => null),
  ]);
  const by = new Map(meta.map((t) => [t.mint, t]));
  // Not cached: one Jupiter blip would otherwise blank every on-chain price for two minutes.
  if (!syms.some((s) => px[XSTOCKS[s]]?.usd != null || by.get(XSTOCKS[s])?.price != null)) throw new HttpError(502, "Couldn't load on-chain prices. Try again in a moment.");
  return {
    realSource: real ? "Yahoo Finance" : null, at: Date.now(),
    stocks: syms.map((s, i) => {
      const t = by.get(XSTOCKS[s]), r = real?.[tickers[i]], on = px[XSTOCKS[s]]?.usd ?? t?.price ?? null;
      return { symbol: s, ticker: tickers[i], mint: XSTOCKS[s], name: t?.name || null, icon: t?.icon || null, onchain: on, liquidity: t?.liquidity ?? null, real: r?.price ?? null, realTime: r?.time ?? null, gap: gap(on, r?.price) };
    }),
  };
}

// ---------- router ----------
export async function markets(req, env, url, { limited, json }) {
  if (req.method !== "GET") throw new HttpError(404, "Not found.");
  const p = url.pathname, ok = (v, s) => json(v, 200, { "cache-control": `public, max-age=${s}` });
  // The limiter runs only on a cache miss, right before the upstream call.
  const go = async (key, secs, make) => { const ck = new Request(`${url.origin}/__markets/${key}`); if (!(await caches.default.match(ck))) await limited(env, req, "search"); return remember(url, key, secs, make); };

  if (p === "/api/markets/fx") return ok(await go("fx", 6 * 3600, async () => parseFx(await getJson("https://open.er-api.com/v6/latest/USD", "The exchange rate service"))), 3600);
  if (p === "/api/markets/staking") return ok(await go("staking", 600, () => staking(env)), 300);
  if (p === "/api/markets/stocks") return ok(await go("stocks", 120, () => stocks(env)), 60);
  if (p === "/api/markets/history") {
    const mint = addr(url.searchParams.get("mint") || "", "coin address"), day = dayOf(url.searchParams.get("date"));
    if (day == null) throw new HttpError(400, "Pick a date.");
    if (day * 1000 > Date.now()) throw new HttpError(400, "Pick a date in the past.");
    await limited(env, req, "search");
    return ok(await history(env, url, mint, day), 60);
  }
  throw new HttpError(404, "Not found.");
}
