// Solana RPC: a read-mostly proxy for the browser, so the RPC key stays on the server.
import { HttpError } from "./http.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";

export function rpcUrl(env) {
  const v = String(env.SOLANA_RPC_URL || "").trim();
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[A-Za-z0-9-]{20,80}$/.test(v)) return `https://mainnet.helius-rpc.com/?api-key=${v}`;
  // The public RPC refuses every request that carries Cloudflare's CF-Worker header (found in T5), so a Worker
  // without SOLANA_RPC_URL cannot read the chain at all: fail loudly instead of falling back.
  throw new HttpError(503, "Solana reads aren't set up on this site yet.", "SOLANA_RPC_URL is not set");
}

export async function rpcCall(env, method, params) {
  let last;
  // One try for a send: a retry after a lost answer meets "already processed" and reads as a refusal (MONEY-REVIEW-2 N1).
  const tries = method === "sendTransaction" ? 1 : 3;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(rpcUrl(env), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(12_000) });
      const b = await res.json().catch(() => ({}));
      if (res.ok && !b.error) return b.result;
      last = b.error?.message || `HTTP ${res.status}`;
      if (b.error && res.ok) { const e = new HttpError(400, b.error.message || "Solana refused that."); e.detail = `${method}: ${last}`; throw e; }
    } catch (e) { if (e instanceof HttpError) throw e; last = e?.message; }
    if (i + 1 < tries) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  throw new HttpError(502, "Couldn't reach Solana right now. Try again in a moment.", `${method}: ${last}`);
}

// What the browser may ask through us. sendTransaction relays a tx the user already signed.
const ALLOWED = new Set([
  "getBalance", "getAccountInfo", "getMultipleAccounts", "getTokenAccountsByOwner", "getTokenAccountBalance",
  "getTokenLargestAccounts", "getTokenSupply", "getLatestBlockhash", "getSignatureStatuses", "getMinimumBalanceForRentExemption",
  "simulateTransaction", "sendTransaction", "getFeeForMessage", "getBlockHeight",
]);

export async function proxy(env, b) {
  const method = String(b?.method || "");
  if (!ALLOWED.has(method)) throw new HttpError(400, "That request isn't allowed.");
  const params = Array.isArray(b.params) ? b.params : [];
  if (JSON.stringify(params).length > 20_000) throw new HttpError(413, "That request is too big.");
  return rpcCall(env, method, params);
}
