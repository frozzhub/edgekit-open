// Raydium LaunchLab: launch a coin on a LaunchLab bonding curve (Raydium or LetsBonk platform), optional dev buy
// in the same transaction, and creator-fee claims. Instructions are built here from the SDK's layouts
// (@raydium-io/raydium-sdk-v2 0.2.87-alpha, src/raydium/launchpad): the SDK itself pulls axios, Decimal and the
// whole Raydium client into the bundle and calls Raydium's API on every create. Non-custodial: the wallet pays
// and signs; the mint key is made in the browser, we only see its public key.
import { PublicKey, TransactionInstruction, SystemProgram, ComputeBudgetProgram, VersionedTransaction, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createCloseAccountInstruction, unpackMint, getTransferFeeConfig } from "@solana/spl-token";
import { HttpError, addr } from "./http.js";
import { rpcCall, SOL_MINT } from "./rpc.js";
import { trySerialize, assertSigners, scaleOf, scaledRaw, unitsText, simProblem, mediaId, nameSymbol } from "./launch.js";

// ---------- program constants (SDK common/programId.ts, launchpad/pda.ts, launchpad/instrument.ts) ----------
export const PROGRAM = new PublicKey("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
const METADATA = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const disc = (a) => Buffer.from(a);
export const IX = {
  initializeV2: disc([67, 153, 175, 39, 218, 16, 38, 32]),
  initializeWithToken2022: disc([37, 190, 126, 222, 44, 154, 171, 17]),
  buyExactIn: disc([250, 234, 13, 123, 213, 156, 19, 236]),
  createVestingAccount: disc([129, 178, 2, 13, 217, 172, 230, 218]),
  claimCreatorFee: disc([26, 97, 138, 203, 132, 171, 141, 252]),
};
// The two platforms raydium.io and letsbonk.fun launch through. Fees and settings are read from chain.
export const PLATFORMS = [
  { id: "4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4", label: "Raydium", site: "https://raydium.io/launchpad/token/?mint=" },
  { id: "FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1", label: "LetsBonk", site: "https://letsbonk.fun/token/" },
];
export const USD1 = "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB";
const LISTED = [SOL_MINT, USD1]; // the quotes Raydium's own launch API lists (launch-mint-v1.raydium.io/main/configs)
// Defaults from the SDK's LaunchpadPoolInitParam (the values raydium.io's "JustSendIt" launch uses).
export const DEFAULTS = { supply: 1_000_000_000_000_000n, totalSellA: 793_100_000_000_000n, raise: { [SOL_MINT]: 85_000_000_000n, [USD1]: 12_500_000_000n } };
export const DECIMALS = 6; // the program only accepts 6 (SDK Curve.checkParam)
const FEE_DEN = 1_000_000n;
const U64_MAX = 18_446_744_073_709_551_615n;
const MAX_SOL_BUY = 50_000_000_000n; // 50 SOL: our own cap, same as the pump.fun page
const MAX_PERIOD = 10n * 365n * 86_400n; // 10 years, our own sanity cap on cliff and unlock periods
const CU = 400_000;
export const MAX_TRANSFER_FEE_BPS = 500; // the program refuses more than 5% (InvalidInput at 501 bps, spike 2026-12-04)

const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const B = (s) => Buffer.from(s, "utf8");
export const ids = {
  auth: () => pda([B("vault_auth_seed")]),
  config: (mintB, curve = 0, index = 0) => pda([B("global_config"), mintB.toBuffer(), Buffer.from([curve]), u16le(index)]),
  pool: (mintA, mintB) => pda([B("pool"), mintA.toBuffer(), mintB.toBuffer()]),
  vault: (pool, mint) => pda([B("pool_vault"), pool.toBuffer(), mint.toBuffer()]),
  event: () => pda([B("__event_authority")]),
  platformVault: (platform, mintB) => pda([platform.toBuffer(), mintB.toBuffer()]),
  creatorVault: (creator, mintB) => pda([creator.toBuffer(), mintB.toBuffer()]),
  creatorFeeAuth: () => pda([B("creator_fee_vault_auth_seed")]),
  vesting: (pool, owner) => pda([B("pool_vesting"), pool.toBuffer(), owner.toBuffer()]),
  allowConfig: (platform, config) => pda([B("platform_allow_config"), platform.toBuffer(), config.toBuffer()]),
  curveRule: (platform, config) => pda([B("platform_curve_rule"), platform.toBuffer(), config.toBuffer()]),
  metadata: (mint) => PublicKey.findProgramAddressSync([B("metadata"), METADATA.toBuffer(), mint.toBuffer()], METADATA)[0],
};

// ---------- account decoders (offsets from the SDK's layout.ts; checked against it in test/launchlab.test.js) ----------
const pk = (b, o) => new PublicKey(b.subarray(o, o + 32)).toBase58();
const NONE = PublicKey.default.toBase58(); // 1111…1111: an unset key, nobody can sign for it
const u64 = (b, o) => b.readBigUInt64LE(o);
export const CONFIG_SIZE = 371, PLATFORM_SIZE = 944;
export function decodeConfig(b) {
  if (b.length !== CONFIG_SIZE) throw new Error("not a LaunchLab config");
  return { curveType: b[16], index: b.readUInt16LE(17), migrateFee: u64(b, 19), tradeFeeRate: u64(b, 27), maxShareFeeRate: u64(b, 35), minSupplyA: u64(b, 43), maxLockRate: u64(b, 51), minSellRateA: u64(b, 59), minMigrateRateA: u64(b, 67), minFundRaisingB: u64(b, 75), mintB: pk(b, 83) };
}
export function decodePlatform(b) {
  if (b.length !== PLATFORM_SIZE) throw new Error("not a LaunchLab platform");
  const str = (o, n) => b.subarray(o, o + n).toString("utf8").replace(/\0+$/, "");
  return { platformScale: u64(b, 80), creatorScale: u64(b, 88), burnScale: u64(b, 96), feeRate: u64(b, 104), name: str(112, 64), cpConfigId: pk(b, 688), creatorFeeRate: u64(b, 720), transferFeeAuth: pk(b, 728), platformVestingScale: u64(b, 792), cpCreator: pk(b, 800), restrictGlobalConfig: b[832], restrictCurveParam: b[833] };
}
// Raydium CPMM AmmConfig (SDK raydium/cpmm/layout.ts CpmmConfigInfoLayout): the pool a CPMM migration lands in.
export function decodeCpmmConfig(b) {
  if (b.length < 124) throw new Error("not a CPMM config");
  return { tradeFeeRate: u64(b, 12), creatorFeeRate: u64(b, 108) };
}

// ---------- curve maths (exact, BigInt; SDK launchpad/curve/constantProductCurve.ts and curve.ts) ----------
const cdiv = (a, b) => (a === 0n ? 0n : (a + b - 1n) / b);
export function isqrt(n) {
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n)))); // close guess, then Newton fixes the last bits
  for (;;) { const y = (x + n / x) >> 1n; if (y >= x) { while (x * x > n) x--; while ((x + 1n) * (x + 1n) <= n) x++; return x; } x = y; }
}
// Virtual reserves the program starts a constant-product curve at (getInitParam). Throws plain words.
export function initCurve({ supply, totalSellA, totalLocked, raise, migrateFee }) {
  const rest = supply - totalSellA - totalLocked, tf = raise - migrateFee;
  if (supply <= totalSellA || rest <= 0n) throw new HttpError(400, "The amount sold on the curve plus the locked amount must leave some supply for the pool.");
  if (tf <= 0n) throw new HttpError(400, "The raise target is too small.");
  const den = (tf * totalSellA) / rest - raise;
  if (den <= 0n) throw new HttpError(400, "That mix of supply, amount sold and raise target can't make a curve. Sell more on the curve or lower the raise.");
  const b = (raise * raise) / den;
  if (b === 0n) throw new HttpError(400, "That raise target is too small for this pair: the starting price would be 0."); // review 5, N2
  return { a: (tf * totalSellA * totalSellA) / rest / den, b };
}
// The config's limits (SDK Curve.checkParam), in plain words. p: { supply, totalSellA, totalLocked, raise }.
export function checkCurve(p, cfg, migrateType) {
  const pct = (r) => `${Number(r) / 10_000}%`;
  const minSupply = cfg.minSupplyA * 10n ** BigInt(DECIMALS);
  if (p.supply < minSupply) throw new HttpError(400, `The supply must be at least ${unitsText(minSupply, DECIMALS)} tokens.`);
  if (p.supply > U64_MAX) throw new HttpError(400, "That supply is too large.");
  if (p.totalLocked > (p.supply * cfg.maxLockRate) / FEE_DEN) throw new HttpError(400, `You can lock at most ${pct(cfg.maxLockRate)} of the supply.`);
  if (p.totalSellA < (p.supply * cfg.minSellRateA) / FEE_DEN) throw new HttpError(400, `At least ${pct(cfg.minSellRateA)} of the supply must be sold on the curve.`);
  if (p.raise < cfg.minFundRaisingB) throw new HttpError(400, "The raise target is below this pair's minimum.");
  if (p.raise > U64_MAX) throw new HttpError(400, "That raise target is too large.");
  const migrate = p.supply - p.totalSellA - p.totalLocked;
  if (migrate < (p.supply * cfg.minMigrateRateA) / FEE_DEN) throw new HttpError(400, `At least ${pct(cfg.minMigrateRateA)} of the supply must go to the pool at migration (supply minus sold minus locked).`);
  const lp = isqrt(migrate * p.raise);
  if (lp <= (migrateType === "amm" ? 10n ** BigInt(DECIMALS) : 100n)) throw new HttpError(400, "The pool this coin migrates to would be too small. Raise more or keep more supply for it.");
}
export const totalFeeRate = (r) => { const t = r.protocol + r.platform + r.creator; if (t >= FEE_DEN) throw new HttpError(400, "This platform's fees are out of range."); return t; };
// Token-2022 transfer fee withheld on a transfer of `amount` (the mint's fee: bps, capped at maxFee).
export const transferFee = (amount, tf) => (tf && tf.bps ? [cdiv(amount * BigInt(tf.bps), 10_000n), tf.maxFee].reduce((a, b) => (a < b ? a : b)) : 0n);
// Dev buy on the fresh curve: exact amount in, tokens out (Curve.buyExactIn with realA = realB = 0), then the slippage
// floor. Every division rounds against the buyer, like the program. tf = the new coin's transfer fee (Token-2022 only);
// tfB = the pair token's, taken off the input before the trading fee (SDK Curve.buyExactIn).
export function devBuyQuote(curve, amountB, rates, totalSellA, slippageBps, tf = null, tfB = null) {
  if (amountB === 0n) return { tokens: 0n, minTokens: 0n, fee: 0n };
  const inVault = amountB - transferFee(amountB, tfB), fee = cdiv(inVault * totalFeeRate(rates), FEE_DEN), inB = inVault - fee;
  const out = (inB * curve.a) / (curve.b + inB);
  if (out > totalSellA) throw new HttpError(400, "That dev buy would buy out the whole curve. Lower it.");
  const tokens = out - transferFee(out, tf);
  if (tokens <= 0n) throw new HttpError(400, "That dev buy is too small to buy any tokens.");
  return { tokens, minTokens: (tokens * BigInt(10_000 - slippageBps)) / 10_000n, fee };
}

