// Raydium LaunchLab: our hand-built instructions, PDAs, decoders and curve maths checked against the SDK
// (@raydium-io/raydium-sdk-v2, used here only, never in the Worker), plus validation and the tx allowlist. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import BN from "bn.js";
import { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction, AddressLookupTableAccount } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } from "@solana/spl-token";
import * as SDK from "@raydium-io/raydium-sdk-v2";
import * as L from "../src/launchlab.js";
import { HttpError } from "../src/http.js";

const SOL = "So11111111111111111111111111111111111111112";
const HASH = "11111111111111111111111111111111";
const kp = () => Keypair.generate().publicKey;
const rejects = (fn, re) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 400 && re.test(e.message));
const bn = (x) => new BN(x.toString());
const big = (x) => BigInt(x.toString());
// The SOL config as read from mainnet on 2026-12-04 (spikes/launchlab/read.out).
const SOL_CFG = { curveType: 0, index: 0, migrateFee: 0n, tradeFeeRate: 2500n, maxShareFeeRate: 10000n, minSupplyA: 10_000_000n, maxLockRate: 800_000n, minSellRateA: 200_000n, minMigrateRateA: 150_000n, minFundRaisingB: 24_000_000_000n, mintB: SOL };
const RAYDIUM_RATES = { protocol: 2500n, platform: 7500n, creator: 500n }; // Raydium platform on mainnet, 2026-12-04
const RAY = L.PLATFORMS[0].id;

test("PDAs match the SDK", () => {
  const P = SDK.LAUNCHPAD_PROGRAM, a = kp(), b = NATIVE_MINT, w = kp(), plat = new PublicKey(RAY);
  assert.ok(L.PROGRAM.equals(P));
  const pool = SDK.getPdaLaunchpadPoolId(P, a, b).publicKey;
  assert.ok(L.ids.pool(a, b).equals(pool));
  assert.ok(L.ids.config(b, 0, 0).equals(SDK.getPdaLaunchpadConfigId(P, b, 0, 0).publicKey));
  assert.equal(L.ids.config(b).toBase58(), "6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX"); // the SOL config read on chain
  assert.equal(L.ids.config(new PublicKey(L.USD1)).toBase58(), "EPiZbnrThjyLnoQ6QQzkxeFqyL5uyg9RzNHHAudUPxBz");
  assert.ok(L.ids.vault(pool, a).equals(SDK.getPdaLaunchpadVaultId(P, pool, a).publicKey));
  assert.ok(L.ids.auth().equals(SDK.getPdaLaunchpadAuth(P).publicKey));
  assert.ok(L.ids.creatorVault(w, b).equals(SDK.getPdaCreatorVault(P, w, b).publicKey));
  assert.ok(L.ids.platformVault(plat, b).equals(SDK.getPdaPlatformVault(P, plat, b).publicKey));
  assert.ok(L.ids.creatorFeeAuth().equals(SDK.getPdaCreatorFeeVaultAuth(P).publicKey));
  assert.ok(L.ids.vesting(pool, w).equals(SDK.getPdaVestId(P, pool, w).publicKey));
  assert.ok(L.ids.metadata(a).equals(SDK.getPdaMetadataKey(a).publicKey));
});

