// Money review 5, T27 Rings (docs/review/MONEY-REVIEW-5-RINGS.md): a small fake world. No tests in this file.
// - The real browser module (web/rings.js, what public/lib/rings.js bundles) runs in Node with the real Rings SDK.
// - Its RPC goes through the real Worker (src/index.js -> src/rings.js) to a fake chain; nothing touches the network.
// - Pages (public/tools/rings.js, public/tools/dev.js) run unchanged in a stub DOM, the way test/review5-otc does it.
import { readFileSync } from "node:fs";
import { getAddressDecoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, getTransactionEncoder, getSignatureFromTransaction } from "@solana/kit";

export const ORIGIN = "https://edgekit.test";
const KEY = "review5ringsKEY0123456789";

// The Worker logs its upstream errors (the indexer is not faked here); keep the test output readable.
const logErr = console.error;
console.error = (...a) => { if (!/^rings (upstream|spr|rpc)/.test(String(a[0]))) logErr(...a); };

// ---------- browser globals the module and the pages read ----------
const listeners = new Map();
export const win = {
  wallet: null,
  addEventListener: (t, f) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(f); },
  removeEventListener: (t, f) => listeners.get(t)?.delete(f),
  fire: (t) => { for (const f of [...(listeners.get(t) || [])]) f({ type: t }); },
};
globalThis.window = win;
globalThis.location = { origin: ORIGIN, hash: "" };
// Every wait in the module (land polls every 2.5 s, sync retries, prover back-off) runs at once here.
const realTimeout = setTimeout;
globalThis.setTimeout = (f, _ms, ...a) => realTimeout(f, 0, ...a);

export const R = await import("../../web/rings.js");
const { default: worker } = await import("../../src/index.js");

// ---------- wallets: real ed25519 keys, deterministic signatures (as Phantom's) ----------
export async function makeWallet({ random = false } = {}) {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const address = getAddressDecoder().decode(pub);
  const sign = async (bytes) => new Uint8Array(await crypto.subtle.sign("Ed25519", kp.privateKey, bytes));
  const w = {
    address, messages: [], signed: [],
    // random: a wallet whose signatures are not deterministic (threshold/MPC signers sign with a fresh nonce)
    async signMessage(bytes) { w.messages.push(new TextDecoder().decode(bytes)); return random ? crypto.getRandomValues(new Uint8Array(64)) : sign(bytes); },
    async signAll(b64s) {
      const out = [];
      for (const b of b64s) {
        const tx = getTransactionDecoder().decode(Uint8Array.from(Buffer.from(b, "base64")));
        const signed = { ...tx, signatures: { ...tx.signatures, [address]: await sign(tx.messageBytes) } };
        w.signed.push(signed);
        out.push(Buffer.from(getTransactionEncoder().encode(signed)).toString("base64"));
      }
      return out;
    },
    cancelled: () => false,
  };
  return w;
}

// Lamports a signed (kit) transaction moves to `dest` with System transfers.
export function solTo(tx, dest) {
  const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  let sum = 0n;
  for (const ix of m.instructions) {
    const d = Buffer.from(ix.data ?? []);
    if (m.staticAccounts[ix.programAddressIndex] === "11111111111111111111111111111111" && d.readUInt32LE(0) === 2 && m.staticAccounts[ix.accountIndices[1]] === dest) sum += d.readBigUInt64LE(4);
  }
  return sum;
}

