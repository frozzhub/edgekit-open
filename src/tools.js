// Wallet tools (T6): close empty token accounts, burn, multisend, token check.
// Every builder reads the wallet's accounts from chain itself, builds unsigned v0 transactions with the wallet as fee
// payer and the only signer, and keeps each one under 1232 bytes. The server never signs anything.
import { PublicKey, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, NATIVE_MINT, ExtensionType, AccountState,
  unpackAccount, unpackMint, getExtensionTypes, getAccountLen, getAccountTypeOfMintType,
  getTransferFeeAmount, getTransferFeeConfig, getTransferHook, getPermanentDelegate, getDefaultAccountState,
  getMintCloseAuthority, getPausableConfig,
  createCloseAccountInstruction, createBurnCheckedInstruction, createTransferCheckedInstruction,
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { bondingCurvePda, canonicalPumpPoolPda, PUMP_PROGRAM_ID } from "@pump-fun/pump-sdk";
import { HttpError, ADDR } from "./http.js";
import { rpcCall } from "./rpc.js";
import * as F from "./feeds.js";

export const MAX_TX = 1232, MAX_ROWS = 200, MAX_CLOSE = 200;
export const PRICE = 20_000; // micro-lamports per compute unit: 0.02 lamports/CU, modest
// Compute unit budget per item, generous so a tx never runs out (Token-2022 with extensions costs more).
export const CU = { close: 5_000, burn: 15_000, transfer: 15_000, ata: 30_000, sol: 300 }; // measured on mainnet sim 2026-12-03: close ~150, T22 ATA create + transfer ~22k
const BASE_FEE = 5_000n; // lamports per signature
const U64 = 2n ** 64n - 1n;
const PROGRAMS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
const INCINERATOR = "1nc1nerator11111111111111111111111111111111";
const C = { commitment: "confirmed" };

const isT22 = (p) => p.equals(TOKEN_2022_PROGRAM_ID);
const unset = (k) => !k || k.equals(PublicKey.default);
const b64 = (tx) => Buffer.from(tx.serialize()).toString("base64");

export function pubkey(v, what = "address") {
  try { if (typeof v === "string" && ADDR.test(v)) { const k = new PublicKey(v); if (k.toBase58() === v) return k; } } catch {}
  throw new HttpError(400, `That isn't a valid ${what}.`);
}
function walletKey(v) {
  const k = pubkey(v, "wallet");
  if (!PublicKey.isOnCurve(k.toBytes())) throw new HttpError(400, "That address can't sign, so it isn't a wallet.");
  return k;
}

// ---------- chain reads ----------
const info = (a) => a && { data: Buffer.from(a.data[0], "base64"), owner: new PublicKey(a.owner), lamports: a.lamports, executable: a.executable };
async function many(env, keys) {
  const out = [];
  for (let i = 0; i < keys.length; i += 100) out.push(...(await rpcCall(env, "getMultipleAccounts", [keys.slice(i, i + 100).map(String), { encoding: "base64", ...C }])).value);
  return out;
}
export async function readMint(env, mintStr) {
  const pk = pubkey(mintStr, "coin address");
  const a = info((await rpcCall(env, "getAccountInfo", [pk.toBase58(), { encoding: "base64", ...C }])).value);
  const program = a && PROGRAMS.find((p) => p.equals(a.owner));
  if (!program) throw new HttpError(404, "That address isn't a coin on Solana.");
  let mint; try { mint = unpackMint(pk, a, program); } catch { throw new HttpError(422, "That coin's account couldn't be read."); }
  return { pk, program, mint, exts: isT22(program) ? getExtensionTypes(mint.tlvData) : [] };
}
// Token accounts owned by wallet, filtered by {programId} or {mint}. Unreadable accounts are dropped.
async function tokenAccounts(env, wallet, filter) {
  const r = await rpcCall(env, "getTokenAccountsByOwner", [wallet.toBase58(), filter, { encoding: "base64", ...C }]);
  return r.value.map((v) => {
    const i = info(v.account), program = PROGRAMS.find((p) => p.equals(i.owner));
    try { return program && { address: new PublicKey(v.pubkey), acc: unpackAccount(new PublicKey(v.pubkey), i, program), program, lamports: BigInt(v.account.lamports) }; } catch { return null; }
  }).filter(Boolean);
}
// The wallet's account for a mint: its ATA when it has one, else the biggest.
// shortcut: uses one account only; a wallet that splits a coin over several accounts can only use the chosen one.
async function sourceAccount(env, wallet, m) {
  const list = (await tokenAccounts(env, wallet, { mint: m.pk.toBase58() })).filter((t) => t.acc.owner.equals(wallet));
  if (!list.length) throw new HttpError(400, "Your wallet doesn't hold this coin.");
  const ata = getAssociatedTokenAddressSync(m.pk, wallet, false, m.program);
  return list.find((t) => t.address.equals(ata)) || list.sort((a, b) => (b.acc.amount > a.acc.amount ? 1 : -1))[0];
}
const rentFor = async (env, bytes) => BigInt(await rpcCall(env, "getMinimumBalanceForRentExemption", [bytes]));
const blockhash = async (env) => (await rpcCall(env, "getLatestBlockhash", [C])).value.blockhash;

// ---------- pure: rules ----------
// Why an account can't be closed by this wallet, or null if it can.
export function whyNotClose(acc, wallet) {
  if (!acc.owner.equals(wallet)) return "owner";
  if (acc.amount !== 0n) return "balance";
  if (acc.isFrozen) return "frozen";
  if (acc.closeAuthority && !acc.closeAuthority.equals(wallet)) return "authority";
  if ((getTransferFeeAmount(acc)?.withheldAmount ?? 0n) > 0n) return "withheld";
  if (acc.tlvData?.length && getExtensionTypes(acc.tlvData).includes(ExtensionType.ConfidentialTransferAccount)) return "confidential";
  return null;
}

export function burnAmount(b, balance) {
  if (balance <= 0n) throw new HttpError(400, "This account holds none of the coin.");
  if (b.all === true) return balance;
  const a = String(b.amount ?? "");
  if (!/^\d{1,20}$/.test(a) || BigInt(a) === 0n) throw new HttpError(400, "Enter an amount to burn.");
  if (BigInt(a) > balance) throw new HttpError(400, "That's more than you hold.");
  return BigInt(a);
}

// Rows [{to, amount (raw string), line?}] → [{n, to: PublicKey, amount: bigint}]. Refuses with the line numbers.
export function validateRows(rows, wallet) {
  if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, "Add at least one recipient.");
  if (rows.length > MAX_ROWS) throw new HttpError(400, `Up to ${MAX_ROWS} recipients at a time. This list has ${rows.length}.`);
  const errs = [], seen = new Map(), me = wallet.toBase58();
  const out = rows.map((r, i) => {
    const n = Number.isInteger(r?.line) && r.line > 0 && r.line < 1e6 ? r.line : i + 1; // label only
    let to = null; try { to = pubkey(r?.to); } catch { errs.push(`Line ${n}: not a valid address`); }
    const a = String(r?.amount ?? "");
    const amount = /^\d{1,20}$/.test(a) ? BigInt(a) : 0n;
    if (amount === 0n || amount > U64) errs.push(`Line ${n}: the amount must be more than 0`);
    if (to) {
      const k = to.toBase58();
      if (k === me) errs.push(`Line ${n}: that's your own wallet`);
      else if (seen.has(k)) errs.push(`Line ${n}: same address as line ${seen.get(k)}`);
      else seen.set(k, n);
    }
    return { n, to, amount };
  });
  if (errs.length) throw new HttpError(400, errs.slice(0, 8).join(". ") + (errs.length > 8 ? `. And ${errs.length - 8} more.` : "."));
  return out;
}

