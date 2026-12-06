// Browser side of Solana Privacy Rings for edgekit (T27). Bundled to public/lib/rings.js as window.Rings by
// `npm run rings`. Ported from dark-desk web/rings.js + src/land.js (private account, land, whileProverBusy).
//
// How it holds keys: the connected wallet signs one fixed message; that signature derives a private account
// (an ed25519 key + its shielded keys) that lives in this page's memory only, never stored or sent. The private
// account signs every private step itself, because Phantom and Ledger can't sign the version 1 transactions Rings
// builds. The wallet only moves funds in (plain transfers it signs) and receives withdrawals. Same wallet, same
// message, same account on any device, so nothing is lost when the tab closes.
import {
  address,
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  signTransactionWithSigners,
} from "@solana/kit";
import {
  LocalKeys,
  ShieldedKeypair,
  SigningKey,
  SOL_MINT,
  Wallet,
  buildDepositTransaction,
  buildRegistrationTransaction,
  buildTransferTransaction,
  buildWithdrawalTransaction,
  createSprClient,
  initializePoseidon,
  syncWallet,
} from "@heliuslabs/spr";
import { SignedTeePolicy } from "@heliuslabs/spr/client";
import { isWalletRegistered } from "@heliuslabs/spr/wallet";
import { getTransferSolInstruction } from "@solana-program/system";
import { findAssociatedTokenPda, getCloseAccountInstruction, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction } from "@solana-program/token";

export const SOL = String(SOL_MINT);
export const USDC = { mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" };
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const MAX_RECIPIENTS = 10;
const SYSTEM = "11111111111111111111111111111111";
export const WSOL = "So11111111111111111111111111111111111111112";
// Whole-transaction priority fee on every private step (the SDK's priorityFeeLamports), so steps land in congestion.
export const PRIORITY_FEE_LAMPORTS = 50_000n;
// Rent-exempt minimum of a plain (0-byte) system account: what Return to wallet leaves on the private account.
const RENT_MIN = 890_880n;
// Token-2022 extensions a deposit may carry. Anything else (transfer fee, hook, permanent delegate, non-transferable,
// default-frozen, ...) is refused before a token moves: the ring may refuse it (error 7039) after the move.
const T22_OK = new Set(["metadataPointer", "tokenMetadata", "groupPointer", "groupMemberPointer", "tokenGroup", "tokenGroupMember"]);

// Never change after real deposits: the private account is derived from this text's signature, so new text means new
// accounts. It names the site and the wallet but not the host, so the same wallet opens the same balance on every
// edgekit address (preview and production). Not a Sign In With Solana message on purpose: a SIWS domain that isn't the
// page's host makes Phantom warn of a domain mismatch on every honest unlock.
// The Sign message tool (public/tools/dev.js) refuses any text starting with PRIVATE_ACCOUNT_MESSAGE.
export const PRIVATE_ACCOUNT_MESSAGE = "edgekit private balance v1";
export const privateAccountMessage = (wallet) =>
  `${PRIVATE_ACCOUNT_MESSAGE}\nWallet: ${wallet}\n\nThis unlocks your edgekit private balance. Never sign this anywhere else.\n\nWhoever has this signature can spend your private balance. edgekit only asks for it with the Unlock button and never asks you to send it to anyone.`;

// ---------- pure helpers (tested in test/rings.test.js) ----------

const b64 = {
  to: (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); },
  from: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
};

/** The private account's 32-byte seed from the wallet's 64-byte signature of PRIVATE_ACCOUNT_MESSAGE. */
export async function privateAccountSeed(signature) {
  if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new Error("BAD_SIGNATURE");
  const base = await crypto.subtle.importKey("raw", signature, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("edgekit/private-balance/v1"), info: new TextEncoder().encode("ed25519 seed") },
    base,
    256,
  );
  return new Uint8Array(bits);
}

