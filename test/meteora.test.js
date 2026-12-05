import { test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createTransferInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import * as SDK from "@meteora-ag/cp-amm-sdk";
import { isqrt, parseDecimal, sqrtFromPrice, priceFromSqrt, sqrtFromAmounts, planPool, liqFromA, liqFromB, amountAFor, amountBFor, cAmountAFor, cAmountBFor, feeParams, activation, rawAmount, tokenIxs, poolIxs, checkTx, simProblem, mplCreateIx, metadataPda, meteora, MIN_SQRT, MAX_SQRT, DEAD_LIQUIDITY, LIMITS } from "../src/meteora.js";
import { trySerialize } from "../src/launch.js";
import { HttpError } from "../src/http.js";

const rejects = (fn, re) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 400 && re.test(e.message));
const pk = () => Keypair.generate().publicKey.toBase58();
const HASH = "11111111111111111111111111111111";
const SOL = "So11111111111111111111111111111111111111112", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", TK = TOKEN_PROGRAM_ID.toBase58();
const big = (b) => BigInt(b.toString());
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return BigInt(seed) % n; };

test("constants match the SDK", () => {
  assert.equal(MIN_SQRT, big(SDK.MIN_SQRT_PRICE));
  assert.equal(MAX_SQRT, big(SDK.MAX_SQRT_PRICE));
  assert.equal(DEAD_LIQUIDITY, big(SDK.DEAD_LIQUIDITY));
  assert.equal(LIMITS.maxFeeBps, 9900);
  assert.equal(LIMITS.maxPriceChangeBps, SDK.MAX_PRICE_CHANGE_BPS_DEFAULT);
});

test("isqrt is the exact floor square root", () => {
  for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, (1n << 128n) - 1n, 1n << 200n, 10n ** 60n + 7n]) {
    const r = isqrt(n);
    assert.ok(r * r <= n && (r + 1n) * (r + 1n) > n, `isqrt(${n})`);
  }
  for (let i = 0; i < 200; i++) { const n = rnd(1n << 62n) * rnd(1n << 62n) * rnd(1n << 62n); const r = isqrt(n); assert.ok(r * r <= n && (r + 1n) ** 2n > n); }
});

test("parseDecimal: exact, positive plain numbers only", () => {
  assert.deepEqual(parseDecimal("0.000012"), { n: 12n, d: 1000000n });
  assert.deepEqual(parseDecimal("1,234.5"), { n: 12345n, d: 10n });
  assert.deepEqual(parseDecimal(".5"), { n: 5n, d: 10n });
  for (const bad of ["", "0", "0.000", "-1", "1e5", "abc", "1.2.3", null, "1".repeat(31)]) assert.equal(parseDecimal(bad), null, String(bad));
});

test("sqrtFromPrice: exact floor of sqrt(raw price) in Q64 (the SDK's Decimal version drifts in the last digits)", () => {
  for (const [p, a, b] of [["0.000001", 6, 9], ["0.37", 9, 5], ["1", 6, 6], ["123456.789", 6, 9], ["0.000000000123", 9, 6]]) {
    const s = sqrtFromPrice(p, a, b), { n, d } = parseDecimal(p);
    const num = (n * 10n ** BigInt(b)) << 128n, den = d * 10n ** BigInt(a); // s^2 <= raw*2^128 < (s+1)^2
    assert.ok(s * s * den <= num && (s + 1n) * (s + 1n) * den > num, `floor ${p}`);
    const sdk = big(SDK.getSqrtPriceFromPrice(p, a, b));
    const diff = s > sdk ? s - sdk : sdk - s;
    assert.ok(diff * 10n ** 15n <= s, `${p}: ours ${s} sdk ${sdk}`); // same to 15 significant digits
  }
  // A wallet multiplier on the quote scales the raw price down (wallet shows 2x, so raw is half).
  assert.equal(sqrtFromPrice("2", 6, 6, 1, 2), sqrtFromPrice("1", 6, 6));
  assert.equal(sqrtFromPrice("x", 6, 6), null);
});

