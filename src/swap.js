// Swaps through Jupiter Swap API v2 (reused from WAiNK). We only build the order; the user's wallet signs it and
// Jupiter lands it. Our fee is Jupiter's referral fee, paid to JUP_REFERRAL_ACCOUNT (Jupiter keeps 20%). No account = no fee.
import { PublicKey, VersionedTransaction, SystemProgram, ComputeBudgetProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { HttpError } from "./http.js";

const JUP = "https://api.jup.ag/swap/v2";
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const headers = (env) => (env.JUP_API_KEY ? { "x-api-key": env.JUP_API_KEY } : {});

export function feeBps(env) {
  if (!env.JUP_REFERRAL_ACCOUNT) return 0;
  const bps = Number(env.SWAP_FEE_BPS) || 100;
  return Math.max(50, Math.min(255, Math.round(bps)));
}

// inputMint → outputMint, amount in the input's smallest units (string of digits).
export async function order(env, { inputMint, outputMint, amount, taker = null, slippageBps = null, metisOnly = false }) {
  if (!/^\d{1,20}$/.test(String(amount)) || BigInt(amount) <= 0n) throw new HttpError(400, "Enter an amount.");
  if (inputMint === outputMint) throw new HttpError(400, "Pick two different tokens.");
  const fee = feeBps(env);
  const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount) });
  // Only Metis (JUP6) orders pass orderShapeProblem; RFQ and other routers would be refused, so don't ask for them.
  // jupiterz seen to take effect 2026-12-03; Jupiter ignores names it doesn't know.
  if (taker) q.set("taker", taker);
  if (taker || metisOnly) q.set("excludeRouters", "jupiterz,dflow,okx");
  if (slippageBps != null) q.set("slippageBps", String(Math.max(1, Math.min(5000, Math.round(slippageBps)))));
  if (fee) { q.set("referralAccount", env.JUP_REFERRAL_ACCOUNT); q.set("referralFee", String(fee)); }
  let res, data;
  try {
    res = await fetch(`${JUP}/order?${q}`, { headers: headers(env), signal: AbortSignal.timeout(12_000) });
    data = await res.json().catch(() => ({}));
  } catch { throw new HttpError(502, "The swap service didn't answer. Try again in a moment."); }
  if ((res.status === 401 || res.status === 403) && env.JUP_API_KEY) return order({ ...env, JUP_API_KEY: "" }, { inputMint, outputMint, amount, taker, slippageBps });
  if (res.status === 429) throw new HttpError(429, "The swap service is busy. Try again in a few seconds.");
  // A referral account Jupiter won't take must never stop people trading: quote again without our fee.
  if (fee && res.status === 400 && /referral/i.test(String(data.error || ""))) {
    console.error("referral account refused, quoting without fee:", data.error);
    return order({ ...env, JUP_REFERRAL_ACCOUNT: "" }, { inputMint, outputMint, amount, taker, slippageBps });
  }
  if (!res.ok || !data.outAmount) throw new HttpError(422, "No route for this coin right now.");
  const out = {
    inputMint, outputMint, inAmount: String(data.inAmount), outAmount: String(data.outAmount),
    otherAmountThreshold: String(data.otherAmountThreshold ?? ""), slippageBps: Number(data.slippageBps) || null,
    impact: Math.abs(Number(data.priceImpact ?? Number(data.priceImpactPct) * 100)) || 0,
    feeBps: Number(data.feeBps) || 0, ourFeeBps: fee, router: data.router || null,
    route: (data.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean),
    transaction: data.transaction || null, requestId: data.requestId || null, errorCode: data.errorCode ?? null,
  };
  if (taker && out.transaction) {
    const why = !signedBy(out.transaction, taker) ? "taker not a signer" : orderShapeProblem(out.transaction, { inputMint, outputMint, amount, taker, slippageBps }, data);
    if (why) throw new HttpError(502, "The swap service sent back something unexpected. Nothing was signed.", `order refused: ${why}`);
  }
  if (taker && !out.transaction) out.problem = orderProblem(out);
  return out;
}

export function orderProblem(o) {
  if (o.errorCode === 1) return "Your wallet doesn't hold enough for this swap.";
  if (o.errorCode === 2) return "Your wallet needs a little more SOL to cover network fees.";
  return "The swap couldn't be built right now. Try a different amount.";
}