/** "1.5" → raw bigint at `decimals`, truncating (never rounds up). null when not a positive amount. */
export function toRaw(text, decimals) {
  const t = String(text ?? "").trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === "." || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const [w, f = ""] = t.split(".");
  const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw : null;
}
/** Raw bigint → "1.5" (all digits kept, trailing zeros dropped). */
export function fromRaw(raw, decimals) {
  const v = BigInt(raw), base = 10n ** BigInt(decimals), frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (v / base).toString() + (frac ? "." + frac : "");
}

/** "SOL" | "USDC" | a mint → the mint on this cluster, or null. */
export function assetMint(asset, cluster) {
  const a = String(asset ?? "").trim();
  if (!a || /^sol$/i.test(a)) return SOL;
  if (/^usdc$/i.test(a)) return USDC[cluster] || null;
  return ADDR.test(a) ? a : null;
}

/** The hash part of a pay link: `private-send/<recipient>?amount=&asset=`. Refuses a bad address or amount. */
export function payLink(recipient, amount, asset) {
  if (!ADDR.test(String(recipient))) throw new Error("BAD_RECIPIENT");
  const q = new URLSearchParams();
  if (amount != null && String(amount).trim() !== "") {
    if (!/^\d*\.?\d+$|^\d+\.?$/.test(String(amount).trim()) || !(Number(amount) > 0)) throw new Error("BAD_AMOUNT");
    q.set("amount", String(amount).trim());
  }
  if (asset && !/^sol$/i.test(asset)) {
    if (!/^usdc$/i.test(asset) && !ADDR.test(asset)) throw new Error("BAD_ASSET");
    q.set("asset", asset);
  }
  const s = q.toString();
  return `private-send/${recipient}${s ? "?" + s : ""}`;
}

/** The route arg of #/private-send/<arg> → { recipient, amount, asset } with anything invalid dropped. */
export function parsePayLink(arg) {
  const [who, query = ""] = String(arg ?? "").split("?");
  const q = new URLSearchParams(query);
  const amount = q.get("amount"), asset = q.get("asset");
  return {
    recipient: ADDR.test(who) ? who : null,
    amount: amount && /^\d*\.?\d+$|^\d+\.?$/.test(amount) && Number(amount) > 0 ? amount : null,
    asset: asset && (/^(sol|usdc)$/i.test(asset) || ADDR.test(asset)) ? asset : null,
  };
}

/**
 * Rows of a send → [{ to, raw, amount }] or throws with a row number. Every row needs a valid address and a
 * positive amount; at most MAX_RECIPIENTS; the same address twice is refused (a pasted list sent twice by mistake);
 * the total may not exceed `available` (raw bigint) when given.
 */
export function checkRows(rows, decimals, available = null) {
  // src = the row's index in `rows`, so the caller marks the right row sent (blank rows are skipped).
  const list = (rows || []).map((r, src) => ({ ...r, src })).filter((r) => String(r.to ?? "").trim() || String(r.amount ?? "").trim());
  if (!list.length) throw Object.assign(new Error("Add at least one recipient."), { row: null });
  if (list.length > MAX_RECIPIENTS) throw Object.assign(new Error(`Up to ${MAX_RECIPIENTS} recipients at a time.`), { row: null });
  const seen = new Set(), out = [];
  let total = 0n;
  list.forEach((r, i) => {
    const to = String(r.to ?? "").trim(), n = r.src + 1;
    if (!ADDR.test(to)) throw Object.assign(new Error(`Row ${n}: that isn't a valid address.`), { row: r.src });
    try { address(to); } catch { throw Object.assign(new Error(`Row ${n}: that isn't a valid address.`), { row: r.src }); }
    if (seen.has(to)) throw Object.assign(new Error(`Row ${n}: that address is already in the list.`), { row: r.src });
    seen.add(to);
    const raw = toRaw(r.amount, decimals);
    if (raw == null) throw Object.assign(new Error(`Row ${n}: enter an amount above 0.`), { row: r.src });
    total += raw;
    out.push({ to, raw, amount: fromRaw(raw, decimals), src: r.src });
  });
  if (available != null && total > BigInt(available)) throw Object.assign(new Error("That's more than your private balance."), { row: null });
  return out;
}

// ---------- landing (from dark-desk src/land.js) ----------

