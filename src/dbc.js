// Meteora Dynamic Bonding Curve launches (T17): a new coin on an existing DBC config, or on the wallet's own config
// made in the same flow, with an optional first buy; and the creator/partner trading-fee claim. Non-custodial: the
// wallet pays and signs; the coin's mint key and the config key are made in the browser, we only see public keys.
// Built with @meteora-ag/dynamic-bonding-curve-sdk 2.0.1 (it runs in the Worker; spike: spikes/dbc/REPORT.md).
import { Connection, PublicKey, Transaction, VersionedTransaction, ComputeBudgetProgram, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, unpackMint } from "@solana/spl-token";
import BN from "bn.js";
import {
  DynamicBondingCurveClient, DYNAMIC_BONDING_CURVE_PROGRAM_ID, buildCurve, buildCurveWithMarketCap, buildCurveWithTwoSegments,
  buildCurveWithMidPrice, buildCurveWithLiquidityWeights, validateConfigParameters, getQuoteFromInputAmount, getPriceFromSqrtPrice,
  getMigrationThresholdPrice, calculateFeeSchedulerEndingBaseFeeBps,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { HttpError, addr } from "./http.js";
import { rpcCall, rpcUrl, SOL_MINT } from "./rpc.js";
import { mediaId, signersOf, trySerialize, simProblem, scaleOf, scaledRaw, unitsText } from "./launch.js";

const DBC = DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58();
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const U64_MAX = 18_446_744_073_709_551_615n;
const CLAIM_WSOL_SEED = "dbc-claim-wsol"; // copied from the SDK (2.0.1, not exported): the claim's temporary WSOL account
// shortcut: flat SOL margin for the pool+buy tx's rent and fees when it can only be test-run after the config lands; upgrade to an exact rent sum if users hit it.
const SPLIT_SOL_MARGIN = 30_000_000n;
const enc = new TextEncoder();

// Anchor discriminators of the only DBC instructions we build (IDL 0.2.2 in SDK 2.0.1).
export const IX = {
  createConfig2: "09ca18cb8fd4fc51", poolSpl: "8c55d7b06636684f", pool2022: "a976334e916edc9b", swap: "f8c69e91e17587c8",
  claimCreator: "52dcfabd03556b2d", claimPartner: "08ec5931987db151",
};
const KINDS = { create: new Set(["createConfig2", "poolSpl", "pool2022", "swap"]), claim: new Set(["claimCreator", "claimPartner"]) };
const ixName = (data) => Object.keys(IX).find((k) => Buffer.from(data.subarray(0, 8)).toString("hex") === IX[k]) || null;

// ---------- pure validation (tested in test/dbc.test.js) ----------
const bad = (m) => new HttpError(400, m);
function text(v, what, max, oneWord = false) {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) throw bad(`Add a ${what}.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) throw bad(`The ${what} has characters we can't use.`);
  if (oneWord && /\s/.test(t)) throw bad(`The ${what} can't have spaces.`);
  if (t.length > max || enc.encode(t).length > max) throw bad(`The ${what} can be at most ${max} characters.`);
  return t;
}
// Whole number in [min, max] (JSON number or digit string).
export function int(v, what, min, max) {
  const n = typeof v === "string" && /^\d{1,16}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw bad(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
}
// Plain decimal string ("12.5") -> Number for the SDK's curve maths, which takes numbers. Display/curve inputs only;
// every amount the program checks (supply, vesting, fees, dev buy) goes through int() or raw().
export function dec(v, what, { min = 0, max = 1e15, gt = true } = {}) {
  const t = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d{1,16}(\.\d{1,12})?$/.test(t)) throw bad(`${what} must be a number like 12.5.`);
  const n = Number(t);
  if (!(gt ? n > min : n >= min) || n > max) throw bad(`${what} must be ${gt ? "above" : "at least"} ${min}${max < 1e15 ? ` and at most ${max}` : ""}.`);
  return n;
}
// Raw integer amount (smallest unit), u64.
export function raw(v, what) {
  if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw bad(`${what} must be a whole number of the token's smallest unit.`);
  const n = BigInt(v);
  if (n > U64_MAX) throw bad(`${what} is too large.`);
  return n;
}
const bool = (v) => v === true;
const pick = (v, what, allowed) => { if (!allowed.includes(v)) throw bad(`Pick a ${what} from the list.`); return v; };

// Floor: the first buy accepts at least this many tokens. Rounding down never makes the user's limit tighter than asked.
export function minOut(out, slippageBps) {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000) throw bad("Slippage must be from 0% to 50%.");
  return (BigInt(out) * BigInt(10_000 - slippageBps)) / 10_000n;
}

const vestingInfo = (v, who) => v == null ? undefined : {
  vestingPercentage: int(v.vestingPercentage, `${who} LP vesting %`, 0, 100),
  bpsPerPeriod: int(v.bpsPerPeriod, `${who} LP unlock per period (bps)`, 0, 10_000),
  numberOfPeriods: int(v.numberOfPeriods, `${who} LP vesting periods`, 0, 65_535),
  cliffDurationFromMigrationTime: int(v.cliffDurationFromMigrationTime, `${who} LP cliff (seconds)`, 0, 63_072_000),
  totalDuration: int(v.totalDuration, `${who} LP vesting length (seconds)`, 0, 63_072_000),
};