// The wallet must be one of the transaction's signers, or we would be asking it to sign someone else's tx.
export function signedBy(txB64, wallet) {
  try {
    const tx = VersionedTransaction.deserialize(fromB64(txB64));
    const n = tx.message.header.numRequiredSignatures;
    return tx.message.staticAccountKeys.slice(0, n).some((k) => k.toBase58() === wallet);
  } catch { return false; }
}

// Jupiter's swap program. No Jupiter SDK is installed: this is the program id in the two real v2 orders captured
// read-only on 2026-12-03 (test/review/fixtures/jup-orders.json).
const JUP6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const ROUTE_V2 = "bb64facc31c4af14", SHARED_ROUTE_V2 = "d19853937cfed8e9";
const MAX_PRIORITY_LAMPORTS = 5_000_000n; // 0.005 SOL
const AUTO_SLIPPAGE_CAP = 2000;
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
const u64At = (d, at) => new DataView(d.buffer, d.byteOffset + at, 8).getBigUint64(0, true);

// What a Jupiter order may do before the wallet sees it (MONEY-REVIEW-1 R2). Returns null if fine, else why not.
// Allowed: compute budget (fee capped), wrap SOL from the taker into the taker's own wSOL account, syncNative,
// close to the taker, create the taker's own token accounts, and exactly one Jupiter route whose numbers match
// the order we asked for. Anything else (another transfer, an approve, an unknown program) is refused.
export function orderShapeProblem(txB64, ask, data) {
  if (data.inputMint !== ask.inputMint || data.outputMint !== ask.outputMint) return "different pair";
  if (String(data.inAmount) !== String(ask.amount)) return "different amount";
  let m;
  try { m = VersionedTransaction.deserialize(fromB64(txB64)).message; } catch { return "unreadable tx"; }
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const acct = (ix, i) => keys[ix.accountKeyIndexes[i]] ?? null; // null = from a lookup table: can't be checked
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(ask.taker)).toBase58();
  let routes = 0, wrapped = 0n, cuLimit = 1_400_000n, cuPrice = 0n;
  for (const ix of m.compiledInstructions) {
    const prog = keys[ix.programIdIndex], d = ix.data;
    if (prog === ComputeBudgetProgram.programId.toBase58()) {
      if (d[0] === 2 && d.length === 5) cuLimit = BigInt(new DataView(d.buffer, d.byteOffset + 1, 4).getUint32(0, true));
      else if (d[0] === 3 && d.length === 9) cuPrice = u64At(d, 1);
      else if (d[0] !== 4) return "compute budget op " + d[0];
    } else if (prog === SystemProgram.programId.toBase58()) {
      // transfer: u32 2 then u64 lamports; accounts [from, to]
      if (d.length !== 12 || hex(d.subarray(0, 4)) !== "02000000") return "system op";
      if (ask.inputMint !== NATIVE_MINT.toBase58() || acct(ix, 0) !== ask.taker || acct(ix, 1) !== wsol) return "system transfer elsewhere";
      wrapped += u64At(d, 4);
    } else if (prog === TOKEN_PROGRAM_ID.toBase58() || prog === TOKEN_2022_PROGRAM_ID.toBase58()) {
      if (d.length !== 1) return "token op";
      if (d[0] === 17) { if (acct(ix, 0) !== wsol) return "syncNative elsewhere"; } // syncNative
      else if (d[0] === 9) { if (acct(ix, 1) !== ask.taker) return "close to someone else"; } // closeAccount [account, destination, owner]
      else return "token op " + d[0];
    } else if (prog === ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()) {
      // create (empty or 0) / createIdempotent (1): [payer, ata, owner, mint, system, token]
      if (d.length > 1 || (d.length === 1 && d[0] > 1)) return "ata op";
      if (acct(ix, 0) !== ask.taker || acct(ix, 2) !== ask.taker) return "ata for someone else";
    } else if (prog === JUP6) {
      const disc = hex(d.subarray(0, 8)), at = disc === ROUTE_V2 ? 8 : disc === SHARED_ROUTE_V2 ? 9 : -1;
      if (at < 0 || d.length < at + 18) return "route op " + disc;
      if (++routes > 1) return "more than one route";
      const slip = new DataView(d.buffer, d.byteOffset + at + 16, 2).getUint16(0, true);
      if (u64At(d, at) !== BigInt(ask.amount)) return "route in_amount";
      if (u64At(d, at + 8) !== BigInt(data.outAmount)) return "route quoted_out";
      if (slip !== Number(data.slippageBps) || slip > (ask.slippageBps != null ? Math.max(1, Math.min(5000, Math.round(ask.slippageBps))) : AUTO_SLIPPAGE_CAP)) return "route slippage " + slip;
      // The minimum we show must be the one the route enforces (MONEY-REVIEW-2 N3). Missing = shown as "–", and
      // keepsShownMin fails closed on it.
      const min = (BigInt(data.outAmount) * BigInt(10000 - slip)) / 10000n;
      if (data.otherAmountThreshold != null && String(data.otherAmountThreshold) !== String(min)) return "route minimum";
      // Where the bought coins go (N2). The destination token program sits in a lookup table in most real orders,
      // so accept the taker's ATA under either token program: both are the taker's own accounts.
      if (d.length < at + 22) return "route data";
      const fee = new DataView(d.buffer, d.byteOffset + at + 18, 4);
      if (fee.getUint16(0, true) !== Number(data.feeBps || 0) || fee.getUint16(2, true) !== 0) return "route fee";
      const out = new PublicKey(ask.outputMint), me = new PublicKey(ask.taker);
      const outs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((p) => getAssociatedTokenAddressSync(out, me, true, p).toBase58());
      const okDest = at === 8
        ? acct(ix, 0) === ask.taker && outs.includes(acct(ix, 2)) && acct(ix, 7) === JUP6
        : acct(ix, 1) === ask.taker && outs.includes(acct(ix, 5));
      if (!okDest) return "route destination";
    } else return "program " + prog;
  }
  if (routes !== 1) return "no route";
  if (wrapped > BigInt(ask.amount)) return "wraps more than asked";
  if ((cuLimit * cuPrice) / 1_000_000n > MAX_PRIORITY_LAMPORTS) return "priority fee too high";
  return null;
}

