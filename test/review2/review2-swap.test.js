// Money review 2 (docs/review/MONEY-REVIEW-2.md), N2: orderShapeProblem (src/swap.js) checks the Jupiter route's
// numbers but none of its accounts. Jupiter's route_v2 takes [user_transfer_authority, user_source_token_account,
// user_destination_token_account, source_mint, destination_mint, source_token_program, destination_token_program,
// destination_token_account (optional; the program id when unset), event_authority, program, ...route legs];
// shared_accounts_route_v2 takes [program_authority, user_transfer_authority, source_token_account,
// program_source_token_account, program_destination_token_account, destination_token_account, ...].
// Layout read from 13 real v2 orders: the 2 in test/review/fixtures and 11 in test/review2/fixtures.
// An order that keeps every number honest but sends the bought coins to someone else's account passes today.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, ComputeBudgetProgram, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createSyncNativeInstruction, createCloseAccountInstruction, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as S from "../../src/swap.js";

const JUP = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const BH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const SOL = NATIVE_MINT.toBase58(), COIN = new PublicKey("CeNmcqXsRk8aJBoApi1PA4fitm9WtxemHpaGz1wKpump");
const taker = Keypair.generate().publicKey, attacker = Keypair.generate().publicKey, eventAuth = Keypair.generate().publicKey;
const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, taker), mine = getAssociatedTokenAddressSync(COIN, taker), theirs = getAssociatedTokenAddressSync(COIN, attacker);
const AMOUNT = 10_000_000n, OUT = 35_912_917_165n, SLIP = 300;
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const ro = (pubkey, w = false, s = false) => ({ pubkey, isSigner: s, isWritable: w });

function routeV2({ dest = mine, destOverride = JUP } = {}) {
  return new TransactionInstruction({
    programId: JUP,
    keys: [ro(taker, true, true), ro(wsol, true), ro(dest, true), ro(NATIVE_MINT), ro(COIN), ro(TOKEN_PROGRAM_ID), ro(TOKEN_PROGRAM_ID), ro(destOverride, !destOverride.equals(JUP)), ro(eventAuth), ro(JUP)],
    data: Buffer.concat([Buffer.from("bb64facc31c4af14", "hex"), u64(AMOUNT), u64(OUT), u16(SLIP), u16(10), u16(0), Buffer.alloc(4)]),
  });
}
const order = (route) => Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: taker, recentBlockhash: BH, instructions: [
  ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
  createAssociatedTokenAccountIdempotentInstruction(taker, wsol, taker, NATIVE_MINT),
  SystemProgram.transfer({ fromPubkey: taker, toPubkey: wsol, lamports: AMOUNT }), createSyncNativeInstruction(wsol),
  createAssociatedTokenAccountIdempotentInstruction(taker, mine, taker, COIN),
  route, createCloseAccountInstruction(wsol, taker, taker),
] }).compileToV0Message()).serialize()).toString("base64");
const ask = { inputMint: SOL, outputMint: COIN.toBase58(), amount: String(AMOUNT), taker: taker.toBase58(), slippageBps: SLIP };
const data = { inputMint: SOL, outputMint: COIN.toBase58(), inAmount: String(AMOUNT), outAmount: String(OUT), slippageBps: SLIP, feeBps: 10 };

test("N2 (control): the honest route_v2 shape passes", () => {
  assert.equal(S.orderShapeProblem(order(routeV2()), ask, data), null);
});

test("N2a: a route whose user_destination_token_account is someone else's coin account is refused", () => {
  assert.notEqual(S.orderShapeProblem(order(routeV2({ dest: theirs })), ask, data), null,
    "every number matches the quote, so the confirm shows the right 'est.' and 'min'; the coins land in the attacker's account");
});

test("N2b: a route with destination_token_account set (output forwarded to another account) is refused", () => {
  assert.notEqual(S.orderShapeProblem(order(routeV2({ destOverride: theirs })), ask, data), null,
    "route_v2's optional destination_token_account sends the output to an account the taker does not own");
});

test("N2 (control): every real Jupiter v2 order captured so far still passes (Token-2022 in and out, shared route, RFQ leg, non-SOL input)", () => {
  const one = JSON.parse(readFileSync(new URL("../review/fixtures/jup-orders.json", import.meta.url), "utf8"));
  const two = JSON.parse(readFileSync(new URL("./fixtures/jup-orders-2.json", import.meta.url), "utf8"));
  const all = [
    ...Object.values(one).map((f) => [f.raw.transaction, { inputMint: f.raw.inputMint, outputMint: f.raw.outputMint, amount: f.raw.inAmount, taker: f.taker, slippageBps: f.raw.slippageBps }, f.raw]),
    ...Object.entries(two).filter(([k]) => k !== "_note").map(([, f]) => [f.data.transaction, { inputMint: f.ask.inputMint, outputMint: f.ask.outputMint, amount: f.ask.amount, taker: f.ask.taker, slippageBps: f.ask.slip === "-" ? null : Number(f.ask.slip) }, f.data]),
  ];
  assert.equal(all.length, 13);
  for (const [tx, a, d] of all) assert.equal(S.orderShapeProblem(tx, a, d), null, `${a.inputMint.slice(0, 4)} -> ${a.outputMint.slice(0, 4)}`);
});

// N3 (note): the "Minimum received" the swap box shows, and that keepsShownMin (public/lib/trade.js) compares, is
// Jupiter's otherAmountThreshold, which nothing ties to the route. In all 13 real orders it is exactly
// floor(outAmount * (10000 - slippageBps) / 10000), so the server can require that.
test("N3: an answer whose otherAmountThreshold is higher than the route's own minimum is refused", () => {
  const claimed = { ...data, otherAmountThreshold: String(OUT) }; // says "min = est." while the route accepts 3% less
  assert.notEqual(S.orderShapeProblem(order(routeV2()), ask, claimed), null,
    "the user is shown, and the R6 check compares, a minimum the transaction does not enforce");
});