// The wallet must be the fee payer and the only required signer.
export function onlyWalletSigns(tx, wallet) {
  try {
    if (typeof tx === "string") tx = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
    return tx.message.header.numRequiredSignatures === 1 && tx.message.staticAccountKeys[0].toBase58() === String(wallet);
  } catch { return false; }
}

// Greedy packing: groups [{ixs, cu}] stay whole; each tx stays <= 1232 bytes. → [{tx, b64, n, fee (lamports)}]
export function pack(payer, groups, recentBlockhash) {
  const payerKey = new PublicKey(payer);
  const limit = (gs) => Math.min(1_400_000, 1_000 + gs.reduce((s, g) => s + g.cu, 0));
  const make = (gs) => new VersionedTransaction(new TransactionMessage({
    payerKey, recentBlockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: limit(gs) }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRICE }), ...gs.flatMap((g) => g.ixs)],
  }).compileToV0Message());
  const size = (gs) => { try { return make(gs).serialize().length; } catch { return Infinity; } };
  const batches = []; let cur = [];
  for (const g of groups) {
    if (size([...cur, g]) <= MAX_TX) { cur.push(g); continue; }
    if (!cur.length) throw new HttpError(500, "One step was too big for a transaction.");
    batches.push(cur); cur = [g];
    if (size(cur) > MAX_TX) throw new HttpError(500, "One step was too big for a transaction.");
  }
  if (cur.length) batches.push(cur);
  return batches.map((gs) => {
    const tx = make(gs);
    if (!onlyWalletSigns(tx, payerKey.toBase58())) throw new HttpError(500, "A transaction needed another signer. Nothing was built.");
    return { tx, b64: b64(tx), n: gs.length, fee: BASE_FEE + (BigInt(limit(gs)) * BigInt(PRICE) + 999_999n) / 1_000_000n };
  });
}
const sumFees = (txs) => txs.reduce((s, t) => s + t.fee, 0n);

