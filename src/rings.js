// Rings routes (/api/rings/*): the Helius RPC + Privacy Rings (SPR) proxy the browser SDK needs (T27).
// edgekit never holds funds: every private step is built, proved and signed in the user's browser. This only
// forwards checked calls so the Helius key stays on the server. Ported from dark-desk src/desk.js proxyRpc/proxySpr.
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { HttpError, refuseBlocked } from "./http.js";
import { rpcUrl } from "./rpc.js";

// What the Rings SDK and the wallet tools call. Anything else is refused.
export const RPC_METHODS = new Set([
  "getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getTokenAccountsByOwner", "getBalance", "getBlockHeight",
  "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getSignatureStatuses", "getSlot", "getEpochInfo",
  "getTransaction", "getGenesisHash", "simulateTransaction", "sendTransaction",
]);
// Scanning a whole program is the costly call; the SDK only ever scans the two Rings programs.
export const RING_PROGRAMS = new Set(["ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW", "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ"]);
const RING = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
// Programs a transaction sent through us may call: the two Rings programs, System, Token, Token-2022, ATA, Compute Budget.
export const SEND_PROGRAMS = new Set([...RING_PROGRAMS, "11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "ComputeBudget111111111111111111111111111111"]);
const MAX_RPC_BYTES = 20_000, MAX_SPR_BYTES = 300_000;

export const cluster = (env) => (env.RINGS_CLUSTER === "devnet" ? "devnet" : "mainnet");

// The Helius key comes out of SOLANA_RPC_URL (as src/wallet.js does), only when that URL is a Helius one: another
// provider's key is never sent to Helius. Never returned, logged or put in an error.
function heliusKey(env) {
  let k = null;
  try { const u = new URL(rpcUrl(env)); if (/(^|\.)helius-rpc\.com$/.test(u.hostname)) k = u.searchParams.get("api-key"); } catch {}
  if (!k) throw new HttpError(503, "Private balances aren't set up on this site yet.");
  return k;
}

// The only program scan the SDK makes: SPL asset registries on the ring program (fetchSplAssetRegistrations:
// dataSize 48 + discriminator 5 at offset 0). An unfiltered scan returns every account the program owns.
function sdkScan(params) {
  const [program, cfg] = params;
  const f = cfg?.filters;
  return program === RING && Array.isArray(f) && f.length === 2 && Object.keys(cfg).every((k) => ["commitment", "encoding", "filters"].includes(k))
    && f.some((x) => Number(x?.dataSize) === 48 && Object.keys(x).length === 1)
    && f.some((x) => x?.memcmp && Number(x.memcmp.offset) === 0 && x.memcmp.bytes === "BQ==" && x.memcmp.encoding === "base64");
}

/** Check a JSON-RPC body (one call; neither kit nor the SDK batches) and rebuild it field by field. Throws HttpError on anything not allowed. */
export function checkRpc(text) {
  if (typeof text !== "string" || text.length > MAX_RPC_BYTES) throw new HttpError(413, "That request is too big.");
  let c;
  try { c = JSON.parse(text); } catch { throw new HttpError(400, "That request couldn't be read."); }
  if (Array.isArray(c)) throw new HttpError(413, "One call per request.");
  if (!c || typeof c !== "object" || !RPC_METHODS.has(c.method)) throw new HttpError(403, "That request isn't allowed.");
  if (c.params !== undefined && !Array.isArray(c.params)) throw new HttpError(400, "That request couldn't be read.");
  if (c.method === "getProgramAccounts" && !sdkScan(c.params || [])) throw new HttpError(403, "That request isn't allowed.");
  const id = (v) => (typeof v === "string" || typeof v === "number" ? v : null);
  const clean = { jsonrpc: "2.0", id: id(c.id), method: c.method, params: c.params ?? [] };
  return { calls: [clean], sends: clean.method === "sendTransaction", body: JSON.stringify(clean) };
}

/** A sent transaction (base64 or base58 wire bytes) may only call SEND_PROGRAMS. Throws 403 otherwise. */
export function checkSend(params) {
  const [wire, cfg] = params;
  const refuse = () => { throw new HttpError(403, "That transaction isn't allowed here."); };
  if (typeof wire !== "string" || cfg?.encoding !== "base64") refuse();
  try {
    const tx = getTransactionDecoder().decode(Uint8Array.from(atob(wire), (ch) => ch.charCodeAt(0)));
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    // Program ids are always static accounts (a lookup table can't hold a called program). Version 1 (what Rings
    // builds) lists instruction headers; legacy and version 0 list instructions.
    const called = m.version === 1 ? m.instructionHeaders.map((h) => h.programAccountIndex) : m.instructions.map((ix) => ix.programAddressIndex);
    if (!called.length || called.some((i) => !SEND_PROGRAMS.has(m.staticAccounts[i]))) refuse();
  } catch (e) { if (e instanceof HttpError) throw e; refuse(); }
}

/** The path after /api/rings/spr, checked. Throws on anything that could leave /v1/spr. */
export function sprPath(pathname) {
  const rest = pathname.slice("/api/rings/spr".length);
  if (!/^[\w\-/.]*$/.test(rest) || rest.includes("..") || rest.includes("//") || (rest && !rest.startsWith("/"))) throw new HttpError(400, "Bad path.");
  return rest;
}

// The SDK and the land loop poll; a 429 from us (not Helius) is marked so the browser knows waiting is safe.
async function gate(env, req, limited) {
  try { await limited(env, req, "rpc"); }
  catch (e) {
    if (e instanceof HttpError && e.status === 429) throw Object.assign(new HttpError(429, e.message), { limiter: true });
    throw e;
  }
}

async function upstream(target, init) {
  try { return await fetch(target, { ...init, redirect: "manual", signal: AbortSignal.timeout(60_000) }); }
  // The fetch error can carry the URL, key included: replace it.
  catch { throw new HttpError(502, "Couldn't reach the privacy service. Try again in a moment.", "rings upstream: network"); }
}

export async function rings(req, env, url, { limited, json }) {
  const p = url.pathname.replace(/\/$/, ""), m = req.method;
  try {
    if (p === "/api/rings/config" && m === "GET") return json({ cluster: cluster(env) });

    if (p === "/api/rings/rpc" && m === "POST") {
      const ck = checkRpc(await req.text());
      if (ck.sends) { refuseBlocked(env, req); checkSend(ck.calls[0].params); }
      await gate(env, req, limited);
      const key = heliusKey(env);
      let res;
      try { res = await upstream(`https://${cluster(env)}.helius-rpc.com/?api-key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: ck.body }); }
      catch (e) {
        // Helius may have taken a send before the connection dropped: say "unknown", never "refused".
        if (!ck.sends || !(e instanceof HttpError)) throw e;
        console.error(e.detail);
        return json({ error: "Sent, but the answer was lost. It may still land.", unknown: true }, 504);
      }
      if (res.status >= 300 && res.status < 400) throw new HttpError(502, "Solana isn't answering as expected.", `rings rpc: HTTP ${res.status}`);
      return new Response(res.body, { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }

    // Indexer and prover. Prover bodies are encrypted to the prover's enclave; we only pass them along.
    if (p === "/api/rings/spr" || p.startsWith("/api/rings/spr/")) {
      if (m !== "GET" && m !== "POST") throw new HttpError(405, "Not allowed.");
      // Browsers mark another site's request; only this site's pages may use it (POSTs are also Origin-checked).
      const site = req.headers.get("sec-fetch-site");
      if (site && site !== "same-origin") throw new HttpError(403, "Requests must come from this site.");
      const rest = sprPath(p);
      if (m === "POST") refuseBlocked(env, req); // proving builds a transaction (D7)
      const sent = m === "POST" ? await req.arrayBuffer() : undefined;
      if (sent && sent.byteLength > MAX_SPR_BYTES) throw new HttpError(413, "That request is too big.");
      await gate(env, req, limited);
      const target = new URL(`https://${cluster(env)}.helius-rpc.com/v1/spr${rest}`);
      for (const [k, v] of url.searchParams) if (k !== "api-key") target.searchParams.set(k, v);
      target.searchParams.set("api-key", heliusKey(env));
      const headers = new Headers();
      for (const h of ["content-type", "accept"]) if (req.headers.get(h)) headers.set(h, req.headers.get(h));
      const res = await upstream(target, { method: m, headers, body: sent });
      // A redirect could echo our address, key included: never pass one on.
      if (res.status >= 300 && res.status < 400) throw new HttpError(502, "The privacy service isn't answering as expected.", `rings spr: HTTP ${res.status}`);
      const out = new Headers({ "cache-control": "no-store" });
      for (const h of ["content-type", "content-length"]) if (res.headers.get(h)) out.set(h, res.headers.get(h));
      return new Response(res.body, { status: res.status, headers: out });
    }
  } catch (e) {
    if (e?.limiter) return new Response(JSON.stringify({ error: e.message }), { status: 429, headers: { "content-type": "application/json", "cache-control": "no-store", "x-edgekit-limit": "1", "retry-after": "3" } });
    throw e;
  }
  throw new HttpError(404, "Not found.");
}
