import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// public/lib is a browser IIFE; run it in a sandbox and take module.exports.
const ctx = { module: { exports: {} }, setTimeout };
vm.runInNewContext(readFileSync(new URL("../public/lib/trade.js", import.meta.url), "utf8"), ctx);
const M = ctx.module.exports;
const plain = (v) => JSON.parse(JSON.stringify(v)); // sandbox objects have another realm's prototypes

test("pctOf rounds down and 100% is the whole balance", () => {
  assert.equal(M.pctOf("1000", 25), "250");
  assert.equal(M.pctOf("999", 50), "499");
  assert.equal(M.pctOf("3", 25), "0");
  assert.equal(M.pctOf("123456789012345678901", 100), "123456789012345678901");
  assert.equal(M.pctOf("123456789012345678901", 50), "61728394506172839450");
  assert.throws(() => M.pctOf("100", 0));
  assert.throws(() => M.pctOf("100", 101));
  assert.throws(() => M.pctOf("1.5", 50));
});

test("maxSol keeps 0.01 SOL and refuses when nothing is left", () => {
  assert.equal(M.maxSol("1000000000"), "990000000");
  assert.equal(M.maxSol("10000001"), "1");
  assert.equal(M.maxSol("10000000"), null);
  assert.equal(M.maxSol("5"), null);
  assert.equal(M.maxSol("0"), null);
  assert.throws(() => M.maxSol(""));
});

test("tooMuch compares raw integers, not floats", () => {
  assert.equal(M.tooMuch("9007199254740993", "9007199254740992"), true);
  assert.equal(M.tooMuch("9007199254740992", "9007199254740992"), false);
  assert.throws(() => M.tooMuch("1e3", "5"));
});

test("units and minReceived truncate, never round up", () => {
  assert.equal(M.units("1999999999", 9, 4), "1.9999");
  assert.equal(M.units("1234567890123", 6, 2), "1,234,567.89");
  assert.equal(M.units("abc", 6), "–");
  assert.equal(M.minReceived("83572259", 6, "Fartcoin"), "83.572259 Fartcoin");
  assert.equal(M.minReceived("1999999999", 9, "SOL"), "1.999999 SOL");
  assert.equal(M.minReceived("", 9, "SOL"), "–");
  assert.equal(M.minReceived("500", 6), "0.0005");
});

test("exact round-trips every digit", () => {
  assert.equal(M.exact("1234567890123", 6), "1234567.890123");
  assert.equal(M.exact("1000000", 6), "1");
  assert.equal(M.exact("1", 9), "0.000000001");
});

test("sum adds raw strings without precision loss", () => {
  assert.equal(M.sum(["9007199254740993", "1"]), "9007199254740994");
  assert.equal(M.sum([]), "0");
});

test("holdings merges both token programs, sums duplicates, keeps account decimals", () => {
  const acc = (mint, amount, decimals, owner, state = "initialized") => ({ pubkey: "x", account: { owner, data: { parsed: { info: { mint, state, tokenAmount: { amount, decimals } } } } } });
  const [T, T22] = M.TOKEN_PROGRAMS;
  const h = M.holdings(
    { value: [acc("A", "100", 6, T), acc("A", "50", 6, T), acc("Z", "0", 6, T), acc("bad", "1.5", 6, T)] },
    { value: [acc("B", "7", 9, T22, "frozen")] },
  );
  assert.deepEqual(plain(h.get("A")), { raw: "150", decimals: 6, program: T, frozen: false });
  assert.deepEqual(plain(h.get("B")), { raw: "7", decimals: 9, program: T22, frozen: true });
  assert.equal(h.get("Z").raw, "0");
  assert.equal(h.has("bad"), false);
  assert.equal(M.holdings(null, {}).size, 0);
});

test("program IDs match @solana/spl-token", () => {
  const src = readFileSync(new URL("../node_modules/@solana/spl-token/lib/esm/constants.js", import.meta.url), "utf8");
  for (const id of M.TOKEN_PROGRAMS) assert.ok(src.includes(`'${id}'`), id);
});

test("chunks batches by n", () => {
  assert.deepEqual(plain(M.chunks([1, 2, 3, 4, 5], 2)), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(plain(M.chunks([], 50)), []);
});

test("keepsShownMin: a rebuilt order is signed only if its minimum is at least the one shown (R6)", () => {
  assert.equal(M.keepsShownMin("1000", "1000"), true);
  assert.equal(M.keepsShownMin("1000", "1001"), true);
  assert.equal(M.keepsShownMin("1000", "999"), false);
  assert.equal(M.keepsShownMin(null, "1000"), false); // nothing shown: show it first
  assert.equal(M.keepsShownMin("1000", ""), false);
});

test("inGroups runs two at a time, retries a failed group once, then leaves it out", async () => {
  let live = 0, peak = 0;
  const tries = new Map();
  const fn = async (g) => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    const k = g[0], n = (tries.get(k) || 0) + 1;
    tries.set(k, n);
    if (k === 3 && n === 1) throw new Error("429"); // fails once, then works
    if (k === 5) throw new Error("429"); // always fails
    return g;
  };
  const out = await M.inGroups([1, 2, 3, 4, 5, 6], 2, fn, 2, 1);
  assert.deepEqual(plain(out), [[1, 2], [3, 4]]);
  assert.equal(peak, 2);
  assert.equal(tries.get(3), 2);
  assert.equal(tries.get(5), 2);
  assert.deepEqual(plain(await M.inGroups([], 50, fn)), []);
});