test("priceFromSqrt reads back the typed price (rounded down, display only)", () => {
  assert.equal(priceFromSqrt(sqrtFromPrice("0.000001", 6, 9), 6, 9), "0.000000999999");
  assert.equal(priceFromSqrt(sqrtFromPrice("2.5", 6, 6), 6, 6, 1, 1, 3), "2.49");
  assert.equal(priceFromSqrt(sqrtFromPrice("1000", 9, 6), 9, 6, 1, 1, 4), "1000"); // raw price exactly 1: an exact square
});

test("liquidity and amount maths equal the SDK's (the program's) for random inputs", () => {
  const R = SDK.Rounding;
  for (let i = 0; i < 300; i++) {
    const sa = MIN_SQRT + rnd(1n << 70n), sp = sa + 1n + rnd(1n << 72n), sb = sp + 1n + rnd(1n << 80n);
    const A = 1n + rnd(1n << 60n), B = 1n + rnd(1n << 60n), L = 1n + rnd(1n << 110n);
    const b = (x) => new BN(x.toString());
    assert.equal(liqFromA(A, sp, sb), big(SDK.getLiquidityDeltaFromAmountAForConcentratedLiquidity(b(A), b(sp), b(sb))));
    assert.equal(liqFromB(B, sa, sp), big(SDK.getLiquidityDeltaFromAmountBForConcentratedLiquidity(b(B), b(sa), b(sp))));
    assert.equal(amountAFor(L, sp, sb), big(SDK.getAmountAFromLiquidityDeltaForConcentratedLiquidity(b(sp), b(sb), b(L), R.Up)));
    assert.equal(amountBFor(L, sa, sp), big(SDK.getAmountBFromLiquidityDeltaForConcentratedLiquidity(b(sa), b(sp), b(L), R.Up)));
    assert.equal(cAmountAFor(L, sp), big(SDK.getPoolCreationAmountAFromLiquidityDeltaForCompoundingLiquidity(b(sp), b(L))));
    assert.equal(cAmountBFor(L, sp), big(SDK.getPoolCreationAmountBFromLiquidityDeltaForCompoundingLiquidity(b(sp), b(L))));
  }
});

test("planPool fixtures: the amounts the program took in the spike (spikes/meteora/exact.mjs)", () => {
  const sp = sqrtFromPrice("0.37", 9, 5);
  const one = planPool({ mode: 1, pricing: "price", baseAmount: 1_000_000_000_000n, sqrtPrice: sp, sa: sp });
  assert.equal(one.tokenA, 1_000_000_000_000n);
  assert.equal(one.tokenB, 1n); // computed 0; the program takes 1 unit
  const range = planPool({ mode: 0, pricing: "price", baseAmount: 1_234_567_891_234n, sqrtPrice: sp, sa: sqrtFromPrice("0.1", 9, 5), sb: sqrtFromPrice("2", 9, 5) });
  assert.equal(range.tokenA, 1_234_567_891_234n);
  assert.equal(range.tokenB, 38_484_384n);
  for (const mode of [0, 2]) {
    const p = planPool({ mode, pricing: "amounts", baseAmount: 987_654_321_000n, quoteAmount: 56_479_938_330_547n });
    assert.equal(p.tokenA, 987_654_321_000n, `mode ${mode}`);
    assert.equal(p.tokenB, 56_479_938_330_547n, `mode ${mode}`);
  }
});

test("planPool never asks for more than the user gave (random, every mode)", () => {
  for (let i = 0; i < 400; i++) {
    const A = 1_000_000n + rnd(10n ** 18n), B = 1_000n + rnd(10n ** 15n), mode = Number(rnd(3n));
    const sa = MIN_SQRT + rnd(1n << 60n), sb = sa + (1n << 40n) + rnd(1n << 90n);
    const pricing = rnd(2n) ? "amounts" : "price", sp = sa + rnd(sb - sa);
    let p;
    try { p = planPool({ mode, pricing, baseAmount: A, quoteAmount: B, sqrtPrice: sp, sa: mode === 2 ? MIN_SQRT : sa, sb: mode === 2 ? MAX_SQRT : sb }); }
    catch (e) { assert.ok(e instanceof HttpError, e.message); continue; }
    assert.ok(p.tokenA <= A, "A over budget");
    if (pricing === "amounts") assert.ok(p.tokenB <= B, "B over budget");
    assert.ok(p.liquidity > 0n && p.liquidity < 1n << 128n);
  }
});