// ---------- 1. close empty accounts ----------
async function close(env, b) {
  const wallet = walletKey(b.wallet);
  const all = (await Promise.all(PROGRAMS.map((p) => tokenAccounts(env, wallet, { programId: p.toBase58() })))).flat();
  const skipped = {}, ok = [];
  for (const t of all) {
    const why = whyNotClose(t.acc, wallet);
    if (!why) ok.push(t);
    else if (why !== "balance") skipped[why] = (skipped[why] || 0) + 1;
  }
  const now = ok.slice(0, MAX_CLOSE);
  const txs = now.length ? pack(wallet, now.map((t) => ({ ixs: [createCloseAccountInstruction(t.address, wallet, wallet, [], t.program)], cu: CU.close })), await blockhash(env)) : [];
  return {
    txs: txs.map((t) => t.b64),
    summary: { count: now.length, lamports: String(now.reduce((s, t) => s + t.lamports, 0n)), fees: String(sumFees(txs)), more: ok.length - now.length, skipped, accounts: now.map((t) => t.address.toBase58()) },
  };
}

// ---------- 2. burn ----------
async function burn(env, b) {
  const wallet = walletKey(b.wallet);
  const m = await readMint(env, b.mint);
  if (m.pk.equals(NATIVE_MINT)) throw new HttpError(400, "That's wrapped SOL. Unwrap it in your wallet instead of burning it.");
  if (m.exts.includes(ExtensionType.PermissionedBurn)) throw new HttpError(400, "This coin only lets its owner approve burns, so it can't be burned here.");
  const src = await sourceAccount(env, wallet, m);
  if (src.acc.isFrozen) throw new HttpError(400, "Your account for this coin is frozen by the coin's freeze authority, so it can't be burned.");
  const amount = burnAmount(b, src.acc.amount);
  const ixs = [createBurnCheckedInstruction(src.address, m.pk, wallet, amount, m.mint.decimals, [], m.program)];
  let closed = false, note = null;
  if (b.close === true) {
    if (amount !== src.acc.amount) note = "The account still holds some coins, so it stays open.";
    else {
      const why = whyNotClose({ ...src.acc, amount: 0n }, wallet);
      if (why === "withheld") note = "This coin holds back transfer fees in your account, so it can't be closed until those are collected.";
      else if (why) note = "This account can't be closed by your wallet, so it stays open.";
      else { ixs.push(createCloseAccountInstruction(src.address, wallet, wallet, [], m.program)); closed = true; }
    }
  }
  const txs = pack(wallet, [{ ixs, cu: CU.burn + (closed ? CU.close : 0) }], await blockhash(env));
  return {
    txs: txs.map((t) => t.b64),
    summary: { mint: m.pk.toBase58(), account: src.address.toBase58(), decimals: m.mint.decimals, amount: String(amount), balance: String(src.acc.amount), closed, rentBack: closed ? String(src.lamports) : "0", fees: String(sumFees(txs)), note },
  };
}

