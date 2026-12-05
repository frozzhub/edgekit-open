// Money review 2 (docs/review/MONEY-REVIEW-2.md), N1: the R3 fix in public/app.js treats every 4xx from
// /api/rpc sendTransaction as "refused before broadcast". But src/rpc.js rpcCall retries sendTransaction up to 3
// times. When try 1 reaches the RPC (which broadcasts it) and the answer is lost (12 s timeout, reset, 5xx),
// try 2 runs preflight again; by then the tx has landed, so preflight answers "This transaction has already been
// processed" as a JSON-RPC error. rpcCall turns that into HttpError(400), /api/rpc answers 400, and sendSigned
// throws it with no signature: a landed transfer is reported as refused.
// The test runs the real Worker (src/index.js) behind the real api()/rpc()/sendSigned() lifted from app.js.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import worker from "../../src/index.js";

const lib = (() => { const module = { exports: {} }; new Function("module", readFileSync(new URL("../../public/lib/launch.js", import.meta.url), "utf8"))(module); return module.exports; })();
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Lift api(), post(), rpc() and sendSigned() out of the browser file unchanged; wait() is instant.
function liftBrowser() {
  const src = readFileSync(new URL("../../public/app.js", import.meta.url), "utf8");
  const a = src.indexOf("async function api("), b = src.indexOf("const wait =");
  assert.ok(a >= 0 && b > a, "api()/rpc() not found in public/app.js");
  const at = src.indexOf("async function sendSigned");
  let i = src.indexOf(") {", at) + 2, depth = 0;
  for (; i < src.length; i++) { if (src[i] === "{") depth++; else if (src[i] === "}" && --depth === 0) break; }
  return new Function("wait", `${src.slice(a, b)}\n${src.slice(at, i + 1)}; return sendSigned;`)(async () => {});
}

const kp = Keypair.generate();
const tx = new VersionedTransaction(new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 })] }).compileToV0Message());
tx.sign([kp]);
const B64 = Buffer.from(tx.serialize()).toString("base64");
const SIG = lib.b58(tx.signatures[0]);
const env = { SOLANA_RPC_URL: "https://rpc.test/" };
const rpcRes = (o) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...o }), { status: 200, headers: { "content-type": "application/json" } });

// Browser fetch("/api/rpc") goes to the Worker; the Worker's fetch to the RPC goes to `node`.
function wire(node) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("/api/")) return worker.fetch(new Request("https://basket.test" + url, init), env, { waitUntil() {} });
    const { method } = JSON.parse(init.body); calls.push(method);
    return node(method, calls.filter((m) => m === method).length);
  };
  return calls;
}

test("N1: a send whose first answer was lost and whose retry says 'already processed' (it landed) must not be reported as refused", async () => {
  const calls = wire((method, n) => {
    if (method === "sendTransaction") {
      if (n === 1) throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); // the node took it; the answer never came
      return rpcRes({ error: { code: -32002, message: "Transaction simulation failed: This transaction has already been processed", data: { err: "AlreadyProcessed", logs: [] } } });
    }
    if (method === "getSignatureStatuses") return rpcRes({ result: { context: { slot: 1 }, value: [{ slot: 1, confirmations: null, err: null, confirmationStatus: "confirmed" }] } });
    throw new Error("unexpected " + method);
  });
  const send = liftBrowser();
  let out, err;
  try { out = await send(B64); } catch (e) { err = e; }
  assert.ok(out === SIG || err?.signature === SIG,
    `got ${err ? `error ${err.status} "${err.message}" with signature ${err.signature}` : out} after RPC calls [${calls.join(", ")}]. ` +
    "The multisend row shows this batch as failed with no link; the user resends the list and every recipient in the batch is paid twice.");
});

test("N1 (control): a preflight refusal on the only send attempt is still a definite failure", async () => {
  wire((method) => {
    if (method === "sendTransaction") return rpcRes({ error: { code: -32002, message: "Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.", data: { err: "AccountNotFound", logs: [] } } });
    if (method === "getSignatureStatuses") return rpcRes({ result: { context: { slot: 1 }, value: [null] } });
    throw new Error("unexpected " + method);
  });
  await assert.rejects(liftBrowser()(B64));
});
