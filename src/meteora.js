// Meteora DAMM v2 (cp-amm) launches: a new token (SPL Token or Token-2022, metadata at our /m/ uri, supply minted to
// the wallet) and its customizable pool, or a pool for a token the wallet already holds; plus fee claims on the
// wallet's positions. Non-custodial: the wallet pays and signs; the coin mint and the position NFT mint keypairs are
// made in the browser and only their public keys reach us. Pool instructions come from @meteora-ag/cp-amm-sdk 1.5.1;
// the money maths (price -> sqrt price, liquidity, amounts) is ours, in BigInt, mirroring the program's rounding.
import { Connection, PublicKey, VersionedTransaction, ComputeBudgetProgram, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, ExtensionType, getMintLen, unpackMint, getExtensionTypes, getExtensionData, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createInitializeMint2Instruction, createMintToInstruction, createSetAuthorityInstruction, AuthorityType, createInitializeMetadataPointerInstruction, createCloseAccountInstruction } from "@solana/spl-token";
import { createInitializeInstruction as tmInit, createUpdateAuthorityInstruction as tmUpdateAuth, pack as tmPack } from "@solana/spl-token-metadata"; // spl-token's own dependency
import BN from "bn.js";
import { CpAmm, CpAmmIdl, CP_AMM_PROGRAM_ID, BaseFeeMode, getBaseFeeParams, getDynamicFeeParams, validatePoolFees, deriveCustomizablePoolAddress, getUnClaimLpFee, MAX_FEE_BPS_V1, MAX_PRICE_CHANGE_BPS_DEFAULT } from "@meteora-ag/cp-amm-sdk";
import { HttpError, addr } from "./http.js";
import { rpcCall, rpcUrl, SOL_MINT } from "./rpc.js";
import { assertSigners, programsOf, trySerialize, scaleOf, unitsText, mediaId, nameSymbol } from "./launch.js";

const enc = new TextEncoder();
const U64_MAX = (1n << 64n) - 1n, U128_MAX = (1n << 128n) - 1n, Q64 = 1n << 64n;
// From the SDK's constants (MIN_SQRT_PRICE, MAX_SQRT_PRICE, DEAD_LIQUIDITY); tested equal in test/meteora.test.js.
export const MIN_SQRT = 4295048016n, MAX_SQRT = 79226673521066979257578248091n, DEAD_LIQUIDITY = 100n << 64n;
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MPL = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"); // Metaplex Token Metadata (same id as launch.js)
const POOL_CU = 400_000, TOKEN_CU = 200_000;
// Our own limits (not the program's): what the page offers.
export const LIMITS = {
  maxFeeBps: MAX_FEE_BPS_V1, minFeeBps: 1, maxPeriods: 1000, maxPriceChangeBps: MAX_PRICE_CHANGE_BPS_DEFAULT,
  maxActivationSeconds: 31 * 86400, maxActivationSlots: 31 * 216_000, maxDecimals: 9, maxSupply: U64_MAX,
};

// ---------- exact maths (tested) ----------
export function isqrt(n) {
  if (n < 0n) throw new Error("isqrt of a negative");
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) { const y = (x + n / x) >> 1n; if (y >= x) return x; x = y; }
}
const ceilDiv = (a, b) => (a + b - 1n) / b;

