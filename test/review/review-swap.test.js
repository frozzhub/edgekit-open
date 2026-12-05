// Money review 1 (docs/review/MONEY-REVIEW-1.md): swap order and execute.
// R1-*: /api/swap/execute turns "outcome unknown" into a 4xx, so the basket offers "Retry failed legs" and re-buys.
// R2-*: /api/swap/order hands the wallet whatever Jupiter built, checking only that the wallet is a signer.
// Tests marked "(control)" pass today and must keep passing after the fix.
// No network: global fetch is replaced per test. If a fix adds an RPC simulation, extend the fake fetch.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram, ComputeBudgetProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createSyncNativeInstruction, createCloseAccountInstruction, createAssociatedTokenAccountIdempotentInstruction, createApproveInstruction } from "@solana/spl-token";
import worker from "../../src/index.js";
import * as S from "../../src/swap.js";
import { HttpError } from "../../src/http.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const BH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const SOL = NATIVE_MINT.toBase58();
const COIN = "CeNmcqXsRk8aJBoApi1PA4fitm9WtxemHpaGz1wKpump";
const JUP = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const FIX = JSON.parse(readFileSync(new URL("./fixtures/jup-orders.json", import.meta.url), "utf8"));

// ---------- R1: execute ----------
const user = Keypair.generate();
function signedB64() {
  const msg = new TransactionMessage({ payerKey: user.publicKey, recentBlockhash: BH, instructions: [SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: user.publicKey, lamports: 1 })] }).compileToV0Message();
  const tx = new VersionedTransaction(msg); tx.sign([user]);
  return Buffer.from(tx.serialize()).toString("base64");
}
async function execute(jupiterAnswer) {
  globalThis.fetch = async (url) => { if (String(url).includes("/swap/v2/execute")) return jupiterAnswer(); throw new Error("unexpected fetch " + url); };
  const req = new Request("https://basket.test/api/swap/execute", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signedTransaction: signedB64(), requestId: "r-1", wallet: user.publicKey.toBase58() }) });
  const res = await worker.fetch(req, {}, { waitUntil() {} });
  return { status: res.status, body: await res.json() };
}
const SIG = "5Ytq6pvUUa2C1WqFq3ZVYbXnE4cU3iSvWd1bA3qXN4c9fMZ9GxjBp6sNs3e4cKkbJ1DmZQRaV1cT4zQ6fGx1aLk";

test("R1a: Jupiter 'Failed to land' (-1000) is an unknown outcome: answer 5xx with the signature, not a 4xx the basket retries", async () => {
  const r = await execute(() => jsonRes({ status: "Failed", code: -1000, signature: SIG, error: "Failed to land" }));
  assert.ok(r.status >= 500, `got ${r.status}: the basket marks 4xx legs "fail" and offers Retry, which buys the coin again if this tx lands late`);
  assert.equal(r.body.signature, SIG, "the signature must reach the browser so it can check the chain before any retry");
});

test("R1b: Jupiter 'Unknown error' (-1001) is an unknown outcome, not a 4xx", async () => {
  const r = await execute(() => jsonRes({ status: "Failed", code: -1001, signature: SIG, error: "Unknown error" }));
  assert.ok(r.status >= 500, `got ${r.status}`);
});

test("R1c: Jupiter answering HTTP 504 with no JSON is an unknown outcome, not 422 'didn't go through'", async () => {
  const r = await execute(() => new Response("<html>504 Gateway Time-out</html>", { status: 504, headers: { "content-type": "text/html" } }));
  assert.ok(r.status >= 500, `got ${r.status} "${r.body.error}": Jupiter may have broadcast the tx before its gateway timed out`);
});

test("R1 (control): a swap that landed and failed on chain (slippage, code 6001) stays a definite 4xx failure", async () => {
  const r = await execute(() => jsonRes({ status: "Failed", code: 6001, signature: SIG, error: "Slippage tolerance exceeded" }));
  assert.ok(r.status >= 400 && r.status < 500, `got ${r.status}`);
});

test("R1 (control): an expired order (-1005) or a missing cached order (-1) stays a definite 4xx failure", async () => {
  for (const code of [-1005, -1]) {
    const r = await execute(() => jsonRes({ status: "Failed", code, error: "expired" }));
    assert.ok(r.status >= 400 && r.status < 500, `code ${code} got ${r.status}`);
  }
});

test("R1 (control): Success returns 200 with the signature", async () => {
  const r = await execute(() => jsonRes({ status: "Success", code: 0, signature: SIG }));
  assert.equal(r.status, 200);
  assert.equal(r.body.signature, SIG);
});

