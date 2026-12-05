// T22 markets: fx parsing, history pool/candle picking, stake pool parsing and APY, xStocks gap, browser maths.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parseFx, topPool, dayOf, closeOn, parseStakePool, apyFrom, mintSupply, parseSpark, gap, LSTS, XSTOCKS } from "../src/markets.js";

const ctx = { module: { exports: {} } };
vm.runInNewContext(readFileSync(new URL("../public/tools/markets.js", import.meta.url), "utf8"), ctx);
const MK = ctx.module.exports;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("parseFx keeps valid ISO codes and refuses a bad answer", () => {
  const r = parseFx({ result: "success", base_code: "USD", time_last_update_unix: 100, rates: { USD: 1, EUR: 0.9, bad: 2, XXX: 0, YYY: "1" } });
  assert.deepEqual(r, { base: "USD", rates: { USD: 1, EUR: 0.9 }, updated: 100000 });
  assert.throws(() => parseFx({ result: "error" }));
  assert.throws(() => parseFx({ result: "success", base_code: "EUR", rates: {} }));
});

test("topPool picks the deepest pool holding the coin, first = earliest pool", () => {
  const M = "Mint1111111111111111111111111111111111111111";
  const p = (id, base, quote, usd, at) => ({ id: "solana_" + id, attributes: { reserve_in_usd: String(usd), pool_created_at: at }, relationships: { base_token: { data: { id: "solana_" + base } }, quote_token: { data: { id: "solana_" + quote } } } });
  const r = topPool([p("A", M, "SOL", 10, "2024-02-01T00:00:00Z"), p("B", "SOL", M, 500, "2024-03-01T00:00:00Z"), p("C", "X", "Y", 9999, "2023-01-01T00:00:00Z")], M);
  assert.equal(r.pool, "B");
  assert.equal(r.first, Date.parse("2023-01-01T00:00:00Z"));
  assert.equal(topPool([], M), null);
  assert.equal(topPool([p("C", "X", "Y", 1, null)], M), null);
});

test("dayOf reads YYYY-MM-DD as UTC midnight", () => {
  assert.equal(dayOf("2025-03-01"), Date.parse("2025-03-01T00:00:00Z") / 1000);
  assert.equal(dayOf("2025-3-1"), null);
  assert.equal(dayOf("2025-13-45"), null);
  assert.equal(dayOf(null), null);
});

test("closeOn takes that day's close, else the last trading day before it", () => {
  const D = 1_700_000_000 - (1_700_000_000 % 86400);
  const cs = [[D + 86400, 1, 1, 1, 9, 1], [D, 1, 1, 1, 5, 1], [D - 3 * 86400, 1, 1, 1, 4, 1]];
  assert.deepEqual(closeOn(cs, D), { day: D, close: 5 });
  assert.deepEqual(closeOn(cs, D - 86400), { day: D - 3 * 86400, close: 4 });
  assert.equal(closeOn(cs, D - 4 * 86400), null);
  assert.equal(closeOn([[D, 1, 1, 1, 0, 1]], D), null);
  assert.equal(closeOn(null, D), null);
});

// Builds an SPL stake pool account with the given optional fields set, to check the variable-length walk.
function pool({ total, supply, lastTotal, lastSupply, someFuture = false, prefs = false }) {
  const parts = [], u8 = (v) => parts.push(Uint8Array.of(v)), bytes = (k, v = 7) => parts.push(new Uint8Array(k).fill(v));
  const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); parts.push(b); };
  const fut = () => { if (someFuture) { u8(1); bytes(16); } else u8(0); };
  const opt = () => { if (prefs) { u8(1); bytes(32); } else u8(0); };
  u8(1); bytes(257); u64(total); u64(supply); u64(1104); bytes(48); bytes(16);
  fut(); opt(); opt(); bytes(32); fut(); u8(0); opt(); bytes(17); opt(); bytes(16); fut();
  u64(lastSupply); u64(lastTotal); bytes(64, 0);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

test("parseStakePool walks the optional fields to the last-epoch values", () => {
  for (const flags of [{}, { someFuture: true }, { prefs: true }, { someFuture: true, prefs: true }]) {
    const p = parseStakePool(pool({ total: 1315, supply: 1000, lastTotal: 1314, lastSupply: 1000, ...flags }));
    assert.equal(p.total, 1315n); assert.equal(p.supply, 1000n); assert.equal(p.epoch, 1104);
    assert.equal(p.lastTotal, 1314n); assert.equal(p.lastSupply, 1000n);
  }
  assert.equal(parseStakePool(new Uint8Array(100)), null);
  assert.equal(parseStakePool(null), null);
  const wrongType = pool({ total: 1, supply: 1, lastTotal: 1, lastSupply: 1 }); wrongType[0] = 2;
  assert.equal(parseStakePool(wrongType), null);
});