// "0.000012" -> { n, d } (exact). Up to 30 digits each side; null if not a positive plain decimal.
export function parseDecimal(s) {
  const t = String(s ?? "").trim().replace(/,/g, "");
  if (!/^\d{0,30}(\.\d{0,30})?$/.test(t) || !/[1-9]/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return { n: BigInt((w || "0") + f), d: 10n ** BigInt(f.length) };
}
// A wallet multiplier (ScaledUiAmount, a float) as a ratio over 1e12, as scaledRaw in launch.js.
const mult = (m) => BigInt(Math.round((m ?? 1) * 1e12));

// Displayed price (quote per 1 base, as wallets show both) -> Q64 sqrt price of raw B per raw A, rounded down.
// raw price = price * 10^decB / 10^decA * multA / multB.
export function sqrtFromPrice(price, decA, decB, multA = 1, multB = 1) {
  const p = typeof price === "string" ? parseDecimal(price) : price;
  if (!p) return null;
  const num = p.n * 10n ** BigInt(decB) * mult(multA), den = p.d * 10n ** BigInt(decA) * mult(multB);
  return isqrt((num << 128n) / den);
}
// Q64 sqrt price -> displayed price string, `sig` significant digits, rounded down. Display only.
export function priceFromSqrt(sqrt, decA, decB, multA = 1, multB = 1, sig = 6) {
  const num = sqrt * sqrt * 10n ** BigInt(decA) * mult(multB), den = (1n << 128n) * 10n ** BigInt(decB) * mult(multA);
  if (num === 0n) return "0";
  let shift = 0n; // decimal digits after the point
  while ((num * 10n ** shift) / den < 10n ** BigInt(sig - 1)) shift++;
  const v = ((num * 10n ** shift) / den).toString(), s = Number(shift);
  const out = s === 0 ? v : (s >= v.length ? "0." + "0".repeat(s - v.length) + v : v.slice(0, v.length - s) + "." + v.slice(v.length - s));
  return out.includes(".") ? out.replace(/0+$/, "").replace(/\.$/, "") : out;
}

// Concentrated range [sa, sb] (Q64). The program's own maths (SDK concentratedLiquidity.ts), in BigInt.
export const liqFromA = (a, sp, sb) => (a * sp * sb) / (sb - sp); // floor
export const liqFromB = (b, sa, sp) => (b << 128n) / (sp - sa); // floor
export const amountAFor = (l, sp, sb) => ceilDiv(l * (sb - sp), sp * sb); // what the program takes: rounded up
export const amountBFor = (l, sa, sp) => ceilDiv(l * (sp - sa), 1n << 128n);
// Compounding (constant product) creation maths (SDK compoundingLiquidity.ts).
export const cLiqFromA = (a, sp) => a * sp;
export const cLiqFromB = (b, sp) => (b << 128n) / sp;
export const cAmountAFor = (l, sp) => ceilDiv(l, sp);
export const cAmountBFor = (l, sp) => ceilDiv(l * sp, 1n << 128n);

// The sqrt price at which amounts a and b fill range [sa, sb] exactly (solves B/A = L(sp-sa) / L(1/sp-1/sb)).
export function sqrtFromAmounts(a, b, sa, sb) {
  const t = (b << 128n) / (a * sb) - sa; // (y/sb - sa) in Q64, y = b/a
  const sp = (isqrt(t * t + ((4n * b) << 128n) / a) - t) / 2n;
  return sp < sa ? sa : sp > sb ? sb : sp;
}

// Everything the program needs for initialize_customizable_pool from what the user typed. Amounts are raw.
// pricing "price": baseAmount + a start price; the quote side follows (0 when the start is the range bottom).
// pricing "amounts": baseAmount + quoteAmount; the price follows. liquidity = the most both amounts cover, so the
// program never takes more than either amount (amounts it takes are rounded up, against the user, and checked).
export function planPool({ mode, pricing, baseAmount, quoteAmount = 0n, sqrtPrice = null, sa = MIN_SQRT, sb = MAX_SQRT }) {
  if (baseAmount <= 0n || baseAmount > U64_MAX || quoteAmount < 0n || quoteAmount > U64_MAX) throw new HttpError(400, "Enter the token amount for the pool.");
  if (mode === 2) {
    let sp = sqrtPrice;
    if (pricing === "amounts") { if (quoteAmount <= 0n) throw new HttpError(400, "A compounding pool needs both tokens: enter the quote amount."); sp = isqrt((quoteAmount << 128n) / baseAmount); }
    if (!sp || sp < MIN_SQRT || sp > MAX_SQRT) throw new HttpError(400, "That price is outside what Meteora pools can hold.");
    let l = cLiqFromA(baseAmount, sp);
    if (pricing === "amounts") { const lb = cLiqFromB(quoteAmount, sp); if (lb < l) l = lb; }
    if (l <= DEAD_LIQUIDITY) throw new HttpError(400, "Those amounts are too small for a compounding pool. Add more of each token.");
    if (l > U128_MAX) throw new HttpError(400, "Those amounts are too large for one pool.");
    const a = cAmountAFor(l, sp), b = cAmountBFor(l, sp);
    if (a > baseAmount || (pricing === "amounts" && b > quoteAmount)) throw new Error("plan over budget"); // can't happen: guard
    return { sqrtPrice: sp, sqrtMin: MIN_SQRT, sqrtMax: MAX_SQRT, liquidity: l, tokenA: a, tokenB: b };
  }
  if (!(sa >= MIN_SQRT && sb <= MAX_SQRT && sa < sb)) throw new HttpError(400, "The price range must have a lower bottom than top, inside what Meteora pools can hold.");
  let sp = sqrtPrice;
  if (pricing === "amounts") { if (quoteAmount <= 0n) throw new HttpError(400, "Enter the quote amount, or set a start price instead."); sp = sqrtFromAmounts(baseAmount, quoteAmount, sa, sb); }
  if (sp == null || sp < sa || sp > sb) throw new HttpError(400, "The start price must sit inside the price range.");
  if (sp === sb) throw new HttpError(400, "The start price can't be the top of the range: the pool would hold no tokens.");
  let l = liqFromA(baseAmount, sp, sb);
  if (pricing === "amounts" && sp > sa) { const lb = liqFromB(quoteAmount, sa, sp); if (lb < l) l = lb; }
  if (l <= 0n) throw new HttpError(400, "Those amounts are too small for this pool.");
  if (l > U128_MAX) throw new HttpError(400, "Those amounts are too large for one pool.");
  // The program always takes at least 1 unit of the quote, even one-sided (measured in the spike: computed 0, took 1).
  const a = amountAFor(l, sp, sb), b = sp > sa ? amountBFor(l, sa, sp) || 1n : 1n;
  if (a > baseAmount || (pricing === "amounts" && b > quoteAmount)) throw new Error("plan over budget");
  if (a === 0n && b === 0n) throw new HttpError(400, "Those amounts are too small for this pool.");
  return { sqrtPrice: sp, sqrtMin: sa, sqrtMax: sb, liquidity: l, tokenA: a, tokenB: b };
}

// ---------- validation of the form (tested) ----------
export function rawAmount(v, what) {
  if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw new HttpError(400, `The ${what} must be a whole number of the token's smallest unit.`);
  const n = BigInt(v);
  if (n > U64_MAX) throw new HttpError(400, `The ${what} is too large.`);
  return n;
}
const int = (v, lo, hi, msg) => { if (!Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, msg); return v; };

// Fee form -> PoolFeesParams (SDK encoders), validated by the SDK's mirror of the program's checks.
// fee: { startBps, endBps, scheduler: "none"|"time"|"mcap", curve: "linear"|"exponential", periods, periodLength,
//        priceMultiple, expiration, dynamic, maxPriceChangeBps, compoundingBps }
export function feeParams(fee, collectFeeMode, activationType) {
  const f = fee || {};
  const start = int(f.startBps, LIMITS.minFeeBps, LIMITS.maxFeeBps, `The fee must be between 0.01% and ${LIMITS.maxFeeBps / 100}%.`);
  const sched = f.scheduler || "none";
  if (!["none", "time", "mcap"].includes(sched)) throw new HttpError(400, "Pick how the fee changes.");
  const exp = f.curve === "exponential";
  if (f.curve != null && !["linear", "exponential"].includes(f.curve)) throw new HttpError(400, "Pick a linear or exponential fee drop.");
  let baseFee, end = start;
  if (sched === "none") baseFee = getBaseFeeParams({ baseFeeMode: BaseFeeMode.FeeTimeSchedulerLinear, feeTimeSchedulerParam: { startingFeeBps: start, endingFeeBps: start, numberOfPeriod: 0, totalDuration: 0 } });
  else {
    end = int(f.endBps, LIMITS.minFeeBps, start - 1, "The ending fee must be lower than the starting fee (and at least 0.01%).");
    const periods = int(f.periods, 1, LIMITS.maxPeriods, `The number of fee steps must be 1 to ${LIMITS.maxPeriods}.`);
    if (sched === "time") {
      const len = int(f.periodLength, 1, activationType === 0 ? LIMITS.maxActivationSlots : LIMITS.maxActivationSeconds, "Each fee step must last at least 1 and at most 31 days.");
      baseFee = getBaseFeeParams({ baseFeeMode: exp ? BaseFeeMode.FeeTimeSchedulerExponential : BaseFeeMode.FeeTimeSchedulerLinear, feeTimeSchedulerParam: { startingFeeBps: start, endingFeeBps: end, numberOfPeriod: periods, totalDuration: periods * len } });
    } else {
      const pm = Number(f.priceMultiple);
      if (!(pm > 1 && pm <= 10_000)) throw new HttpError(400, "The price multiple must be more than 1 (and at most 10000).");
      const expiry = int(f.expiration, 1, activationType === 0 ? LIMITS.maxActivationSlots * 12 : LIMITS.maxActivationSeconds * 12, "The fee schedule's end must be set (at most a year).");
      try { baseFee = getBaseFeeParams({ baseFeeMode: exp ? BaseFeeMode.FeeMarketCapSchedulerExponential : BaseFeeMode.FeeMarketCapSchedulerLinear, feeMarketCapSchedulerParam: { startingFeeBps: start, endingFeeBps: end, numberOfPeriod: periods, priceMultiple: pm, schedulerExpirationDuration: expiry } }); }
      catch { throw new HttpError(400, "Those fee steps are too fine for that price multiple. Use fewer steps or a bigger multiple."); }
    }
  }
  let dynamicFee = null;
  if (f.dynamic) dynamicFee = getDynamicFeeParams(end, int(f.maxPriceChangeBps ?? LIMITS.maxPriceChangeBps, 1, LIMITS.maxPriceChangeBps, `The dynamic fee's price move must be 0.01% to ${LIMITS.maxPriceChangeBps / 100}%.`));
  const compoundingFeeBps = collectFeeMode === 2 ? int(f.compoundingBps ?? 0, 0, 10_000, "The compounding share must be 0% to 100%.") : 0;
  const poolFees = { baseFee, compoundingFeeBps, padding: 0, dynamicFee };
  try { validatePoolFees(poolFees, collectFeeMode, activationType); }
  catch (e) { throw new HttpError(400, "Meteora won't accept that fee setup. Check the fees: each step must stay at or above 0.01%.", `fees: ${e?.message}`); }
  return { poolFees, startBps: start, endBps: end };
}

// Activation: { type: "timestamp"|"slot", at: null | number }. null = trading opens as the pool lands.
export function activation(a, now, slot) {
  const type = a?.type === "slot" ? 0 : 1;
  if (a?.type != null && !["slot", "timestamp"].includes(a.type)) throw new HttpError(400, "Pick when trading opens: by time or by slot.");
  if (a?.at == null) return { activationType: type, activationPoint: null };
  const at = Number(a.at), cur = type === 0 ? slot : now, max = type === 0 ? LIMITS.maxActivationSlots : LIMITS.maxActivationSeconds;
  if (!Number.isSafeInteger(at) || at <= cur || at > cur + max) throw new HttpError(400, "The opening time must be in the future and within 31 days.");
  return { activationType: type, activationPoint: at };
}

// ---------- instruction builders ----------
const rent = (len) => BigInt((len + 128) * 6960); // rent-exempt minimum: (bytes + 128) * 3480 * 2 lamports (fixed on mainnet)
const borshStr = (s) => { const b = enc.encode(s), l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, Buffer.from(b)]); };
export const metadataPda = (mint) => PublicKey.findProgramAddressSync([Buffer.from("metadata"), MPL.toBuffer(), mint.toBuffer()], MPL)[0];
// Metaplex CreateMetadataAccountV3: no creators, collection or uses; seller fee 0.
export function mplCreateIx({ mint, wallet, name, symbol, uri, mutable }) {
  const data = Buffer.concat([Buffer.from([33]), borshStr(name), borshStr(symbol), borshStr(uri), Buffer.from([0, 0, 0, 0, 0, mutable ? 1 : 0, 0])]);
  return { programId: MPL, data, keys: [
    { pubkey: metadataPda(mint), isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: wallet, isSigner: true, isWritable: false }, { pubkey: wallet, isSigner: true, isWritable: true },
    { pubkey: wallet, isSigner: true, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ] };
}
// A new mint with metadata, the whole supply minted to the wallet, then (optionally) mint authority revoked.
// No freeze authority. Token-2022 carries its metadata in the mint (metadata pointer to itself).
export function tokenIxs({ wallet, mint, t22, decimals, supply, name, symbol, uri, revokeMint, mutable }) {
  const W = new PublicKey(wallet), M = new PublicKey(mint), P = t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  const ata = getAssociatedTokenAddressSync(M, W, false, P), ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: TOKEN_CU })];
  if (t22) {
    const space = getMintLen([ExtensionType.MetadataPointer]);
    const metaLen = 4 + tmPack({ updateAuthority: W, mint: M, name, symbol, uri, additionalMetadata: [] }).length;
    ixs.push(
      SystemProgram.createAccount({ fromPubkey: W, newAccountPubkey: M, space, lamports: Number(rent(space + metaLen)), programId: P }),
      createInitializeMetadataPointerInstruction(M, null, M, P),
      createInitializeMint2Instruction(M, decimals, W, null, P),
      tmInit({ programId: P, metadata: M, updateAuthority: W, mint: M, mintAuthority: W, name, symbol, uri }),
    );
    if (!mutable) ixs.push(tmUpdateAuth({ programId: P, metadata: M, oldAuthority: W, newAuthority: null }));
  } else {
    ixs.push(
      SystemProgram.createAccount({ fromPubkey: W, newAccountPubkey: M, space: 82, lamports: Number(rent(82)), programId: P }),
      createInitializeMint2Instruction(M, decimals, W, null, P),
      mplCreateIx({ mint: M, wallet: W, name, symbol, uri, mutable }),
    );
  }
  ixs.push(createAssociatedTokenAccountIdempotentInstruction(W, ata, W, M, P), createMintToInstruction(M, ata, W, supply, [], P));
  if (revokeMint) ixs.push(createSetAuthorityInstruction(M, W, AuthorityType.MintTokens, null, [], P));
  return ixs;
}

