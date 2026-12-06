// Money review 5, T27 Rings (docs/review/MONEY-REVIEW-5-RINGS.md): /api/rings/* as anyone on the internet can call it.
// The project's money here is the Helius plan the key pays for. No network: fetch is stubbed.
// Each S test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } from "@solana/kit";
import { rings } from "../../src/rings.js";
import { json } from "../../src/http.js";
import worker from "../../src/index.js";

const KEY = "abcdefghij0123456789KEYX";
const env = { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${KEY}` };
const RING = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";

function upstream() {
  const seen = [], orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => { seen.push({ url: String(u), body: init?.body }); return new Response('{"jsonrpc":"2.0","id":1,"result":[]}', { headers: { "content-type": "application/json" } }); };
  return { seen, restore: () => (globalThis.fetch = orig) };
}

// ---------- control ----------
test("control: the browser's single getBalance read is forwarded once, with the key added server-side", async () => {
  const up = upstream();
  try {
    const r = await rings(new Request("https://edgekit.test/api/rings/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [RING] }) }), env, new URL("https://edgekit.test/api/rings/rpc"), { limited: async () => {}, json });
    assert.equal(r.status, 200);
    assert.equal(up.seen.length, 1);
    assert.ok(up.seen[0].url.includes(KEY));
  } finally { up.restore(); }
});

// ---------- S7a: one request = one limiter hit, but up to 20 whole-program scans ----------
// checkRpc() lets getProgramAccounts through for the two Rings programs with any (or no) filters, 20 calls a request,
// and gate() charges the per-IP limiter (60 a minute) once per request. The SDK only ever scans the ring program for
// SPL asset registries (dataSize 48 + a memcmp) and the registry program; an unfiltered scan of the ring program
// returns every account it owns (nullifier PDAs included) and is billed per call.
test("S7a: 20 unfiltered scans of the ring program in one request are refused or each charged to the limiter", async () => {
  const up = upstream();
  try {
    let hits = 0;
    const scans = Array.from({ length: 20 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "getProgramAccounts", params: [RING, { encoding: "base64" }] }));
    let status;
    try { status = (await rings(new Request("https://edgekit.test/api/rings/rpc", { method: "POST", body: JSON.stringify(scans) }), env, new URL("https://edgekit.test/api/rings/rpc"), { limited: async () => { hits++; }, json })).status; }
    catch (e) { status = e.status; }
    const forwarded = up.seen.length ? JSON.parse(up.seen[0].body).length : 0;
    assert.ok(forwarded === 0 || hits >= forwarded,
      `status ${status}: ${forwarded} unfiltered whole-program scans went to Helius on our key for ${hits} limiter hit`);
  } finally { up.restore(); }
});

// ---------- S7b: a free sendTransaction relay for any program, for any caller ----------
// sameOrigin() in src/index.js only refuses a request whose Origin header is set and foreign; a script sends none.
// sendTransaction is forwarded whatever the transaction calls, so anyone can use the key as a relay for unrelated bots.
test("S7b: a script (no Origin) can't relay a transaction for a non-Rings program through /api/rings/rpc", async () => {
  const up = upstream();
  try {
    const payer = address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
    const tx = compileTransaction(pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn", lastValidBlockHeight: 1n }, m),
      (m) => appendTransactionMessageInstructions([{ programAddress: address("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), accounts: [], data: new Uint8Array([1, 2, 3]) }], m),
    ));
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [getBase64EncodedWireTransaction(tx), { encoding: "base64" }] });
    const r = await worker.fetch(new Request("https://edgekit.test/api/rings/rpc", { method: "POST", headers: { "content-type": "application/json" }, body }), env, { waitUntil() {} });
    assert.equal(up.seen.length, 0, `HTTP ${r.status}: a Jupiter-program transaction was relayed to Helius on our key`);
  } finally { up.restore(); }
});