test("decoders read the SDK's layouts", () => {
  const cfg = { epoch: new BN(9), curveType: 0, index: 3, migrateFee: new BN(7), tradeFeeRate: new BN(2500), maxShareFeeRate: new BN(10000), minSupplyA: new BN(10_000_000), maxLockRate: new BN(800000), minSellRateA: new BN(200000), minMigrateRateA: new BN(150000), minFundRaisingB: new BN("24000000000"), mintB: NATIVE_MINT, protocolFeeOwner: kp(), migrateFeeOwner: kp(), migrateToAmmWallet: kp(), migrateToCpmmWallet: kp() };
  const cb = Buffer.alloc(SDK.LaunchpadConfig.span); SDK.LaunchpadConfig.encode({ ...cfg, "": new BN(0) }, cb);
  assert.equal(cb.length, L.CONFIG_SIZE);
  const c = L.decodeConfig(cb);
  assert.deepEqual([c.curveType, c.index, c.migrateFee, c.tradeFeeRate, c.maxLockRate, c.minSellRateA, c.minMigrateRateA, c.minFundRaisingB, c.minSupplyA, c.mintB], [0, 3, 7n, 2500n, 800000n, 200000n, 150000n, 24000000000n, 10000000n, SOL]);
  const name = Buffer.alloc(64); name.write("Raydium");
  const pc = { epoch: new BN(1), platformClaimFeeWallet: kp(), platformLockNftWallet: kp(), platformScale: new BN(11), creatorScale: new BN(12), burnScale: new BN(13), feeRate: new BN(7500), name: [...name], web: Array(256).fill(0), img: Array(256).fill(0), cpConfigId: NATIVE_MINT, creatorFeeRate: new BN(500), transferFeeExtensionAuth: kp(), platformVestingWallet: kp(), platformVestingScale: new BN(14), platformCpCreator: kp(), restrictGlobalConfig: 1, restrictCurveParam: 1, curveRuleManager: kp() };
  const pb = Buffer.alloc(SDK.PlatformConfig.span); SDK.PlatformConfig.encode({ ...pc, "": new BN(0) }, pb);
  assert.equal(pb.length, L.PLATFORM_SIZE);
  const p = L.decodePlatform(pb);
  assert.deepEqual([p.platformScale, p.creatorScale, p.burnScale, p.feeRate, p.name, p.cpConfigId, p.creatorFeeRate, p.platformVestingScale, p.restrictGlobalConfig, p.restrictCurveParam], [11n, 12n, 13n, 7500n, "Raydium", SOL, 500n, 14n, 1, 1]);
  const ab = Buffer.alloc(SDK.CpmmConfigInfoLayout.span);
  SDK.CpmmConfigInfoLayout.encode({ bump: 1, disableCreatePool: false, index: 0, tradeFeeRate: new BN(2500), protocolFeeRate: new BN(1), fundFeeRate: new BN(2), createPoolFee: new BN(3), protocolOwner: kp(), fundOwner: kp(), creatorFeeRate: new BN(1000), creatorFeeShareRate: new BN(4) }, ab);
  assert.deepEqual(L.decodeCpmmConfig(ab), { tradeFeeRate: 2500n, creatorFeeRate: 1000n });
  assert.throws(() => L.decodeConfig(Buffer.alloc(10)));
  assert.throws(() => L.decodePlatform(Buffer.alloc(10)));
});

test("isqrt is the integer square root", () => {
  for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 30n, 10n ** 30n - 1n, 2n ** 127n + 12345n]) {
    const r = L.isqrt(n);
    assert.ok(r * r <= n && (r + 1n) * (r + 1n) > n, String(n));
  }
});