const cpFor = (conn) => new CpAmm(conn);
// initialize_customizable_pool (+ permanent lock), via the SDK. A = the coin, B = the quote. When B is SOL the SDK
// wraps it; when the wallet had no WSOL account before, we close the one made here, so its rent comes back (closing
// one the wallet already had would unwrap the user's own WSOL: not ours to do).
export async function poolIxs(cp, { wallet, positionNft, baseMint, baseProgram, quoteMint, quoteProgram, plan, poolFees, collectFeeMode, activationType, activationPoint, lock, closeWsol = true }) {
  const W = new PublicKey(wallet);
  const { tx, pool, position } = await cp.createCustomPool({
    payer: W, creator: W, positionNft: new PublicKey(positionNft), tokenAMint: new PublicKey(baseMint), tokenBMint: new PublicKey(quoteMint),
    tokenAAmount: new BN(plan.tokenA.toString()), tokenBAmount: new BN(plan.tokenB.toString()),
    sqrtMinPrice: new BN(plan.sqrtMin.toString()), sqrtMaxPrice: new BN(plan.sqrtMax.toString()), liquidityDelta: new BN(plan.liquidity.toString()), initSqrtPrice: new BN(plan.sqrtPrice.toString()),
    poolFees, hasAlphaVault: false, activationType, collectFeeMode, activationPoint: activationPoint == null ? null : new BN(activationPoint),
    tokenAProgram: new PublicKey(baseProgram), tokenBProgram: new PublicKey(quoteProgram), isLockLiquidity: !!lock,
  });
  const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: POOL_CU }), ...tx.instructions];
  if (quoteMint === SOL_MINT && closeWsol) ixs.push(createCloseAccountInstruction(getAssociatedTokenAddressSync(NATIVE_MINT, W, true), W, W));
  return { ixs, pool: pool.toBase58(), position: position.toBase58() };
}