test("sqrtFromAmounts lands on the amounts' ratio, inside the range", () => {
  const sa = sqrtFromPrice("0.0001", 6, 9), sb = sqrtFromPrice("1", 6, 9);
  const sp = sqrtFromAmounts(800_000_000_000_000n, 5_000_000_000n, sa, sb);
  assert.ok(sp > sa && sp < sb);
  const l = liqFromA(800_000_000_000_000n, sp, sb), lb = liqFromB(5_000_000_000n, sa, sp);
  const r = Number(l > lb ? l - lb : lb - l) / Number(l); // both sides agree on L to within a hair
  assert.ok(r < 1e-6, `ratio ${r}`);
});

test("planPool refusals in plain words", () => {
  rejects(() => planPool({ mode: 0, pricing: "price", baseAmount: 0n, sqrtPrice: MIN_SQRT }), /token amount/);
  rejects(() => planPool({ mode: 0, pricing: "amounts", baseAmount: 10n ** 9n, quoteAmount: 0n }), /quote amount/);
  rejects(() => planPool({ mode: 2, pricing: "amounts", baseAmount: 10n, quoteAmount: 10n }), /too small/);
  rejects(() => planPool({ mode: 0, pricing: "price", baseAmount: 10n ** 9n, sqrtPrice: 10n ** 12n, sa: 10n ** 13n, sb: 10n ** 14n }), /inside the price range/);
  rejects(() => planPool({ mode: 0, pricing: "price", baseAmount: 10n ** 9n, sqrtPrice: 10n ** 14n, sa: 10n ** 13n, sb: 10n ** 14n }), /top of the range/);
  rejects(() => planPool({ mode: 0, pricing: "price", baseAmount: 10n ** 9n, sqrtPrice: 10n ** 13n, sa: 10n ** 14n, sb: 10n ** 13n }), /lower bottom/);
});

test("rawAmount: whole raw units within u64", () => {
  assert.equal(rawAmount("18446744073709551615", "x"), (1n << 64n) - 1n);
  rejects(() => rawAmount("18446744073709551616", "x"), /too large/);
  rejects(() => rawAmount("1.5", "x"), /whole number/);
  rejects(() => rawAmount(5, "x"), /whole number/);
});

test("feeParams: every scheduler builds and passes the SDK's program checks; bad ones refused", () => {
  assert.equal(feeParams({ startBps: 100 }, 0, 1).poolFees.dynamicFee, null);
  const t = feeParams({ startBps: 5000, endBps: 100, scheduler: "time", curve: "exponential", periods: 10, periodLength: 60, dynamic: true }, 1, 1);
  assert.ok(t.poolFees.dynamicFee && t.endBps === 100);
  feeParams({ startBps: 1000, endBps: 25, scheduler: "time", curve: "linear", periods: 100, periodLength: 6 }, 0, 0);
  feeParams({ startBps: 1000, endBps: 25, scheduler: "mcap", curve: "linear", periods: 10, priceMultiple: 4, expiration: 86400 }, 1, 1);
  feeParams({ startBps: 1000, endBps: 25, scheduler: "mcap", curve: "exponential", periods: 10, priceMultiple: 4, expiration: 86400 }, 1, 1);
  assert.equal(feeParams({ startBps: 100, compoundingBps: 5000 }, 2, 1).poolFees.compoundingFeeBps, 5000);
  assert.equal(feeParams({ startBps: 100, compoundingBps: 5000 }, 0, 1).poolFees.compoundingFeeBps, 0);
  rejects(() => feeParams({ startBps: 0 }, 0, 1), /fee must be/);
  rejects(() => feeParams({ startBps: 9901 }, 0, 1), /fee must be/);
  rejects(() => feeParams({ startBps: 100, endBps: 100, scheduler: "time", periods: 1, periodLength: 1 }, 0, 1), /ending fee/);
  rejects(() => feeParams({ startBps: 100, endBps: 50, scheduler: "time", periods: 0, periodLength: 1 }, 0, 1), /fee steps/);
  rejects(() => feeParams({ startBps: 100, endBps: 50, scheduler: "mcap", periods: 2, priceMultiple: 1, expiration: 1 }, 0, 1), /price multiple/);
  rejects(() => feeParams({ startBps: 100, endBps: 50, scheduler: "weird" }, 0, 1), /how the fee changes/);
  rejects(() => feeParams({ startBps: 100, dynamic: true, maxPriceChangeBps: 1501 }, 0, 1), /dynamic fee/);
  rejects(() => feeParams({ startBps: 100, compoundingBps: 10001 }, 2, 1), /compounding/);
});