// ---------- input validation (pure; tested) ----------
const RAW = /^\d{1,20}$/;
function raw(v, what) {
  if (typeof v !== "string" || !RAW.test(v)) throw new HttpError(400, `The ${what} must be a whole number of the smallest unit.`);
  const n = BigInt(v);
  if (n > U64_MAX) throw new HttpError(400, `The ${what} is too large.`);
  return n;
}
const int = (v, what, lo, hi) => { if (!Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, `The ${what} must be between ${lo} and ${hi}.`); return v; };
function text(v, what, max, { oneWord = false } = {}) { // same rules as the pump.fun page (src/launch.js)
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) throw new HttpError(400, `Add a ${what}.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new HttpError(400, `The ${what} has characters we can't use.`);
  if (oneWord && /\s/.test(t)) throw new HttpError(400, `The ${what} can't have spaces.`);
  if (new TextEncoder().encode(t).length > max) throw new HttpError(400, `The ${what} can be at most ${max} characters.`);
  return t;
}
// Every launch option. Raw amounts as strings; `cfg` = the quote's decoded global config.
export function validateLaunch(b, cfg, quoteMint) {
  const platform = PLATFORMS.find((p) => p.id === b?.platform);
  if (!platform) throw new HttpError(400, "Pick Raydium or LetsBonk as the platform.");
  const token2022 = !!b.token2022;
  // Both platforms' configs refuse AMM v4 today (MigrateTypeNotMatch, spike 2026-12-04): every coin moves to CPMM.
  if (b.migrateType != null && b.migrateType !== "cpmm") throw new HttpError(400, "LaunchLab only moves new coins to a CPMM pool now.");
  const migrateType = "cpmm";
  const creatorFeeOn = b.creatorFeeOn == null ? 0 : int(b.creatorFeeOn, "creator fee option", 0, 1); // 0 quote token only, 1 both tokens
  const p = {
    supply: raw(b.supply ?? String(DEFAULTS.supply), "supply"),
    totalSellA: raw(b.totalSellA ?? String(DEFAULTS.totalSellA), "amount sold on the curve"),
    raise: raw(b.raise ?? String(DEFAULTS.raise[quoteMint] ?? ""), "raise target"),
    totalLocked: raw(b.totalLocked ?? "0", "locked amount"),
  };
  const cliff = raw(b.cliff ?? "0", "cliff"), unlock = raw(b.unlock ?? "0", "unlock period");
  if (cliff > MAX_PERIOD || unlock > MAX_PERIOD) throw new HttpError(400, "Cliff and unlock periods can be at most 10 years here.");
  if (p.totalLocked === 0n && (cliff > 0n || unlock > 0n)) throw new HttpError(400, "Lock some supply to set a cliff or unlock period.");
  if (p.totalLocked > 0n && unlock === 0n) throw new HttpError(400, "Set an unlock period for the locked supply.");
  checkCurve(p, cfg, migrateType);
  const curve = initCurve({ ...p, migrateFee: cfg.migrateFee });
  let tf = null;
  if (token2022 && (b.transferFeeBps ?? 0) > 0) {
    tf = { bps: int(b.transferFeeBps, "transfer fee (basis points)", 1, MAX_TRANSFER_FEE_BPS), maxFee: raw(b.transferFeeMax ?? "", "maximum transfer fee") };
    if (tf.maxFee === 0n) throw new HttpError(400, "Set a maximum transfer fee above 0.");
  }
  const slippageBps = b.slippageBps == null ? 100 : int(b.slippageBps, "slippage (basis points)", 0, 5000);
  return { platform, migrateType, creatorFeeOn, token2022, tf, cliff, unlock, slippageBps, curve, ...p };
}