test("apyFrom compounds one epoch's rate change over a year", () => {
  const epoch = 2 * 86400;
  const p = { total: 1001000n, supply: 1000000n, lastTotal: 1000000n, lastSupply: 1000000n };
  near(apyFrom(p, epoch), Math.pow(1.001, 365.25 / 2) - 1);
  assert.equal(apyFrom({ ...p, lastSupply: 0n }, epoch), null);
  assert.equal(apyFrom(p, null), null);
  assert.equal(apyFrom({ ...p, total: 2000000n }, epoch), null); // absurd yield is refused, not shown
  assert.equal(apyFrom(null, epoch), null);
});

test("mintSupply reads the u64 at byte 36", () => {
  const b = new Uint8Array(82); new DataView(b.buffer).setBigUint64(36, 123456789n, true);
  assert.equal(mintSupply(b), 123456789n);
  assert.equal(mintSupply(new Uint8Array(10)), null);
});

test("LST and xStock tables hold valid addresses, no duplicates", () => {
  const A = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  for (const [, mint] of LSTS) assert.match(mint, A);
  assert.equal(new Set(LSTS.map((l) => l[1])).size, LSTS.length);
  for (const [s, m] of Object.entries(XSTOCKS)) { assert.match(m, A); assert.ok(s.endsWith("x")); }
});

test("parseSpark and gap", () => {
  const r = parseSpark({ spark: { result: [{ symbol: "AAPL", response: [{ meta: { symbol: "AAPL", regularMarketPrice: 200, regularMarketTime: 10 } }] }, { symbol: "X", response: [{ meta: { symbol: "X", regularMarketPrice: 0 } }] }, {}] } });
  assert.deepEqual(r, { AAPL: { price: 200, time: 10000 } });
  assert.deepEqual(parseSpark(null), {});
  near(gap(202, 200), 1);
  assert.equal(gap(null, 200), null);
  assert.equal(gap(200, 0), null);
});

test("impermanent loss: known values, fees, bad input", () => {
  const same = MK.il({ deposit: 1000, changeA: 50, changeB: 50 });
  near(same.loss, 0, 1e-9); // both sides move together: no loss
  const x2 = MK.il({ deposit: 1000, changeA: 100, changeB: 0 });
  near(x2.held, 1500); near(x2.pool, 1000 * Math.SQRT2); near(x2.lossPct, (Math.SQRT2 / 1.5 - 1) * 100); // the classic -5.72% at 2x
  const x5 = MK.il({ deposit: 1, changeA: 400, changeB: 0 });
  near(x5.lossPct, (Math.sqrt(5) / 3 - 1) * 100); // -25.5% at 5x
  const f = MK.il({ deposit: 1000, changeA: 100, changeB: 0, apr: 36.5, days: 100 });
  near(f.fees, 100); near(f.poolFees, 1000 * Math.SQRT2 + 100);
  assert.equal(MK.il({ deposit: 0, changeA: 1, changeB: 1 }), null);
  assert.equal(MK.il({ deposit: 1, changeA: -100, changeB: 1 }), null);
  assert.equal(MK.il({ deposit: 1, changeA: 1, changeB: 1, apr: -1 }), null);
});

test("worth: USD and SOL buys, missing prices", () => {
  const u = MK.worth({ amount: 100, unit: "USD", priceThen: 0.5, priceNow: 2, solThen: 100, solNow: 200 });
  near(u.coins, 200); near(u.usdNow, 400); near(u.multiple, 4); near(u.pct, 300); near(u.solNow, 2);
  const s = MK.worth({ amount: 1, unit: "SOL", priceThen: 0.5, priceNow: 1, solThen: 100, solNow: 50 });
  near(s.usdIn, 100); near(s.usdNow, 200); near(s.solNow, 4);
  assert.equal(MK.worth({ amount: 1, unit: "SOL", priceThen: 1, priceNow: 1, solThen: null }), null);
  assert.equal(MK.worth({ amount: 1, unit: "USD", priceThen: 0, priceNow: 1 }), null);
  assert.equal(MK.worth({ amount: 1, unit: "USD", priceThen: 1, priceNow: null }), null);
});

test("fiat conversion both ways round-trips", () => {
  near(MK.toFiat(2, 150, 0.9), 270);
  near(MK.toCoins(270, 150, 0.9), 2);
  assert.equal(MK.toFiat(1, null, 1), null);
  assert.equal(MK.toCoins(1, 1, 0), null);
});
