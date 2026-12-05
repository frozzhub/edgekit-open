import { test } from "node:test";
import assert from "node:assert/strict";
import { toRaw, rawForUsd, limits, topPool, flow, verdict, heliusTrade } from "../src/flow.js";

const M = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", SOL = "So11111111111111111111111111111111111111112";

test("toRaw truncates and refuses junk", () => {
  assert.equal(toRaw("1.5", 6), "1500000");
  assert.equal(toRaw("1,000", 2), "100000");
  assert.equal(toRaw("0.1234567", 6), "123456");
  assert.equal(toRaw("0", 6), null);
  assert.equal(toRaw("abc", 6), null);
  assert.equal(toRaw("-1", 6), null);
  assert.equal(toRaw("", 6), null);
});

test("rawForUsd sizes the ladder and stops past the supply", () => {
  assert.equal(rawForUsd(100, 0.5, 6, null), "200000000");
  assert.equal(rawForUsd(100, 2, 9, null), "50000000000");
  assert.equal(rawForUsd(100, 1, 0, null), "100");
  assert.equal(rawForUsd(100, 1, 6, "99000000"), null); // more than exists
  assert.equal(rawForUsd(100, 0, 6, null), null);
  assert.equal(rawForUsd(100, null, 6, null), null);
  assert.match(rawForUsd(1_000_000, 1e-9, 6, null), /^\d+$/); // huge amounts stay plain digits
});

test("limits: biggest size under each impact, and the first size over it", () => {
  const s = [{ usd: 100, impact: 0.2 }, { usd: 500, impact: 0.9 }, { usd: 2500, impact: 3 }, { usd: 10000, impact: 12 }];
  assert.deepEqual(limits(s), { 1: { atLeast: 500, under: 2500 }, 5: { atLeast: 2500, under: 10000 }, 10: { atLeast: 2500, under: 10000 } });
  assert.deepEqual(limits([{ usd: 100, impact: 0.1 }])[10], { atLeast: 100, under: null }); // never reached
  assert.deepEqual(limits([{ usd: 100, impact: 40 }])[1], { atLeast: null, under: 100 }); // even the smallest is too big
  assert.deepEqual(limits([{ usd: 100, impact: 0.5 }, { usd: 500, impact: null }])[5], { atLeast: 100, under: 500 }); // no route counts as over
  assert.deepEqual(limits([])[1], { atLeast: null, under: null });
});

test("topPool picks the deepest pool and skips broken rows", () => {
  const p = (address, reserve) => ({ attributes: { address, name: address, reserve_in_usd: reserve, transactions: { h24: { buys: 1 } }, volume_usd: { h24: "5" } } });
  assert.equal(topPool([p("a", "10"), p("b", "300"), p("c", "x"), {}, null]).address, "b");
  assert.equal(topPool([p("b", "300")]).volume24h, 5);
  assert.equal(topPool(null), null);
  assert.equal(topPool([]), null);
});

const tr = (side, usd, who, ts = "2026-12-04T10:00:00Z", extra = {}) => ({ attributes: {
  kind: "ignored", tx_from_address: who, volume_in_usd: String(usd), block_timestamp: ts,
  from_token_address: side === "buy" ? SOL : M, to_token_address: side === "buy" ? M : SOL, ...extra } });

test("flow totals from the coin's side, nets wallets, skips anomalies", () => {
  const r = flow([
    tr("buy", 100, "A", "2026-12-04T10:00:00Z"), tr("buy", 50, "A"), tr("sell", 30, "A"),
    tr("sell", 200, "B", "2026-12-04T08:00:00Z"), tr("buy", 10, "C"),
    tr("buy", 9999, "D", undefined, { is_anomalous: true }),
    tr("buy", 5, "E", undefined, { to_token_address: "other", from_token_address: SOL }), // not this coin
    tr("buy", "nan", "F"), tr("buy", 1, null),
  ], M);
  assert.equal(r.trades, 5); assert.equal(r.buys, 3); assert.equal(r.sells, 2);
  assert.equal(r.buyUsd, 160); assert.equal(r.sellUsd, 230);
  assert.equal(r.buyers, 2); assert.equal(r.sellers, 2);
  assert.deepEqual(r.topIn.map((w) => [w.wallet, w.net]), [["A", 120], ["C", 10]]);
  assert.deepEqual(r.topOut.map((w) => [w.wallet, w.net]), [["B", -200]]);
  assert.equal(r.to - r.from, 2 * 3600 * 1000);
  assert.equal(r.verdict, "selling");
  assert.equal(flow(null, M).trades, 0);
  assert.equal(flow([], M).verdict, null);
});

test("verdict: buying, selling, even within 5%", () => {
  assert.equal(verdict(60, 40), "buying");
  assert.equal(verdict(40, 60), "selling");
  assert.equal(verdict(52, 48), "even");
  assert.equal(verdict(0, 0), null);
});

const U = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const htx = (me, native, toks, extra = {}) => ({ signature: "s", timestamp: 1796378400, feePayer: me,
  accountData: [{ account: me, nativeBalanceChange: native, tokenBalanceChanges: toks.map(([mint, amt]) => ({ userAccount: me, mint, rawTokenAmount: { tokenAmount: String(amt), decimals: 6 } })) }], ...extra });

test("heliusTrade: buy against SOL, priced with the SOL price", () => {
  const t = heliusTrade(htx("W", -2_000_000_000, [[M, 5_000_000]]), M, 150);
  assert.equal(t.attributes.to_token_address, M);
  assert.equal(t.attributes.from_token_address, SOL);
  assert.equal(t.attributes.tx_from_address, "W");
  assert.equal(Number(t.attributes.volume_in_usd), 300);
  assert.equal(t.attributes.block_timestamp, "2026-12-04T10:00:00.000Z");
  assert.equal(flow([t], M).buyUsd, 300);
});

test("heliusTrade: sell counts wSOL received with the native change", () => {
  const t = heliusTrade(htx("W", 500_000_000, [[M, -5_000_000], [SOL, 500_000_000]]), M, 100);
  assert.equal(t.attributes.from_token_address, M);
  assert.equal(Number(t.attributes.volume_in_usd), 100);
  assert.equal(flow([t], M).sells, 1);
});

test("heliusTrade: USDC-quoted swap is 1:1 and needs no SOL price", () => {
  const t = heliusTrade(htx("W", -5000, [[M, 7_000_000], [U, -42_500_000]]), M, null);
  assert.equal(Number(t.attributes.volume_in_usd), 42.5);
  assert.equal(t.attributes.from_token_address, U);
});

test("heliusTrade: skips txs that don't touch the mint, fail, or lack a quote leg", () => {
  assert.equal(heliusTrade(htx("W", -2_000_000_000, [["other", 5_000_000]]), M, 150), null);
  assert.equal(heliusTrade(htx("W", -2_000_000_000, [[M, 5_000_000]], { transactionError: {} }), M, 150), null);
  assert.equal(heliusTrade(htx("W", 0, [[M, 5_000_000]]), M, 150), null); // token in, nothing paid
  assert.equal(heliusTrade(htx("W", -2_000_000_000, [[M, 5_000_000]]), M, null), null); // no SOL price
  assert.equal(heliusTrade({ ...htx("W", 0, []), feePayer: null }, M, 150), null);
});