// ---------- instruction builders ----------
const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
const u64b = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const strb = (s) => { const d = Buffer.from(s, "utf8"), l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([l, d]); };
// initialize_v2 (SPL coin + Metaplex metadata) or initialize_with_token_2022 (Token-2022 coin, optional transfer fee).
export function createIx({ wallet, mintA, mintB, mintProgramB, configId, platformId, name, symbol, uri, v, allowConfig = null, curveRule = null }) {
  const pool = ids.pool(mintA, mintB);
  const head = Buffer.concat([Buffer.from([DECIMALS]), strb(name), strb(symbol), strb(uri)]);
  const curve = Buffer.concat([Buffer.from([0]), u64b(v.supply), u64b(v.totalSellA), u64b(v.raise), Buffer.from([v.migrateType === "amm" ? 0 : 1])]); // 0 = constant-product variant
  let tail = Buffer.concat([u64b(v.totalLocked), u64b(v.cliff), u64b(v.unlock), Buffer.from([v.creatorFeeOn])]);
  const keys = [meta(wallet, true, true), meta(wallet, false, false), meta(configId, false, false), meta(platformId, false, false), meta(ids.auth(), false, false), meta(pool, false, true), meta(mintA, true, true), meta(mintB, false, false), meta(ids.vault(pool, mintA), false, true), meta(ids.vault(pool, mintB), false, true)];
  if (v.token2022) {
    const fee = Buffer.alloc(10); if (v.tf) { fee.writeUInt16LE(v.tf.bps); fee.writeBigUInt64LE(v.tf.maxFee, 2); }
    tail = Buffer.concat([tail, Buffer.from([v.tf ? 1 : 0]), fee]);
    keys.push(meta(TOKEN_2022_PROGRAM_ID, false, false), meta(mintProgramB, false, false), meta(SystemProgram.programId, false, false), meta(ids.event(), false, false), meta(PROGRAM, false, false));
  } else {
    keys.splice(10, 0, meta(ids.metadata(mintA), false, true));
    keys.push(meta(TOKEN_PROGRAM_ID, false, false), meta(mintProgramB, false, false), meta(METADATA, false, false), meta(SystemProgram.programId, false, false), meta(SYSVAR_RENT_PUBKEY, false, false), meta(ids.event(), false, false), meta(PROGRAM, false, false));
  }
  if (allowConfig) keys.push(meta(allowConfig, false, false));
  if (curveRule) keys.push(meta(curveRule, false, false));
  return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat([v.token2022 ? IX.initializeWithToken2022 : IX.initializeV2, head, curve, tail]) });
}
export function buyIx({ wallet, mintA, mintB, mintProgramA, mintProgramB, configId, platformId, creator, amountB, minAmountA }) {
  const pool = ids.pool(mintA, mintB);
  const keys = [meta(wallet, true, true), meta(ids.auth(), false, false), meta(configId, false, false), meta(platformId, false, false), meta(pool, false, true),
    meta(getAssociatedTokenAddressSync(mintA, wallet, true, mintProgramA), false, true), meta(getAssociatedTokenAddressSync(mintB, wallet, true, mintProgramB), false, true),
    meta(ids.vault(pool, mintA), false, true), meta(ids.vault(pool, mintB), false, true), meta(mintA, false, false), meta(mintB, false, false),
    meta(mintProgramA, false, false), meta(mintProgramB, false, false), meta(ids.event(), false, false), meta(PROGRAM, false, false),
    meta(SystemProgram.programId, false, false), meta(ids.platformVault(platformId, mintB), false, true), meta(ids.creatorVault(creator, mintB), false, true)];
  return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat([IX.buyExactIn, u64b(amountB), u64b(minAmountA), u64b(0n)]) });
}
export function vestingIx({ wallet, mintA, mintB, share }) {
  const pool = ids.pool(mintA, mintB);
  return new TransactionInstruction({ programId: PROGRAM, keys: [meta(wallet, true, true), meta(wallet, false, true), meta(pool, false, true), meta(ids.vesting(pool, wallet), false, true), meta(SystemProgram.programId, false, false)], data: Buffer.concat([IX.createVestingAccount, u64b(share)]) });
}
export function claimIx({ wallet, mintB, mintProgramB }) {
  return new TransactionInstruction({ programId: PROGRAM, data: IX.claimCreatorFee, keys: [meta(wallet, true, true), meta(ids.creatorFeeAuth(), false, false), meta(ids.creatorVault(wallet, mintB), false, true), meta(getAssociatedTokenAddressSync(mintB, wallet, true, mintProgramB), false, true), meta(mintB, false, false), meta(mintProgramB, false, false), meta(SystemProgram.programId, false, false), meta(ASSOCIATED_TOKEN_PROGRAM_ID, false, false)] });
}
// Wrap `lamports` into the wallet's WSOL account for a SOL-paid step; closes it after only if we created it.
export function wrapIxs(wallet, lamports, wsolExists) {
  const ata = getAssociatedTokenAddressSync(NATIVE_MINT, wallet, true);
  return {
    pre: [createAssociatedTokenAccountIdempotentInstruction(wallet, ata, wallet, NATIVE_MINT), ...(lamports > 0n ? [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: ata, lamports }), createSyncNativeInstruction(ata)] : [])],
    post: wsolExists ? [] : [createCloseAccountInstruction(ata, wallet, wallet)],
  };
}

