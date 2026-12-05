// Basket maths: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// public/ is browser code (IIFE); load it in this realm with a CommonJS-style module object.
const mod = { exports: {} };
vm.runInThisContext(`(function (module) {${readFileSync(new URL("../public/lib/basket.js", import.meta.url), "utf8")}\n})`)(mod);
const L = mod.exports;

const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const M = (i) => "Bk" + A[i % 58] + A[Math.floor(i / 58)] + "1".repeat(40); // valid-looking base58 mints
const coins = (n) => Array.from({ length: n }, (_, i) => ({ mint: M(i), symbol: "C" + i }));
const sum = (a) => a.reduce((x, y) => x + y, 0n);
let seed = 42;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);

test("split sums exactly to the total for many random totals and weights", () => {
  for (let k = 0; k < 3000; k++) {
    const n = 2 + rnd(9);
    const total = BigInt(n) * L.MIN_LEG * 20n + BigInt(rnd(2 ** 30)) * BigInt(1 + rnd(50));
    // equal
    const eq = L.split(total, Array(n).fill(1));
    assert.equal(sum(eq), total);
    // custom bps summing to 10000, each >= 500 so legs clear the minimum
    const bps = Array(n).fill(500); let left = 10000 - 500 * n;
    for (let i = 0; i < n && left > 0; i++) { const add = i === n - 1 ? left : rnd(left + 1); bps[i] += add; left -= add; }
    L.checkBps(bps);
    const legs = L.split(total, bps);
    assert.equal(sum(legs), total);
    legs.forEach((l, i) => i > 0 && assert.equal(l, (total * BigInt(bps[i])) / 10000n, "every leg but the first is the plain floor"));
    assert.ok(legs.every((l) => l >= L.MIN_LEG));
  }
});

test("remainder lamports go to the first leg", () => {
  assert.deepEqual(L.split(1_000_000_001n * 1n, [1, 1, 1]), [333_333_335n, 333_333_333n, 333_333_333n]);
  const legs = L.split(10_000_007n, [3333, 3333, 3334]);
  assert.equal(legs[1], (10_000_007n * 3333n) / 10000n);
  assert.equal(legs[2], (10_000_007n * 3334n) / 10000n);
  assert.equal(legs[0], 10_000_007n - legs[1] - legs[2]);
  assert.deepEqual(L.split(2_000_000n, [1, 1]), [1_000_000n, 1_000_000n]);
});

test("a leg under 0.001 SOL is refused", () => {
  assert.throws(() => L.split(1_999_999n, [1, 1]), /at least 0\.001 SOL/);
  assert.throws(() => L.split(100_000_000n, [9990, 10]), /at least 0\.001 SOL/); // 0.1 SOL * 0.1% = 0.0001
  assert.doesNotThrow(() => L.split(1_000_000_000n, [9990, 10]));
  assert.throws(() => L.split(0n, [1, 1]), /Enter an amount/);
  assert.throws(() => L.split("abc", [1, 1]), /Enter an amount/);
});

test("custom weights must sum to exactly 10000 bps", () => {
  assert.throws(() => L.checkBps([5000, 4999]), /Place the other 0.01%/);
  assert.throws(() => L.checkBps([5000, 5001]), /Take off 0.01%/);
  assert.throws(() => L.checkBps([10000, 0]), /Give every coin a share/);
  assert.throws(() => L.checkBps([5000, null]), /percent/);
  assert.doesNotThrow(() => L.checkBps([3334, 3333, 3333]));
  assert.equal(L.pctToBps("33.33"), 3333);
  assert.equal(L.pctToBps("100"), 10000);
  assert.equal(L.pctToBps(""), 0);
  assert.equal(L.pctToBps("5."), 500);
  assert.equal(L.pctToBps(".5"), 50);
  for (const bad of ["100.01", "1.234", "-5", "abc", "1e2", "1000"]) assert.equal(L.pctToBps(bad), null, bad);
  for (let n = 2; n <= 10; n++) { const b = L.equalBps(n); assert.equal(b.reduce((a, x) => a + x, 0), 10000); L.checkBps(b); }
});

test("baskets hold 2 to 10 coins", () => {
  assert.throws(() => L.checkCount(1), /at least 2/);
  assert.throws(() => L.checkCount(11), /up to 10/);
  assert.doesNotThrow(() => L.checkCount(2));
  assert.doesNotThrow(() => L.checkCount(10));
  assert.throws(() => L.split(10_000_000n, [1]), /at least 2/);
  assert.throws(() => L.split(1_000_000_000n, Array(11).fill(1)), /up to 10/);
  assert.throws(() => L.addCoin(coins(10), { mint: M(99) }), /up to 10/);
  assert.equal(L.addCoin(coins(9), { mint: M(99) }).length, 10);
});

test("duplicates and bad mints are refused", () => {
  assert.throws(() => L.addCoin(coins(3), { mint: M(1), symbol: "C1" }), /C1 is already in the basket/);
  assert.throws(() => L.addCoin([], { mint: "not a mint" }), /isn't a coin/);
  assert.throws(() => L.addCoin([], { mint: L.SOL_MINT }), /isn't a coin/);
  const before = coins(2); L.addCoin(before, { mint: M(5) });
  assert.equal(before.length, 2, "addCoin does not mutate");
  assert.deepEqual(L.parseMints(`${M(1)},${M(2)},${M(1)},junk,,${L.SOL_MINT}`), [M(1), M(2)]);
});

test("reserve check: total + (rent + fee buffer) per leg must fit the balance", () => {
  assert.equal(L.reserveFor(4, 1_513_840n), 4n * 3_000_000n, "mainnet rent(170) read 2026-12-03: the 0.003 SOL floor applies");
  const rent = 2_500_000n; // a higher rent: rent + fee buffer wins over the floor
  const per = rent + L.FEE_BUFFER;
  assert.equal(L.reserveFor(5, rent), 5n * per);
  const total = 500_000_000n;
  assert.doesNotThrow(() => L.checkFunds(total, 5, rent, total + 5n * per));
  assert.throws(() => L.checkFunds(total, 5, rent, total + 5n * per - 1n), /Not enough SOL.*Lower the total to 0\.4999/);
  assert.throws(() => L.checkFunds(total, 5, rent, 1_000n), (e) => /Not enough SOL/.test(e.message) && !/Lower the total/.test(e.message));
  assert.throws(() => L.checkFunds(total, 5, null, 10n ** 12n), /Couldn't read/);
  assert.throws(() => L.checkFunds(total, 5, rent, null), /Couldn't read/);
});