// The browser's "own curve" choices -> the SDK's build-curve params. Every field bounded here; the SDK and the program
// check the combinations (validateConfigParameters). quote = { decimals } of the pair token, read from chain.
export function parseSpec(s, quote) {
  if (!s || typeof s !== "object") throw bad("Fill in the curve settings.");
  const tokenType = pick(s.tokenType ?? 0, "token type", [0, 1]);
  const decimals = pick(s.decimals ?? 6, "decimals", [6, 7, 8, 9]);
  const supply = int(s.supply ?? 1_000_000_000, "Total supply", 1, 1e15);
  const leftover = int(s.leftover ?? 0, "Leftover", 0, supply);
  if (BigInt(supply) * 10n ** BigInt(decimals) > U64_MAX) throw bad("That supply is too large for that many decimals.");
  const f = s.fee || {}, m = s.migration || {}, lp = s.lp || {}, v = s.vesting || {};
  const start = int(f.startBps ?? 100, "Starting fee (bps)", 25, 9900), end = int(f.endBps ?? start, "Ending fee (bps)", 25, 9900);
  const constant = start === end;
  const feeOption = pick(m.feeOption ?? 2, "graduated pool fee", [0, 1, 2, 3, 4, 5, 6]);
  let migratedPoolFee;
  if (feeOption === 6) {
    const mp = m.pool || {}, baseFeeMode = pick(mp.baseFeeMode ?? 0, "graduated fee schedule", [0, 1, 3, 4]);
    migratedPoolFee = {
      collectFeeMode: pick(mp.collectFeeMode ?? 0, "graduated fee token", [0, 1, 2]),
      dynamicFee: pick(mp.dynamicFee ?? 0, "graduated dynamic fee", [0, 1]),
      poolFeeBps: int(mp.poolFeeBps ?? 100, "Graduated pool fee (bps)", 10, 1000),
      compoundingFeeBps: int(mp.compoundingFeeBps ?? 0, "Compounding share (bps)", 0, 10_000),
      baseFeeMode,
      ...(baseFeeMode >= 3 ? { marketCapFeeSchedulerParams: {
        endingBaseFeeBps: int(mp.endBps, "Graduated ending fee (bps)", 10, 1000),
        numberOfPeriod: int(mp.periods, "Graduated fee steps", 1, 65_535),
        priceMultiple: dec(mp.priceMultiple, "Price multiple for the last step", { min: 1 }),
        schedulerExpirationDuration: int(mp.expiry, "Graduated fee schedule length (seconds)", 1, 63_072_000),
      } } : {}),
    };
  }
  const feePercentage = int(m.feePct ?? 0, "Graduation fee %", 0, 99);
  const params = {
    token: { tokenType, tokenBaseDecimal: decimals, tokenQuoteDecimal: quote.decimals, tokenAuthorityOption: pick(s.authority ?? 1, "token authority", [0, 1, 2]), totalTokenSupply: supply, leftover },
    fee: {
      baseFeeParams: { baseFeeMode: pick(f.mode ?? 0, "fee schedule", [0, 1]), feeSchedulerParam: { startingFeeBps: start, endingFeeBps: end, numberOfPeriod: constant ? 0 : int(f.periods, "Fee steps", 1, 65_535), totalDuration: constant ? 0 : int(f.duration, "Fee schedule length", 1, 1e9) } },
      dynamicFeeEnabled: bool(f.dynamic), collectFeeMode: pick(f.collect ?? 0, "fee token", [0, 1]),
      creatorTradingFeePercentage: int(f.creatorPct ?? 0, "Creator share of trading fees %", 0, 100),
      poolCreationFee: 0, // set exactly below (lamports), not through the SDK's number maths
      enableFirstSwapWithMinFee: bool(f.firstSwapMinFee),
    },
    migration: { migrationOption: 1, migrationFeeOption: feeOption, migrationFee: { feePercentage, creatorFeePercentage: int(m.creatorFeePct ?? 0, "Creator share of the graduation fee %", 0, 100) }, migratedPoolFee },
    liquidityDistribution: {
      partnerPermanentLockedLiquidityPercentage: int(lp.partnerLocked ?? 0, "Partner locked LP %", 0, 100),
      partnerLiquidityPercentage: int(lp.partner ?? 0, "Partner LP %", 0, 100),
      partnerLiquidityVestingInfoParams: vestingInfo(lp.partnerVesting, "Partner"),
      creatorPermanentLockedLiquidityPercentage: int(lp.creatorLocked ?? 100, "Creator locked LP %", 0, 100),
      creatorLiquidityPercentage: int(lp.creator ?? 0, "Creator LP %", 0, 100),
      creatorLiquidityVestingInfoParams: vestingInfo(lp.creatorVesting, "Creator"),
    },
    lockedVesting: {
      totalLockedVestingAmount: int(v.amount ?? 0, "Locked tokens", 0, supply),
      numberOfVestingPeriod: int(v.periods ?? 0, "Vesting periods", 0, 65_535),
      cliffUnlockAmount: int(v.cliffAmount ?? 0, "Cliff unlock", 0, supply),
      totalVestingDuration: int(v.duration ?? 0, "Vesting length (seconds)", 0, 63_072_000),
      cliffDurationFromMigrationTime: int(v.cliff ?? 0, "Vesting cliff (seconds)", 0, 63_072_000),
    },
    activationType: pick(s.activation ?? 1, "clock", [0, 1]),
  };
  const poolCreationFee = raw(String(s.poolCreationFee ?? "0"), "Pool creation fee");
  if (poolCreationFee !== 0n && (poolCreationFee < 1_000_000n || poolCreationFee > 100_000_000_000n)) throw bad("The pool creation fee must be 0, or from 0.001 to 100 SOL.");
  const c = s.curve || {}, kind = pick(c.kind ?? "mcap", "curve shape", ["mcap", "threshold", "two", "mid", "weights"]);
  if (kind === "threshold") Object.assign(params, { percentageSupplyOnMigration: dec(c.pctOnMigration, "Supply sold on the curve %", { max: 100 }), migrationQuoteThreshold: dec(c.threshold, "Graduation amount") });
  else {
    const init = dec(c.initialMcap, "Starting market cap"), mig = dec(c.migrationMcap, "Graduation market cap");
    if (mig <= init) throw bad("The graduation market cap must be above the starting one.");
    Object.assign(params, { initialMarketCap: init, migrationMarketCap: mig });
    if (kind === "two" || kind === "mid") params.percentageSupplyOnMigration = dec(c.pctOnMigration, "Supply sold on the curve %", { max: 100 });
    if (kind === "mid") params.midPrice = dec(c.midPrice, "Middle price");
    if (kind === "weights") {
      if (!Array.isArray(c.weights) || c.weights.length !== 16) throw bad("Give 16 liquidity weights.");
      params.liquidityWeights = c.weights.map((w, i) => dec(w, `Weight ${i + 1}`, { max: 1e6 }));
    }
  }
  let transferFee = null;
  if (s.transferFee != null) {
    if (tokenType !== 1) throw bad("A transfer fee needs a Token-2022 coin.");
    transferFee = { transferFeeBasisPoints: int(s.transferFee.bps, "Transfer fee (bps)", 0, 1000), withheldAuthority: pick(s.transferFee.withheld ?? 1, "transfer fee collector", [0, 1]), migratedTransferFeeAuthorityOption: pick(s.transferFee.after ?? 0, "transfer fee after graduation", [0, 1, 2, 3]) };
  }
  return { kind, params, poolCreationFee, transferFee };
}