// ---------- the fake chain behind Helius ----------
// A fresh blockhash per read, as a real cluster gives one every ~400 ms (two presses never sign the same bytes).
const freshHash = () => getAddressDecoder().decode(crypto.getRandomValues(new Uint8Array(32)));
export function makeChain() {
  const c = {
    lamports: new Map(), // address -> bigint
    tokens: new Map(), // token account -> { mint, owner, amount }
    mints: new Map(), // mint -> jsonParsed info
    raw: new Map(), // address -> { owner, data: Uint8Array } for base64 reads
    landed: new Set(),
    sends: [], // { b64, payer, forwarded, error }
    // Per test: what the network does with a send. Return { error } to refuse it (simulation failure), or nothing to land it.
    onSend: () => {},
    // Per test: throw here to drop the connection after Helius accepted the send (the Worker's fetch rejects).
    afterForward: () => {},
  };
  const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
  c.handle = (call) => {
    const [a, cfg] = call.params || [];
    switch (call.method) {
      case "getBalance": return ok(call.id, { context: { slot: 1 }, value: Number(c.lamports.get(a) ?? 0n) });
      case "getLatestBlockhash": return ok(call.id, { context: { slot: 1 }, value: { blockhash: freshHash(), lastValidBlockHeight: 1000 } });
      case "getBlockHeight": return ok(call.id, 10);
      case "getMinimumBalanceForRentExemption": return ok(call.id, 2039280);
      case "getSignatureStatuses": return ok(call.id, { context: { slot: 1 }, value: a.map((s) => (c.landed.has(s) ? { slot: 5, confirmations: null, err: null, confirmationStatus: "confirmed" } : null)) });
      case "getTokenAccountsByOwner": return ok(call.id, { context: { slot: 1 }, value: [...c.tokens].filter(([, t]) => t.owner === a && (t.program || "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") === cfg.programId).map(([pubkey, t]) => ({ pubkey, account: { owner: cfg.programId, data: { parsed: { info: { mint: t.mint, owner: t.owner, tokenAmount: { amount: String(t.amount), decimals: c.mints.get(t.mint)?.decimals ?? 6 } } } } } })) });
      case "getAccountInfo": {
        if (cfg?.encoding === "jsonParsed") {
          if (c.tokens.has(a)) { const t = c.tokens.get(a); return ok(call.id, { context: { slot: 1 }, value: { owner: t.program, lamports: 2039280, data: { parsed: { type: "account", info: { mint: t.mint, owner: t.owner, tokenAmount: { amount: String(t.amount) } } } } } }); }
          if (c.mints.has(a)) { const m = c.mints.get(a); return ok(call.id, { context: { slot: 1 }, value: { owner: m.program, lamports: 1461600, data: { parsed: { type: "mint", info: m } } } }); }
          return ok(call.id, { context: { slot: 1 }, value: null });
        }
        const r = c.raw.get(a);
        return ok(call.id, { context: { slot: 1 }, value: r ? { data: [Buffer.from(r.data).toString("base64"), "base64"], executable: false, lamports: 1_000_000, owner: r.owner, rentEpoch: 0, space: r.data.length } : null });
      }
      case "sendTransaction": {
        let payer = null, sig = null;
        try { const tx = getTransactionDecoder().decode(Uint8Array.from(Buffer.from(a, "base64"))); payer = Object.keys(tx.signatures)[0]; sig = getSignatureFromTransaction(tx); } catch {}
        const s = { b64: a, payer, sig, forwarded: true };
        c.sends.push(s);
        const r = c.onSend(s, c) || {};
        if (r.error) { s.forwarded = false; return { jsonrpc: "2.0", id: call.id, error: { code: -32002, message: r.error } }; }
        if (sig) c.landed.add(sig);
        return ok(call.id, sig || "unknown");
      }
      default: return { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: `fake chain: ${call.method}` } };
    }
  };
  return c;
}