// ---------- the allowlist check (like checkTx in launch.js, with this ticket's programs) ----------
const disc = (name) => Buffer.from(CpAmmIdl.instructions.find((i) => i.name === name).discriminator);
const CP_IX = { init: disc("initialize_customizable_pool"), lock: disc("permanent_lock_position"), claim: disc("claim_position_fee") };
const TM_INIT = Buffer.from(tmInit({ programId: TOKEN_2022_PROGRAM_ID, metadata: NATIVE_MINT, updateAuthority: NATIVE_MINT, mint: NATIVE_MINT, mintAuthority: NATIVE_MINT, name: "", symbol: "", uri: "" }).data.subarray(0, 8));
const TM_AUTH = Buffer.from(tmUpdateAuth({ programId: TOKEN_2022_PROGRAM_ID, metadata: NATIVE_MINT, oldAuthority: NATIVE_MINT, newAuthority: null }).data.subarray(0, 8));
const S = { CB: ComputeBudgetProgram.programId.toBase58(), SYS: SystemProgram.programId.toBase58(), ATA: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), TK: TOKEN_PROGRAM_ID.toBase58(), T22: TOKEN_2022_PROGRAM_ID.toBase58(), MPL: MPL.toBase58(), CP: CP_AMM_PROGRAM_ID.toBase58() };
const wsolAtas = (w) => [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((p) => getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(w), true, p).toBase58());
const ataOf = (mint, wallet, program) => { try { return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(wallet), true, new PublicKey(program)).toBase58(); } catch { return null; } };
// kind: "token" (new mint; extra = [mint]), "pool" (extra = [positionNft]), "claim" (extra = []).
function ixOk(kind, program, data, keys, wallet, mint) {
  const is = (b) => data.length >= 8 && data.subarray(0, 8).equals(b);
  if (program === S.CB) return data[0] === 2 && data.length === 5;
  if (program === S.ATA) return data.length <= 1 && (data[0] ?? 0) <= 1 && keys[0] === wallet && keys[2] === wallet; // payer and owner: the wallet
  if (program === S.SYS) {
    const t = data.readUInt32LE(0);
    if (kind === "token") return t === 0 && keys[0] === wallet && keys[1] === mint && [S.TK, S.T22].includes(new PublicKey(data.subarray(data.length - 32)).toBase58());
    return kind === "pool" && t === 2 && data.length === 12 && keys[0] === wallet && wsolAtas(wallet).includes(keys[1]);
  }
  if (program === S.TK || program === S.T22) {
    if (data[0] === 9) return keys[1] === wallet && keys[2] === wallet; // CloseAccount back to the wallet
    if (data[0] === 17) return kind === "pool"; // SyncNative (the SDK's wrap)
    if (kind !== "token" || keys[0] !== mint) return false;
    // InitializeMint2: mint authority the wallet, no freeze authority. MintTo: by the wallet, into the wallet's own ATA.
    if (data[0] === 20) return data.length >= 35 && new PublicKey(data.subarray(2, 34)).toBase58() === wallet && data[34] === 0;
    if (data[0] === 7) return keys[2] === wallet && keys[1] === ataOf(mint, wallet, program);
    if (data[0] === 6) return keys[1] === wallet && data[1] === 0 && data[2] === 0; // SetAuthority(MintTokens -> none)
    if (program === S.T22) return (data[0] === 39 && data[1] === 0) || is(TM_INIT) || is(TM_AUTH); // metadata pointer init; token metadata init / lock
    return false;
  }
  if (program === S.MPL) return kind === "token" && data[0] === 33;
  if (program === S.CP) {
    if (kind === "pool") return is(CP_IX.init) || is(CP_IX.lock);
    // claim_position_fee: token_a/b_account (3, 4) must be the wallet's ATAs for the pool's mints (7, 8); signer (10) the wallet.
    return kind === "claim" && is(CP_IX.claim) && keys[10] === wallet && keys[3] === ataOf(keys[7], wallet, keys[11]) && keys[4] === ataOf(keys[8], wallet, keys[12]);
  }
  return false;
}
export function checkTx(b64, wallet, kind, extra = []) {
  assertSigners(b64, wallet, extra);
  const m = VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message, k = m.staticAccountKeys.map((x) => x.toBase58());
  const badIx = m.compiledInstructions.findIndex((ix) => !ixOk(kind, k[ix.programIdIndex], Buffer.from(ix.data), ix.accountKeyIndexes.map((i) => k[i]), wallet, extra[0]));
  const mustHave = kind === "pool" ? CP_IX.init : kind === "claim" ? CP_IX.claim : null;
  const has = !mustHave || m.compiledInstructions.some((ix) => k[ix.programIdIndex] === S.CP && Buffer.from(ix.data).subarray(0, 8).equals(mustHave));
  if (badIx >= 0 || !has || m.addressTableLookups?.length) throw new HttpError(500, "We built a transaction we couldn't check. Nothing was sent.", `meteora ${kind}: programs ${programsOf(b64).join(",")} ix ${badIx} luts ${m.addressTableLookups?.length || 0}`);
}