const BUILD = { mcap: buildCurveWithMarketCap, threshold: buildCurve, two: buildCurveWithTwoSegments, mid: buildCurveWithMidPrice, weights: buildCurveWithLiquidityWeights };
// Plain words for the SDK's config refusals (messages from SDK 2.0.1); null = not one we know.
export function configRefusal(e) {
  const m = String(e?.message || e || "");
  const map = [
    [/LP percentages must equal 100/, "The LP split must add up to exactly 100%."],
    [/bps of migrated liquidity must be locked|MIN_LOCKED|locked at day 1/i, "At least 10% of the graduated LP must stay locked on day one. Lock more LP."],
    [/leftover is too small/, "Raise the leftover a little: the curve needs a few spare tokens for rounding."],
    [/exceed the total supply|InvalidTokenSupply/, "The curve, locked tokens and leftover need more tokens than the supply. Lower the locked tokens or leftover, or change the market caps."],
    [/InvalidCurve|curve/i, "That curve can't work. Widen the gap between the starting and graduation market caps, or change the supply."],
    [/endingBaseFeeBps must be less/, "The ending fee can't be above the starting fee."],
    [/numberOfPeriod and totalDuration/, "Give the fee schedule a number of steps and a length, or make the start and end fees equal."],
    [/totalDuration must be at least/, "The schedule must last at least one second (or slot) per step."],
    [/Cliff unlock amount cannot be greater/, "The cliff unlock can't be more than the locked tokens."],
    [/numberOfPeriod and totalVestingDuration|totalVestingDuration must be at least/, "Give the locked tokens a number of periods and a vesting length (at least one second per period)."],
    [/vesting/i, "Those vesting settings don't work together. Check the periods, cliff and length."],
    [/Migration creator fee percentage must be 0/, "Set a graduation fee before giving the creator a share of it."],
    [/Transfer fee configs/, "A transfer fee needs: graduated pool fee 'Custom', fee token 'Compounding', and no locked tokens."],
    [/marketCapFeeSchedulerParams|market cap scheduler|fee bounds/i, "Those graduated fee schedule settings don't work together."],
    [/MigratedPoolFee|migratedPoolFee|compounding/i, "Those graduated pool fee settings don't work together."],
    [/liquidityWeights/, "Give 16 liquidity weights."],
    [/Pool creation fee/, "The pool creation fee must be 0, or from 0.001 to 100 SOL."],
    [/fee|Fee/, "Those fee settings don't work together."],
  ];
  return map.find(([re]) => re.test(m))?.[1] || null;
}

// spec + wallet -> ConfigParameters the program takes, checked with the SDK's own validator. Pure (no network).
export function buildConfig(spec, quote, wallet) {
  let cp;
  try { cp = BUILD[spec.kind](spec.params); } catch (e) { throw bad(configRefusal(e) || `That curve can't be built (${String(e?.message || e).slice(0, 120)}).`); }
  cp.poolCreationFee = new BN(spec.poolCreationFee.toString());
  const d10 = 10n ** BigInt(spec.params.token.tokenBaseDecimal), supplyRaw = BigInt(spec.params.token.totalTokenSupply) * d10;
  // The program mints exactly this; the SDK's Decimal maths must not have moved it.
  if (BigInt(cp.tokenSupply.preMigrationTokenSupply.toString()) !== supplyRaw || BigInt(cp.tokenSupply.postMigrationTokenSupply.toString()) !== supplyRaw) throw new HttpError(500, "We built a curve we couldn't check. Nothing was sent.", "supply mismatch");
  const lv = cp.lockedVesting, locked = BigInt(lv.amountPerPeriod.toString()) * BigInt(lv.numberOfPeriod.toString()) + BigInt(lv.cliffUnlockAmount.toString());
  if (spec.params.lockedVesting.totalLockedVestingAmount > 0 && locked !== BigInt(spec.params.lockedVesting.totalLockedVestingAmount) * d10) throw new HttpError(500, "We built a vesting plan we couldn't check. Nothing was sent.", `vesting ${locked}`);
  try { validateConfigParameters({ ...cp, leftoverReceiver: new PublicKey(wallet) }, { transferFeeParameters: spec.transferFee, feeClaimer: new PublicKey(wallet) }); }
  catch (e) { throw bad(configRefusal(e) || `Those settings don't work together (${String(e?.message || e).slice(0, 120)}).`); }
  cp.transferFeeParameters = spec.transferFee; // the same value the launch passes; describe() reads it
  return cp;
}

