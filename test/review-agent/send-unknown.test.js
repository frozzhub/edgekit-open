// AGENT-REVIEW-1 M1. send_transaction tries the RPC once (rpc.js) and on a lost answer throws 502 "Couldn't reach
// Solana right now. Try again in a moment." with no signature. The transaction may already be on its way. The browser
// computes the signature from the signed bytes before sending and treats 5xx as "may have landed" (app.js sendSigned);
// swap_execute returns 504 + signature for the same case. An agent told "Try again" with nothing to look up rebuilds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agent } from "../../src/agent/index.js";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function bs58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = "1" + s; }
  return s;
}

test("M1 send_transaction with a lost RPC answer returns the signature and doesn't say 'try again'", async (t) => {
  const sig = new Uint8Array(64).map((_, i) => (i * 7 + 3) & 255);
  const signed = Buffer.from([1, ...sig, 1, 0, 1, 3, ...new Uint8Array(96)]).toString("base64");
  t.mock.method(globalThis, "fetch", async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
  const req = new Request("https://edgekit.test/api/agent/tools/send_transaction", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signedTransaction: signed }) });
  const res = await agent(req, { SOLANA_RPC_URL: "https://rpc.example" }, {}, new URL(req.url), async () => { throw new Error("no inner route for a native tool"); });
  const out = await res.json();
  assert.equal(out.ok, false);
  assert.equal(out.signature, bs58(sig), "the agent needs the signature to check whether it landed");
  assert.doesNotMatch(out.error, /try again/i, "a lost answer may have landed; 'Try again' invites a rebuild that pays twice");
});
