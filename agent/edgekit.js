// edgekit agent client. No dependencies; runs in Node 18+, Deno, Bun, Workers and browsers.
//
//   import { Edgekit } from "./edgekit.js";
//   const ek = new Edgekit({ baseUrl: "https://<your edgekit site>" });
//   const tools = await ek.tools();                        // [{ name, title, group, kind, description, inputSchema, next? }]
//   const quote = await ek.call("swap_quote", { inputMint, outputMint, amount: "100000000" });
//
// Transaction tools return unsigned transactions. edgekit never sees a key: you pass a `sign` function that takes
// a base64 transaction and returns it signed (base64). See signAndSend below and the adapters in ./adapters.

export class EdgekitError extends Error {
  constructor(message, status, extra = {}) { super(message); this.name = "EdgekitError"; this.status = status; Object.assign(this, extra); }
}

export class Edgekit {
  constructor({ baseUrl, fetch: f = globalThis.fetch } = {}) {
    if (!/^https?:\/\//.test(baseUrl || "")) throw new Error("Pass { baseUrl }: the edgekit site to use, e.g. https://example.com");
    if (!f) throw new Error("No fetch available: pass { fetch }.");
    this.base = baseUrl.replace(/\/+$/, "");
    this.fetch = f;
    this._tools = null;
  }

  async tools() {
    if (!this._tools) {
      const r = await this.fetch(`${this.base}/api/agent/tools`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new EdgekitError(`Couldn't list tools (HTTP ${r.status}).`, r.status);
      this._tools = (await r.json()).tools;
    }
    return this._tools;
  }

  async call(name, args = {}) {
    const r = await this.fetch(`${this.base}/api/agent/tools/${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(args) });
    const d = await r.json().catch(() => null);
    if (!d?.ok) { const { ok, error, status, ...extra } = d || {}; throw new EdgekitError(error || `${name} failed (HTTP ${r.status}).`, status || r.status, extra); }
    return d.result;
  }

  // Sign each unsigned transaction a tool returned, send it, and wait until it is confirmed.
  // `sign(base64) => Promise<base64>` signs with your wallet. For swap_build results, use swap() instead.
  async signAndSend(transactionB64, sign, { timeoutMs = 60_000 } = {}) {
    const signed = await sign(transactionB64);
    const { signature } = await this.call("send_transaction", { signedTransaction: signed });
    return this.confirm(signature, timeoutMs);
  }

  async confirm(signature, timeoutMs = 60_000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const s = (await this.call("transaction_status", { signatures: [signature] })).statuses[0];
      if (s.status === "failed") throw new EdgekitError(`Transaction failed: ${JSON.stringify(s.error)}`, 422, { signature });
      if (s.status === "confirmed" || s.status === "finalized") return { signature, status: s.status };
      if (Date.now() > end) throw new EdgekitError("Not confirmed yet. Check transaction_status before trying again.", 504, { signature, unknown: true });
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  // Sign and send every transaction a wallet-only build returned (see builtTxs). `together` (multisend, burn, close:
  // one shared blockhash) sends them all first, then confirms; otherwise each is confirmed before the next is sent.
  async sendMany(list, sign, { together = false, timeoutMs = 90_000 } = {}) {
    if (!together) { const out = []; for (const t of list) out.push(await this.signAndSend(t, sign, { timeoutMs })); return out; }
    const sigs = [];
    for (const t of list) sigs.push((await this.call("send_transaction", { signedTransaction: await sign(t) })).signature);
    const out = [];
    for (const s of sigs) out.push(await this.confirm(s, timeoutMs));
    return out;
  }

  // Build, sign and execute a Jupiter swap in one go. amount is raw (lamports for SOL).
  async swap({ inputMint, outputMint, amount, taker, slippageBps }, sign) {
    const o = await this.call("swap_build", { inputMint, outputMint, amount: String(amount), taker, ...(slippageBps != null ? { slippageBps } : {}) });
    if (!o.transaction) throw new EdgekitError(o.problem || "The swap couldn't be built.", 422);
    const signed = await sign(o.transaction);
    return this.call("swap_execute", { signedTransaction: signed, requestId: o.requestId, wallet: taker });
  }
}

// A `sign` function from a @solana/web3.js Keypair (pass the module so this file needs no dependency):
//   import * as web3 from "@solana/web3.js";
//   const sign = keypairSigner(web3, Keypair.fromSecretKey(...));
// Extra keypairs (e.g. a new mint a launch tool asks you to create) go in `extra`.
export function keypairSigner(web3, keypair, extra = []) {
  return async (b64) => {
    const tx = web3.VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    await tx.sign([keypair, ...extra]); // web3.js 3.x signs async; 1.x returns undefined, so await is harmless
    let s = ""; for (const b of tx.serialize()) s += String.fromCharCode(b);
    return btoa(s);
  };
}

// The unsigned transactions a wallet-only build returned, whatever the tool calls them: `transaction` / `tx` (one),
// `transactions` (claims: send in order) or `txs` (multisend, burn, close: one blockhash, send together).
// Entries that name extra signers ({ tx, sign: [...] }, as launch tools return) are not wallet-only: null.
export function builtTxs(r) {
  for (const key of ["transaction", "tx"]) if (typeof r?.[key] === "string") return { key, list: [r[key]], together: false };
  for (const key of ["transactions", "txs"]) {
    const v = r?.[key];
    if (Array.isArray(v) && v.length && v.every((t) => typeof t === "string")) return { key, list: v, together: key === "txs" };
  }
  return null;
}