/** The blockhash expired and three history reads confirm the transaction never landed: nothing moved. */
export class NeverLanded extends Error {}

/** Re-send the same signed bytes until they confirm, fail, or expire. Throws NeverLanded only when certain. */
export async function land({ send, status, height, lastValid, every = 2500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let sends = 0;
  for (;;) {
    try { await send(sends === 0); } catch (e) { if (sends === 0) throw e; }
    sends++;
    await sleep(every);
    const st = await status(false).catch(() => null);
    if (st?.err) throw new Error(`failed on chain: ${JSON.stringify(st.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return { slot: BigInt(st.slot), sends };
    const h = await height().catch(() => null);
    if (h !== null && BigInt(h) > BigInt(lastValid)) {
      let empty = 0;
      for (let i = 0; i < 3; i++) {
        const last = await status(true).catch(() => undefined);
        if (last?.err) throw new Error("failed on chain");
        if (last) return { slot: BigInt(last.slot), sends };
        if (last === null) empty++;
        await sleep(every);
      }
      if (empty < 3) throw new Error(`blockhash expired after ${sends} sends and history could not be read (${empty} of 3 answered)`);
      throw new NeverLanded(`not landed after ${sends} sends; blockhash expired`);
    }
  }
}

export function proverBusy(e) {
  for (let x = e, i = 0; x && i < 5; x = x.cause, i++) if (x.details?.status === 429) return true;
  return false;
}
/** Build a private transaction, retrying while the prover is busy (429). Building signs and sends nothing. */
export async function whileProverBusy(build, { tries = 5, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random } = {}) {
  for (let i = 1; ; i++) {
    try { return await build(); } catch (e) { if (!proverBusy(e) || i >= tries) throw e; await sleep(1500 + Math.floor(random() * 3000)); }
  }
}

/** fetch that waits and retries when edgekit's own limiter says 429 (it refused before forwarding, so a retry is safe). */
export function limiterFetch(base = (...a) => fetch(...a), { tries = 6, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  return async (input, init = {}) => {
    // Never follow a redirect (the SDK asks for redirect: "error"; same guarantee here).
    for (let i = 1; ; i++) {
      const res = await base(input, init);
      if (res.status !== 429 || res.headers.get("x-edgekit-limit") !== "1" || i >= tries) return res;
      await sleep(3000 * i);
    }
  };
}

// ---------- the connected wallet's private account ----------

let client, clientCluster, me; // me: { funder, seed, signer, address, shielded, wallet, keys }
const pfetch = limiterFetch();

export async function init(cluster) {
  if (cluster !== "mainnet" && cluster !== "devnet") throw new Error("BAD_CLUSTER");
  if (client && clientCluster === cluster) return;
  await initializePoseidon();
  const o = location.origin;
  client = await createSprClient({
    solanaRpcUrl: `${o}/api/rings/rpc`, indexerUrl: `${o}/api/rings/spr`, proverUrl: `${o}/api/rings/spr`,
    proofDataSource: "prover", proverTee: SignedTeePolicy.forNetwork(cluster), fetch: pfetch, priorityFeeLamports: PRIORITY_FEE_LAMPORTS,
  });
  clientCluster = cluster;
}

const W = () => window.wallet;
/** Refuse when the page's wallet is not the one that unlocked the private account (wallet switched). */
function assertSameWallet() {
  if (!me) throw new Error("LOCKED");
  if (W()?.address !== me.funder) { me = undefined; throw new Error("WALLET_CHANGED"); }
}

export const isUnlocked = () => !!me && W()?.address === me.funder;
export const ringsAddress = () => (isUnlocked() ? String(me.address) : null);
export const funderAddress = () => (isUnlocked() ? me.funder : null);
export function lock() { me = undefined; }

/** Whether `sig` is the wallet's ed25519 signature of `bytes`. A browser without WebCrypto Ed25519 skips the check
 * (setUp's second signature still catches a wallet that doesn't sign the same way twice). */
async function signedBy(funder, bytes, sig) {
  let key;
  try { key = await crypto.subtle.importKey("raw", getAddressEncoder().encode(address(funder)), { name: "Ed25519" }, false, ["verify"]); }
  catch (e) { if (e?.name === "NotSupportedError") return true; throw e; }
  return crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
}
const signKeyMessage = async (funder) => {
  const bytes = new TextEncoder().encode(privateAccountMessage(funder));
  const sig = await W().signMessage(bytes);
  if (!(sig instanceof Uint8Array) || sig.length !== 64 || !(await signedBy(funder, bytes, sig))) throw new Error("BAD_WALLET_SIGNATURE");
  return sig;
};

/** The wallet signs privateAccountMessage(wallet) once; the private account is derived from that signature. */
export async function unlock() {
  if (!client) throw new Error("NOT_READY");
  const funder = W()?.address;
  if (!funder) throw new Error("WALLET_NOT_CONNECTED");
  if (me?.funder === funder) return String(me.address);
  const seed = await privateAccountSeed(await signKeyMessage(funder));
  if (W()?.address !== funder) throw new Error("WALLET_CHANGED");
  const keypair = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed.slice()));
  const signer = keypair.toSolanaSigner();
  me = { funder, seed, signer, address: signer.address, shielded: keypair.shieldedAddress(), wallet: new Wallet({ identity: keypair.shieldedAddress() }), keys: LocalKeys.fromKeypair(keypair, client.proofService) };
  return String(me.address);
}

async function rpc(method, params) {
  const res = await pfetch("/api/rings/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json().catch(() => ({}));
  // refused: certain nothing was forwarded or the network refused it. The proxy marks a send whose answer it lost
  // with `unknown` (it may have landed).
  if (body.error) throw Object.assign(new Error(typeof body.error === "string" ? body.error : body.error.message), { refused: !body.unknown });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return body.result;
}

/** Decimals and token program of a mint, read from chain (works on both clusters). */
const mintCache = new Map();
export async function mintInfo(mint) {
  if (mint === SOL) return { decimals: 9, program: null };
  if (!mintCache.has(mint)) {
    const v = (await rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }]))?.value;
    const decimals = v?.data?.parsed?.info?.decimals;
    if (!v || !TOKEN_PROGRAMS.includes(v.owner) || !Number.isInteger(decimals)) throw new Error("NOT_A_TOKEN");
    const extensions = (v.data.parsed.info.extensions || []).map((x) => String(x?.extension));
    mintCache.set(mint, { decimals, program: v.owner, extensions });
  }
  return mintCache.get(mint);
}

/** Whether an address has a private balance set up (can be paid privately). */
export async function isRegistered(addr) {
  if (!ADDR.test(String(addr))) return false;
  return isWalletRegistered({ rpc: client, owner: address(addr) });
}

export const UNCONFIRMED = "Sent, but not confirmed yet. Check your balance before trying again.";

/**
 * Send signed bytes until they land. Returns the slot. A refusal before anything was taken (or a certain failure)
 * is thrown as is; anything that may still land is thrown as { api, sent, signature, lastValid }.
 */
async function landSigned(sendable, signature, lastValid) {
  let sentOnce = false;
  try {
    const { slot } = await land({
      send: async (first) => {
        try { await rpc("sendTransaction", [sendable, { encoding: "base64", skipPreflight: !first, maxRetries: 0, preflightCommitment: "confirmed" }]); }
        catch (e) { if (!e.refused) sentOnce = true; throw e; }
        sentOnce = true;
      },
      status: async (history) => (await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: history }])).value[0],
      height: () => rpc("getBlockHeight", []),
      lastValid,
    });
    return slot;
  } catch (e) {
    // Certain: nothing went out, the network refused it, or it never landed. Anything else may still land.
    if (!sentOnce || e instanceof NeverLanded || /failed on chain/.test(e?.message || "")) throw e;
    throw Object.assign(new Error(UNCONFIRMED), { api: true, sent: true, signature, lastValid, cause: e });
  }
}

async function latest() {
  const { value } = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
  return { blockhash: value.blockhash, lastValidBlockHeight: BigInt(value.lastValidBlockHeight) };
}

/** The wallet signs a plain (version 0) transaction; we send it and wait for it to land. */
async function walletSends(instructions) {
  const lifetime = await latest();
  const tx = compileTransaction(pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(me.funder), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  ));
  const [signedB64] = await W().signAll([b64.to(new Uint8Array(getTransactionEncoder().encode(tx)))], `solana:${clientCluster}`);
  const signature = getSignatureFromTransaction(getTransactionDecoder().decode(b64.from(signedB64)));
  await landSigned(signedB64, signature, lifetime.lastValidBlockHeight);
  return signature;
}

/** The private account signs (and pays for) a plain version 0 transaction: no wallet prompt. */
async function accountSends(instructions) {
  const lifetime = await latest();
  const signed = await signTransactionMessageWithSigners(pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(me.signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  ));
  const signature = getSignatureFromTransaction(signed);
  await landSigned(getBase64EncodedWireTransaction(signed), signature, lifetime.lastValidBlockHeight);
  return signature;
}

/** Public SOL the private account keeps for its own network fees. */
export const ACCOUNT_FEES = 6_000_000n;
const FEES_LOW = 3_500_000n;

async function fundFees() {
  const has = BigInt(await client.getBalance(me.address));
  if (has < FEES_LOW) await walletSends([getTransferSolInstruction({ source: createNoopSigner(address(me.funder)), destination: me.address, amount: ACCOUNT_FEES - has })]);
}

/** The private account signs a version 1 transaction; re-sent until it lands. Returns the signature. */
async function submit(transaction) {
  assertIsTransactionWithBlockhashLifetime(transaction);
  const signed = await signTransactionWithSigners([me.signer], transaction);
  const signature = getSignatureFromTransaction(signed);
  const slot = await landSigned(getBase64EncodedWireTransaction(signed), signature, transaction.lifetimeConstraint.lastValidBlockHeight);
  await sync(slot).catch(() => {});
  return signature;
}

export async function sync(slot) {
  assertSameWallet();
  for (let attempt = 0; ; attempt++) {
    try { await syncWallet({ client, wallet: me.wallet, keys: me.keys, config: slot ? { requireSlot: slot } : {} }); return; }
    catch (e) { if (attempt >= 3) throw e; await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); }
  }
}

export async function isSetUp() {
  assertSameWallet();
  return isWalletRegistered({ rpc: client, owner: me.address });
}

/** One-time: publish the private account's shielded address so others can pay it. */
export async function setUp() {
  assertSameWallet();
  // Before anything is moved in: a wallet that signs the text differently each time (threshold/MPC signers) would
  // open a new, empty private account on every visit. Ask once more and refuse it.
  const again = await privateAccountSeed(await signKeyMessage(me.funder));
  assertSameWallet();
  if (again.some((b, i) => b !== me.seed[i])) throw new Error("NOT_DETERMINISTIC");
  await fundFees();
  const tx = await buildRegistrationTransaction({ client, owner: me.address, address: me.shielded });
  if (tx) await submit(tx);
}

/** Private balances after a fresh sync: [{ mint, amount }] (raw bigint), SOL first. */
export async function privateBalances() {
  await sync();
  return me.wallet.balances().map((b) => ({ mint: String(b.mint), amount: BigInt(b.amount) })).filter((b) => b.amount > 0n)
    .sort((a, b) => (a.mint === SOL ? -1 : b.mint === SOL ? 1 : 0));
}

/** Token accounts of `owner` on both token programs: [{ account, mint, amount, decimals, program, frozen, withheld }]. */
async function tokenAccounts(owner) {
  const out = [];
  for (const program of TOKEN_PROGRAMS) {
    const res = await rpc("getTokenAccountsByOwner", [String(owner), { programId: program }, { encoding: "jsonParsed" }]);
    for (const { pubkey, account } of res.value) {
      const info = account.data.parsed.info;
      const fee = (info.extensions || []).find((x) => x?.extension === "transferFeeAmount");
      out.push({ account: pubkey, mint: info.mint, amount: BigInt(info.tokenAmount.amount), decimals: info.tokenAmount.decimals, program, frozen: info.state === "frozen", withheld: BigInt(fee?.state?.withheldAmount ?? 0) > 0n });
    }
  }
  return out;
}

/**
 * The connected wallet's public balances, SOL first: [{ mint, amount, account, program, decimals }]. Then what sits
 * publicly on the private account (fee SOL, payouts sent to the private address, unfinished move-ins), marked
 * onPrivate: true. Those can't be moved in; returnToWallet() moves them to the wallet.
 */
export async function publicBalances() {
  assertSameWallet();
  const out = [{ mint: SOL, amount: BigInt(await client.getBalance(address(me.funder))), decimals: 9 }];
  for (const t of await tokenAccounts(me.funder)) if (t.amount > 0n) out.push({ mint: t.mint, amount: t.amount, account: t.account, program: t.program, decimals: t.decimals });
  const sol = BigInt(await client.getBalance(me.address)) - RENT_MIN - 5000n;
  if (sol > 0n) out.push({ mint: SOL, amount: sol, decimals: 9, onPrivate: true });
  for (const t of await tokenAccounts(me.address)) if (t.amount > 0n && !t.frozen) out.push({ mint: t.mint, amount: t.amount, account: t.account, program: t.program, decimals: t.decimals, onPrivate: true });
  return out;
}

/**
 * Return to wallet: everything public on the private account goes to the connected wallet, signed by the private
 * account (no wallet prompt). Tokens first (each emptied token account is closed, its rent to the wallet), then SOL
 * down to the rent-exempt minimum. Returns the signatures.
 */
export async function returnToWallet() {
  assertSameWallet();
  const to = address(me.funder), sigs = [];
  const list = (await tokenAccounts(me.address)).filter((t) => !t.frozen);
  // Three token accounts a transaction keeps it under the size limit.
  for (let i = 0; i < list.length; i += 3) {
    const ix = [];
    for (const t of list.slice(i, i + 3)) {
      const tokenProgram = address(t.program), mint = address(t.mint);
      if (t.amount > 0n) {
        const [ata] = await findAssociatedTokenPda({ owner: to, mint, tokenProgram });
        ix.push(
          getCreateAssociatedTokenIdempotentInstruction({ payer: me.signer, ata, owner: to, mint, tokenProgram }),
          getTransferCheckedInstruction({ source: address(t.account), mint, destination: ata, authority: me.signer, amount: t.amount, decimals: t.decimals }, { programAddress: tokenProgram }),
        );
      }
      // A Token-2022 account holding withheld transfer fees can't be closed; its rent stays.
      if (!t.withheld) ix.push(getCloseAccountInstruction({ account: address(t.account), destination: to, owner: me.signer }, { programAddress: tokenProgram }));
    }
    sigs.push(await accountSends(ix));
  }
  const sol = BigInt(await client.getBalance(me.address)) - RENT_MIN - 5000n;
  if (sol > 0n) sigs.push(await accountSends([getTransferSolInstruction({ source: me.signer, destination: to, amount: sol })]));
  return sigs;
}

/**
 * Payout recipients that can't safely take a public payout → [{ to, why }]. Refused: an address that exists and
 * isn't a plain wallet (a mint, token account, program...), a private address (send privately instead), and a SOL
 * payout below rent-exempt minimum to a new wallet (the network refuses it).
 */
export async function checkPayouts(rows, mint) {
  const bad = [];
  for (const r of rows) {
    const v = (await rpc("getAccountInfo", [r.to, { encoding: "jsonParsed" }]))?.value;
    if (v && (v.owner !== SYSTEM || v.executable)) bad.push({ to: r.to, why: "This isn't a wallet (it's a token, token account or program). Anything sent here is lost." });
    else if (!v && mint === SOL && BigInt(r.raw) < RENT_MIN) bad.push({ to: r.to, why: "A new wallet needs at least 0.00089 SOL to exist. Send more." });
    else if (await isRegistered(r.to)) bad.push({ to: r.to, why: "This is a private address. Send privately instead." });
  }
  return bad;
}

/** Move the shortfall from the wallet onto the private account. What an earlier failed attempt moved is used, never taken twice. */
async function moveIn(entry, amount) {
  const noop = createNoopSigner(address(me.funder));
  const sol = BigInt(await client.getBalance(me.address)), ix = [];
  let out;
  if (entry.mint === SOL) {
    const need = amount + ACCOUNT_FEES - sol;
    if (need > 0n) ix.push(getTransferSolInstruction({ source: noop, destination: me.address, amount: need }));
    out = { mint: SOL };
  } else {
    if (sol < FEES_LOW) ix.push(getTransferSolInstruction({ source: noop, destination: me.address, amount: ACCOUNT_FEES - sol }));
    const tokenProgram = address(entry.program), mint = address(entry.mint);
    const [ata] = await findAssociatedTokenPda({ owner: me.address, mint, tokenProgram });
    // A read error throws before anything is signed (fail closed).
    const held = BigInt((await rpc("getAccountInfo", [ata, { encoding: "jsonParsed", commitment: "confirmed" }]))?.value?.data?.parsed?.info?.tokenAmount?.amount ?? 0);
    if (held < amount) ix.push(
      getCreateAssociatedTokenIdempotentInstruction({ payer: noop, ata, owner: me.address, mint, tokenProgram }),
      getTransferCheckedInstruction({ source: address(entry.account), mint, destination: ata, authority: noop, amount: amount - held, decimals: entry.decimals }, { programAddress: tokenProgram }),
    );
    out = { mint: entry.mint, account: ata, program: entry.program };
  }
  if (ix.length) await walletSends(ix);
  return out;
}

export const ON_THE_WAY = "Your funds reached your private account, but the ring didn't take them yet. Press Move in again to retry (only what's missing is taken), or use Return to wallet in Private balance to move them back.";

// A Move in whose answer was lost (it may have landed): checked before the next Move in takes anything.
let unsettled = null; // { signature, lastValid, funder }
async function settled(p) {
  const st = (await rpc("getSignatureStatuses", [[p.signature], { searchTransactionHistory: true }])).value[0];
  if (st?.err) return "failed";
  if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return "landed";
  if (!st && BigInt(await rpc("getBlockHeight", [])) > BigInt(p.lastValid)) return "failed"; // expired, never landed
  return "pending";
}

/** Move in: wallet → private balance. entry is a wallet row from publicBalances(). */
export async function deposit(entry, amount) {
  assertSameWallet();
  amount = BigInt(amount);
  if (entry.onPrivate || amount <= 0n || amount > BigInt(entry.amount)) throw new Error("INSUFFICIENT");
  if (unsettled?.funder === me.funder) {
    const s = await settled(unsettled), { signature } = unsettled;
    if (s === "pending") throw Object.assign(new Error("Your last Move in isn't confirmed yet. Check your private balance in a minute before moving in again."), { api: true, sent: true, signature });
    unsettled = null;
    if (s === "landed") { await sync().catch(() => {}); throw Object.assign(new Error("Your last Move in landed after all. Check your private balance before moving in again."), { api: true, sent: true, signature }); }
  }
  const isSol = entry.mint === SOL;
  let target = null;
  if (!isSol) {
    const { program, extensions } = await mintInfo(entry.mint);
    const odd = program === TOKEN_PROGRAMS[1] ? extensions.filter((x) => !T22_OK.has(x)) : [];
    if (odd.length || program !== entry.program) throw Object.assign(new Error(`UNSUPPORTED_TOKEN ${odd.join(",")}`), { extensions: odd });
    const [ata] = await findAssociatedTokenPda({ owner: me.address, mint: address(entry.mint), tokenProgram: address(program) });
    target = { asset: address(entry.mint), splTokenAccount: ata, splTokenProgram: address(program) };
  }
  const common = { client, feePayer: me.address, recipient: me.shielded, amount };
  const build = () => whileProverBusy(() => buildDepositTransaction(isSol ? common : { ...common, ...target }));
  // Dry run before anything moves: the SDK reads the ring's registry and protocol config and throws its policy
  // errors (SPL interface creation restricted, ...). Building signs and sends nothing.
  await build();
  try {
    await moveIn(entry, amount);
  } catch (e) {
    if (e.sent) unsettled = { signature: e.signature, lastValid: e.lastValid, funder: me.funder };
    throw e;
  }
  try {
    return await submit(await build());
  } catch (e) {
    if (e.sent) unsettled = { signature: e.signature, lastValid: e.lastValid, funder: me.funder };
    if (!e.api && !e.sent) throw Object.assign(new Error(`${ON_THE_WAY} (${String(e?.code || e?.message || e).slice(0, 120)})`), { api: true, cause: e });
    throw e;
  }
}

/** Withdraw from the private balance to `to` (the connected wallet when omitted). Shows on chain as a public payout. */
export async function withdraw(mint, amount, to) {
  assertSameWallet();
  const recipient = address(to ?? me.funder);
  await fundFees();
  const common = { client, wallet: me.wallet, keys: me.keys, feePayer: me.address, recipient, amount: BigInt(amount) };
  if (mint === SOL) return submit(await whileProverBusy(() => buildWithdrawalTransaction(common)));
  const { program } = await mintInfo(mint);
  return submit(await whileProverBusy(() => buildWithdrawalTransaction({ ...common, asset: address(mint), splTokenProgram: address(program) })));
}

/** Private transfer to another Rings user. Only the two private-account addresses show on chain. */
export async function send(to, mint, amount) {
  assertSameWallet();
  const recipient = address(to);
  if (!(await isRegistered(to))) throw new Error("NOT_REGISTERED");
  await fundFees();
  await sync();
  return submit(await whileProverBusy(() => buildTransferTransaction({
    client, wallet: me.wallet, keys: me.keys, feePayer: me.address, recipient, amount: BigInt(amount), ...(mint === SOL ? {} : { asset: address(mint) }),
  })));
}

export function explain(e) {
  const codes = [];
  for (let x = e; x && codes.length < 5; x = x.cause) codes.push(x.code || x.message || String(x));
  const all = codes.join(" ");
  if (e?.api) return e.message;
  if (/WALLET_CHANGED/.test(all)) return "Your wallet changed. Unlock the private balance again.";
  if (/LOCKED|WALLET_NOT_CONNECTED/.test(all)) return "Connect your wallet and unlock your private balance first.";
  if (/INSUFFICIENT|insufficient/.test(all)) return "Not enough in that balance to cover it.";
  if (/NOT_REGISTERED/.test(all)) return "That address has no private balance set up, so it can't be paid privately.";
  if (/NOT_A_TOKEN/.test(all)) return "That isn't a token on this network.";
  if (/UNSUPPORTED_TOKEN/.test(all)) return "Private balances can't take this token (it has Token-2022 settings such as transfer fees or hooks). Nothing was moved.";
  if (/NOT_DETERMINISTIC/.test(all)) return "Your wallet signs the unlock message differently each time, so it would open a new, empty private balance on every visit. Use Phantom, Solflare, Backpack or a Ledger. Nothing was moved.";
  if (/BAD_WALLET_SIGNATURE/.test(all)) return "Your wallet's signature didn't check out against your address. Nothing was unlocked.";
  if (/SPL_INTERFACE_CREATION_RESTRICTED/.test(all)) return "Privacy Rings doesn't take this token yet. Nothing was moved.";
  if (/reject|denied|declin|cancel/i.test(all)) return "You declined it in your wallet. Nothing was sent.";
  if (e instanceof NeverLanded) return "The network didn't take it in time. Nothing was sent; try again.";
  if (/TOO_MANY_INPUTS/.test(all)) return "Your balance is in too many small pieces to send at once. Send a smaller amount first.";
  if (/aren't set up|429|Slow down/.test(all)) return codes.find((c) => /aren't set up|Slow down/.test(c)) || "Busy right now. Try again in a minute.";
  return `That didn't go through (${String(codes[0]).slice(0, 120)}). Nothing was taken; try again.`;
}