test("activation: now, or a future time/slot within 31 days", () => {
  assert.deepEqual(activation(undefined, 1000, 50), { activationType: 1, activationPoint: null });
  assert.deepEqual(activation({ type: "slot", at: 60 }, 1000, 50), { activationType: 0, activationPoint: 60 });
  assert.deepEqual(activation({ type: "timestamp", at: 4600 }, 1000, 50), { activationType: 1, activationPoint: 4600 });
  rejects(() => activation({ type: "timestamp", at: 999 }, 1000, 50), /future/);
  rejects(() => activation({ type: "timestamp", at: 1000 + 31 * 86400 + 1 }, 1000, 50), /31 days/);
  rejects(() => activation({ type: "block" }, 1000, 50), /by time or by slot/);
});

test("Metaplex create: v3 layout, metadata PDA, wallet signs", () => {
  const w = new PublicKey(pk()), m = new PublicKey(pk());
  const ix = mplCreateIx({ mint: m, wallet: w, name: "Dog", symbol: "DOG", uri: "https://x/m/a", mutable: false });
  assert.equal(ix.data[0], 33);
  assert.equal(ix.data.length, 1 + (4 + 3) + (4 + 3) + (4 + 13) + 7);
  assert.equal(ix.data[ix.data.length - 2], 0); // immutable
  assert.ok(ix.keys[0].pubkey.equals(metadataPda(m)));
});

// ---- the allowlist on real built txs (no network: createCustomPool makes no RPC calls) ----
const cp = new SDK.CpAmm(new Connection("http://127.0.0.1:1"));
const tokenArgs = (wallet, mint, t22) => ({ wallet, mint, t22, decimals: 6, supply: 10n ** 15n, name: "Dog Coin", symbol: "DOG", uri: "https://basket.example/m/abcdefghijklmnop", revokeMint: true, mutable: false });
async function poolB64(wallet, nft, quote = SOL, lock = true) {
  const sp = sqrtFromPrice("0.000001", 6, quote === SOL ? 9 : 6);
  const plan = planPool({ mode: 0, pricing: "price", baseAmount: 10n ** 14n, sqrtPrice: sp, sa: sp });
  const { ixs } = await poolIxs(cp, { wallet, positionNft: nft, baseMint: pk(), baseProgram: TK, quoteMint: quote, quoteProgram: TK, plan, poolFees: feeParams({ startBps: 100 }, 0, 1).poolFees, collectFeeMode: 0, activationType: 1, activationPoint: null, lock });
  return ixs;
}
const fails = (fn) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 500);