// ---------- transaction check (fails closed; same idea as checkTx in src/launch.js) ----------
const CB = ComputeBudgetProgram.programId.toBase58(), ATA_P = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), SYS = SystemProgram.programId.toBase58(), LL = PROGRAM.toBase58();
const TOKEN_PS = new Set([TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
const OURS = { create: [IX.initializeV2, IX.initializeWithToken2022, IX.buyExactIn, IX.createVestingAccount], claim: [IX.claimCreatorFee] };
const ataOf = (mint, wallet, program) => { try { return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(wallet), true, new PublicKey(program)).toBase58(); } catch { return null; } };
function llOk(d, keys, wallet) {
  if (d.equals(IX.createVestingAccount) || d.equals(IX.initializeV2) || d.equals(IX.initializeWithToken2022)) return keys[1] === wallet; // vesting beneficiary / coin creator
  // buy_exact_in: tokens to the wallet's own account, paid from its own, curve creator fee to its own vault
  if (d.equals(IX.buyExactIn)) return keys.length >= 18 && keys[5] === ataOf(keys[9], wallet, keys[11]) && keys[6] === ataOf(keys[10], wallet, keys[12]) && keys[17] === ids.creatorVault(new PublicKey(wallet), new PublicKey(keys[10])).toBase58();
  return true;
}
function ixOk(program, data, keys, wallet, kind) {
  if (program === LL) return keys[0] === wallet && OURS[kind].some((d) => data.subarray(0, 8).equals(d)) && llOk(data.subarray(0, 8), keys, wallet);
  if (program === CB) return data[0] === 2 && data.length === 5; // SetComputeUnitLimit only
  if (program === ATA_P) return data.length === 1 && data[0] === 1 && keys[0] === wallet && keys[2] === wallet; // CreateIdempotent, wallet pays and owns
  if (TOKEN_PS.has(program)) return data[0] === 17 || (data[0] === 9 && keys[1] === wallet && keys[2] === wallet); // SyncNative; CloseAccount back to the wallet
  if (program === SYS) return data.length === 12 && data.readUInt32LE(0) === 2 && keys[0] === wallet && keys[1] === getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(wallet), true).toBase58(); // wrap into own WSOL only
  return false;
}
// buy = { amountB, minA }: the only dev buy the tx may hold, with the quoted amounts; null skips the amount check.
export function checkTx(b64, wallet, extra = [], kind = "create", buy = null) {
  assertSigners(b64, wallet, extra);
  const m = VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message, k = m.staticAccountKeys.map((x) => x.toBase58());
  let bad = m.compiledInstructions.findIndex((ix) => !ixOk(k[ix.programIdIndex], Buffer.from(ix.data), ix.accountKeyIndexes.map((i) => k[i]), wallet, kind));
  if (buy && bad < 0) {
    const buys = m.compiledInstructions.filter((ix) => k[ix.programIdIndex] === LL && Buffer.from(ix.data).subarray(0, 8).equals(IX.buyExactIn)).map((ix) => Buffer.from(ix.data));
    if (buys.length !== (buy.amountB > 0n ? 1 : 0) || buys.some((d) => d.length !== 32 || d.readBigUInt64LE(8) !== buy.amountB || d.readBigUInt64LE(16) !== buy.minA)) bad = -2;
  }
  if (bad !== -1 || m.addressTableLookups?.length) throw new HttpError(500, "We built a transaction we couldn't check. Nothing was sent.", `launchlab ix ${bad} luts ${m.addressTableLookups?.length || 0}`);
}