// ---------- 3. multisend ----------
const listLines = (ns) => (ns.length === 1 ? `Line ${ns[0]}` : `Lines ${ns.slice(0, 10).join(", ")}${ns.length > 10 ? "…" : ""}`);

async function multisend(env, b) {
  const wallet = walletKey(b.wallet);
  const rows = validateRows(b.rows, wallet);
  const total = rows.reduce((s, r) => s + r.amount, 0n);
  const recipients = (await many(env, rows.map((r) => r.to))).map(info);
  const intoToken = rows.filter((r, i) => recipients[i] && PROGRAMS.some((p) => p.equals(recipients[i].owner))).map((r) => r.n);
  if (intoToken.length) throw new HttpError(400, `${listLines(intoToken)}: that's a token account, not a wallet. Use the wallet address.`);
  const [bal, rent0] = await Promise.all([rpcCall(env, "getBalance", [wallet.toBase58(), C]).then((r) => BigInt(r.value)), rentFor(env, 0)]);

  const offCurve = rows.filter((r) => !PublicKey.isOnCurve(r.to.toBytes())).map((r) => r.n);
  if (offCurve.length) throw new HttpError(400, `${listLines(offCurve)}: that address is a program account, not a wallet. Anything sent there could be lost.`);

  if (b.mint === "SOL") {
    const tooSmall = rows.filter((r, i) => !recipients[i] && r.amount < rent0).map((r) => r.n);
    if (tooSmall.length) throw new HttpError(400, `${listLines(tooSmall)}: a new wallet must receive at least ${fmtUnits(rent0, 9)} SOL, or Solana refuses the transfer.`);
    const txs = pack(wallet, rows.map((r) => ({ ixs: [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: r.to, lamports: r.amount })], cu: CU.sol })), await blockhash(env));
    const fees = sumFees(txs);
    // Keep the wallet itself rent exempt, or Solana refuses the last transfer.
    if (total + fees + rent0 > bal) throw new HttpError(400, `Not enough SOL. Sending ${fmtUnits(total, 9)} SOL plus ${fmtUnits(fees, 9)} in network fees needs ${fmtUnits(total + fees + rent0, 9)} SOL including the ${fmtUnits(rent0, 9)} a wallet must keep. You have ${fmtUnits(bal, 9)}.`);
    return { txs: txs.map((t) => t.b64), summary: { mint: "SOL", decimals: 9, rows: rows.length, total: String(total), fees: String(fees), newAccounts: 0, rent: "0", txCount: txs.length, split: txs.map((t) => t.n) } };
  }

  const m = await readMint(env, b.mint);
  if (m.exts.includes(ExtensionType.NonTransferable)) throw new HttpError(400, "This coin can't be sent to anyone. Its creator made it non-transferable.");
  const hook = m.exts.includes(ExtensionType.TransferHook) ? getTransferHook(m.mint) : null;
  if (hook && !unset(hook.programId)) throw new HttpError(400, "This coin runs a program on every transfer, so it can't be sent in bulk here. Send it from your wallet app.");
  if (m.exts.includes(ExtensionType.PausableConfig) && getPausableConfig(m.mint)?.paused) throw new HttpError(400, "Transfers of this coin are paused by its creator.");
  const src = await sourceAccount(env, wallet, m);
  if (src.acc.isFrozen) throw new HttpError(400, "Your account for this coin is frozen by the coin's freeze authority.");
  if (total > src.acc.amount) throw new HttpError(400, `Not enough coins. The list sends ${fmtUnits(total, m.mint.decimals)} and you have ${fmtUnits(src.acc.amount, m.mint.decimals)}.`);

  const atas = rows.map((r) => getAssociatedTokenAddressSync(m.pk, r.to, false, m.program));
  const existing = (await many(env, atas)).map(info);
  const frozen = rows.filter((r, i) => { try { return existing[i] && unpackAccount(atas[i], existing[i], m.program).isFrozen; } catch { return true; } }).map((r) => r.n);
  if (frozen.length) throw new HttpError(400, `${listLines(frozen)}: that wallet's account for this coin is frozen or unreadable, so it can't receive it.`);
  const accExts = m.exts.map(getAccountTypeOfMintType).filter((e) => e !== ExtensionType.Uninitialized);
  const ataRent = await rentFor(env, isT22(m.program) ? getAccountLen([...accExts, ExtensionType.ImmutableOwner]) : getAccountLen([]));
  const missing = existing.filter((a) => !a).length;
  const groups = rows.map((r, i) => ({
    ixs: [
      ...(existing[i] ? [] : [createAssociatedTokenAccountIdempotentInstruction(wallet, atas[i], r.to, m.pk, m.program)]),
      createTransferCheckedInstruction(src.address, m.pk, atas[i], wallet, r.amount, m.mint.decimals, [], m.program),
    ],
    cu: CU.transfer + (existing[i] ? 0 : CU.ata),
  }));
  const txs = pack(wallet, groups, await blockhash(env));
  const fees = sumFees(txs), rent = ataRent * BigInt(missing);
  if (rent + fees > bal) throw new HttpError(400, `Not enough SOL for fees. This needs ${fmtUnits(rent + fees, 9)} SOL (${missing} new coin accounts at ${fmtUnits(ataRent, 9)} each, plus network fees). You have ${fmtUnits(bal, 9)}.`);
  const fee = m.exts.includes(ExtensionType.TransferFeeConfig) ? getTransferFeeConfig(m.mint) : null;
  return {
    txs: txs.map((t) => t.b64),
    summary: {
      mint: m.pk.toBase58(), decimals: m.mint.decimals, rows: rows.length, total: String(total), fees: String(fees),
      newAccounts: missing, rentEach: String(ataRent), rent: String(rent), txCount: txs.length, split: txs.map((t) => t.n),
      transferFeeBps: fee ? Math.max(fee.olderTransferFee.transferFeeBasisPoints, fee.newerTransferFee.transferFeeBasisPoints) : 0,
    },
  };
}
export function fmtUnits(raw, decimals) {
  const v = BigInt(raw), base = 10n ** BigInt(decimals), frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (v / base).toString() + (frac ? "." + frac : "");
}

