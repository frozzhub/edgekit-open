// Money review 5, T28 proof cards: a fake Helius (enhanced transactions in the real shape, with nativeTransfers,
// tokenTransfers and events.swap so a fix that reads the swap event works too), real ed25519 keys, the repo's D1
// stand-in with the real migrations, and a caller for the real /api/proof/* router. No network.
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { proof, proofMessage } from "../../src/proof.js";
import { HttpError, json } from "../../src/http.js";
import { makeD1 } from "../d1.js";

export const SOL = 1_000_000_000;
export const DAY = 86400;
export const FEE = 5000;
export const POOL = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

globalThis.caches = { default: { match: async () => null, put: async () => {} } };
let history = [];
export const setHistory = (h) => { history = h; };
globalThis.fetch = async (u) => {
  assert.match(String(u), /api\.helius\.xyz/);
  return new Response(JSON.stringify(/before=/.test(String(u)) ? [] : history.slice(0, 100))); // newest first, one page
};

export const freshEnv = () => ({ DB: makeD1(), PROOF_SALT: "review-salt", SOLANA_RPC_URL: "https://rpc.example/?api-key=k" });
export const randomAddress = () => new PublicKey(crypto.getRandomValues(new Uint8Array(32))).toBase58();
export const nonce = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
export const now = () => Math.floor(Date.now() / 1000);

export async function keypair() {
  const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const address = new PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))).toBase58();
  const sign = async (msg) => Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(msg))).toString("base64");
  return { address, sign };
}

// A signed create body. `msgArgs` are extra arguments for proofMessage(nonce, ts, host, label): the fix binds the
// host, so the default signs for edgekit.test, the host call() posts to by default.
export async function signedBody(kp, { msgArgs = ["edgekit.test"], extra = {} } = {}) {
  const n = nonce(), ts = now();
  return { address: kp.address, nonce: n, ts, signature: await kp.sign(proofMessage(n, ts, ...msgArgs)), ...extra };
}

export async function call(env, method, path, b, origin = "https://edgekit.test") {
  const url = new URL(path, origin);
  const req = new Request(url, method === "POST" ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : { method });
  try { const res = await proof(req, env, url, { body: (r) => r.json(), limited: async () => {}, json }); return { status: res.status, data: await res.json() }; }
  catch (e) { if (e instanceof HttpError) return { status: e.status, error: e.message }; throw e; }
}
// POST then GET: the public card, or the refusal.
export async function makeCard(env, b, origin) {
  const r = await call(env, "POST", "/api/proof/card", b, origin);
  if (r.status !== 200) return r;
  const g = await call(env, "GET", `/api/proof/card/${r.data.id}`, undefined, origin);
  return { status: g.status, id: r.data.id, card: g.data };
}

// One enhanced transaction for `wallet`. sol = the wallet's net native change (fees included), tokens = [[mint, rawDelta]].
// others = extra accountData rows; nativeTransfers / tokenTransfers / swap (events.swap) as Helius returns them.
export function etx({ sig, ts, wallet, sol, tokens = [], others = [], nativeTransfers = [], tokenTransfers = [], swap = null }) {
  return {
    signature: sig, timestamp: ts, type: "SWAP", source: "JUPITER", feePayer: wallet, fee: FEE, transactionError: null,
    accountData: [{ account: wallet, nativeBalanceChange: sol, tokenBalanceChanges: tokens.map(([mint, raw, decimals = 6]) => ({ userAccount: wallet, tokenAccount: "ata-" + mint.slice(0, 6), mint, rawTokenAmount: { tokenAmount: String(raw), decimals } })) }, ...others],
    nativeTransfers, tokenTransfers, events: swap ? { swap } : {},
  };
}

// An honest SOL <-> coin swap against POOL: the wallet pays/gets `lamports` plus the network fee.
export function swapTx(wallet, sig, ts, mint, side, lamports, raw) {
  const L = BigInt(lamports), R = BigInt(raw), F = BigInt(FEE);
  const buy = side === "buy";
  return etx({
    sig, ts, wallet, sol: Number(buy ? -(L + F) : L - F), tokens: [[mint, buy ? R : -R]],
    nativeTransfers: [buy ? { fromUserAccount: wallet, toUserAccount: POOL, amount: Number(L) } : { fromUserAccount: POOL, toUserAccount: wallet, amount: Number(L) }],
    tokenTransfers: [buy ? { fromUserAccount: POOL, toUserAccount: wallet, mint, tokenAmount: Number(R) / 1e6 } : { fromUserAccount: wallet, toUserAccount: POOL, mint, tokenAmount: Number(R) / 1e6 }],
    swap: buy
      ? { nativeInput: { account: wallet, amount: String(L) }, nativeOutput: null, tokenInputs: [], tokenOutputs: [{ userAccount: wallet, mint, rawTokenAmount: { tokenAmount: String(R), decimals: 6 } }], innerSwaps: [] }
      : { nativeInput: null, nativeOutput: { account: wallet, amount: String(L) }, tokenInputs: [{ userAccount: wallet, mint, rawTokenAmount: { tokenAmount: String(R), decimals: 6 } }], tokenOutputs: [], innerSwaps: [] },
  });
}

// A coin-to-coin swap (USDC -> USDT dust): Helius types it SWAP, parseSwap skips it, but it fills a slot of the 100.
export const junkTx = (wallet, sig, ts) => etx({ sig, ts, wallet, sol: -FEE, tokens: [[USDC, -1000], [USDT, 999]] });

// Deterministic PRNG for the simulated market.
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