test("initCurve matches the SDK's constant-product init", () => {
  const cases = [
    { supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise: 85_000_000_000n, migrateFee: 0n },
    { supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise: 12_500_000_000n, migrateFee: 0n },
    { supply: 2_000_000_000_000_000n, totalSellA: 1_000_000_000_000_000n, totalLocked: 400_000_000_000_000n, raise: 100_000_000_000n, migrateFee: 0n },
    { supply: 10_000_000_000_000n, totalSellA: 7_000_000_000_000n, totalLocked: 123_456_789n, raise: 30_000_000_000n, migrateFee: 1_000_000n },
  ];
  for (const c of cases) {
    const s = SDK.LaunchConstantProductCurve.getInitParam({ supply: bn(c.supply), totalSell: bn(c.totalSellA), totalLockedAmount: bn(c.totalLocked), totalFundRaising: bn(c.raise), migrateFee: bn(c.migrateFee) });
    assert.deepEqual(L.initCurve(c), { a: big(s.a), b: big(s.b) });
  }
  rejects(() => L.initCurve({ supply: 10n, totalSellA: 10n, totalLocked: 0n, raise: 5n, migrateFee: 0n }), /leave some supply/);
  rejects(() => L.initCurve({ supply: 100n, totalSellA: 10n, totalLocked: 0n, raise: 5n, migrateFee: 5n }), /raise target is too small/);
  // Selling too little for the raise makes the denominator non-positive: refused, not divided by zero.
  rejects(() => L.initCurve({ supply: 1_000_000n, totalSellA: 1n, totalLocked: 0n, raise: 1_000_000n, migrateFee: 0n }), /can't make a curve/);
});

test("dev-buy quote equals the SDK's buyExactIn and the program (mainnet simulation)", () => {
  const curve = L.initCurve({ supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise: 85_000_000_000n, migrateFee: 0n });
  const pool = { virtualA: bn(curve.a), virtualB: bn(curve.b), realA: new BN(0), realB: new BN(0), totalSellA: bn(L.DEFAULTS.totalSellA), totalFundRaisingB: new BN("85000000000") };
  for (const amount of [1n, 999n, 1_000_000n, 1_000_000_000n, 1_234_567_891n, 33_333_333_333n]) {
    const s = SDK.Curve.buyExactIn({ poolInfo: pool, amountB: bn(amount), protocolFeeRate: bn(RAYDIUM_RATES.protocol), platformFeeRate: bn(RAYDIUM_RATES.platform), creatorFeeRate: bn(RAYDIUM_RATES.creator), shareFeeRate: new BN(0), curveType: 0, transferFeeConfigA: undefined, transferFeeConfigB: undefined, slot: 0 });
    const ours = (() => { try { return L.devBuyQuote(curve, amount, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 0); } catch (e) { return e; } })();
    if (big(s.amountA.amount) === 0n) { assert.ok(ours instanceof HttpError, "zero-token buys are refused"); continue; }
    assert.equal(ours.tokens, big(s.amountA.amount), `tokens for ${amount}`);
    const sf = s.splitFee;
    assert.equal(ours.fee, big(sf.protocolFee) + big(sf.platformFee) + big(sf.creatorFee) + big(sf.shareFee));
  }
  // Simulated on mainnet 2026-12-04: minAmountA = this passes, this + 1 fails ExceededSlippage (Left 41983029418973).
  assert.equal(L.devBuyQuote(curve, 1_234_567_891n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 0).tokens, 41_983_029_418_973n);
});

test("dev-buy slippage floor, transfer fee and curve cap round against the buyer", () => {
  const curve = L.initCurve({ supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise: 85_000_000_000n, migrateFee: 0n });
  const q = L.devBuyQuote(curve, 1_000_000_000n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 100);
  assert.equal(q.minTokens, (q.tokens * 9900n) / 10000n);
  assert.ok(q.minTokens <= q.tokens);
  assert.deepEqual(L.devBuyQuote(curve, 0n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 100), { tokens: 0n, minTokens: 0n, fee: 0n });
  // fee = ceil(1e9 * 10500 / 1e6) = 10,500,000
  assert.equal(q.fee, 10_500_000n);
  rejects(() => L.devBuyQuote(curve, 1n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 0), /too small/);
  rejects(() => L.devBuyQuote(curve, 10_000_000_000_000n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 0), /whole curve/);
  // Token-2022 transfer fee: ceil(amount * bps / 10000), capped at maxFee, taken off what the buyer gets.
  assert.equal(L.transferFee(10_001n, { bps: 100, maxFee: 1_000n }), 101n);
  assert.equal(L.transferFee(10_000_000n, { bps: 100, maxFee: 1_000n }), 1_000n);
  assert.equal(L.transferFee(10_000n, null), 0n);
  const t = L.devBuyQuote(curve, 1_000_000_000n, RAYDIUM_RATES, L.DEFAULTS.totalSellA, 0, { bps: 100, maxFee: 10n ** 15n });
  assert.equal(t.tokens, q.tokens - L.transferFee(q.tokens, { bps: 100, maxFee: 10n ** 15n }));
  assert.throws(() => L.totalFeeRate({ protocol: 500_000n, platform: 500_000n, creator: 0n }), HttpError);
});

test("checkCurve enforces the config's limits like the SDK", () => {
  const ok = { supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise: 85_000_000_000n };
  L.checkCurve(ok, SOL_CFG, "cpmm");
  rejects(() => L.checkCurve({ ...ok, supply: 9_999_999_999_999n, totalSellA: 7_000_000_000_000n }, SOL_CFG, "cpmm"), /at least 10000000 tokens/);
  rejects(() => L.checkCurve({ ...ok, totalLocked: 800_000_000_000_001n, totalSellA: 199_999_999_999_999n }, SOL_CFG, "cpmm"), /lock at most 80%/);
  rejects(() => L.checkCurve({ ...ok, totalSellA: 199_999_999_999_999n }, SOL_CFG, "cpmm"), /20% of the supply must be sold/);
  rejects(() => L.checkCurve({ ...ok, raise: 23_999_999_999n }, SOL_CFG, "cpmm"), /below this pair's minimum/);
  rejects(() => L.checkCurve({ ...ok, totalSellA: 860_000_000_000_000n }, SOL_CFG, "cpmm"), /15% of the supply must go to the pool/);
  // Exactly at the limits passes.
  L.checkCurve({ ...ok, totalSellA: 200_000_000_000_000n, totalLocked: 650_000_000_000_000n, raise: 24_000_000_000n }, SOL_CFG, "cpmm");
  // The SDK agrees on a valid and an invalid case.
  const sdkCfg = { ...SOL_CFG, maxLockRate: bn(SOL_CFG.maxLockRate), minSupplyA: bn(SOL_CFG.minSupplyA), minSellRateA: bn(SOL_CFG.minSellRateA), minFundRaisingB: bn(SOL_CFG.minFundRaisingB), minMigrateRateA: bn(SOL_CFG.minMigrateRateA) };
  SDK.Curve.checkParam({ supply: bn(ok.supply), totalSell: bn(ok.totalSellA), totalLockedAmount: new BN(0), totalFundRaising: bn(ok.raise), decimals: 6, config: sdkCfg, migrateType: "cpmm" });
  assert.throws(() => SDK.Curve.checkParam({ supply: bn(ok.supply), totalSell: new BN("199999999999999"), totalLockedAmount: new BN(0), totalFundRaising: bn(ok.raise), decimals: 6, config: sdkCfg, migrateType: "cpmm" }));
  // A tiny pool fails the LP check (liquidity sqrt must exceed 100 for CPMM).
  const loose = { ...SOL_CFG, minSupplyA: 0n, minSellRateA: 1n, minMigrateRateA: 0n, minFundRaisingB: 1n };
  rejects(() => L.checkCurve({ supply: 100n, totalSellA: 90n, totalLocked: 0n, raise: 100n }, loose, "cpmm"), /too small/);
});

test("validateLaunch: defaults, every option, plain-word refusals", () => {
  const v = L.validateLaunch({ platform: RAY }, SOL_CFG, SOL);
  assert.equal(v.migrateType, "cpmm");
  assert.deepEqual([v.supply, v.totalSellA, v.raise, v.totalLocked, v.cliff, v.unlock, v.creatorFeeOn, v.token2022, v.tf, v.slippageBps], [L.DEFAULTS.supply, L.DEFAULTS.totalSellA, 85_000_000_000n, 0n, 0n, 0n, 0, false, null, 100]);
  const full = L.validateLaunch({ platform: L.PLATFORMS[1].id, supply: "2000000000000000", totalSellA: "1000000000000000", raise: "100000000000", totalLocked: "400000000000000", cliff: "86400", unlock: "2592000", creatorFeeOn: 1, token2022: true, transferFeeBps: 500, transferFeeMax: "1000000", slippageBps: 250 }, SOL_CFG, SOL);
  assert.deepEqual([full.platform.label, full.totalLocked, full.cliff, full.unlock, full.creatorFeeOn, full.token2022, full.tf.bps, full.tf.maxFee, full.slippageBps], ["LetsBonk", 400_000_000_000_000n, 86400n, 2592000n, 1, true, 500, 1_000_000n, 250]);
  rejects(() => L.validateLaunch({ platform: kp().toBase58() }, SOL_CFG, SOL), /Raydium or LetsBonk/);
  rejects(() => L.validateLaunch({ platform: RAY, migrateType: "amm" }, SOL_CFG, SOL), /only moves new coins to a CPMM/);
  rejects(() => L.validateLaunch({ platform: RAY, supply: "1e18" }, SOL_CFG, SOL), /whole number/);
  rejects(() => L.validateLaunch({ platform: RAY, supply: "99999999999999999999" }, SOL_CFG, SOL), /too large/);
  rejects(() => L.validateLaunch({ platform: RAY }, { ...SOL_CFG, mintB: L.USD1 }, kp().toBase58()), /raise target must be a whole number/); // no default raise for other quotes
  rejects(() => L.validateLaunch({ platform: RAY, unlock: "10" }, SOL_CFG, SOL), /Lock some supply/);
  rejects(() => L.validateLaunch({ platform: RAY, totalLocked: "1000" }, SOL_CFG, SOL), /unlock period/);
  rejects(() => L.validateLaunch({ platform: RAY, totalLocked: "1000", unlock: String(11n * 365n * 86400n) }, SOL_CFG, SOL), /10 years/);
  rejects(() => L.validateLaunch({ platform: RAY, token2022: true, transferFeeBps: 501, transferFeeMax: "1" }, SOL_CFG, SOL), /between 1 and 500/);
  rejects(() => L.validateLaunch({ platform: RAY, token2022: true, transferFeeBps: 100, transferFeeMax: "0" }, SOL_CFG, SOL), /maximum transfer fee above 0/);
  rejects(() => L.validateLaunch({ platform: RAY, slippageBps: 5001 }, SOL_CFG, SOL), /slippage/);
  rejects(() => L.validateLaunch({ platform: RAY, creatorFeeOn: 2 }, SOL_CFG, SOL), /creator fee option/);
  // Token-2022 without a fee: no transfer-fee extension.
  assert.equal(L.validateLaunch({ platform: RAY, token2022: true }, SOL_CFG, SOL).tf, null);
});

// Instruction bytes and keys equal the SDK's builders.
const sameIx = (a, b) => { assert.ok(a.programId.equals(b.programId)); assert.deepEqual(a.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), b.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])); assert.equal(Buffer.from(a.data).toString("hex"), Buffer.from(b.data).toString("hex")); };
test("instructions equal the SDK's: initialize_v2, initialize_with_token_2022, buy_exact_in, vesting, claim", () => {
  const P = SDK.LAUNCHPAD_PROGRAM, w = kp(), a = kp(), b = NATIVE_MINT, cfg = L.ids.config(b), plat = new PublicKey(RAY), pool = L.ids.pool(a, b);
  const v = L.validateLaunch({ platform: RAY, totalLocked: "1000000", cliff: "5", unlock: "60", creatorFeeOn: 1 }, SOL_CFG, SOL);
  const curveParam = { type: "ConstantCurve", totalSellA: bn(v.totalSellA), migrateType: "cpmm", supply: bn(v.supply), totalFundRaisingB: bn(v.raise) };
  sameIx(L.createIx({ wallet: w, mintA: a, mintB: b, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, name: "Coin ü", symbol: "CN", uri: "https://x.example/m/AAAAAAAAAAAAAAAA", v }),
    SDK.initializeV2(P, w, w, cfg, plat, L.ids.auth(), pool, a, b, L.ids.vault(pool, a), L.ids.vault(pool, b), L.ids.metadata(a), TOKEN_PROGRAM_ID, 6, "Coin ü", "CN", "https://x.example/m/AAAAAAAAAAAAAAAA", curveParam, bn(v.totalLocked), bn(v.cliff), bn(v.unlock), 1));
  const t = L.validateLaunch({ platform: RAY, token2022: true, transferFeeBps: 250, transferFeeMax: "777" }, SOL_CFG, SOL);
  sameIx(L.createIx({ wallet: w, mintA: a, mintB: b, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, name: "N", symbol: "S", uri: "u", v: t }),
    SDK.initializeWithToken2022(P, w, w, cfg, plat, L.ids.auth(), pool, a, b, L.ids.vault(pool, a), L.ids.vault(pool, b), TOKEN_PROGRAM_ID, 6, "N", "S", "u", { ...curveParam, totalSellA: bn(t.totalSellA), supply: bn(t.supply), totalFundRaisingB: bn(t.raise) }, new BN(0), new BN(0), new BN(0), 0, { transferFeeBasePoints: 250, maxinumFee: new BN(777) }));
  const t0 = L.validateLaunch({ platform: RAY, token2022: true }, SOL_CFG, SOL);
  sameIx(L.createIx({ wallet: w, mintA: a, mintB: b, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, name: "N", symbol: "S", uri: "u", v: t0 }),
    SDK.initializeWithToken2022(P, w, w, cfg, plat, L.ids.auth(), pool, a, b, L.ids.vault(pool, a), L.ids.vault(pool, b), TOKEN_PROGRAM_ID, 6, "N", "S", "u", { ...curveParam, totalSellA: bn(t0.totalSellA), supply: bn(t0.supply), totalFundRaisingB: bn(t0.raise) }, new BN(0), new BN(0), new BN(0), 0, undefined));
  sameIx(L.buyIx({ wallet: w, mintA: a, mintB: b, mintProgramA: TOKEN_2022_PROGRAM_ID, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, creator: w, amountB: 123n, minAmountA: 45n }),
    SDK.buyExactInInstruction(P, w, L.ids.auth(), cfg, plat, pool, getAssociatedTokenAddressSync(a, w, true, TOKEN_2022_PROGRAM_ID), getAssociatedTokenAddressSync(b, w, true), L.ids.vault(pool, a), L.ids.vault(pool, b), a, b, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, L.ids.platformVault(plat, b), L.ids.creatorVault(w, b), new BN(123), new BN(45), new BN(0)));
  sameIx(L.vestingIx({ wallet: w, mintA: a, mintB: b, share: 99n }), SDK.createVestingAccount(P, w, w, pool, L.ids.vesting(pool, w), new BN(99)));
  sameIx(L.claimIx({ wallet: w, mintB: b, mintProgramB: TOKEN_PROGRAM_ID }), SDK.claimCreatorFee(P, w, L.ids.creatorFeeAuth(), L.ids.creatorVault(w, b), getAssociatedTokenAddressSync(b, w, true), b, TOKEN_PROGRAM_ID));
});

