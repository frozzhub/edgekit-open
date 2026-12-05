// Money review 1 (docs/review/MONEY-REVIEW-1.md): launch retry after an unknown outcome (R4) and SOL multisend
// recipients (R5). No network: the RPC is a fake fetch.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { bondingCurvePda } from "@pump-fun/pump-sdk";
import { simProblem } from "../../src/launch.js";
import { tools } from "../../src/tools.js";
import { HttpError, body, limited, refuseBlocked, json } from "../../src/http.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// R4. The mint key is made in this browser tab and never reused, so "already in use" on a create can only mean
// this tab's earlier attempt landed (its send timed out or was shown as refused). Telling the user to reload for a
// new address makes them launch a second coin and pay the dev buy (up to 50 SOL) a second time.
test("R4: a create that fails because the mint already exists must not tell the user to reload and launch again", () => {
  const logs = ["Program 11111111111111111111111111111111 invoke [2]", "Allocate: account Address { address: 7xKX...pump, base: None } already in use", "Program 11111111111111111111111111111111 failed: custom program error: 0x0"];
  const p = simProblem({ InstructionError: [0, { Custom: 0 }] }, logs);
  assert.ok(p, "a failed simulation must produce a problem");
  assert.doesNotMatch(p, /reload|new one|new address/i, `got "${p}"`);
  assert.match(p, /launched|live|already/i, "say the coin may already be live and point at the wallet's activity");
});

// R5. The SPL multisend refuses off-curve recipients ("coins sent there could be lost"); the SOL path doesn't, so
// SOL pasted to a PDA (a bonding curve, a pool, a vault) is sent to an address nobody can sign for.
const W = Keypair.generate().publicKey.toBase58();
function fakeRpc(handlers) {
  globalThis.fetch = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (!(method in handlers)) throw new Error("unexpected rpc " + method);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: handlers[method](params) }), { headers: { "content-type": "application/json" } });
  };
}
const post = (path, b) => tools(new Request("https://basket.test" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }), { SOLANA_RPC_URL: "https://rpc.test" }, new URL("https://basket.test" + path), { body, limited, refuseBlocked, json });

test("R5: SOL multisend refuses an off-curve recipient (a PDA nobody can sign for), like the coin multisend does", async () => {
  const pda = bondingCurvePda(new PublicKey("CeNmcqXsRk8aJBoApi1PA4fitm9WtxemHpaGz1wKpump")).toBase58();
  assert.equal(PublicKey.isOnCurve(new PublicKey(pda).toBytes()), false);
  fakeRpc({
    getMultipleAccounts: (p) => ({ value: p[0].map(() => null) }),
    getBalance: () => ({ value: 10_000_000_000 }),
    getMinimumBalanceForRentExemption: () => 890_880,
    getLatestBlockhash: () => ({ value: { blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", lastValidBlockHeight: 1 } }),
  });
  await assert.rejects(post("/api/tools/multisend", { wallet: W, mint: "SOL", rows: [{ to: pda, amount: "1000000000", line: 1 }] }),
    (e) => e instanceof HttpError && e.status === 400, "1 SOL to a bonding-curve PDA was built for signing");
});

test("R5 (control): SOL multisend to a normal wallet still builds", async () => {
  fakeRpc({
    getMultipleAccounts: (p) => ({ value: p[0].map(() => null) }),
    getBalance: () => ({ value: 10_000_000_000 }),
    getMinimumBalanceForRentExemption: () => 890_880,
    getLatestBlockhash: () => ({ value: { blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", lastValidBlockHeight: 1 } }),
  });
  const res = await post("/api/tools/multisend", { wallet: W, mint: "SOL", rows: [{ to: Keypair.generate().publicKey.toBase58(), amount: "1000000000", line: 1 }] });
  const r = await res.json();
  assert.equal(r.txs.length, 1);
});