// Plain words for a failed simulation, program errors by name from the SDK's IDL.
const CP_ERR = new Map(CpAmmIdl.errors.map((e) => [e.code, e.name]));
const CP_WORDS = {
  InvalidActivationPoint: "Meteora won't accept that opening time. Pick a time closer to now.",
  InvalidQuoteMint: "Meteora only accepts SOL or USDC as the quote for this kind of pool.",
  InvalidTokenBadge: "Meteora doesn't accept this token's Token-2022 features without a badge, so it can't have a pool here.",
  InvalidPriceRange: "That price range isn't one Meteora accepts.",
  InvalidMinimumLiquidity: "Those amounts are too small for a pool.",
  ExceedMaxFeeBps: "That fee is above what Meteora allows.",
  InvalidFee: "Meteora won't accept that fee setup.",
  AmountIsZero: "Those amounts are too small for a pool.",
};
export function simProblem(err, logs = []) {
  if (!err) return null;
  const code = err?.InstructionError?.[1]?.Custom, name = code != null ? CP_ERR.get(code) : null;
  if (name && /Program cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG failed/.test(logs.join(" "))) return CP_WORDS[name] || `Meteora refused this (${name}). Nothing was sent.`;
  if (/insufficient funds/i.test(logs.join(" ")) && !/lamports/i.test(logs.join(" "))) return "Your wallet doesn't hold enough of one of the tokens for this pool.";
  const all = JSON.stringify(err) + " " + logs.join(" ");
  if (/AccountNotFound/.test(all)) return "Your wallet has no SOL yet. Add some SOL for fees, then try again.";
  if (/insufficient lamports|InsufficientFunds/i.test(all)) return "Not enough SOL in your wallet for this. Add SOL or lower the amounts.";
  if (/already in use/i.test(all)) return "This address is already used: an earlier launch from this page may have landed. Check your wallet's activity before trying again.";
  if (/BlockhashNotFound/.test(all)) return "The network moved on before we could check it. Try again.";
  return `Solana's test run of this failed (${JSON.stringify(err).slice(0, 120)}). Nothing was sent.`;
}

// ---------- chain helpers ----------
const conn = (env) => new Connection(rpcUrl(env), "confirmed");
const blockhash = async (env) => (await rpcCall(env, "getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
function serialize(ixs, wallet, hash) {
  const b64 = trySerialize(ixs, wallet, hash);
  if (b64 == null) throw new HttpError(400, "That's too much to fit in one transaction. Shorten the name or ticker.");
  return b64;
}
async function simulate(env, b64, wallet) {
  const [bal, sim] = await Promise.all([
    rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }]),
    rpcCall(env, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }]),
  ]);
  const v = sim.value, post = v.accounts?.[0]?.lamports;
  return { problem: simProblem(v.err, v.logs || []), cost: !v.err && post != null ? String(BigInt(bal.value) - BigInt(post)) : null };
}
// Extensions a pool token may carry here: the ones that don't change amounts in flight. Transfer fees and hooks
// change what arrives; we don't do that maths (shortcut: refuse them; upgrade if users ask).
const OK_EXT = new Set([ExtensionType.MetadataPointer, ExtensionType.TokenMetadata, ExtensionType.ScaledUiAmountConfig, ExtensionType.GroupMemberPointer, ExtensionType.TokenGroupMember, ExtensionType.ImmutableOwner].filter((x) => x != null));
// A mint read fresh from chain -> { mint, program, decimals, scale, symbol, name } or a 400 in plain words.
async function readToken(env, mint, what) {
  if (mint === SOL_MINT) return { mint, program: S.TK, decimals: 9, scale: 1, symbol: "SOL", name: "Solana", authority: null };
  const v = (await rpcCall(env, "getMultipleAccounts", [[mint, metadataPda(new PublicKey(mint)).toBase58()], { encoding: "base64", commitment: "confirmed" }])).value;
  const info = v[0];
  if (!info || ![S.TK, S.T22].includes(info.owner)) throw new HttpError(400, `There's no token at that ${what} address.`);
  const K = new PublicKey(mint), owner = new PublicKey(info.owner), data = Buffer.from(info.data[0], "base64");
  let d; try { d = unpackMint(K, { data, owner, lamports: info.lamports, executable: false }, owner); } catch { throw new HttpError(400, `That ${what} address isn't a token.`); }
  if (K.equals(new PublicKey("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"))) throw new HttpError(400, "Token-2022 wrapped SOL can't be in a pool. Use SOL.");
  if (owner.equals(TOKEN_2022_PROGRAM_ID)) {
    const bad = getExtensionTypes(d.tlvData).filter((x) => !OK_EXT.has(x));
    if (bad.length) throw new HttpError(400, `This ${what} has Token-2022 features (like transfer fees or hooks) we don't build pools for.`);
  }
  const sc = scaleOf(d);
  if (!sc) throw new HttpError(400, `Couldn't read how wallets count this ${what}, so it can't be used here.`);
  let meta = null;
  try {
    if (owner.equals(TOKEN_2022_PROGRAM_ID)) { const x = getExtensionData(ExtensionType.TokenMetadata, d.tlvData); if (x) meta = nameSymbol(Buffer.from(x), 64); }
    else if (v[1]?.owner === S.MPL) meta = nameSymbol(Buffer.from(v[1].data[0], "base64"), 65);
  } catch {}
  return { mint, program: info.owner, decimals: d.decimals, scale: sc.scale, symbol: meta?.symbol || `${mint.slice(0, 4)}…`, name: meta?.name || null, authority: d.mintAuthority?.toBase58() || null, freeze: d.freezeAuthority?.toBase58() || null };
}
async function tokenBalance(env, wallet, t) {
  if (t.mint === SOL_MINT) return BigInt((await rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }])).value);
  const ata = getAssociatedTokenAddressSync(new PublicKey(t.mint), new PublicKey(wallet), true, new PublicKey(t.program)).toBase58();
  const v = (await rpcCall(env, "getMultipleAccounts", [[ata], { encoding: "base64", commitment: "confirmed" }])).value[0];
  if (!v || v.owner !== t.program) return 0n;
  const d = Buffer.from(v.data[0], "base64");
  return d.length >= 72 ? d.readBigUInt64LE(64) : 0n;
}
const shown = (raw, t) => unitsText((BigInt(raw) * mult(t.scale)) / 10n ** 12n, t.decimals); // as the wallet shows it, rounded down