const sig = (n) => { try { return n.toSignificantDigits(6).toFixed(); } catch { return null; } };
// What a config sets, in plain values, from either ConfigParameters (own) or a decoded PoolConfig (existing).
export function describe(cfg, quoteDecimals) {
  const own = "migrationFee" in cfg, baseDec = own ? cfg.tokenDecimal : cfg.tokenDecimal;
  const supplyRaw = BigInt((own ? cfg.tokenSupply?.preMigrationTokenSupply : cfg.preMigrationTokenSupply)?.toString() || "0");
  const migSqrt = own ? getMigrationThresholdPrice(cfg.migrationQuoteThreshold, cfg.sqrtStartPrice, cfg.curve) : cfg.migrationSqrtPrice;
  const supplyWhole = Number(supplyRaw) / 10 ** baseDec;
  const mcap = (sqrt) => (supplyRaw > 0n ? sig(getPriceFromSqrtPrice(sqrt, baseDec, quoteDecimals).mul(supplyWhole)) : null);
  const bf = cfg.poolFees.baseFee, cliff = Number(bf.cliffFeeNumerator.toString());
  const lv = own ? cfg.lockedVesting : cfg.lockedVestingConfig;
  const locked = BigInt(lv.amountPerPeriod.toString()) * BigInt(lv.numberOfPeriod.toString()) + BigInt(lv.cliffUnlockAmount.toString());
  // Existing fixed-supply config: what the curve and the graduated pool don't use goes to its leftoverReceiver at graduation.
  const left = own || cfg.fixedTokenSupplyFlag !== 1 ? 0n : supplyRaw - BigInt(cfg.swapBaseAmount.toString()) - BigInt(cfg.migrationBaseThreshold.toString()) - locked;
  const tf = own ? cfg.transferFeeParameters : cfg.transferFeeFlag || cfg.transferFeeBasisPoints ? { transferFeeBasisPoints: cfg.transferFeeBasisPoints, withheldAuthority: cfg.transferFeeWithheldAuthority, migratedTransferFeeAuthorityOption: cfg.migratedTransferFeeAuthorityOption } : null;
  const vest = (x) => ({ pct: x.vestingPercentage, bpsPerPeriod: x.bpsPerPeriod, periods: x.numberOfPeriod ?? x.numberOfPeriods, cliff: Number((x.cliffDurationFromMigrationTime ?? 0).toString()), frequency: Number((x.frequency ?? 0).toString()) });
  return {
    tokenType: own ? cfg.tokenType : cfg.tokenType, decimals: baseDec, supply: supplyRaw.toString(),
    startMcap: mcap(cfg.sqrtStartPrice), graduationMcap: mcap(migSqrt), threshold: cfg.migrationQuoteThreshold.toString(),
    fee: { mode: bf.baseFeeMode, startBps: cliff / 1e5, endBps: bf.baseFeeMode === 2 ? null : calculateFeeSchedulerEndingBaseFeeBps(cliff, bf.firstFactor, Number(bf.secondFactor.toString()), Number(bf.thirdFactor.toString()), bf.baseFeeMode), periods: bf.firstFactor, periodLength: Number(bf.secondFactor.toString()), dynamic: own ? !!cfg.poolFees.dynamicFee : !!cfg.poolFees.dynamicFee?.initialized, collect: cfg.collectFeeMode, creatorPct: cfg.creatorTradingFeePercentage, firstSwapMinFee: !!cfg.enableFirstSwapWithMinFee },
    activation: cfg.activationType,
    migration: { option: cfg.migrationOption, feeOption: cfg.migrationFeeOption, feePct: own ? cfg.migrationFee.feePercentage : cfg.migrationFeePercentage, creatorFeePct: own ? cfg.migrationFee.creatorFeePercentage : cfg.creatorMigrationFeePercentage, poolFeeBps: own ? cfg.migratedPoolFee.poolFeeBps : cfg.migratedPoolFeeBps, poolCollect: own ? cfg.migratedPoolFee.collectFeeMode : cfg.migratedCollectFeeMode },
    lp: { partnerLocked: cfg.partnerPermanentLockedLiquidityPercentage, partner: cfg.partnerLiquidityPercentage, creatorLocked: cfg.creatorPermanentLockedLiquidityPercentage, creator: cfg.creatorLiquidityPercentage, partnerVesting: vest(cfg.partnerLiquidityVestingInfo), creatorVesting: vest(cfg.creatorLiquidityVestingInfo) },
    vesting: { perPeriod: lv.amountPerPeriod.toString(), periods: lv.numberOfPeriod.toString(), cliffUnlock: lv.cliffUnlockAmount.toString(), frequency: lv.frequency.toString(), cliff: lv.cliffDurationFromMigrationTime.toString() },
    authority: cfg.tokenUpdateAuthority, poolCreationFee: cfg.poolCreationFee.toString(),
    // transferFeeWho: 0 partner, 1 creator. transferFeeAfter (graduation): 0 fixed, 1 removed, 2 creator can change, 3 partner can change.
    transferFeeBps: tf?.transferFeeBasisPoints || null, transferFeeWho: tf?.withheldAuthority ?? null, transferFeeAfter: tf?.migratedTransferFeeAuthorityOption ?? null,
    partner: own ? null : cfg.feeClaimer.toBase58(),
    leftover: (left > 0n ? left : 0n).toString(), leftoverReceiver: own ? null : cfg.leftoverReceiver.toBase58(),
  };
}

// Owner's decision (review 5 B1): no launch when 20% or more of the supply goes to someone other than the wallet at
// graduation. d = describe(); null when the launch may go ahead.
export function leftoverRefusal(d, wallet) {
  const left = BigInt(d.leftover || "0"), supply = BigInt(d.supply), to = d.leftoverReceiver;
  if (!to || to === wallet || supply === 0n || left * 5n < supply) return null;
  return `We won't launch on this config: ${Number((left * 10_000n) / supply) / 100}% of your coin's supply goes to ${to.slice(0, 4)}…${to.slice(-4)} when it graduates, not to you.`;
}

// ---------- the allowlist: every tx we hand out goes through this ----------
const CB = ComputeBudgetProgram.programId.toBase58(), ATA_P = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), SYS = SystemProgram.programId.toBase58();
const TOKEN = TOKEN_PROGRAM_ID.toBase58(), TOKEN22 = TOKEN_2022_PROGRAM_ID.toBase58();
const ata = (mint, owner, program) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true, new PublicKey(program)).toBase58();
const walletAta = (mint, wallet) => [TOKEN, TOKEN22].map((p) => ata(mint, wallet, p));
export const claimWsol = async (wallet) => (await PublicKey.createWithSeed(new PublicKey(wallet), CLAIM_WSOL_SEED, TOKEN_PROGRAM_ID)).toBase58();

// exp = { signers: [...extra signer keys], kind: "create"|"claim", config?, mint?, seed? (claim WSOL account) }
function ixOk(program, data, keys, wallet, exp) {
  if (program === CB) return data[0] === 2 && data.length === 5; // SetComputeUnitLimit only
  if (program === ATA_P) return data.length <= 1 && (data[0] ?? 0) <= 1 && keys[0] === wallet && keys[2] === wallet; // Create(Idempotent) of the wallet's own account, wallet pays
  if (program === TOKEN || program === TOKEN22) {
    if (data[0] === 17) return true; // SyncNative
    if (data[0] === 9) return keys[1] === wallet && keys[2] === wallet; // CloseAccount back to the wallet
    if (data[0] === 18) return exp.kind === "claim" && keys[0] === exp.seed && keys[1] === NATIVE_MINT.toBase58() && data.length === 33 && new PublicKey(data.subarray(1)).toBase58() === wallet; // InitializeAccount3 of the claim's WSOL account
    return false;
  }
  if (program === SYS) {
    const op = data.length >= 4 ? data.readUInt32LE(0) : -1;
    if (op === 2) return data.length === 12 && keys[0] === wallet && (walletAta(NATIVE_MINT, wallet).includes(keys[1]) || (exp.kind === "claim" && keys[1] === exp.seed)); // Transfer: wrap SOL / rent for the claim account
    if (op === 9) return exp.kind === "claim" && keys[0] === exp.seed && keys[1] === wallet; // AllocateWithSeed of the claim account
    return false;
  }
  if (program !== DBC) return false;
  const n = ixName(data);
  if (!n || !KINDS[exp.kind].has(n)) return false;
  if (n === "createConfig2") return keys[0] === exp.config && keys[1] === wallet && keys[2] === wallet && keys[4] === wallet;
  if (n === "poolSpl") return keys[0] === exp.config && keys[2] === wallet && keys[3] === exp.mint && keys[10] === wallet;
  if (n === "pool2022") return keys[0] === exp.config && keys[2] === wallet && keys[3] === exp.mint && keys[8] === wallet;
  if (n === "swap") return keys[1] === exp.config && keys[7] === exp.mint && keys[9] === wallet && walletAta(exp.mint, wallet).includes(keys[4]) && walletAta(keys[8], wallet).includes(keys[3]) && keys[12] === DBC; // no referral account
  if (n === "claimCreator") return keys[8] === wallet && walletAta(keys[6], wallet).includes(keys[2]) && (keys[3] === exp.seed || walletAta(keys[7], wallet).includes(keys[3]));
  if (n === "claimPartner") return keys[9] === wallet && walletAta(keys[7], wallet).includes(keys[3]) && (keys[4] === exp.seed || walletAta(keys[8], wallet).includes(keys[4]));
  return false;
}
// Fails closed: fee payer is the wallet, signers exactly wallet + exp.signers, every instruction one we build, no lookup tables.
export function checkTx(b64, wallet, exp) {
  const fail = (why) => { throw new HttpError(500, "We built a transaction we couldn't check. Nothing was sent.", why); };
  const s = signersOf(b64), want = [wallet, ...(exp.signers || [])];
  if (s[0] !== wallet || s.length !== want.length || !want.every((k) => s.includes(k))) fail(`signers ${s.join(",")} want ${want.join(",")}`);
  const m = VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message;
  if (m.addressTableLookups?.length) fail("luts");
  const k = m.staticAccountKeys.map((x) => x.toBase58());
  const badIx = m.compiledInstructions.findIndex((ix) => !ixOk(k[ix.programIdIndex], Buffer.from(ix.data), ix.accountKeyIndexes.map((i) => k[i]), wallet, exp));
  if (badIx >= 0) fail(`ix ${badIx} ${k[m.compiledInstructions[badIx].programIdIndex]}`);
}