// ---------- the tx allowlist ----------
const legacy = (ixs, payer) => { const tx = new Transaction().add(...ixs); tx.feePayer = payer; tx.recentBlockhash = HASH; return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"); };
function launchTx(w, a, { devBuy = 1_000_000n, wsolExists = false } = {}) {
  const v = L.validateLaunch({ platform: RAY, totalLocked: "1000000", unlock: "60" }, SOL_CFG, SOL), b = NATIVE_MINT, cfg = L.ids.config(b), plat = new PublicKey(RAY);
  const wrap = L.wrapIxs(w, devBuy, wsolExists);
  return [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), L.createIx({ wallet: w, mintA: a, mintB: b, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, name: "Coin", symbol: "C", uri: "https://x.example/m/AAAAAAAAAAAAAAAA", v }),
    L.vestingIx({ wallet: w, mintA: a, mintB: b, share: v.totalLocked }), ...wrap.pre, createAssociatedTokenAccountIdempotentInstruction(w, getAssociatedTokenAddressSync(a, w, true), w, a),
    L.buyIx({ wallet: w, mintA: a, mintB: b, mintProgramA: TOKEN_PROGRAM_ID, mintProgramB: TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, creator: w, amountB: devBuy, minAmountA: 1n }), ...wrap.post];
}
const bad = (fn) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 500);

