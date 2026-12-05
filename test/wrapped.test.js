import { test } from "node:test";
import assert from "node:assert/strict";
import { wrap, monthKeys } from "../src/wrapped.js";

const W = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9", M = "5rKwuwACvgLCPR1wxVKdzHieEJWRE8Zr4da9BbqNrJ61", SPAM = "SpamMint1111111111111111111111111111111111";
const NOW = Date.UTC(2026, 11, 4, 12) / 1000, DAY = 86400;
const tc = (amt) => ({ userAccount: W, mint: M, rawTokenAmount: { tokenAmount: String(amt), decimals: 6 } });
const swap = (t, native, amt, sig = "s" + t) => ({ signature: sig, timestamp: t, type: "SWAP", feePayer: W, fee: 5000,
  accountData: [{ account: W, nativeBalanceChange: native, tokenBalanceChanges: [] }, { account: "ata", nativeBalanceChange: 0, tokenBalanceChanges: [tc(amt)] }],
  tokenTransfers: [{ mint: M, fromUserAccount: amt > 0 ? "pool" : W, toUserAccount: amt > 0 ? W : "pool" }] });

test("monthKeys: 12 UTC months ending this month, across a year end", () => {
  const k = monthKeys(NOW);
  assert.equal(k.length, 12); assert.equal(k[0], "2026-01"); assert.equal(k[11], "2026-12");
  assert.deepEqual(monthKeys(Date.UTC(2026, 1, 28) / 1000).slice(0, 2), ["2025-03", "2025-04"]);
});

test("wrap: counts, days, busiest month, fees only when the wallet paid, swaps and PnL", () => {
  const txs = [
    swap(NOW - DAY, 2_000_000, -100),            // sell, Dec
    swap(NOW - DAY + 60, -1_000_000, 100),       // buy, same day
    { signature: "t", timestamp: NOW - 40 * DAY, type: "TRANSFER", feePayer: W, fee: 7000, tokenTransfers: [] }, // Oct
    { signature: "x", timestamp: NOW - 40 * DAY, type: "TRANSFER", feePayer: "other", fee: 9000, tokenTransfers: [] },
    { signature: "y", timestamp: NOW - 2 * DAY, type: "UNKNOWN", feePayer: "other", fee: 9000 },
    { signature: "old", timestamp: NOW - 400 * DAY, type: "TRANSFER", feePayer: W, fee: 5000 }, // outside the year
    { signature: "nots", type: "TRANSFER", feePayer: W, fee: 5000 },                           // no timestamp
  ];
  const r = wrap(txs, W, NOW);
  assert.equal(r.txs, 5); assert.equal(r.activeDays, 3); assert.equal(r.paid, 3); assert.equal(r.fees, "17000");
  assert.deepEqual(r.busiest, { month: "2026-12", txs: 3 });
  assert.equal(r.months.find((m) => m.month === "2026-10").txs, 2);
  assert.equal(r.swaps, 2); assert.equal(r.solSwaps, 2); assert.equal(r.coinsTraded, 1);
  assert.deepEqual(r.top, [{ mint: M, trades: 2, buys: 1, sells: 1, solIn: "1000000", solOut: "2000000" }]);
  assert.equal(r.best.realised, "1000000"); assert.equal(r.best.pct, 100); assert.equal(r.worst, null); // one closed coin: no separate worst
});

test("wrap: best and worst across coins", () => {
  const B = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  const bx = (t, n, amt) => { const x = swap(t, n, amt); x.accountData[1].tokenBalanceChanges[0].mint = B; return x; };
  const r = wrap([swap(NOW - 10, 3000, -1), swap(NOW - 20, -1000, 1), bx(NOW - 30, 500, -1), bx(NOW - 40, -2000, 1)], W, NOW);
  assert.equal(r.best.mint, M); assert.equal(r.best.realised, "2000");
  assert.equal(r.worst.mint, B); assert.equal(r.worst.realised, "-1500");
});

test("wrap: spam = coins sent in by others that the wallet never moved itself", () => {
  const gift = (mint, sig) => ({ signature: sig, timestamp: NOW - 5 * DAY, type: "TRANSFER", feePayer: "spammer", fee: 5000, tokenTransfers: [{ mint, fromUserAccount: "spammer", toUserAccount: W }] });
  const r = wrap([swap(NOW - DAY, -1000, 100), gift(SPAM, "a"), gift(SPAM, "b"), gift(M, "c"), gift("Other111111111111111111111111111111111111", "d")], W, NOW);
  // M was swapped by the wallet, so a gift of M is not spam.
  assert.equal(r.spam.coins, 2); assert.equal(r.spam.transfers, 3);
  assert.deepEqual(r.spam.list[0], { mint: SPAM, n: 2 });
  assert.equal(r.paid, 1); assert.equal(r.fees, "5000"); // spammer paid the gifts' fees
});

test("wrap: empty wallet gives zeros and nulls, not guesses", () => {
  const r = wrap([], W, NOW);
  assert.equal(r.txs, 0); assert.equal(r.busiest, null); assert.equal(r.best, null); assert.equal(r.worst, null);
  assert.equal(r.from, null); assert.equal(r.fees, "0"); assert.equal(r.totals.winRate, null); assert.equal(r.months.length, 12);
});