// ---------- 4. token check ----------
const pctOf = (amount, supply) => (supply > 0n ? Number((BigInt(amount) * 10_000n) / supply) / 100 : 0);

// facts → [{label, value, level: good|watch|risk|info, why}]. Calibrated: flag only real exit risks.
export function reading(f) {
  const L = [], add = (label, level, value, why) => L.push({ label, level, value, why });
  const pumpWhy = f.pump ? " pump.fun coins ship this way." : "";
  add("Mint authority", f.mintAuthority ? "risk" : "good", f.mintAuthority || "None",
    f.mintAuthority ? "Someone can create more coins at any time, which dilutes holders." : "No one can create more coins." + pumpWhy);
  add("Freeze authority", f.freezeAuthority ? "risk" : "good", f.freezeAuthority || "None",
    f.freezeAuthority ? "Someone can freeze holders' coins so they can't sell." : "No one can freeze your coins." + pumpWhy);
  const e = f.ext || {};
  if (e.permanentDelegate) add("Permanent delegate", "risk", e.permanentDelegate, "This address can move or burn anyone's coins.");
  if (e.hookProgram) add("Transfer hook", "risk", e.hookProgram, "A program runs on every transfer and can block or change sells.");
  else if (e.hookAuthority) add("Transfer hook", "watch", "Not set", "No hook runs now, but one can be added later.");
  if (e.transferFeeBps > 0) add("Transfer fee", "risk", `${e.transferFeeBps / 100}%`, `${e.transferFeeBps / 100}% of every transfer, buys and sells included, is taken.`);
  else if (e.transferFeeAuthority) add("Transfer fee", "watch", "0%", "No fee now, but one can be turned on.");
  if (e.nonTransferable) add("Non-transferable", "risk", "Yes", "These coins can't be sent or sold.");
  if (e.defaultFrozen) add("New accounts", "risk", "Frozen", "New holders' accounts start frozen until the creator unfreezes them.");
  if (e.paused) add("Transfers", "risk", "Paused", "All transfers are paused by the creator.");
  else if (e.pauseAuthority) add("Pause", "watch", "Possible", "The creator can pause all transfers.");
  if (e.closeAuthority) add("Mint close authority", "watch", e.closeAuthority, "The coin's mint account can be closed once supply is zero.");
  if (e.scaled) add("Displayed amount", "watch", "Can change", "Wallets show a scaled amount that the creator or time can change.");
  if (e.confidential) add("Confidential transfers", "watch", "On", "Some balances and transfers can be hidden.");
  if (f.holders) {
    const whale = f.holders.filter((h) => h.kind === "wallet" || h.kind === "creator").sort((a, b) => b.pct - a.pct)[0];
    if (whale) add("Largest wallet", whale.pct > 20 ? "risk" : "good", `${whale.pct}%`,
      whale.pct > 20 ? "One wallet that isn't a pool holds over 20% and could sell into the market." : "No single wallet holds over 20%. Pools and the bonding curve are not counted.");
  }
  // Over 20% is already flagged by "Largest wallet" (the creator counts as a wallet there).
  if (f.creator && f.creatorPct != null) add("Creator holds", "info", `${f.creatorPct}%`, "What the wallet that launched the coin holds now.");
  if (f.pump) add("pump.fun", "info", f.pump === "curve" ? "On the bonding curve" : "Graduated", f.pump === "curve" ? "Trades against pump.fun's bonding curve until it fills." : "Moved to a pool after filling the curve.");
  return L;
}