test("checkTx passes the launch we build: signers wallet + mint, fits 1232 bytes", () => {
  const w = kp(), a = kp(), tx = legacy(launchTx(w, a), w);
  L.checkTx(tx, w.toBase58(), [a.toBase58()]);
  assert.ok(Buffer.from(tx, "base64").length <= 1232);
  L.checkTx(legacy(launchTx(w, a, { wsolExists: true }), w), w.toBase58(), [a.toBase58()]);
  bad(() => L.checkTx(tx, w.toBase58(), [])); // the mint must be expected
  bad(() => L.checkTx(tx, kp().toBase58(), [a.toBase58()])); // another wallet
});

test("checkTx refuses anything we don't build", () => {
  const w = kp(), a = kp(), base = launchTx(w, a);
  bad(() => L.checkTx(legacy([...base, SystemProgram.transfer({ fromPubkey: w, toPubkey: kp(), lamports: 1 })], w), w.toBase58(), [a.toBase58()])); // SOL out to someone else
  bad(() => L.checkTx(legacy([...base, createTransferInstruction(getAssociatedTokenAddressSync(a, w), kp(), w, 1n)], w), w.toBase58(), [a.toBase58()])); // token transfer out
  bad(() => L.checkTx(legacy([...base, new TransactionInstruction({ programId: kp(), keys: [], data: Buffer.alloc(0) })], w), w.toBase58(), [a.toBase58()])); // unknown program
  bad(() => L.checkTx(legacy([...base, ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 })], w), w.toBase58(), [a.toBase58()])); // only the CU limit
  const claimOnly = new TransactionInstruction({ programId: L.PROGRAM, keys: [{ pubkey: w, isSigner: true, isWritable: true }], data: L.IX.claimCreatorFee });
  bad(() => L.checkTx(legacy([...base, claimOnly], w), w.toBase58(), [a.toBase58()])); // claim isn't part of a launch
  const otherPayer = kp(), foreignBuy = L.buyIx({ wallet: otherPayer, mintA: a, mintB: NATIVE_MINT, mintProgramA: TOKEN_PROGRAM_ID, mintProgramB: TOKEN_PROGRAM_ID, configId: L.ids.config(NATIVE_MINT), platformId: new PublicKey(RAY), creator: w, amountB: 1n, minAmountA: 1n });
  bad(() => L.checkTx(legacy([foreignBuy], w), w.toBase58(), [otherPayer.toBase58()])); // LaunchLab ix whose first key isn't the wallet
  const sellDisc = new TransactionInstruction({ programId: L.PROGRAM, keys: [{ pubkey: w, isSigner: true, isWritable: true }], data: Buffer.from([149, 39, 222, 155, 211, 124, 152, 26, 0, 0, 0, 0, 0, 0, 0, 0]) });
  bad(() => L.checkTx(legacy([sellDisc], w), w.toBase58(), [])); // sell_exact_in: not ours
  const vestOther = L.vestingIx({ wallet: w, mintA: a, mintB: NATIVE_MINT, share: 1n }); vestOther.keys[1] = { pubkey: kp(), isSigner: false, isWritable: true };
  bad(() => L.checkTx(legacy([vestOther], w), w.toBase58(), [])); // vesting to another beneficiary
  // Address lookup tables are refused.
  const lut = new AddressLookupTableAccount({ key: kp(), state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [kp()] } });
  const ixWithLut = new TransactionInstruction({ programId: L.PROGRAM, keys: [{ pubkey: w, isSigner: true, isWritable: true }, { pubkey: lut.state.addresses[0], isSigner: false, isWritable: false }], data: L.IX.buyExactIn });
  const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: w, recentBlockhash: HASH, instructions: [ixWithLut] }).compileToV0Message([lut]));
  bad(() => L.checkTx(Buffer.from(v0.serialize()).toString("base64"), w.toBase58(), []));
});