const text = (v, what, max, oneWord = false) => {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) throw new HttpError(400, `Add a ${what}.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t) || (oneWord && /\s/.test(t)) || enc.encode(t).length > max) throw new HttpError(400, `The ${what} can be at most ${max} characters${oneWord ? ", no spaces" : ""}.`);
  return t;
};

// The form -> a priced plan. Shared by /quote (preview) and /build. base/quote = readToken rows.
export function planFromForm(b, base, quote) {
  const mode = int(b.collectFeeMode ?? 1, 0, 2, "Pick how the pool collects fees.");
  const pricing = b.pricing === "amounts" ? "amounts" : "price";
  const baseAmount = rawAmount(b.baseAmount, "token amount for the pool"), quoteAmount = pricing === "amounts" ? rawAmount(b.quoteAmount, "quote amount") : 0n;
  const sq = (p, what) => { const s = sqrtFromPrice(p, base.decimals, quote.decimals, base.scale, quote.scale); if (s == null) throw new HttpError(400, `Enter the ${what} as a plain number above 0.`); return s; };
  let sa = MIN_SQRT, sb = MAX_SQRT, sp = null;
  if (mode !== 2 && b.range && b.range.full === false) {
    if (b.range.min != null && b.range.min !== "") sa = sq(b.range.min, "range bottom");
    if (b.range.max != null && b.range.max !== "") sb = sq(b.range.max, "range top");
  }
  if (pricing === "price") { sp = sq(b.price, "start price"); if (b.oneSided && mode !== 2) sa = sp; }
  return { mode, pricing, plan: planPool({ mode, pricing, baseAmount, quoteAmount, sqrtPrice: sp, sa, sb }) };
}
const planOut = (p, base, quote) => ({
  tokenA: p.tokenA.toString(), tokenB: p.tokenB.toString(), liquidity: p.liquidity.toString(), sqrtPrice: p.sqrtPrice.toString(),
  price: priceFromSqrt(p.sqrtPrice, base.decimals, quote.decimals, base.scale, quote.scale),
  minPrice: p.sqrtMin === MIN_SQRT ? null : priceFromSqrt(p.sqrtMin, base.decimals, quote.decimals, base.scale, quote.scale),
  maxPrice: p.sqrtMax === MAX_SQRT ? null : priceFromSqrt(p.sqrtMax, base.decimals, quote.decimals, base.scale, quote.scale),
  tokenAShown: shown(p.tokenA, base), tokenBShown: shown(p.tokenB, quote),
});
// A coin that doesn't exist yet: decimals and program from the form, plain mint.
const newBase = (b) => ({ mint: null, program: b.token2022 ? S.T22 : S.TK, decimals: int(b.decimals ?? 6, 0, LIMITS.maxDecimals, "Decimals must be 0 to 9."), scale: 1, symbol: null });

// ---------- routes ----------
export async function meteora(req, env, url, { body, limited, refuseBlocked, json }) {
  const path = url.pathname, method = req.method;

  // What the page offers and where the limits come from (SDK constants, our own caps noted in LIMITS).
  if (path === "/api/meteora/options" && method === "GET") {
    return json({ limits: { ...LIMITS, maxSupply: LIMITS.maxSupply.toString() }, quotes: [{ mint: SOL_MINT, symbol: "SOL", decimals: 9 }, { mint: USDC, symbol: "USDC", decimals: 6 }], program: S.CP }, 200, { "cache-control": "public, max-age=3600" });
  }

  if (path === "/api/meteora/token" && method === "GET") {
    await limited(env, req, "launch-quote");
    const mint = addr(url.searchParams.get("mint") || "", "token address");
    try { return json({ ok: true, ...(await readToken(env, mint, "token")) }); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return json({ ok: false, reason: e.message }); throw e; }
  }

  // Preview: the pool the form would make (no wallet, no tx).
  if (path === "/api/meteora/quote" && method === "POST") {
    await limited(env, req, "launch-quote");
    const b = await body(req);
    const quote = await readToken(env, addr(b.quoteMint || SOL_MINT, "quote token"), "quote token");
    const base = b.baseMint ? await readToken(env, addr(b.baseMint, "coin"), "coin") : newBase(b);
    const { plan } = planFromForm(b, base, quote);
    return json({ ...planOut(plan, base, quote), base: { decimals: base.decimals, scale: base.scale }, quote: { decimals: quote.decimals, scale: quote.scale, symbol: quote.symbol } });
  }

  if (path === "/api/meteora/build" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "launch-build");
    const b = await body(req);
    const wallet = addr(b.wallet, "wallet"), positionNft = addr(b.positionNft, "position key");
    const quote = await readToken(env, addr(b.quoteMint || SOL_MINT, "quote token"), "quote token");
    const fresh = !b.baseMint;
    let base, tokenTx = null, name = null, symbol = null, supply = null, mintKey;
    if (fresh) {
      mintKey = addr(b.mint, "coin address");
      for (const k of [mintKey, positionNft]) if (k === wallet || !PublicKey.isOnCurve(new PublicKey(k).toBytes())) throw new HttpError(400, "A key this page made can't be used. Reload the page.");
      if (mintKey === positionNft) throw new HttpError(400, "A key this page made can't be used. Reload the page.");
      name = text(b.name, "name", 32); symbol = text(b.symbol, "ticker", 10, true);
      if (typeof b.uri !== "string" || !mediaId(b.uri, url.origin) || !env.MEDIA) throw new HttpError(400, "Save the coin details first.");
      const obj = await env.MEDIA.get(mediaId(b.uri, url.origin));
      if (!obj || obj.httpMetadata?.contentType !== "application/json") throw new HttpError(400, "Save the coin details first (the metadata link isn't ours).");
      const meta = await obj.json();
      if (meta.name !== name || meta.symbol !== symbol) throw new HttpError(400, "The name or ticker changed since the details were saved. Save them again.");
      base = { ...newBase(b), mint: mintKey, symbol };
      supply = rawAmount(b.supply, "supply");
      if (supply <= 0n) throw new HttpError(400, "The supply must be more than 0.");
    } else {
      base = await readToken(env, addr(b.baseMint, "coin"), "coin");
      if (positionNft === wallet || !PublicKey.isOnCurve(new PublicKey(positionNft).toBytes())) throw new HttpError(400, "A key this page made can't be used. Reload the page.");
    }
    if (base.mint === quote.mint) throw new HttpError(400, "The coin and the quote token must be different.");
    const pool = deriveCustomizablePoolAddress(new PublicKey(base.mint), new PublicKey(quote.mint)).toBase58();
    const [now, slot, poolInfo] = await Promise.all([Math.floor(Date.now() / 1000), b.activation?.type === "slot" ? rpcCall(env, "getSlot", [{ commitment: "confirmed" }]) : 0, rpcCall(env, "getMultipleAccounts", [[pool], { encoding: "base64" }])]);
    if (poolInfo.value[0]) throw new HttpError(400, "A Meteora custom pool for this pair already exists. Each pair gets one; trade or add to that one instead.");
    const act = activation(b.activation, now, slot);
    const { mode, pricing, plan } = planFromForm(b, base, quote);
    const { poolFees, startBps, endBps } = feeParams(b.fee, mode, act.activationType);
    if (fresh && plan.tokenA > supply) throw new HttpError(400, "The pool can't hold more tokens than the supply.");
    // Balances: the wallet must hold what the program will take (amounts rounded up, against the user).
    const [haveA, haveB] = await Promise.all([fresh ? supply : tokenBalance(env, wallet, base), tokenBalance(env, wallet, quote)]);
    if (haveA < plan.tokenA) throw new HttpError(400, `Your wallet holds ${shown(haveA, base)} of the coin; the pool needs ${shown(plan.tokenA, base)}.`);
    if (quote.mint !== SOL_MINT && haveB < plan.tokenB) throw new HttpError(400, `Your wallet holds ${shown(haveB, quote)} ${quote.symbol}; the pool needs ${shown(plan.tokenB, quote)}.`);
    const hash = await blockhash(env);
    if (fresh) {
      tokenTx = serialize(tokenIxs({ wallet, mint: base.mint, t22: base.program === S.T22, decimals: base.decimals, supply, name, symbol, uri: b.uri, revokeMint: b.revokeMint !== false, mutable: b.mutable === true }), wallet, hash);
      checkTx(tokenTx, wallet, "token", [base.mint]);
    }
    const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(wallet), true).toBase58();
    const hadWsol = quote.mint === SOL_MINT && !!(await rpcCall(env, "getMultipleAccounts", [[wsolAta], { encoding: "base64", commitment: "confirmed" }])).value[0];
    const built = await poolIxs(cpFor(conn(env)), { closeWsol: !hadWsol, wallet, positionNft, baseMint: base.mint, baseProgram: base.program, quoteMint: quote.mint, quoteProgram: quote.program, plan, poolFees, collectFeeMode: mode, activationType: act.activationType, activationPoint: act.activationPoint, lock: !!b.lock });
    const poolTx = serialize(built.ixs, wallet, hash);
    checkTx(poolTx, wallet, "pool", [positionNft]);
    // A new coin's pool can only be simulated once the coin exists: the page calls /check after tokenTx lands.
    const sim = await simulate(env, tokenTx || poolTx, wallet);
    let problem = sim.problem;
    if (!problem && sim.cost != null && fresh) { // every new coin: the pool's rent is paid in SOL, whatever the quote
      const solQ = quote.mint === SOL_MINT, sol = solQ ? haveB : await tokenBalance(env, wallet, { mint: SOL_MINT });
      const need = BigInt(sim.cost) + (solQ ? plan.tokenB : 0n) + 30_000_000n; // pool, position and vault rent plus fees: shortcut: flat 0.03 SOL margin, measured ~0.022 in the spike
      if (sol < need) problem = `Keep at least ${unitsText(need, 9)} SOL in your wallet for the coin, ${solQ ? "the pool's deposit and its accounts" : "and the pool's accounts"}.`;
    }
    return json({
      tokenTx, poolTx, problem,
      summary: {
        fresh, name, symbol, uri: b.uri || null, mint: base.mint, positionNft, pool: built.pool, position: built.position,
        supply: supply?.toString() ?? null, decimals: base.decimals, token2022: base.program === S.T22, revokeMint: fresh ? b.revokeMint !== false : null, mutable: fresh ? b.mutable === true : null,
        base: { mint: base.mint, symbol: base.symbol, decimals: base.decimals, scale: base.scale },
        quote: { mint: quote.mint, symbol: quote.symbol, decimals: quote.decimals, scale: quote.scale },
        pricing, collectFeeMode: mode, ...planOut(plan, base, quote), startFeeBps: startBps, endFeeBps: endBps,
        scheduler: b.fee?.scheduler || "none", curve: b.fee?.curve || "linear", periods: b.fee?.periods ?? 0, periodLength: b.fee?.periodLength ?? 0, priceMultiple: b.fee?.priceMultiple ?? null, expiration: b.fee?.expiration ?? null,
        dynamic: !!b.fee?.dynamic, compoundingBps: poolFees.compoundingFeeBps,
        activationType: act.activationType === 0 ? "slot" : "timestamp", activationPoint: act.activationPoint, lock: !!b.lock, costLamports: sim.cost,
      },
    });
  }

  // Simulate the pool tx once the new coin exists. Signers + programs checked first.
  if (path === "/api/meteora/check" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "launch-build");
    const b = await body(req);
    const wallet = addr(b.wallet, "wallet"), positionNft = addr(b.positionNft, "position key");
    if (typeof b.transaction !== "string" || b.transaction.length > 2000) throw new HttpError(400, "That isn't a transaction.");
    try { checkTx(b.transaction, wallet, "pool", [positionNft]); } catch { throw new HttpError(400, "That isn't a transaction this page made for your wallet."); }
    return json({ problem: (await simulate(env, b.transaction, wallet)).problem });
  }

  // The wallet's DAMM v2 positions with unclaimed fees; build: true + positions -> claim txs (one per position).
  if (path === "/api/meteora/positions" && method === "POST") {
    await limited(env, req, "launch-claim");
    const b = await body(req);
    const wallet = addr(b.wallet, "wallet"), W = new PublicKey(wallet), cp = cpFor(conn(env));
    let list, pools;
    try {
      list = await cp.getPositionsByUser(W);
      pools = list.length ? await cp.getMultiplePools([...new Set(list.map((p) => p.positionState.pool.toBase58()))].map((k) => new PublicKey(k))) : [];
    } catch (e) { throw new HttpError(502, "Couldn't read your Meteora positions from Solana. Try again in a moment.", `positions: ${e?.message}`); }
    const poolKeys = [...new Set(list.map((p) => p.positionState.pool.toBase58()))], poolOf = new Map(poolKeys.map((k, i) => [k, pools[i]]));
    const mints = [...new Set(pools.flatMap((p) => [p.tokenAMint.toBase58(), p.tokenBMint.toBase58()]))];
    const tok = new Map();
    for (const m of mints) { try { tok.set(m, await readToken(env, m, "token")); } catch { tok.set(m, null); } } // shortcut: one read per mint; batch if wallets hold many pools
    const positions = list.slice(0, 50).map((p) => {
      const pool = p.positionState.pool.toBase58(), ps = poolOf.get(pool), fees = getUnClaimLpFee(ps, p.positionState);
      const a = tok.get(ps.tokenAMint.toBase58()), q = tok.get(ps.tokenBMint.toBase58());
      return { position: p.position.toBase58(), nftAccount: p.positionNftAccount.toBase58(), pool, mintA: ps.tokenAMint.toBase58(), mintB: ps.tokenBMint.toBase58(),
        symbolA: a?.symbol || null, symbolB: q?.symbol || null, feeA: fees.feeTokenA.toString(), feeB: fees.feeTokenB.toString(),
        feeAShown: a ? shown(fees.feeTokenA.toString(), a) : null, feeBShown: q ? shown(fees.feeTokenB.toString(), q) : null,
        locked: !p.positionState.permanentLockedLiquidity.isZero(), readable: !!(a && q) };
    });
    if (!b.build) return json({ positions });
    refuseBlocked(env, req);
    if (!Array.isArray(b.positions) || !b.positions.length || b.positions.length > 10) throw new HttpError(400, "Pick 1 to 10 positions to claim.");
    const want = new Set(b.positions.map((x) => addr(x, "position")));
    const pick = positions.filter((p) => want.has(p.position) && p.readable && (p.feeA !== "0" || p.feeB !== "0"));
    if (!pick.length) throw new HttpError(400, "There are no fees to claim on those positions yet.");
    const hash = await blockhash(env), txs = [];
    let problem = null;
    for (const p of pick) {
      const ps = poolOf.get(p.pool), a = tok.get(p.mintA), q = tok.get(p.mintB);
      const tx = await cp.claimPositionFee({ owner: W, position: new PublicKey(p.position), pool: new PublicKey(p.pool), positionNftAccount: new PublicKey(p.nftAccount), tokenAMint: ps.tokenAMint, tokenBMint: ps.tokenBMint, tokenAVault: ps.tokenAVault, tokenBVault: ps.tokenBVault, tokenAProgram: new PublicKey(a.program), tokenBProgram: new PublicKey(q.program) });
      const b64 = serialize(tx.instructions, wallet, hash);
      checkTx(b64, wallet, "claim");
      txs.push({ position: p.position, transaction: b64 });
      problem ||= (await simulate(env, b64, wallet)).problem;
    }
    return json({ positions, transactions: txs, problem });
  }

  throw new HttpError(404, "Not found.");
}