// ---------- chain helpers ----------
const clientFor = (env) => new DynamicBondingCurveClient(new Connection(rpcUrl(env), "confirmed"), "confirmed");
const blockhash = async (env) => (await rpcCall(env, "getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
// Simulates with sigVerify off; { problem, cost } where cost = lamports the wallet would spend. (Same as src/launch.js.)
async function simulate(env, b64, wallet) {
  const [bal, sim] = await Promise.all([
    rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }]),
    rpcCall(env, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }]),
  ]);
  const v = sim.value, post = v.accounts?.[0]?.lamports;
  const cost = !v.err && post != null ? BigInt(bal.value) - BigInt(post) : null;
  return { problem: dbcProblem(v.err, v.logs || []), cost: cost != null && cost >= 0n ? String(cost) : null }; // < 0: SOL arrived between the two reads
}
export function dbcProblem(err, logs = []) {
  if (!err) return null;
  const all = JSON.stringify(err) + " " + logs.join(" ");
  if (/ExceededSlippage|exceeded ?slippage/i.test(all)) return "The price moved more than your slippage allows. Try again or raise the slippage.";
  if (/insufficient funds/i.test(all) && /Token/.test(all)) return "Not enough of the pair token in your wallet for the dev buy. Lower it or add more.";
  if (/PoolIsCompleted|NotEnoughLiquidity/i.test(all)) return "That dev buy is bigger than the whole curve. Lower it.";
  return simProblem(err, logs);
}
const jup = (env, ids) => fetch(`https://api.jup.ag/tokens/v2/search?query=${ids.join(",")}`, { headers: { accept: "application/json", ...(env.JUP_API_KEY ? { "x-api-key": env.JUP_API_KEY } : {}) }, signal: AbortSignal.timeout(8_000) })
  .then((r) => (r.ok ? r.json() : null)).catch(() => null);
const metaCache = new Map(); // mint -> { t, at }, 1 h per isolate. Display only (symbol, name, icon); amounts never come from here.
async function names(env, ids) {
  const out = new Map(), miss = ids.filter((id) => { const c = metaCache.get(id); if (c && Date.now() - c.at < 3_600_000) { out.set(id, c.t); return false; } return true; });
  for (let i = 0; i < miss.length; i += 20) {
    const got = await jup(env, miss.slice(i, i + 20));
    if (!Array.isArray(got)) break;
    for (const t of got) if (t?.id) { const r = { symbol: t.symbol, name: t.name, icon: t.icon || null }; out.set(t.id, r); metaCache.set(t.id, { t: r, at: Date.now() }); }
  }
  return out;
}
// A pair token as the page shows it: decimals, program and wallet scale from chain; name from Jupiter. 400 if unusable.
async function quoteInfo(env, conn, mint) {
  let key; try { key = new PublicKey(mint); } catch { throw bad("That isn't a valid token address."); }
  const info = await conn.getAccountInfo(key).catch((e) => { throw new HttpError(502, "Couldn't reach Solana. Try again in a moment.", `quoteInfo: ${e?.message || e}`); });
  if (!info) throw bad("There's no token at that address.");
  if (!info.owner.equals(TOKEN_PROGRAM_ID) && !info.owner.equals(TOKEN_2022_PROGRAM_ID)) throw bad("That address isn't a token.");
  if (mint === "9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP") throw bad("Use SOL, not Token-2022 wrapped SOL.");
  let decoded; try { decoded = unpackMint(key, info, info.owner); } catch { throw bad("That address isn't a token."); }
  const sc = scaleOf(decoded);
  if (!sc) throw bad("Couldn't read how wallets count this token, so it can't be a pair here.");
  const meta = mint === SOL_MINT ? { symbol: "SOL", name: "Solana" } : mint === USDC ? { symbol: "USDC", name: "USD Coin" } : (await names(env, [mint])).get(mint);
  return { mint, symbol: meta?.symbol || `${mint.slice(0, 4)}…`, name: meta?.name || null, icon: meta?.icon || null, decimals: decoded.decimals, program: info.owner.toBase58(), scale: sc.scale, scaleNext: sc.next, decoded };
}
const pub = ({ decoded, ...q }) => q; // a quote without the raw mint, for JSON
async function tokenBalance(env, wallet, q) {
  if (q.mint === SOL_MINT) return BigInt((await rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }])).value);
  const v = (await rpcCall(env, "getMultipleAccounts", [[ata(q.mint, wallet, q.program)], { encoding: "base64", commitment: "confirmed" }])).value[0];
  if (!v || v.owner !== q.program) return 0n;
  const d = Buffer.from(v.data[0], "base64");
  return d.length >= 72 ? d.readBigUInt64LE(64) : 0n;
}
// The first buy's tokens, from the config as the pool will be right after it's made. 400 with plain words if it can't buy.
export function firstBuy(cfg, amountIn, slippageBps, { quoteTokenFlag, quoteMint, currentEpoch, baseTransferFeeBps } = {}) {
  if (amountIn === 0n) return { amount: 0n, tokens: 0n, min: 0n };
  if (amountIn >= BigInt(cfg.migrationQuoteThreshold.toString())) throw bad("That dev buy would buy the whole curve. Lower it below the graduation amount.");
  let q;
  try { q = getQuoteFromInputAmount({ config: cfg, swapBaseForQuote: false, amountIn: new BN(amountIn.toString()), eligibleForFirstSwapWithMinFee: !!cfg.enableFirstSwapWithMinFee, quoteTokenFlag, quoteMint, currentEpoch, baseTransferFeeBasisPoints: baseTransferFeeBps }); }
  catch (e) { throw bad(/AmountIsZero|zero/i.test(e?.message) ? "That dev buy is too small to buy any tokens." : /liquidity|complete/i.test(e?.message) ? "That dev buy is bigger than the whole curve. Lower it." : `Couldn't work out that dev buy (${String(e?.message).slice(0, 100)}).`); }
  const tokens = BigInt(q.excludedTransferFeeAmountOut.toString());
  if (tokens <= 0n) throw bad("That dev buy is too small to buy any tokens.");
  // Trading fee (creator + partner) plus Meteora's cut; in the pair token when the config takes fees in it, else in the coin.
  const fee = BigInt(q.tradingFee.toString()) + BigInt(q.protocolFee.toString()) + BigInt((q.referralFee ?? 0).toString());
  return { amount: amountIn, tokens, min: minOut(tokens, slippageBps), fee, feeInQuote: cfg.collectFeeMode === 0 };
}

