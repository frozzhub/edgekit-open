// Agent tools with no matching /api route: a whole-wallet read, and the sign-then-send helpers an agent needs
// because it has no browser wallet to do them.
import { HttpError, limited, refuseBlocked } from "../http.js";
import { rpcCall, SOL_MINT } from "../rpc.js";
import { firstSignature } from "../swap.js";
import APP_TOOLS from "./app-tools.js";

const ADDR = "^[1-9A-HJ-NP-Za-km-z]{32,44}$";
const SIG = "^[1-9A-HJ-NP-Za-km-z]{64,90}$";
const B64 = "^[A-Za-z0-9+/]+={0,2}$";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const wallet = (d = "Wallet address") => ({ type: "string", pattern: ADDR, patternHint: "a Solana address", description: d });
const signedTx = (d) => ({ type: "string", pattern: B64, maxLength: 4000, patternHint: "a base64 transaction", description: d });

// raw integer string → decimal text, never rounded.
export function units(raw, decimals) {
  const v = BigInt(raw), d = BigInt(10) ** BigInt(decimals || 0);
  const whole = v / d, frac = (v % d).toString().padStart(decimals || 0, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// Token accounts (both programs, jsonParsed) → mint → { raw, decimals, frozen }, summed per mint.
export function holdingsOf(...results) {
  const out = new Map();
  for (const r of results) for (const a of r?.value || []) {
    const info = a?.account?.data?.parsed?.info, amt = info?.tokenAmount;
    if (!info?.mint || !/^\d+$/.test(String(amt?.amount))) continue;
    const h = out.get(info.mint) || { raw: 0n, decimals: amt.decimals, frozen: false };
    h.raw += BigInt(amt.amount);
    if (info.state === "frozen" && BigInt(amt.amount) > 0n) h.frozen = true;
    out.set(info.mint, h);
  }
  return out;
}

async function portfolio(a, { env }) {
  const opt = { encoding: "jsonParsed", commitment: "confirmed" };
  const [lam, t1, t2] = await Promise.all([
    rpcCall(env, "getBalance", [a.address, { commitment: "confirmed" }]),
    rpcCall(env, "getTokenAccountsByOwner", [a.address, { programId: TOKEN }, opt]),
    rpcCall(env, "getTokenAccountsByOwner", [a.address, { programId: TOKEN22 }, opt]),
  ]);
  const held = holdingsOf(t1, t2);
  // Prices, names and SOL's price from Helius DAS (cached upstream for a short while). Exact amounts come from the RPC.
  const info = new Map();
  let solUsd = null;
  for (let page = 1; page <= 5; page++) {
    const r = await rpcCall(env, "getAssetsByOwner", { ownerAddress: a.address, page, limit: 1000, displayOptions: { showFungible: true, showNativeBalance: page === 1 } });
    if (page === 1) solUsd = Number(r?.nativeBalance?.price_per_sol) || null;
    const items = Array.isArray(r?.items) ? r.items : [];
    for (const x of items) if (x?.token_info) info.set(x.id, { name: x.content?.metadata?.name || null, symbol: x.content?.metadata?.symbol || x.token_info.symbol || null, price: Number(x.token_info.price_info?.price_per_token) || null });
    if (items.length < 1000) break;
  }
  const lamports = String(lam?.value ?? 0);
  const solValue = solUsd ? (Number(lamports) / 1e9) * solUsd : null;
  const coins = [...held].filter(([m, h]) => h.raw > 0n && m !== SOL_MINT).map(([mint, h]) => {
    const i = info.get(mint) || {}, amount = units(h.raw, h.decimals);
    return { mint, name: i.name, symbol: i.symbol, raw: h.raw.toString(), decimals: h.decimals, amount, priceUsd: i.price, valueUsd: i.price ? Number(amount) * i.price : null, ...(h.frozen ? { frozen: true } : {}) };
  }).sort((x, y) => (y.valueUsd ?? -1) - (x.valueUsd ?? -1));
  const wsol = held.get(SOL_MINT);
  const total = (solValue || 0) + coins.reduce((n, c) => n + (c.valueUsd || 0), 0) + (wsol && solUsd ? (Number(wsol.raw) / 1e9) * solUsd : 0);
  return {
    address: a.address,
    totalUsd: total,
    sol: { lamports, amount: units(lamports, 9), priceUsd: solUsd, valueUsd: solValue },
    ...(wsol && wsol.raw > 0n ? { wrappedSol: { raw: wsol.raw.toString(), amount: units(wsol.raw, 9) } } : {}),
    coinCount: coins.length,
    unpricedCount: coins.filter((c) => c.valueUsd == null).length,
    coins: coins.slice(0, a.limit),
    note: "USD values are display figures from Helius prices; amounts are exact. Coins with no price aren't counted in totalUsd.",
  };
}

export default [
  {
    name: "get_portfolio", title: "Wallet portfolio", group: "Wallets", kind: "read",
    description: "Everything a wallet holds: SOL and every coin, with exact amounts, USD prices and the total value. Coins are sorted by value; spam airdrops with no price come last.",
    input: { type: "object", properties: { address: wallet(), limit: { type: "integer", minimum: 1, maximum: 500, default: 50, description: "How many coins to list (by value). Counts always cover all of them." } }, required: ["address"], additionalProperties: false },
    run: portfolio,
  },
  {
    name: "simulate_transaction", title: "Simulate a transaction", group: "Send", kind: "read",
    description: "Dry-run a transaction (signed or not) against the current chain and get the logs, error and compute used, without sending it. Use it before signing anything you are unsure of.",
    input: { type: "object", properties: { transaction: signedTx("Base64 transaction, as a transaction tool returned it or after signing") }, required: ["transaction"], additionalProperties: false },
    async run(a, { env, req }) {
      await limited(env, req, "rpc");
      const r = await rpcCall(env, "simulateTransaction", [a.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }]);
      const v = r?.value || {};
      return { ok: !v.err, error: v.err ?? null, unitsConsumed: v.unitsConsumed ?? null, logs: (v.logs || []).slice(-60) };
    },
  },
  {
    name: "send_transaction", title: "Send a signed transaction", group: "Send", kind: "transaction", destructive: true,
    description: "Send a transaction you have already signed to Solana and get its signature. This is the step that moves coins. Solana checks it first (preflight) and refuses one that would fail. For Jupiter swaps from swap_build, use swap_execute instead.",
    input: { type: "object", properties: { signedTransaction: signedTx("The signed transaction, base64") }, required: ["signedTransaction"], additionalProperties: false },
    async run(a, { env, req }) {
      refuseBlocked(env, req);
      await limited(env, req, "rpc");
      // The signature is known before sending, so a lost answer still tells the agent what to look up (review AGENT-1 M1).
      const own = firstSignature(a.signedTransaction);
      let signature;
      try { signature = await rpcCall(env, "sendTransaction", [a.signedTransaction, { encoding: "base64", maxRetries: 3, preflightCommitment: "confirmed" }]); }
      catch (e) {
        if (e instanceof HttpError && e.status === 400 && /already been processed/i.test(e.message) && own) return { signature: own, explorer: `https://solscan.io/tx/${own}`, alreadyLanded: true };
        if (e instanceof HttpError && e.status < 500) throw e;
        throw Object.assign(new HttpError(504, "Sent, but the answer was lost. It may still land: check transaction_status with this signature before building anything new."), { extra: own ? { signature: own } : null });
      }
      if (typeof signature !== "string") throw Object.assign(new HttpError(504, "Solana didn't return a signature. It may still land: check transaction_status with this signature."), { extra: own ? { signature: own } : null });
      return { signature, explorer: `https://solscan.io/tx/${signature}` };
    },
    next: "Call transaction_status with the signature until it says confirmed or finalized. Resending the same signed transaction is safe; never build a new one while the status is unknown and its blockhash hasn't expired (about 2 minutes after building).",
  },
  {
    name: "transaction_status", title: "Transaction status", group: "Send", kind: "read",
    description: "Whether transactions landed: processed, confirmed or finalized, or failed with an error. Unknown means Solana hasn't seen it yet or it expired. Unknown is final only once the transaction's blockhash expired, about 2 minutes after it was built; until then wait and check again, and don't build a replacement.",
    input: { type: "object", properties: { signatures: { type: "array", minItems: 1, maxItems: 50, description: "Transaction signatures to look up (1 to 50)", items: { type: "string", pattern: SIG, patternHint: "a transaction signature" } } }, required: ["signatures"], additionalProperties: false },
    async run(a, { env, req }) {
      await limited(env, req, "rpc");
      const r = await rpcCall(env, "getSignatureStatuses", [a.signatures, { searchTransactionHistory: true }]);
      return { statuses: a.signatures.map((signature, i) => { const s = r?.value?.[i]; return { signature, status: s ? (s.err ? "failed" : s.confirmationStatus || "processed") : "unknown", error: s?.err ?? null, slot: s?.slot ?? null }; }) };
    },
  },
  {
    name: "upload_image", title: "Upload a coin image", group: "Launch", kind: "read", writes: true,
    description: "Store a coin image (PNG, JPG, WebP or GIF, up to 2 MB) on edgekit and get back its link, for launch_pumpfun_metadata and the other launch tools. Give either a public https imageUrl or the image as base64.",
    input: { type: "object", properties: {
      imageUrl: { type: "string", pattern: "^https://", maxLength: 2000, patternHint: "an https link", description: "A public https link to the image" },
      imageBase64: { type: "string", pattern: B64, maxLength: 2_800_000, patternHint: "base64 image bytes (no data: prefix)", description: "The image bytes as base64, without a data: prefix" },
    }, additionalProperties: false },
    async run(a, { route, inner }) {
      if (!a.imageUrl === !a.imageBase64) throw new HttpError(400, "Give exactly one of imageUrl or imageBase64.");
      let bytes;
      if (a.imageBase64) { try { bytes = Uint8Array.from(atob(a.imageBase64), (c) => c.charCodeAt(0)); } catch { throw new HttpError(400, "imageBase64 isn't valid base64."); } }
      else {
        const r = await fetch(a.imageUrl, { signal: AbortSignal.timeout(10_000), redirect: "follow" }).catch(() => null);
        if (!r?.ok || !r.body) throw new HttpError(400, "Couldn't download that image.");
        if (Number(r.headers.get("content-length") || 0) > 2_000_000) throw new HttpError(413, "The image can be at most 2 MB.");
        const reader = r.body.getReader(), parts = [];
        let n = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          n += value.byteLength;
          if (n > 2_000_000) { reader.cancel().catch(() => {}); throw new HttpError(413, "The image can be at most 2 MB."); }
          parts.push(value);
        }
        bytes = new Uint8Array(n); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.byteLength; }
      }
      // The launch page's own upload route checks the type from the bytes and stores it; send it the same multipart form.
      const form = new FormData();
      form.append("file", new Blob([bytes]), "image");
      return route(inner("/api/launch/media", { method: "POST", body: form }));
    },
    next: "Pass the returned `image` link to launch_pumpfun_metadata (or the launch tool you are using).",
  },
  {
    name: "list_app_tools", title: "List every edgekit tool", group: "About", kind: "read",
    description: "Every tool page in the edgekit app (94+), with a link, including the ones that only run in a browser. Use it to find the right tool, or to send a person to a page.",
    input: { type: "object", properties: { group: { type: "string", maxLength: 40, description: "Only this group, e.g. Trade, Launch, Token, Wallets" } }, additionalProperties: false },
    run: (a, { url }) => {
      const g = a.group?.toLowerCase();
      return { tools: APP_TOOLS.filter((t) => !g || t.group.toLowerCase() === g).map((t) => ({ ...t, url: `${url.origin}/#/${t.id}` })) };
    },
  },
];