async function check(env, mintStr) {
  const m = await readMint(env, mintStr);
  const t22 = isT22(m.program), has = (x) => m.exts.includes(x);
  const supply = m.mint.supply;
  const ext = {};
  if (t22) {
    if (has(ExtensionType.PermanentDelegate)) { const d = getPermanentDelegate(m.mint)?.delegate; if (!unset(d)) ext.permanentDelegate = d.toBase58(); }
    if (has(ExtensionType.TransferHook)) { const h = getTransferHook(m.mint); if (!unset(h?.programId)) ext.hookProgram = h.programId.toBase58(); else if (!unset(h?.authority)) ext.hookAuthority = true; }
    if (has(ExtensionType.TransferFeeConfig)) {
      const c = getTransferFeeConfig(m.mint);
      ext.transferFeeBps = Math.max(c.olderTransferFee.transferFeeBasisPoints, c.newerTransferFee.transferFeeBasisPoints);
      ext.transferFeeAuthority = !unset(c.transferFeeConfigAuthority);
    }
    ext.nonTransferable = has(ExtensionType.NonTransferable);
    if (has(ExtensionType.DefaultAccountState)) ext.defaultFrozen = getDefaultAccountState(m.mint)?.state === AccountState.Frozen;
    if (has(ExtensionType.PausableConfig)) { const p = getPausableConfig(m.mint); ext.paused = !!p?.paused; ext.pauseAuthority = !unset(p?.authority); }
    if (has(ExtensionType.MintCloseAuthority)) { const c = getMintCloseAuthority(m.mint)?.closeAuthority; if (!unset(c)) ext.closeAuthority = c.toBase58(); }
    ext.scaled = has(ExtensionType.ScaledUiAmountConfig) || has(ExtensionType.InterestBearingConfig);
    ext.confidential = has(ExtensionType.ConfidentialTransferMint);
  }
  const curve = bondingCurvePda(m.pk).toBase58(), pool = canonicalPumpPoolPda(m.pk).toBase58();
  const [coinR, largestR, curveR] = await Promise.allSettled([
    F.coin(env, m.pk.toBase58()),
    rpcCall(env, "getTokenLargestAccounts", [m.pk.toBase58(), C]),
    rpcCall(env, "getAccountInfo", [curve, { encoding: "base64", ...C }]),
  ]);
  const coin = coinR.status === "fulfilled" ? coinR.value : null;
  const creator = coin?.dev && ADDR.test(coin.dev) ? coin.dev : null;
  let holders = null;
  if (largestR.status === "fulfilled") {
    const top = largestR.value.value.slice(0, 10);
    const accs = (await many(env, top.map((t) => t.address)).catch(() => [])).map(info);
    holders = top.map((t, i) => {
      let owner = null; try { owner = unpackAccount(new PublicKey(t.address), accs[i], m.program).owner.toBase58(); } catch {}
      const kind = !owner ? "unknown" : owner === curve ? "curve" : owner === pool ? "pool" : owner === INCINERATOR ? "burn"
        : owner === creator ? "creator" : !PublicKey.isOnCurve(new PublicKey(owner).toBytes()) ? "program" : "wallet";
      return { account: t.address, owner, amount: String(t.amount), pct: pctOf(t.amount, supply), kind };
    });
  }
  let creatorPct = null;
  if (creator) {
    const r = await rpcCall(env, "getTokenAccountsByOwner", [creator, { mint: m.pk.toBase58() }, { encoding: "jsonParsed", ...C }]).catch(() => null);
    if (r) creatorPct = pctOf(r.value.reduce((s, a) => s + BigInt(a.account.data.parsed?.info?.tokenAmount?.amount || 0), 0n), supply);
  }
  const isPump = curveR.status === "fulfilled" && curveR.value?.value?.owner === PUMP_PROGRAM_ID.toBase58();
  const facts = {
    program: t22 ? "Token-2022" : "Token", decimals: m.mint.decimals, supply: String(supply),
    mintAuthority: m.mint.mintAuthority?.toBase58() || null, freezeAuthority: m.mint.freezeAuthority?.toBase58() || null,
    ext, holders, creator, creatorPct,
    pump: isPump ? (coin?.graduated ? "graduated" : coin?.graduated === false ? "curve" : holders?.some((h) => h.kind === "curve" && h.pct > 0) ? "curve" : "graduated") : null,
  };
  return { mint: m.pk.toBase58(), coin: coin && { name: coin.name, symbol: coin.symbol, icon: coin.icon }, ...facts, lines: reading(facts) };
}

export async function tools(req, env, url, { body, limited, refuseBlocked, json }) {
  const p = url.pathname, method = req.method;
  const cm = p.match(/^\/api\/tools\/check\/([^/]+)$/);
  if (cm && method === "GET") { await limited(env, req, "check"); return json(await check(env, cm[1])); }
  const route = { "/api/tools/close": close, "/api/tools/burn": burn, "/api/tools/multisend": multisend }[p];
  if (route && method === "POST") {
    refuseBlocked(env, req);
    await limited(env, req, "tools");
    const b = await body(req);
    if (!b || typeof b !== "object") throw new HttpError(400, "That request couldn't be read.");
    return json(await route(env, b));
  }
  throw new HttpError(404, "Not found.");
}
