// Money review 1 (docs/review/MONEY-REVIEW-1.md), R3: B.sendSigned in public/app.js, used by launch, claim,
// burn, reclaim and multisend. app.js is browser-only, so this test lifts sendSigned out of the file and runs it
// with a fake rpc() and an instant wait(). If the fix moves sendSigned into public/lib, point this test there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
// base58 from the app's own browser lib (no extra dependency)
const lib = (() => { const module = { exports: {} }; new Function("module", readFileSync(new URL("../../public/lib/launch.js", import.meta.url), "utf8"))(module); return module.exports; })();

function liftSendSigned(rpc) {
  const src = readFileSync(new URL("../../public/app.js", import.meta.url), "utf8");
  const at = src.indexOf("async function sendSigned");
  assert.ok(at >= 0, "sendSigned not found in public/app.js");
  let i = src.indexOf(") {", at) + 2, depth = 0; // skip the "() => {}" default parameter
  for (; i < src.length; i++) { if (src[i] === "{") depth++; else if (src[i] === "}" && --depth === 0) break; }
  const fn = src.slice(at, i + 1);
  return new Function("rpc", "wait", `${fn}; return sendSigned;`)(rpc, async () => {});
}

const kp = Keypair.generate();
const tx = new VersionedTransaction(new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 })] }).compileToV0Message());
tx.sign([kp]);
const B64 = Buffer.from(tx.serialize()).toString("base64");
const SIG = lib.b58(tx.signatures[0]);

test("R3a: when the send call errors (our RPC proxy gave up after its retries) but the tx landed, sendSigned must not report a bare failure with no signature", async () => {
  const rpc = async (method, params) => {
    if (method === "sendTransaction") throw Object.assign(new Error("Couldn't reach Solana right now. Try again in a moment."), { status: 502 });
    if (method === "getSignatureStatuses") return { value: params[0].map((s) => (s === SIG ? { err: null, confirmationStatus: "confirmed" } : null)) };
    throw new Error("unexpected " + method);
  };
  const send = liftSendSigned(rpc);
  let out, err;
  try { out = await send(B64); } catch (e) { err = e; }
  assert.ok(out === SIG || err?.signature === SIG,
    `got ${err ? `error "${err.message}" with signature ${err.signature}` : out}. The user is told to "try again", and a rebuilt multisend or partial burn then goes out a second time.`);
});

test("R3b: an error seen at 'processed' is not final (MONEY-RULES): a tx that later confirms must not be reported as refused", async () => {
  let reads = 0;
  const rpc = async (method) => {
    if (method === "sendTransaction") return SIG;
    if (method === "getSignatureStatuses") return { value: [++reads === 1 ? { err: { InstructionError: [0, "Custom"] }, confirmationStatus: "processed" } : { err: null, confirmationStatus: "confirmed" }] };
    throw new Error("unexpected " + method);
  };
  const send = liftSendSigned(rpc);
  const out = await send(B64).catch((e) => e);
  assert.equal(out, SIG, `got "${out?.message}" after a processed-level error`);
});

test("R3 (control): a confirmed tx resolves to its signature", async () => {
  const rpc = async (method) => (method === "sendTransaction" ? SIG : { value: [{ err: null, confirmationStatus: "confirmed" }] });
  assert.equal(await liftSendSigned(rpc)(B64), SIG);
});