// Everything the browser fetches goes to the real Worker; the Worker's own fetch to Helius comes to the fake chain.
export const env = { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${KEY}`, ASSETS: { fetch: () => new Response("", { status: 404 }) } };
export function connect(chain) {
  const browserSends = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input), ORIGIN);
    if (url.origin === ORIGIN) {
      const req = new Request(url, { method: init.method || "GET", headers: { ...(init.headers || {}), origin: ORIGIN }, body: init.body });
      browserSends.push(url.pathname);
      return worker.fetch(req, env, { waitUntil() {} });
    }
    if (url.hostname.endsWith("helius-rpc.com") && url.pathname === "/") {
      const body = JSON.parse(String(init.body));
      const out = Array.isArray(body) ? body.map(chain.handle) : chain.handle(body);
      if ((Array.isArray(body) ? body : [body]).some((x) => x.method === "sendTransaction")) chain.afterForward(chain);
      return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return browserSends;
}

// ---------- pages in a stub DOM ----------
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const appSrc = read("../../public/app.js");
const { fmt } = new Function(`${appSrc.slice(appSrc.indexOf("// ---------- formatting ----------"), appSrc.indexOf("// ---------- network ----------"))}; return { fmt };`)();
export const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => realTimeout(r, 1)); };

// Loads one page script (public/tools/<file>) and returns its tools by id, a stub DOM and what the user saw.
export function loadPage(file, { Rings, api = async () => ({}), confirm = async () => true } = {}) {
  const els = new Map();
  const el = (sel) => {
    const e = { sel, innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, focus() {}, addEventListener() {} };
    e.querySelector = () => ({ style: {} });
    // Recipient rows are found by their data-i in the HTML the page drew, as the browser would.
    e.querySelectorAll = (q) => (q === "[data-mode] button" ? modeButtons() : q === ".rg-row" ? [...e.innerHTML.matchAll(/class="rg-row" data-i="(\d+)"/g)].map((m) => Object.assign($(`row-${m[1]}`), { dataset: { i: m[1] } })) : []);
    return e;
  };
  let modes;
  const modeButtons = () => (modes ||= [Object.assign(el("mode-private"), { dataset: { v: "private" } }), Object.assign(el("mode-public"), { dataset: { v: "public" } })]);
  const $ = (sel, parent) => { const k = parent?.sel?.startsWith("row-") ? `${parent.sel} ${sel}` : sel; if (!els.has(k)) els.set(k, el(k)); return els.get(k); };
  const ui = { confirms: [], toasts: [], fails: [] };
  async function busy(btn, fn) { if (btn.dataset.busy) return; btn.dataset.busy = "1"; btn.disabled = true; try { return await fn(() => {}); } finally { delete btn.dataset.busy; btn.disabled = false; } }
  const tools = new Map();
  let current = null;
  const B = {
    $, esc, icon: () => "", fmt, api, post: api, alive: (r) => r === current, skeleton: () => "", avatar: () => "",
    copyBtn: (t, label) => `<button data-copy="${esc(t)}">${esc(label ?? t)}</button>`,
    needWallet: () => win.wallet?.address || null, connect: async () => {}, blockedNotice: () => "", cfg: { blocked: false }, config: async () => ({}),
    toast: (t, k) => ui.toasts.push([t, k]), fail: (e) => ui.fails.push(e), confirm: async (o) => { ui.confirms.push(o); return confirm(o); }, busy,
    tool: (d) => tools.set(d.id, d), solscan: (x) => `https://solscan.io/tx/${x}`,
  };
  win.B = B; globalThis.B = B;
  if (Rings) win.Rings = Rings; else delete win.Rings;
  const document = { head: { insertAdjacentHTML() {}, append() {} }, getElementById: () => ({}), createElement: () => ({}) };
  new Function("window", "document", "location", "B", read(`../../public/tools/${file}`))(win, document, globalThis.location, B);
  const open = (id, arg) => { els.clear(); modes = null; current = el("root"); tools.get(id).render(current, arg); return current; };
  const click = (sel) => { const b = $(sel); if (b.disabled || b.hidden || !b.onclick) return null; return b.onclick({ currentTarget: b, target: b }); };
  // Types into recipient row i the way the input events do.
  const type = (i, to, amount) => { $("[data-to]", $(`row-${i}`)).oninput({ target: { value: to } }); $("[data-amt]", $(`row-${i}`)).oninput({ target: { value: amount } }); };
  return { tools, open, $, ui, click, type, modeButtons };
}

// The Rings object the pages see: the real module, with the money calls swapped for recorders unless a test keeps them.
export function pageRings(over = {}) {
  return { ...R, init: async () => {}, ...over };
}