async function readMeta(env, origin, uri) {
  const id = mediaId(uri, origin);
  const obj = id && (await env.MEDIA.get(id));
  if (!obj || obj.httpMetadata?.contentType !== "application/json") throw bad("Save the coin details first (the metadata link isn't ours).");
  return obj.json();
}
const freshKey = (v, what, taken) => {
  const a = addr(v, what);
  if (taken.includes(a) || !PublicKey.isOnCurve(new PublicKey(a).toBytes())) throw bad(`That ${what} can't be used. Reload the page.`);
  return a;
};
const ser = (tx) => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
const sdkErr = (e, what) => {
  if (e instanceof HttpError) return e;
  const m = String(e?.message || "");
  if (/token badge/i.test(m)) return bad("Meteora doesn't accept this token as a pair yet (it needs a token badge).");
  if (/transfer fee/i.test(m)) return bad("This pair token charges a transfer fee. Use a pair without one, or a Token-2022 coin with the compounding graduated fee.");
  if (/transfer hook|TransferHook/i.test(m)) return bad("This config uses a transfer hook. We don't build those launches.");
  if (/deprecated|not allowed|cannot use/i.test(m)) return bad("This config uses options Meteora no longer allows for new coins (old DAMM v1 or rate-limiter fees). Pick another config.");
  return configRefusal(e) ? bad(configRefusal(e)) : new HttpError(502, `Couldn't build the ${what}. Try again in a moment.`, `${what}: ${m}`);
};

// Fetch an existing config as the launch needs it. 400 if it can't take new coins here.
async function existingConfig(env, client, address) {
  let got;
  try { got = await client.state.getPoolConfigWithKind(new PublicKey(address)); }
  catch (e) { throw new HttpError(502, "Couldn't read that config from Solana. Try again in a moment.", `config: ${e?.message}`); }
  if (!got) throw bad("There's no Meteora DBC config at that address.");
  if (got.transferHookConfig) throw bad("This config uses a transfer hook. We don't build those launches.");
  const cfg = got.poolConfig;
  if (cfg.migrationOption === 0 || cfg.poolFees.baseFee.baseFeeMode === 2) throw bad("This config uses options Meteora no longer allows for new coins (old DAMM v1 or rate-limiter fees). Pick another config.");
  if (cfg.tokenUpdateAuthority >= 3) throw bad("This config gives someone the coin's mint authority. We don't launch on those.");
  return cfg;
}

const MAX_CONFIGS = 50; // partner configs read per claim (each is one more pool lookup)
// Configs by key, decoded one by one so one odd account can't break the rest: key -> { cfg, hook } (missing = not a DBC config).
async function readConfigs(client, keys) {
  const out = new Map(), coder = client.program.coder.accounts;
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100), infos = await client.connection.getMultipleAccountsInfo(part.map((k) => new PublicKey(k)));
    infos.forEach((a, j) => {
      if (!a || a.owner.toBase58() !== DBC) return;
      try { out.set(part[j], { cfg: coder.decode("poolConfig", a.data), hook: false }); return; } catch {}
      try { out.set(part[j], { cfg: coder.decode("configWithTransferHook", a.data).config, hook: true }); } catch {}
    });
  }
  return out;
}