test("checkTx: token txs (SPL and Token-2022) pass with exactly wallet + mint", () => {
  for (const t22 of [false, true]) {
    const w = pk(), m = pk(), b64 = trySerialize(tokenIxs(tokenArgs(w, m, t22)), w, HASH);
    assert.ok(b64 && Buffer.from(b64, "base64").length <= 1232);
    checkTx(b64, w, "token", [m]);
    fails(() => checkTx(b64, w, "token", [])); // signer set must be exact
    fails(() => checkTx(b64, w, "token", [pk()]));
    fails(() => checkTx(b64, w, "pool", [m])); // a token tx isn't a pool tx
    // A sneaked-in SOL transfer to someone else is refused.
    const bad = trySerialize([...tokenIxs(tokenArgs(w, m, t22)), SystemProgram.transfer({ fromPubkey: new PublicKey(w), toPubkey: new PublicKey(pk()), lamports: 1 })], w, HASH);
    fails(() => checkTx(bad, w, "token", [m]));
  }
});

test("checkTx: pool txs pass with wallet + position NFT; extra transfers or programs refused", async () => {
  for (const quote of [SOL, USDC]) {
    const w = pk(), nft = pk(), ixs = await poolB64(w, nft, quote);
    const b64 = trySerialize(ixs, w, HASH);
    assert.ok(b64 && Buffer.from(b64, "base64").length <= 1232);
    checkTx(b64, w, "pool", [nft]);
    fails(() => checkTx(b64, w, "pool", []));
    fails(() => checkTx(b64, w, "claim", [nft]));
    const W = new PublicKey(w), mint = new PublicKey(USDC);
    const steal = createTransferInstruction(getAssociatedTokenAddressSync(mint, W), getAssociatedTokenAddressSync(mint, new PublicKey(pk())), W, 5);
    fails(() => checkTx(trySerialize([...ixs, steal], w, HASH), w, "pool", [nft]));
    const foreign = new TransactionInstruction({ programId: new PublicKey(pk()), keys: [], data: Buffer.from([1]) });
    fails(() => checkTx(trySerialize([...ixs, foreign], w, HASH), w, "pool", [nft]));
    fails(() => checkTx(trySerialize(ixs.slice(0, 2), w, HASH), w, "pool", [nft])); // no pool instruction
  }
});

test("checkTx: a claim tx passes as a claim, not as a pool tx", async () => {
  const w = new PublicKey(pk()), pool = new PublicKey(pk()), nft = new PublicKey(pk()), A = new PublicKey(pk());
  const tx = await cp.claimPositionFee({ owner: w, position: SDK.derivePositionAddress(nft), pool, positionNftAccount: SDK.derivePositionNftAccount(nft), tokenAMint: A, tokenBMint: new PublicKey(SOL), tokenAVault: SDK.deriveTokenVaultAddress(A, pool), tokenBVault: SDK.deriveTokenVaultAddress(new PublicKey(SOL), pool), tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID });
  const b64 = trySerialize(tx.instructions, w.toBase58(), HASH);
  checkTx(b64, w.toBase58(), "claim");
  fails(() => checkTx(b64, w.toBase58(), "pool", []));
});

test("simProblem: Meteora errors by name in plain words", () => {
  const code = SDK.CpAmmIdl.errors.find((e) => e.name === "InvalidActivationPoint").code;
  assert.match(simProblem({ InstructionError: [3, { Custom: code }] }, ["Program cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG failed: custom"]), /opening time/);
  assert.match(simProblem({ InstructionError: [3, { Custom: 1 }] }, ["Program log: Error: insufficient funds"]), /doesn't hold enough/);
  assert.match(simProblem("AccountNotFound", []), /no SOL/);
  assert.equal(simProblem(null), null);
});

test("routes: options lists our limits; unknown paths 404", async () => {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  const ctx = { body: async () => ({}), limited: async () => {}, refuseBlocked: () => {}, json };
  const r = await meteora(new Request("https://x/api/meteora/options"), {}, new URL("https://x/api/meteora/options"), ctx);
  const o = await r.json();
  assert.equal(o.limits.maxFeeBps, 9900);
  assert.equal(o.quotes[0].symbol, "SOL");
  await assert.rejects(meteora(new Request("https://x/api/meteora/nope"), {}, new URL("https://x/api/meteora/nope"), ctx), (e) => e.status === 404);
});
