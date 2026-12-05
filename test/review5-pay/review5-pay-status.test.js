// Money review 5, T26 pay (docs/review/MONEY-REVIEW-5-PAY.md): the "paid" decision in src/pay.js status().
// Each B/N test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { status } from "../../src/pay.js";
import { ME, PAYER, PAYER2, REF_A, REF_B, solTx, rpcOf, freshEnv } from "./world.js";

const SOL = 1_000_000_000;
const req = (reference, amount = BigInt(SOL)) => ({ reference, recipient: ME, amount, mint: null });

// ---------- controls ----------
test("control: one honest payment per request still reads as paid on its own device", async () => {
  const rpc = rpcOf([{ sig: "TA", tx: solTx({ lamports: SOL, refs: [REF_A] }) }, { sig: "TB", tx: solTx({ payer: PAYER2, lamports: SOL, refs: [REF_B] }) }]);
  const env = freshEnv();
  const a = await status(env, req(REF_A), rpc), b = await status(env, req(REF_B), rpc);
  assert.equal(a.status, "paid"); assert.equal(a.signature, "TA");
  assert.equal(b.status, "paid"); assert.equal(b.signature, "TB");
  // polling the same request again stays paid (a claim must not lock out its own request)
  assert.equal((await status(env, req(REF_A), rpc)).status, "paid");
});

// ---------- B1: one transfer carrying two references confirms both requests ----------
// Two tills (two phones, or one phone and a laptop) show two 1 SOL requests from the same wallet. The buyer
// signs ONE system transfer of 1 SOL to the seller with both references on it. The page's only guard is
// localStorage on one browser, so each device sees "paid" and the seller hands over two items for 1 SOL.
test("B1: one 1 SOL transfer carrying two references does not confirm two 1 SOL requests", async () => {
  const rpc = rpcOf([{ sig: "T", tx: solTx({ lamports: SOL, refs: [REF_A, REF_B] }) }]);
  const env = freshEnv(); // the same server for both devices; no shared page storage
  const a = await status(env, req(REF_A), rpc);
  const b = await status(env, req(REF_B), rpc);
  assert.ok(!(a.status === "paid" && b.status === "paid"),
    `1 SOL received once, but both requests read paid: A=${a.status}/${a.signature} B=${b.status}/${b.signature}`);
});

test("B1: a payment claimed by another request is skipped, and the request's own later payment is found", async () => {
  const rpc = rpcOf([
    { sig: "T", tx: solTx({ lamports: SOL, refs: [REF_A, REF_B] }) }, // older: pays once, carries both refs
    { sig: "U", tx: solTx({ payer: PAYER2, lamports: SOL, refs: [REF_B] }) }, // newer: B's own payment
  ]);
  const env = freshEnv();
  const a = await status(env, req(REF_A), rpc);
  const b = await status(env, req(REF_B), rpc);
  assert.equal(b.status, "paid", JSON.stringify(b));
  assert.equal(b.signature, "U", `B was confirmed by ${b.signature}, which ${a.status === "paid" ? "already confirmed A" : "carries two references"}`);
  if (a.status === "paid") assert.notEqual(a.signature, b.signature);
});

// ---------- N1: anyone who sees the QR can hide the real payment ----------
// The reference is printed in the QR. status() reads the 20 newest signatures and checks only the 8 oldest of
// those, so 8 cheap junk txs before the payment, or 20 after it, leave a paid request on "doesn't match".
const junk = (n, from) => Array.from({ length: n }, (_, i) => ({ sig: `J${from + i}`, tx: solTx({ payer: PAYER2, lamports: 1, refs: [REF_A] }) }));

test("N1: 8 junk 1-lamport txs sent before the payment don't hide it", async () => {
  const rpc = rpcOf([...junk(8, 0), { sig: "REAL", tx: solTx({ payer: PAYER, lamports: SOL, refs: [REF_A] }) }]);
  const r = await status(freshEnv(), req(REF_A), rpc);
  assert.equal(r.status, "paid", `real payment hidden: ${JSON.stringify(r)}`);
});

test("N1: 20 junk 1-lamport txs sent after the payment don't hide it", async () => {
  const rpc = rpcOf([{ sig: "REAL", tx: solTx({ payer: PAYER, lamports: SOL, refs: [REF_A] }) }, ...junk(20, 100)]);
  const r = await status(freshEnv(), req(REF_A), rpc);
  assert.equal(r.status, "paid", `real payment hidden: ${JSON.stringify(r)}`);
});