// ---------- chain reads ----------
async function accounts(env, keys) {
  const v = []; let slot = 0;
  for (let i = 0; i < keys.length; i += 100) { const r = await rpcCall(env, "getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }]); v.push(...r.value); slot = r.context?.slot ?? slot; }
  return Object.assign(v.map((a) => (a ? { owner: a.owner, lamports: a.lamports, data: Buffer.from(a.data[0], "base64") } : null)), { slot });
}
const chainFail = (e, what) => { if (e instanceof HttpError) throw e; throw new HttpError(502, `Couldn't read ${what} from Solana. Try again in a moment.`, `launchlab ${what}: ${e?.message}`); };
let platCache = null; // { at, list }, 5 min per isolate
async function platforms(env) {
  if (platCache && Date.now() - platCache.at < 300_000) return platCache.list;
  try {
    const raw = await accounts(env, PLATFORMS.map((p) => p.id)), list = PLATFORMS.map((p, i) => {
      if (!raw[i] || raw[i].owner !== LL) throw new Error(`platform ${p.id} missing`);
      return { ...p, ...decodePlatform(raw[i].data) };
    });
    const cp = await accounts(env, list.map((p) => p.cpConfigId));
    list.forEach((p, i) => { try { p.cpmm = cp[i] ? decodeCpmmConfig(cp[i].data) : null; } catch { p.cpmm = null; } });
    platCache = { at: Date.now(), list };
    return list;
  } catch (e) { chainFail(e, "LaunchLab's platform settings"); }
}
// A quote token LaunchLab can pair with: its constant-product config (index 0) must exist on chain.
async function quoteRow(env, mint) {
  let key; try { key = new PublicKey(mint); } catch { throw new HttpError(400, "That isn't a valid token address."); }
  const configId = ids.config(key);
  const got = await accounts(env, [configId.toBase58(), mint]).catch((e) => chainFail(e, "that token")), [cfgAcc, mintAcc] = got;
  if (!mintAcc) throw new HttpError(400, "There's no token at that address.");
  if (!TOKEN_PS.has(mintAcc.owner)) throw new HttpError(400, "That address isn't a token.");
  if (!cfgAcc || cfgAcc.owner !== LL) throw new HttpError(400, "LaunchLab has no curve for this token, so it can't be a pair.");
  const cfg = decodeConfig(cfgAcc.data);
  if (cfg.mintB !== mint || cfg.curveType !== 0) throw new HttpError(400, "LaunchLab's curve for this token isn't one we can launch.");
  let decoded; try { decoded = unpackMint(key, { ...mintAcc, owner: new PublicKey(mintAcc.owner) }, new PublicKey(mintAcc.owner)); } catch { throw new HttpError(400, "That address isn't a token."); }
  const sc = scaleOf(decoded);
  if (!sc) throw new HttpError(400, "Couldn't read how wallets count this token, so it can't be a pair here.");
  // The pair's own Token-2022 transfer fee in force now (epoch = slot / 432,000, as the SDK does).
  const tfc = getTransferFeeConfig(decoded), tfNow = tfc && (BigInt(Math.floor(got.slot / 432_000)) < tfc.newerTransferFee.epoch ? tfc.olderTransferFee : tfc.newerTransferFee);
  const transferFee = tfNow && tfNow.transferFeeBasisPoints > 0 ? { bps: tfNow.transferFeeBasisPoints, maxFee: tfNow.maximumFee } : null;
  let symbol = mint === SOL_MINT ? "SOL" : mint === USD1 ? "USD1" : null, name = mint === SOL_MINT ? "Solana" : mint === USD1 ? "World Liberty Financial USD" : null;
  if (!symbol) { // names only: Metaplex metadata, else a short address
    try { const [m] = await accounts(env, [ids.metadata(key).toBase58()]); const t = m && m.owner === METADATA.toBase58() && nameSymbol(m.data, 65); if (t) ({ symbol, name } = t); } catch {}
  }
  return { mint, symbol: symbol || `${mint.slice(0, 4)}…`, name, icon: null, decimals: decoded.decimals, program: mintAcc.owner, listed: LISTED.includes(mint), scale: sc.scale, scaleNext: sc.next, transferFee, configId: configId.toBase58(), config: cfg, defaultRaise: DEFAULTS.raise[mint] ?? null };
}
let quoteCache = null;
async function quoteList(env) {
  if (quoteCache && Date.now() - quoteCache.at < 300_000) return quoteCache.list;
  const list = await Promise.all(LISTED.map((m) => quoteRow(env, m)));
  quoteCache = { at: Date.now(), list };
  return list;
}
const str = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
async function tokenBalance(env, wallet, mint, program) {
  const [a] = await accounts(env, [getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(wallet), true, new PublicKey(program)).toBase58()]);
  return a && a.owner === program && a.data.length >= 72 ? a.data.readBigUInt64LE(64) : null; // null = no account
}
// Simulates with sigVerify off; { problem, cost } where cost = lamports the wallet would spend (copied from src/launch.js).
async function simulate(env, b64, wallet) {
  const [bal, sim] = await Promise.all([
    rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }]),
    rpcCall(env, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }]),
  ]);
  const v = sim.value, post = v.accounts?.[0]?.lamports;
  return { problem: llProblem(v.err, v.logs || []), cost: !v.err && post != null ? String(BigInt(bal.value) - BigInt(post)) : null, units: v.unitsConsumed ?? null };
}
export function llProblem(err, logs = []) {
  if (!err) return null;
  if (/insufficient funds/i.test(logs.join(" ")) && !/insufficient lamports/i.test(logs.join(" "))) return "Your wallet doesn't hold enough of the pair token for this dev buy.";
  if (/ExceededSlippage|slippage/i.test(logs.join(" "))) return "The dev buy would get fewer tokens than your slippage allows. Raise the slippage or lower the buy.";
  return simProblem(err, logs);
}