test("claim txs: create WSOL account, claim, close back to the wallet; nothing else", () => {
  const w = kp(), wrap = L.wrapIxs(w, 0n, false);
  const tx = legacy([...wrap.pre, L.claimIx({ wallet: w, mintB: NATIVE_MINT, mintProgramB: TOKEN_PROGRAM_ID }), ...wrap.post], w);
  L.checkTx(tx, w.toBase58(), [], "claim");
  assert.equal(wrap.pre.length, 1, "no transfer when claiming");
  bad(() => L.checkTx(tx, w.toBase58(), [], "create")); // a claim isn't a launch
  const v = L.validateLaunch({ platform: RAY }, SOL_CFG, SOL), a = kp();
  bad(() => L.checkTx(legacy([L.createIx({ wallet: w, mintA: a, mintB: NATIVE_MINT, mintProgramB: TOKEN_PROGRAM_ID, configId: L.ids.config(NATIVE_MINT), platformId: new PublicKey(RAY), name: "N", symbol: "S", uri: "u", v })], w), w.toBase58(), [a.toBase58()], "claim"));
  const usd1 = new PublicKey(L.USD1);
  L.checkTx(legacy([createAssociatedTokenAccountIdempotentInstruction(w, getAssociatedTokenAddressSync(usd1, w, true), w, usd1), L.claimIx({ wallet: w, mintB: usd1, mintProgramB: TOKEN_PROGRAM_ID })], w), w.toBase58(), [], "claim");
  bad(() => L.checkTx(legacy([createAssociatedTokenAccountIdempotentInstruction(w, getAssociatedTokenAddressSync(usd1, kp(), true), kp(), usd1)], w), w.toBase58(), [], "claim")); // ATA for someone else
});

test("plain words for failed simulations", () => {
  assert.equal(L.llProblem(null), null);
  assert.match(L.llProblem({ InstructionError: [6, { Custom: 6004 }] }, ["Program log: Error Code: ExceededSlippage."]), /slippage/);
  assert.match(L.llProblem({ InstructionError: [3, { Custom: 1 }] }, ["Program log: Error: insufficient funds"]), /pair token/);
  assert.match(L.llProblem("AccountNotFound"), /no SOL/);
});

test("routes: unknown path 404s", async () => {
  await assert.rejects(L.launchlab(new Request("https://x.example/api/launchlab/nope"), {}, new URL("https://x.example/api/launchlab/nope"), { body: async () => ({}), limited: async () => {}, refuseBlocked: () => {}, json: (d) => d }), (e) => e instanceof HttpError && e.status === 404);
});