// ---------- R2: order ----------
const taker = Keypair.generate().publicKey, attacker = Keypair.generate().publicKey;
const AMOUNT = 10_000_000n, OUT = 35_912_917_165n, SLIP = 300;
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
// route_v2: sha256("global:route_v2")[0..8], in_amount u64, quoted_out u64, slippage_bps u16, platform_fee_bps u16, positive_slippage_bps u16, route_plan vec (empty here)
const routeIx = (inAmount = AMOUNT) => new TransactionInstruction({
  programId: JUP,
  // Real route_v2 account layout (see test/review2): authority, source ATA, destination ATA, mints, token programs, unset destination (= JUP6), event authority, program.
  keys: [{ pubkey: taker, isSigner: true, isWritable: true }, { pubkey: wsolAta, isSigner: false, isWritable: true }, { pubkey: coinAta, isSigner: false, isWritable: true }, { pubkey: NATIVE_MINT, isSigner: false, isWritable: false }, { pubkey: coinMint, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }, { pubkey: JUP, isSigner: false, isWritable: false }, { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false }, { pubkey: JUP, isSigner: false, isWritable: false }],
  data: Buffer.concat([Buffer.from("bb64facc31c4af14", "hex"), u64(inAmount), u64(OUT), u16(SLIP), u16(10), u16(0), Buffer.alloc(4)]),
});
const coinMint = new PublicKey(COIN), wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, taker), coinAta = getAssociatedTokenAddressSync(coinMint, taker);
// What an honest SOL -> coin order looks like (same shape as the real one in fixtures/jup-orders.json).
function honest({ cuPrice = 10_000, inAmount = AMOUNT, extra = [] } = {}) {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }),
    createAssociatedTokenAccountIdempotentInstruction(taker, wsolAta, taker, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: taker, toPubkey: wsolAta, lamports: inAmount }), createSyncNativeInstruction(wsolAta),
    createAssociatedTokenAccountIdempotentInstruction(taker, coinAta, taker, coinMint),
    routeIx(inAmount), ...extra, createCloseAccountInstruction(wsolAta, taker, taker),
  ];
}
const b64tx = (ixs) => Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: taker, recentBlockhash: BH, instructions: ixs }).compileToV0Message()).serialize()).toString("base64");
function jupiterReturns(raw) { globalThis.fetch = async (url) => { if (String(url).includes("/swap/v2/order")) return jsonRes(raw); throw new Error("unexpected fetch " + url); }; }
const rawFor = (transaction, over = {}) => ({ inputMint: SOL, outputMint: COIN, inAmount: String(AMOUNT), outAmount: String(OUT), otherAmountThreshold: String((OUT * BigInt(10_000 - SLIP)) / 10_000n), slippageBps: SLIP, priceImpact: 0.3, feeBps: 10, router: "metis", routePlan: [{ swapInfo: { label: "Pump.fun" } }], transaction, requestId: "req-1", ...over });
const ask = (t = taker.toBase58()) => S.order({}, { inputMint: SOL, outputMint: COIN, amount: String(AMOUNT), taker: t, slippageBps: SLIP });
const refused = (p) => assert.rejects(p, (e) => e instanceof HttpError, "the order should be refused before the wallet is asked to sign it");

test("R2 (control): an honest synthetic SOL -> coin order is passed through", async () => {
  jupiterReturns(rawFor(b64tx(honest())));
  const o = await ask();
  assert.ok(o.transaction);
});

test("R2 (control): two real Jupiter v2 orders (route_v2 on a pump curve, shared_accounts_route_v2 with 5 lookup tables) are passed through", async () => {
  for (const f of Object.values(FIX)) {
    jupiterReturns(f.raw);
    const o = await S.order({}, { inputMint: f.raw.inputMint, outputMint: f.raw.outputMint, amount: f.raw.inAmount, taker: f.taker, slippageBps: f.raw.slippageBps });
    assert.equal(o.transaction, f.raw.transaction);
  }
});

test("R2a: an order that also sends the taker's SOL to another address is refused", async () => {
  jupiterReturns(rawFor(b64tx(honest({ extra: [SystemProgram.transfer({ fromPubkey: taker, toPubkey: attacker, lamports: 5_000_000_000n })] }))));
  await refused(ask());
});

test("R2b: an order that approves a delegate over the taker's coins is refused (no balance moves, so wallet previews show nothing)", async () => {
  jupiterReturns(rawFor(b64tx(honest({ extra: [createApproveInstruction(coinAta, attacker, taker, 2n ** 64n - 1n)] }))));
  await refused(ask());
});

test("R2c: an order whose priority fee is far above any sane cap (5e9 micro-lamports/CU, about 1 SOL here) is refused", async () => {
  jupiterReturns(rawFor(b64tx(honest({ cuPrice: 5_000_000_000 }))));
  await refused(ask());
});

test("R2d: an order whose route spends 10x the amount asked for is refused", async () => {
  jupiterReturns(rawFor(b64tx(honest({ inAmount: AMOUNT * 10n })), { inAmount: String(AMOUNT * 10n) }));
  await refused(ask());
});

test("R2e: an answer for a different pair than the one asked for is refused", async () => {
  jupiterReturns(rawFor(b64tx(honest()), { outputMint: attacker.toBase58() }));
  await refused(ask());
});