async function readMeta(env, origin, uri) {
  const id = mediaId(uri, origin);
  const obj = id && (await env.MEDIA.get(id));
  if (!obj || obj.httpMetadata?.contentType !== "application/json") throw new HttpError(400, "Save the coin details first (the metadata link isn't ours).");
  return obj.json();
}

// Build the create (+ vesting record + dev buy) transaction. Everything the confirm dialog shows comes back in summary.
async function build(env, origin, b) {
  const wallet = addr(b.wallet, "wallet"), mint = addr(b.mint, "coin address");
  if (mint === wallet || !PublicKey.isOnCurve(new PublicKey(mint).toBytes())) throw new HttpError(400, "That coin address can't be used. Reload the page.");
  const name = text(b.name, "name", 32), symbol = text(b.symbol, "ticker", 10, { oneWord: true });
  if (typeof b.uri !== "string" || b.uri.length > 200) throw new HttpError(400, "Save the coin details first.");
  const quoteMint = addr(b.quoteMint || SOL_MINT, "pair token");
  const [q, plats, meta] = await Promise.all([quoteRow(env, quoteMint), platforms(env), readMeta(env, origin, b.uri)]);
  if (meta.name !== name || meta.symbol !== symbol) throw new HttpError(400, "The name or ticker changed since the details were saved. Save them again.");
  const v = validateLaunch(b, q.config, quoteMint), plat = plats.find((p) => p.id === v.platform.id);
  if (plat.restrictGlobalConfig || plat.restrictCurveParam) throw new HttpError(400, `${plat.label} limits which launches it accepts right now. Pick the other platform.`);
  const sol = quoteMint === SOL_MINT;
  const devBuy = sol ? raw(b.devBuy ?? "0", "dev buy") : raw(b.devBuy ?? "0", "dev buy");
  if (sol && devBuy > MAX_SOL_BUY) throw new HttpError(400, "The dev buy can be at most 50 SOL here.");
  const rates = { protocol: q.config.tradeFeeRate, platform: plat.feeRate, creator: plat.creatorFeeRate };
  const dq = devBuyQuote(v.curve, devBuy, rates, v.totalSellA, v.slippageBps, v.tf, q.transferFee);

  const W = new PublicKey(wallet), A = new PublicKey(mint), Bm = new PublicKey(quoteMint), progB = new PublicKey(q.program), progA = v.token2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  const configId = new PublicKey(q.configId), platformId = new PublicKey(plat.id);
  const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: CU }), createIx({ wallet: W, mintA: A, mintB: Bm, mintProgramB: progB, configId, platformId, name, symbol, uri: b.uri, v })];
  if (v.totalLocked > 0n) ixs.push(vestingIx({ wallet: W, mintA: A, mintB: Bm, share: v.totalLocked }));
  if (devBuy > 0n) {
    let wrap = { pre: [], post: [] };
    if (sol) wrap = wrapIxs(W, devBuy, (await tokenBalance(env, wallet, SOL_MINT, TOKEN_PROGRAM_ID.toBase58())) != null);
    else {
      const have = (await tokenBalance(env, wallet, quoteMint, q.program)) ?? 0n;
      if (have < devBuy) { const ui = (r) => unitsText(scaledRaw(r, q.scale), q.decimals); throw new HttpError(400, `Your wallet holds ${ui(have)} ${q.symbol}; this dev buy needs ${ui(devBuy)}. Lower it or add more.`); }
    }
    ixs.push(...wrap.pre, createAssociatedTokenAccountIdempotentInstruction(W, getAssociatedTokenAddressSync(A, W, true, progA), W, A, progA),
      buyIx({ wallet: W, mintA: A, mintB: Bm, mintProgramA: progA, mintProgramB: progB, configId, platformId, creator: W, amountB: devBuy, minAmountA: dq.minTokens }), ...wrap.post);
  }
  const hash = (await rpcCall(env, "getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
  const createTx = trySerialize(ixs, wallet, hash);
  if (createTx == null) throw new HttpError(400, "That's too much text to fit in one transaction. Shorten the name or ticker.");
  checkTx(createTx, wallet, [mint], "create", { amountB: devBuy, minA: dq.minTokens });
  const sim = await simulate(env, createTx, wallet);
  return {
    createTx, problem: sim.problem,
    summary: str({
      name, symbol, uri: b.uri, mint, platform: { id: plat.id, label: plat.label, feeRate: plat.feeRate, creatorFeeRate: plat.creatorFeeRate, cpmmCreatorFeeRate: plat.cpmm?.creatorFeeRate ?? null, cpCreator: plat.cpCreator === NONE ? null : plat.cpCreator, transferFeeAuth: plat.transferFeeAuth === NONE ? null : plat.transferFeeAuth }, protocolFeeRate: q.config.tradeFeeRate,
      quote: { mint: quoteMint, symbol: q.symbol, decimals: q.decimals, scale: q.scale, transferFee: q.transferFee }, decimals: DECIMALS, supply: v.supply, totalSellA: v.totalSellA, raise: v.raise, totalLocked: v.totalLocked, cliff: v.cliff, unlock: v.unlock,
      migrateType: v.migrateType, creatorFeeOn: v.creatorFeeOn, token2022: v.token2022, transferFee: v.tf, slippageBps: v.slippageBps,
      devBuy, tokens: dq.tokens, minTokens: dq.minTokens, tradeFee: dq.fee, costLamports: sim.cost, units: sim.units,
    }),
  };
}

// ---------- routes ----------
export async function launchlab(req, env, url, { body, limited, refuseBlocked, json }) {
  const path = url.pathname, method = req.method;

  if (path === "/api/launchlab/options" && method === "GET") {
    await limited(env, req, "launch-quote");
    const [plats, quotes] = await Promise.all([platforms(env), quoteList(env)]);
    return json(str({ platforms: plats.map((p) => ({ id: p.id, label: p.label, feeRate: p.feeRate, creatorFeeRate: p.creatorFeeRate, cpmmCreatorFeeRate: p.cpmm?.creatorFeeRate ?? null, cpmmTradeFeeRate: p.cpmm?.tradeFeeRate ?? null, cpCreator: p.cpCreator === NONE ? null : p.cpCreator, transferFeeAuth: p.transferFeeAuth === NONE ? null : p.transferFeeAuth, restricted: !!(p.restrictGlobalConfig || p.restrictCurveParam) })), quotes, defaults: { supply: DEFAULTS.supply, totalSellA: DEFAULTS.totalSellA, decimals: DECIMALS } }), 200, { "cache-control": "public, max-age=300" });
  }

  if (path === "/api/launchlab/quote-mint" && method === "GET") {
    await limited(env, req, "launch-quote");
    try { return json(str({ ok: true, ...(await quoteRow(env, addr(url.searchParams.get("mint") || "", "token address"))) })); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return json({ ok: false, reason: e.message }); throw e; }
  }

  // Tokens a dev buy gets under the chosen options (same maths the build uses).
  if (path === "/api/launchlab/quote" && method === "POST") {
    await limited(env, req, "launch-quote");
    const b = await body(req), quoteMint = addr(b.quoteMint || SOL_MINT, "pair token");
    const [q, plats] = await Promise.all([quoteRow(env, quoteMint), platforms(env)]);
    const v = validateLaunch(b, q.config, quoteMint), plat = plats.find((p) => p.id === v.platform.id);
    const devBuy = raw(b.devBuy ?? "0", "dev buy");
    const dq = devBuyQuote(v.curve, devBuy, { protocol: q.config.tradeFeeRate, platform: plat.feeRate, creator: plat.creatorFeeRate }, v.totalSellA, v.slippageBps, v.tf, q.transferFee);
    return json(str({ tokens: dq.tokens, minTokens: dq.minTokens, tradeFee: dq.fee, supply: v.supply, totalSellA: v.totalSellA, decimals: DECIMALS }));
  }

  if (path === "/api/launchlab/build" && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "launch-build");
    if (!env.MEDIA) throw new HttpError(503, "Coin uploads aren't set up here.");
    return json(await build(env, url.origin, await body(req)));
  }

  // Creator fees from curve trades, per quote token: { fees: [{ mint, symbol, decimals, scale, amount }] }, + txs with build.
  if (path === "/api/launchlab/claim" && method === "POST") {
    await limited(env, req, "launch-claim");
    const b = await body(req), wallet = addr(b.wallet, "wallet"), W = new PublicKey(wallet);
    if (b.quoteMints != null && (!Array.isArray(b.quoteMints) || b.quoteMints.length > 20)) throw new HttpError(400, "Send up to 20 pair tokens.");
    const mints = [...new Set([...LISTED, ...(b.quoteMints || []).map((m) => addr(m, "pair token"))])];
    let vaults, mintAccs;
    try { [vaults, mintAccs] = await Promise.all([accounts(env, mints.map((m) => ids.creatorVault(W, new PublicKey(m)).toBase58())), accounts(env, mints)]); }
    catch (e) { chainFail(e, "your creator fees"); }
    const fees = [];
    mints.forEach((m, i) => {
      const va = vaults[i], ma = mintAccs[i];
      if (!va || !ma || !TOKEN_PS.has(va.owner) || va.data.length < 72) return;
      const amount = va.data.readBigUInt64LE(64);
      if (amount === 0n) return;
      let decoded, sc; try { decoded = unpackMint(new PublicKey(m), { ...ma, owner: new PublicKey(ma.owner) }, new PublicKey(ma.owner)); sc = scaleOf(decoded); } catch { return; }
      if (!sc) return; // fail closed: amounts we can't show right are not shown or claimed
      fees.push({ mint: m, symbol: m === SOL_MINT ? "SOL" : m === USD1 ? "USD1" : `${m.slice(0, 4)}…`, decimals: decoded.decimals, program: ma.owner, scale: sc.scale, amount: amount.toString() });
    });
    if (!b.build) return json({ fees });
    refuseBlocked(env, req);
    if (!fees.length) throw new HttpError(400, "There are no creator fees to claim yet.");
    const hash = (await rpcCall(env, "getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
    const txs = [];
    for (const f of fees) {
      const mB = new PublicKey(f.mint), pB = new PublicKey(f.program), sol = f.mint === SOL_MINT;
      const wrap = sol ? wrapIxs(W, 0n, (await tokenBalance(env, wallet, SOL_MINT, TOKEN_PROGRAM_ID.toBase58())) != null) : { pre: [createAssociatedTokenAccountIdempotentInstruction(W, getAssociatedTokenAddressSync(mB, W, true, pB), W, mB, pB)], post: [] };
      const tx = trySerialize([...wrap.pre, claimIx({ wallet: W, mintB: mB, mintProgramB: pB }), ...wrap.post], wallet, hash);
      checkTx(tx, wallet, [], "claim");
      txs.push(tx);
    }
    let problem = null;
    for (const tx of txs) problem ||= (await simulate(env, tx, wallet)).problem;
    return json({ fees, transactions: txs, problem });
  }

  throw new HttpError(404, "Not found.");
}
