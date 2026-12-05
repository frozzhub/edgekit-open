// Money review 5, T26 pay (docs/review/MONEY-REVIEW-5-PAY.md): a fake chain for /api/pay/status and a fake
// network (RPC, open.er-api, pump.fun, Jupiter) for /api/pay/request. Txs carry real-shaped system transfer
// instructions, so a fix that reads instructions works with these tests as well as one that reads balances.
import { b58, USDC, pay } from "../../src/pay.js";
import { makeD1 } from "../d1.js";

export const ME = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9";
export const PAYER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
export const PAYER2 = "5rKwuwACvgLCPR1wxVKdzHieEJWRE8Zr4da9BbqNrJ61";
export const SYS = "11111111111111111111111111111111";
export const TOKEN = "TokenkegQfeZyiNwAJbNbGkPTKZP3aX4tKoToFEbV5X";
export const REF_A = "RefA111111111111111111111111111111111111111";
export const REF_B = "RefB111111111111111111111111111111111111111";
export { USDC };

const le = (n, bytes) => { const out = []; let v = BigInt(n); for (let i = 0; i < bytes; i++) { out.push(Number(v & 255n)); v >>= 8n; } return out; };

// `payer` sends `lamports` to `to` in ONE system transfer instruction whose accounts are [payer, to, ...refs]
// (Solana Pay puts the reference on the transfer instruction as a read-only non-signer key).
export function solTx({ payer = PAYER, to = ME, lamports, refs }) {
  const keys = [payer, to, SYS, ...refs];
  const pre = keys.map((k, i) => (i === 0 ? 10_000_000_000 : i === 1 ? 1_000_000_000 : 1));
  const post = pre.map((v, i) => (i === 0 ? v - lamports - 5000 : i === 1 ? v + lamports : v));
  return {
    blockTime: 1, slot: 1, version: "legacy",
    transaction: { signatures: ["x"], message: {
      header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 + refs.length },
      accountKeys: keys, recentBlockhash: SYS,
      instructions: [{ programIdIndex: 2, accounts: [0, 1, ...refs.map((_, i) => 3 + i)], data: b58(new Uint8Array([...le(2, 4), ...le(lamports, 8)])), stackHeight: null }],
    } },
    meta: { err: null, status: { Ok: null }, fee: 5000, preBalances: pre, postBalances: post, preTokenBalances: [], postTokenBalances: [], innerInstructions: [], logMessages: [], loadedAddresses: { writable: [], readonly: [] } },
  };
}

// A fake RPC. `chain` is a list of { sig, tx }, oldest first. getSignaturesForAddress honours limit/before/until
// like the real one (newest first), so a fix that pages through the list sees the whole history.
export function rpcOf(chain) {
  const calls = [];
  const rpc = async (env, method, params) => {
    calls.push(method);
    if (method === "getSignaturesForAddress") {
      const [address, o = {}] = params;
      let list = chain.filter((c) => c.tx.transaction.message.accountKeys.includes(address)).reverse();
      if (o.before) list = list.slice(list.findIndex((c) => c.sig === o.before) + 1);
      if (o.until) { const i = list.findIndex((c) => c.sig === o.until); if (i >= 0) list = list.slice(0, i); }
      return list.slice(0, Math.min(o.limit ?? 1000, 1000)).map((c) => ({ signature: c.sig, slot: 1, err: c.tx.meta.err, memo: null, blockTime: 1, confirmationStatus: "finalized" }));
    }
    if (method === "getTransaction") return chain.find((c) => c.sig === params[0])?.tx ?? null;
    throw new Error("fake rpc has no answer for " + method);
  };
  rpc.calls = calls;
  return rpc;
}

// Each call is a fresh "device" (no shared page storage). env carries a real-SQL D1 with the repo's migrations,
// so a fix that records claims in D1 works here.
export const freshEnv = () => ({ DB: makeD1() });

// ---------- /api/pay/request with a stubbed network ----------
// prices: { pumpSol, jupSol, jupUsdc }, fx: rates per USD. rpcAccounts: address → { owner, executable } for any
// RPC read of an account (getAccountInfo / getMultipleAccounts / getBalance).
export function net({ pumpSol = 200, jupSol = 200, jupUsdc = 1, fx = { USD: 1, EUR: 0.9, IDR: 16000, THB: 36 }, rpcAccounts = {} } = {}) {
  const seen = [];
  const account = (a) => (rpcAccounts[a] ? { lamports: 2_039_280, owner: rpcAccounts[a].owner, executable: !!rpcAccounts[a].executable, rentEpoch: 0, space: 165, data: ["", "base64"] } : null);
  const fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input);
    seen.push(url);
    const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://open.er-api.com/")) return ok({ result: "success", time_last_update_unix: 1764800000, rates: fx });
    if (url.startsWith("https://frontend-api-v3.pump.fun/sol-price")) return ok({ solPrice: pumpSol });
    if (url.startsWith("https://api.jup.ag/price/v3")) {
      const ids = new URL(url).searchParams.get("ids").split(",");
      const px = { So11111111111111111111111111111111111111112: jupSol, [USDC]: jupUsdc };
      return ok(Object.fromEntries(ids.filter((i) => px[i] != null).map((i) => [i, { usdPrice: px[i], decimals: i === USDC ? 6 : 9 }])));
    }
    if (url.startsWith("https://rpc.test")) {
      const b = JSON.parse(init.body || "{}"), p = b.params || [];
      const r = b.method === "getAccountInfo" ? { context: { slot: 1 }, value: account(p[0]) }
        : b.method === "getMultipleAccounts" ? { context: { slot: 1 }, value: (p[0] || []).map(account) }
        : b.method === "getBalance" ? { context: { slot: 1 }, value: account(p[0])?.lamports ?? 0 }
        : null;
      return ok(r == null ? { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "fake rpc: no " + b.method } } : { jsonrpc: "2.0", id: 1, result: r });
    }
    return new Response("not stubbed: " + url, { status: 599 });
  };
  return { fetch, seen };
}

// Calls the real router with globalThis.fetch swapped for `n.fetch` for the duration of the call.
export async function request(bodyObj, n = net(), env = { SOLANA_RPC_URL: "https://rpc.test/" }) {
  const real = globalThis.fetch;
  globalThis.fetch = n.fetch;
  try {
    const url = new URL("https://x.test/api/pay/request");
    const req = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bodyObj) });
    const res = await pay(req, env, url, { body: (r) => r.json(), limited: async () => {}, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }) });
    return { status: res.status, body: await res.json() };
  } finally { globalThis.fetch = real; }
}