// Jupiter /execute codes that mean the swap did not land (or landed and reverted): safe to call a failure.
// -1000 "failed to land", -1001 "unknown", -2000/-2001 (RFQ) and anything unlisted: it may still land.
const NOT_LANDED = new Set([-1, -2, -3, -1002, -1003, -1004, -1005, -2002, -2003, -2004]);
// The first signature of a signed tx (byte 0 is the signature count), so an unknown outcome can always be tracked.
export function firstSignature(txB64) {
  try {
    const b = fromB64(txB64).subarray(1, 65); if (b.length !== 64) return null;
    let n = 0n, s = ""; for (const x of b) n = n * 256n + BigInt(x);
    while (n > 0n) { s = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[Number(n % 58n)] + s; n /= 58n; }
    for (const x of b) { if (x) break; s = "1" + s; }
    return s;
  } catch { return null; }
}
// Returns { ok, unknown, signature, error }. unknown = the tx may have been broadcast: never offer a retry on it.
export async function execute(env, { signedTransaction, requestId }) {
  const own = firstSignature(signedTransaction);
  const unknown = (signature) => ({ ok: false, unknown: true, signature: signature || own, error: "Not confirmed yet. Check your wallet's activity before trying again." });
  let res, data;
  try {
    res = await fetch(`${JUP}/execute`, { method: "POST", headers: { "content-type": "application/json", ...headers(env) }, body: JSON.stringify({ signedTransaction, requestId }), signal: AbortSignal.timeout(40_000) });
    data = await res.json().catch(() => null);
  } catch { return unknown(null); }
  if (data?.status === "Success") return { ok: true, unknown: false, signature: data.signature || own, error: null };
  const code = Number(data?.code);
  // Refused before Jupiter took it (4xx with a body), or a definite on-chain / not-landed code.
  const definite = data && data.status === "Failed" && Number.isInteger(code) && (code > 0 || NOT_LANDED.has(code));
  // A 4xx that carries a signature may have been broadcast: unknown, not refused (MONEY-REVIEW-2 N8).
  const refused = data && res.status >= 400 && res.status < 500 && data.status !== "Failed" && !data.signature;
  if (definite || refused) return { ok: false, unknown: false, signature: data.signature || null, error: data.error || "The swap failed on-chain." };
  return unknown(data?.signature);
}