// ---------- routes ----------
export async function dbc(req, env, url, { body, limited, refuseBlocked, json }) {
  const path = url.pathname, method = req.method;

  // An existing config: what it sets, plus a dev-buy estimate. { ok, config, quote, buy? } or { ok: false, reason }.
  if (path === "/api/dbc/config" && method === "GET") {
    await limited(env, req, "dbc-quote");
    const address = addr(url.searchParams.get("address") || "", "config address"), client = clientFor(env);
    let cfg, q;
    try { cfg = await existingConfig(env, client, address); q = await quoteInfo(env, client.connection, cfg.quoteMint.toBase58()); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return json({ ok: false, reason: e.message }); throw e; }
    const amount = url.searchParams.get("amount");
    const buy = amount ? firstBuy(cfg, raw(amount, "The dev buy"), 0, { quoteTokenFlag: cfg.quoteTokenFlag }) : null;
    return json({ ok: true, address, partner: cfg.feeClaimer.toBase58(), config: describe(cfg, q.decimals), quote: pub(q), buy: buy && { amount: buy.amount.toString(), tokens: buy.tokens.toString(), fee: String(buy.fee ?? 0n), feeInQuote: buy.feeInQuote ?? true } }, 200, { "cache-control": "public, max-age=30" });
  }

  // A pair token for "my own curve": { ok, ...quote } or { ok: false, reason }.
  if (path === "/api/dbc/quote-mint" && method === "GET") {
    await limited(env, req, "dbc-quote");
    const mint = addr(url.searchParams.get("mint") || "", "token address");
    try { return json({ ok: true, ...pub(await quoteInfo(env, clientFor(env).connection, mint)) }); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return json({ ok: false, reason: e.message }); throw e; }
  }

  // "My own curve" preview: the config these settings make, plus a dev-buy estimate. No transaction.
  if (path === "/api/dbc/preview" && method === "POST") {
    await limited(env, req, "dbc-quote");
    const b = await body(req), wallet = b.wallet ? addr(b.wallet, "wallet") : SOL_MINT; // any non-default key: the preview only checks the maths
    const q = await quoteInfo(env, clientFor(env).connection, addr(b.spec?.quoteMint || SOL_MINT, "pair token"));
    const spec = parseSpec(b.spec, q), cfg = buildConfig(spec, q, wallet);
    const buy = b.amount ? firstBuy(cfg, raw(b.amount, "The dev buy"), 0, { quoteTokenFlag: q.program === TOKEN22 ? 1 : 0, baseTransferFeeBps: spec.transferFee?.transferFeeBasisPoints }) : null;
    return json({ config: describe(cfg, q.decimals), quote: pub(q), buy: buy && { amount: buy.amount.toString(), tokens: buy.tokens.toString(), fee: String(buy.fee ?? 0n), feeInQuote: buy.feeInQuote ?? true } });
  }

  if (path === "/api/dbc/build" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "dbc-build");
    if (!env.MEDIA) throw new HttpError(503, "Coin uploads aren't set up here.");
    const b = await body(req);
    const wallet = addr(b.wallet, "wallet"), mint = freshKey(b.mint, "coin address", [wallet]);
    const own = b.mode === "own";
    if (!own && b.mode !== "config") throw bad("Pick a config or your own curve.");
    const configKey = own ? freshKey(b.configKey, "config key", [wallet, mint]) : addr(b.config, "config address");
    const name = text(b.name, "name", 32), symbol = text(b.symbol, "ticker", 10, true);
    const slippageBps = b.slippageBps == null ? 100 : int(b.slippageBps, "Slippage (bps)", 0, 5000);
    const devBuy = raw(String(b.devBuy ?? "0"), "The dev buy");
    if (typeof b.uri !== "string") throw bad("Save the coin details first.");
    const meta = await readMeta(env, url.origin, b.uri);
    if (meta.name !== name || meta.symbol !== symbol) throw bad("The name or ticker changed since the details were saved. Save them again.");

    const client = clientFor(env), conn = client.connection, W = new PublicKey(wallet), M = new PublicKey(mint), C = new PublicKey(configKey);
    let cfg, q, spec = null;
    if (own) { q = await quoteInfo(env, conn, addr(b.spec?.quoteMint || SOL_MINT, "pair token")); spec = parseSpec(b.spec, q); cfg = buildConfig(spec, q, wallet); }
    else { cfg = await existingConfig(env, client, configKey); q = await quoteInfo(env, conn, cfg.quoteMint.toBase58()); }
    const epoch = devBuy > 0n ? (await rpcCall(env, "getEpochInfo", [{ commitment: "confirmed" }]).catch(() => null))?.epoch : undefined;
    const fb = firstBuy(cfg, devBuy, slippageBps, { quoteTokenFlag: own ? (q.program === TOKEN22 ? 1 : 0) : cfg.quoteTokenFlag, quoteMint: q.decoded, currentEpoch: epoch, baseTransferFeeBps: spec?.transferFee?.transferFeeBasisPoints });
    const settings = describe(cfg, q.decimals);
    const summary = { mode: b.mode, name, symbol, uri: b.uri, mint, config: configKey, quote: pub(q), devBuyAmount: devBuy.toString(), tokens: fb.tokens.toString(), minTokens: fb.min.toString(), devBuyFee: String(fb.fee ?? 0n), devBuyFeeInQuote: fb.feeInQuote ?? true, slippageBps, costLamports: null, settings };
    const refused = leftoverRefusal(settings, wallet);
    if (refused) return json({ transactions: [], problem: null, refused, summary }); // nothing to sign; the page shows why with the settings
    if (devBuy > 0n) {
      const have = await tokenBalance(env, wallet, q);
      if (q.mint !== SOL_MINT && have < devBuy) throw bad(`Your wallet holds ${unitsText(scaledRaw(have, q.scale), q.decimals)} ${q.symbol}; this dev buy needs ${unitsText(scaledRaw(devBuy, q.scale), q.decimals)}. Lower it or add more.`);
    }
    const pool = { name, symbol, uri: b.uri, poolCreator: W, baseMint: M };
    const firstBuyParam = devBuy > 0n ? { buyer: W, buyAmount: new BN(devBuy.toString()), minimumAmountOut: new BN(fb.min.toString()), referralTokenAccount: null } : undefined;
    let configIxs = [], poolIxs;
    try {
      if (own) {
        const r = await client.partner.createConfigAndPoolWithFirstBuy({ ...cfg, config: C, feeClaimer: W, leftoverReceiver: W, quoteMint: new PublicKey(q.mint), payer: W, preCreatePoolParam: pool, firstBuyParam, transferFeeParameters: spec.transferFee });
        configIxs = r.createConfigTx.instructions; poolIxs = r.createPoolWithFirstBuyTx.instructions;
      } else poolIxs = (await client.creator.createPoolWithFirstBuy({ createPoolParam: { ...pool, payer: W, config: C }, firstBuyParam })).instructions;
    } catch (e) { throw sdkErr(e, "launch"); }

    // One tx when it fits (no compute-budget ix: the default limit covers the ~191k CU measured); else the config
    // first, then pool + first buy together, so nobody can buy between the pool and the dev buy.
    const hash = await blockhash(env), pre = (n) => [ComputeBudgetProgram.setComputeUnitLimit({ units: n })];
    const exp = { kind: "create", config: configKey, mint };
    let txs, probe = null;
    const one = trySerialize([...configIxs, ...poolIxs], wallet, hash);
    if (one != null) txs = [{ tx: one, sign: own ? ["config", "mint"] : ["mint"] }];
    else if (own) {
      const a = trySerialize(configIxs, wallet, hash), p = trySerialize([...pre(400_000), ...poolIxs], wallet, hash) ?? trySerialize(poolIxs, wallet, hash);
      if (a == null || p == null) throw bad("That's too much text to fit in a transaction. Shorten the name or ticker.");
      txs = [{ tx: a, sign: ["config"] }, { tx: p, sign: ["mint"], after: true }];
      probe = trySerialize([...configIxs, poolIxs[0]], wallet, hash); // config + pool without the buy: tests the pool before anything is sent
    } else throw bad("That's too much text to fit in a transaction. Shorten the name or ticker.");
    for (const t of txs) checkTx(t.tx, wallet, { ...exp, signers: t.sign.map((s) => (s === "config" ? configKey : mint)) });
    if (probe) checkTx(probe, wallet, { ...exp, signers: [configKey, mint] });

    const sim = await simulate(env, probe || txs[0].tx, wallet);
    let problem = sim.problem;
    if (!problem && txs.length > 1 && q.mint === SOL_MINT && sim.cost != null) {
      const bal = BigInt((await rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }])).value), need = BigInt(sim.cost) + devBuy + SPLIT_SOL_MARGIN;
      if (bal < need) problem = `Keep at least ${unitsText(need, 9)} SOL in your wallet: the launch, the dev buy and their accounts and fees need it.`;
    }
    return json({
      transactions: txs, problem,
      summary: { ...summary, costLamports: sim.cost, ...(txs.length > 1 ? { costCovers: "step 1 only: dbc_launch_check (the check before step 2) gives step 2's cost" } : {}) },
    });
  }

  // Test-run the pool + first buy once the config landed (own curve, two transactions). Signers + allowlist first.
  if (path === "/api/dbc/check" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "dbc-build");
    const b = await body(req);
    const wallet = addr(b.wallet, "wallet"), mint = addr(b.mint, "coin address"), config = addr(b.config, "config address");
    if (typeof b.transaction !== "string" || b.transaction.length > 2000) throw bad("That isn't a transaction.");
    try { checkTx(b.transaction, wallet, { kind: "create", config, mint, signers: [mint] }); } catch { throw bad("That isn't a transaction this page made for your wallet."); }
    // The build's figure only prices step 1, so the real cost of step 2 (pool, dev buy, accounts) comes from here.
    const sim = await simulate(env, b.transaction, wallet);
    return json({ problem: sim.problem, costLamports: sim.cost });
  }

  // Trading fees owed to this wallet as a pool's creator or as its config's partner (fee claimer).
  // b.configs: config keys the page stored at launch, read first so they are never crowded out (review 5 S2).
  if (path === "/api/dbc/claim" && method === "POST") {
    await limited(env, req, "dbc-claim");
    const b = await body(req), wallet = addr(b.wallet, "wallet"), client = clientFor(env);
    const stored = (Array.isArray(b.configs) ? b.configs : []).slice(0, MAX_CONFIGS).map((k) => addr(k, "config address"));
    let rows, more = false, skipped = 0;
    try {
      const [mine, owned] = await Promise.all([client.state.getPoolsByCreator(wallet), client.state.getPoolConfigsByOwner(wallet)]);
      const cfgs = await readConfigs(client, [...new Set([...stored, ...owned.map((c) => c.publicKey.toBase58()), ...mine.map((p) => p.account.poolState.config.toBase58())])]);
      // Plain configs naming the wallet as partner, stored ones first. Transfer-hook configs can't be claimed here.
      const ours = [...new Set([...stored, ...owned.map((c) => c.publicKey.toBase58())])].filter((k) => cfgs.get(k) && !cfgs.get(k).hook && cfgs.get(k).cfg.feeClaimer.toBase58() === wallet);
      more = ours.length > MAX_CONFIGS;
      const partner = (await Promise.all(ours.slice(0, MAX_CONFIGS).map((k) => client.state.getPoolsByConfig(new PublicKey(k))))).flat();
      rows = [
        ...mine.map((p) => ({ p, role: "creator", base: p.account.poolState.creatorBaseFee, quote: p.account.poolState.creatorQuoteFee })),
        ...partner.map((p) => ({ p, role: "partner", base: p.account.poolState.partnerBaseFee, quote: p.account.poolState.partnerQuoteFee })),
      ].map((r) => ({ ...r, c: cfgs.get(r.p.account.poolState.config.toBase58()) })).filter((r) => r.c && (r.base.gtn(0) || r.quote.gtn(0)));
      skipped = rows.filter((r) => r.c.hook).length;
      rows = rows.filter((r) => !r.c.hook).map((r) => ({ ...r, cfg: r.c.cfg }));
    } catch (e) { throw new HttpError(502, "Couldn't read your Meteora fees from Solana. Try again in a moment.", `dbc claim: ${e?.message}`); }
    const quotes = new Map();
    for (const m of new Set(rows.map((r) => r.cfg.quoteMint.toBase58()))) { try { quotes.set(m, pub(await quoteInfo(env, client.connection, m))); } catch {} }
    const meta = await names(env, [...new Set(rows.map((r) => r.p.account.poolState.baseMint.toBase58()))]);
    const out = rows.filter((r) => quotes.has(r.cfg.quoteMint.toBase58())).slice(0, 10).map((r) => {
      const baseMint = r.p.account.poolState.baseMint.toBase58(), m = meta.get(baseMint);
      return { pool: r.p.publicKey.toBase58(), role: r.role, baseMint, symbol: m?.symbol || `${baseMint.slice(0, 4)}…`, icon: m?.icon || null, baseDecimals: r.cfg.tokenDecimal, base: r.base.toString(), quoteAmount: r.quote.toString(), quote: quotes.get(r.cfg.quoteMint.toBase58()) };
    });
    if (!b.build) return json({ pools: out, more, skipped });
    refuseBlocked(env, req);
    if (!out.length) throw bad("There are no Meteora trading fees to claim yet.");
    // Each pool built and test-run on its own: one that fails is listed with its reason, the rest still go out (S3).
    const W = new PublicKey(wallet), hash = await blockhash(env), seed = await claimWsol(wallet), ok = [], txs = [], failed = [];
    for (const r of out) {
      const args = { payer: W, pool: new PublicKey(r.pool), maxBaseAmount: new BN(r.base), maxQuoteAmount: new BN(r.quoteAmount) };
      let problem;
      try {
        const tx = r.role === "creator" ? await client.creator.claimCreatorTradingFee({ ...args, creator: W }) : await client.partner.claimPartnerTradingFee({ ...args, feeClaimer: W });
        const b64 = trySerialize(tx.instructions, wallet, hash);
        if (b64 == null) throw new HttpError(500, "Couldn't fit the claim into a transaction.");
        checkTx(b64, wallet, { kind: "claim", seed, signers: [] });
        problem = (await simulate(env, b64, wallet)).problem;
        if (!problem) { ok.push(r); txs.push(b64); }
      } catch (e) { const h = sdkErr(e, "claim"); problem = h.status === 400 ? h.message : h.status === 500 ? "We built a claim we couldn't check." : "Couldn't build this claim right now."; }
      if (problem) failed.push({ pool: r.pool, symbol: r.symbol, problem });
    }
    return json({ pools: ok, transactions: txs, failed, problem: txs.length ? null : failed[0]?.problem || null });
  }

  throw new HttpError(404, "Not found.");
}
