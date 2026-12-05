// T11 data: holder merge + CSV, tx decoding, fee maths, airdrop split, route validation. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { Keypair } from "@solana/web3.js";
import { mergeHolders, holdersCsv, rawText, decodeTx, feeLamports, feeLevels, data, PROGRAMS } from "../src/data.js";
import { HttpError, json } from "../src/http.js";

const ctx = { module: { exports: {} } }; // no window: the file only exports its pure helpers
vm.runInNewContext(readFileSync(new URL("../public/tools/data.js", import.meta.url), "utf8"), ctx);
const D = ctx.module.exports;
const k = () => Keypair.generate().publicKey.toBase58();

test("mergeHolders merges by owner, drops zero and junk, sorts, percents round down", () => {
  const a = k(), b = k(), c = k(), pool = k();
  const out = mergeHolders([
    { owner: a, amount: 100 }, { owner: b, amount: "300" }, { owner: a, amount: 250 },
    { owner: c, amount: 0 }, { owner: null, amount: 5 }, { owner: k(), amount: "x" }, { owner: pool, amount: 1 },
  ], "1000", { [pool]: "PumpSwap pool" });
  assert.deepEqual(out.map((h) => [h.owner, h.amount, h.pct]), [[a, "350", 35], [b, "300", 30], [pool, "1", 0.1]]);
  assert.equal(out[2].label, "PumpSwap pool");
  assert.equal(out[0].label, null); // a wallet key is on the curve
  assert.equal(mergeHolders([{ owner: a, amount: 1 }], "3")[0].pct, 33.3333);
});

test("rawText and CSV keep full precision and quote labels", () => {
  assert.equal(rawText("1500000", 6), "1.5");
  assert.equal(rawText("5", 6), "0.000005");
  assert.equal(rawText("7000000", 6), "7");
  assert.equal(rawText("42", 0), "42");
  const csv = holdersCsv({ decimals: 6, holders: [{ owner: "A1", amount: "123456789", pct: 12.5, label: "Pool, main" }, { owner: "B2", amount: "1", pct: null, label: null }] });
  assert.equal(csv, 'owner,amount,percent,label\nA1,123.456789,12.5,"Pool, main"\nB2,0.000001,,\n');
});

test("decodeTx: SOL and token changes per owner, programs named, failure kept", () => {
  const signer = k(), other = k(), mint = k();
  const tx = {
    slot: 9, blockTime: 1_700_000_000,
    transaction: { message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: other, signer: false }], instructions: [{ programId: "11111111111111111111111111111111" }, { programId: "Unknown1111111111111111111111111111111111" }] } },
    meta: {
      err: null, fee: 5000, preBalances: [1_000_000, 0], postBalances: [994_000, 1000],
      preTokenBalances: [{ accountIndex: 1, mint, owner: other, uiTokenAmount: { amount: "10", decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 1, mint, owner: other, uiTokenAmount: { amount: "4", decimals: 6 } }, { accountIndex: 0, mint, owner: signer, uiTokenAmount: { amount: "6", decimals: 6 } }],
      innerInstructions: [{ instructions: [{ programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { programId: "11111111111111111111111111111111" }] }],
    },
  };
  const d = decodeTx(tx, "sig");
  assert.equal(d.ok, true); assert.equal(d.fee, "5000"); assert.equal(d.signer, signer);
  assert.deepEqual(d.sol, [{ account: signer, change: "-6000" }, { account: other, change: "1000" }]);
  assert.deepEqual(d.tokens.map((t) => [t.owner, t.change]), [[other, "-6"], [signer, "6"]]);
  assert.deepEqual(d.programs.map((p) => p.name), ["System", null, "Token"]);
  assert.equal(decodeTx({ ...tx, meta: { ...tx.meta, err: { InstructionError: [0, "Custom"] } } }, "s").ok, false);
  assert.throws(() => decodeTx(null, "s"), HttpError);
  assert.equal(PROGRAMS["6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"], "pump.fun");
});

test("priority fee maths rounds up like the runtime", () => {
  assert.equal(feeLamports(1, 200_000), "1"); // 0.2 lamports → 1
  assert.equal(feeLamports(1666, 200_000), "334"); // 333.2 → 334
  assert.equal(feeLamports(200_000, 200_000), "40000");
  assert.equal(feeLamports(0), "0");
  assert.equal(feeLamports(0.4), "1"); // fractional micro-lamports round up first
  assert.deepEqual(feeLevels({ priorityFeeLevels: { low: 0, medium: 10.5, high: 100, veryHigh: 1000 } }).map((l) => l.microLamports), [0, 11, 100, 1000]);
  assert.throws(() => feeLevels({}), HttpError);
});

test("airdrop split: equal and pro-rata, never more than the total, zero rows dropped", () => {
  const hs = [{ owner: "a", amount: "600" }, { owner: "b", amount: "300" }, { owner: "c", amount: "100" }];
  assert.deepEqual(D.split(hs, { mode: "each", raw: "5" }).map((r) => r.raw), ["5", "5", "5"]);
  const p = D.split(hs, { mode: "total", raw: "1000" });
  assert.deepEqual(p.map((r) => r.raw), ["600", "300", "100"]);
  const odd = D.split(hs, { mode: "total", raw: "7" }); // 4.2, 2.1, 0.7 → 4, 2, dropped
  assert.deepEqual(odd.map((r) => [r.owner, r.raw]), [["a", "4"], ["b", "2"]]);
  assert.ok(odd.reduce((s, r) => s + BigInt(r.raw), 0n) <= 7n);
  assert.equal(D.lines([{ owner: "a", raw: "1500000" }], 6), "a, 1.5");
  assert.equal(D.lines([{ owner: "a", raw: "5" }], 9), "a, 0.000000005");
});

const call = (path) => data(new Request(`http://x${path}`), {}, new URL(`http://x${path}`), { limited: async () => {}, json });
test("routes refuse bad input before any network call", async () => {
  await assert.rejects(call("/api/data/holders?mint=nope"), (e) => e.status === 400);
  await assert.rejects(call("/api/data/holders.csv"), (e) => e.status === 400);
  await assert.rejects(call("/api/data/tx?sig=0OIl"), (e) => e.status === 400);
  await assert.rejects(call("/api/data/fees?for=toString"), (e) => e.status === 400);
  await assert.rejects(call("/api/data/dev?q=bad"), (e) => e.status === 400);
  await assert.rejects(call("/api/data/other"), (e) => e.status === 404);
  await assert.rejects(data(new Request("http://x/api/data/fees", { method: "POST" }), {}, new URL("http://x/api/data/fees"), { limited: async () => {}, json }), (e) => e.status === 405);
});
