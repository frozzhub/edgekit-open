// walletscan routes (/api/walletscan/*, T24): address poisoning check and NFT scam check. Read-only.
// The Helius key comes out of SOLANA_RPC_URL as in wallet.js: never returned, logged or put in an error detail.
import { HttpError, addr } from "./http.js";
import { rpcUrl, rpcCall } from "./rpc.js";

export const MAX_TRANSFERS = 300; // 3 Helius pages of 100
export const DUST = 100_000; // lamports (0.0001 SOL): at or under this an incoming SOL transfer counts as dust
export const MAX_NFTS = 2000; // 2 DAS pages of 1000

function heliusKey(env) {
  let k = null;
  try { k = new URL(rpcUrl(env)).searchParams.get("api-key"); } catch {}
  if (!k) throw new HttpError(503, "Transfer history isn't set up on this site yet.");
  return k;
}

// Same first 3 and last 3 characters, different address: what a poisoner grinds a vanity address for (4+3 and 3+4 are cheaper than 4+4).
// A random pair matches about 1 in 38 billion times, so this stays quiet on honest histories.
export const lookAlike = (a, b) => a !== b && a.length > 8 && a.slice(0, 3) === b.slice(0, 3) && a.slice(-3) === b.slice(-3);

// Enhanced transactions → where the wallet really sent value (plain TRANSFERs only, so swap legs to pools stay out), and look-alikes of those anywhere in its history.
// A transfer out with an amount above zero needs the wallet's signature, so it's real; zero-value "sends" can be faked by anyone.
export function poison(txs, wallet) {
  const sent = new Map(), paid = new Map(), seen = new Map();
  const bump = (m, a, t, extra) => { const r = m.get(a) || { address: a, count: 0, last: null, ...extra }; r.count++; if (t && (!r.last || t > r.last)) r.last = t; m.set(a, r); return r; };
  for (const tx of txs || []) {
    if (!tx || tx.transactionError) continue;
    const t = Number.isFinite(tx.timestamp) ? tx.timestamp : null;
    const moves = [
      ...(tx.nativeTransfers || []).map((n) => ({ from: n.fromUserAccount, to: n.toUserAccount, zero: !(Number(n.amount) > 0), dust: Number(n.amount) > 0 && Number(n.amount) <= DUST })),
      ...(tx.tokenTransfers || []).map((n) => ({ from: n.fromUserAccount, to: n.toUserAccount, zero: !(Number(n.tokenAmount) > 0), dust: false })),
    ];
    for (const m of moves) {
      if (typeof m.from !== "string" || typeof m.to !== "string" || m.from === m.to) continue;
      if (m.from === wallet && !m.zero && tx.type === "TRANSFER") bump(sent, m.to, t);
      // A real payment in needs the sender's signature, so it marks an address the owner may copy to pay back. Dust doesn't count.
      if (m.to === wallet && !m.zero && !m.dust && tx.type === "TRANSFER") bump(paid, m.from, t);
      const other = m.from === wallet ? m.to : m.to === wallet ? m.from : null;
      if (!other) continue;
      const r = bump(seen, other, t, { zero: 0, dust: 0 });
      if (m.zero) r.zero++; else if (m.dust && m.to === wallet) r.dust++;
    }
  }
  const lookalikes = [];
  const known = [...sent.values(), ...[...paid.values()].filter((p) => !sent.has(p.address)).map((p) => ({ ...p, paidYou: true }))];
  for (const real of known) for (const s of seen.values()) {
    if (!lookAlike(real.address, s.address)) continue;
    // Two look-alikes that both only paid in: report the pair once, the one that paid more often as the real one.
    if (real.paidYou && sent.has(s.address)) continue; // the address the wallet sent to is the real one
    if (real.paidYou && paid.has(s.address) && (paid.get(s.address).count > real.count || (paid.get(s.address).count === real.count && s.address < real.address))) continue;
    lookalikes.push({ real: real.address, fake: s.address, count: s.count, zero: s.zero, dust: s.dust, last: s.last, alsoSent: sent.has(s.address), ...(real.paidYou ? { paidYou: true } : {}) });
  }
  lookalikes.sort((a, b) => (b.last || 0) - (a.last || 0));
  return { sent: [...sent.values()].sort((a, b) => (b.last || 0) - (a.last || 0)), lookalikes };
}

const LINK = /(https?:\/\/|www\.|t\.me\/|\b[a-z0-9-]{2,}\.(com|io|xyz|net|org|app|fun|site|online|gift|top|live|pro|gg|lol|click|claims?|link|info|vip|cc)\b)/i;
const WORDS = /\b(claim|claimable|reward|rewards|visit)\b/i;

// One DAS asset → a plain record with scam flags. Fungible tokens return null.
export function nftOf(a) {
  if (!a || /fungible/i.test(String(a.interface || ""))) return null;
  const md = a.content?.metadata || {};
  const name = String(md.name || "").trim(), desc = String(md.description || "").slice(0, 2000);
  const groups = (a.grouping || []).filter((g) => g.group_key === "collection" && typeof g.group_value === "string");
  const col = groups.find((g) => g.verified !== false) || null;
  const compressed = !!a.compression?.compressed;
  const flags = [];
  if (LINK.test(name) || LINK.test(desc)) flags.push("link");
  if (WORDS.test(name) || WORDS.test(desc)) flags.push("words");
  if (!col) flags.push("unverified");
  if (compressed && !col) flags.push("compressed");
  const scam = flags.includes("link") || flags.includes("words") || (compressed && !col);
  return { id: a.id, name: name || null, compressed, collection: col?.group_value || null, collectionName: col?.collection_metadata?.name || null, flags, scam };
}

// Group by verified collection; everything without one goes into a single "No verified collection" group.
export function groupNfts(assets) {
  const by = new Map();
  for (const n of assets.map(nftOf).filter(Boolean)) {
    const key = n.collection || "";
    const g = by.get(key) || { collection: n.collection, name: n.collectionName, verified: !!n.collection, count: 0, compressed: 0, scams: 0, items: [] };
    g.count++; if (n.compressed) g.compressed++; if (n.scam) g.scams++;
    if (!g.name && n.collectionName) g.name = n.collectionName;
    g.items.push({ id: n.id, name: n.name, compressed: n.compressed, flags: n.flags, scam: n.scam });
    by.set(key, g);
  }
  const groups = [...by.values()].sort((a, b) => b.scams - a.scams || b.count - a.count);
  return { total: groups.reduce((t, g) => t + g.count, 0), scams: groups.reduce((t, g) => t + g.scams, 0), groups };
}

async function fetchTransfers(env, address) {
  const key = heliusKey(env), out = [];
  let before = "";
  // Helius may answer "not found, continue with before=<sig>": follow it, as wallet.js does.
  for (let page = 0; page < 4 && out.length < MAX_TRANSFERS; page++) {
    const u = `https://api.helius.xyz/v0/addresses/${address}/transactions?limit=100${before ? `&before=${before}` : ""}&api-key=${key}`;
    let res, b;
    try { res = await fetch(u, { signal: AbortSignal.timeout(15_000) }); b = await res.json().catch(() => null); }
    catch { throw new HttpError(502, "Couldn't reach the transfer history service. Try again in a moment.", "helius enhanced: network"); }
    if (Array.isArray(b)) { out.push(...b); if (b.length === 0) break; before = b[b.length - 1].signature; continue; }
    const next = String(b?.error || "").match(/parameter set to ([1-9A-HJ-NP-Za-km-z]{64,90})/);
    if (next) { before = next[1]; continue; }
    if (res.status === 429) throw new HttpError(429, "The transfer history service is busy. Try again in a minute.");
    throw new HttpError(502, "Couldn't read this wallet's transfers right now. Try again in a moment.", `helius enhanced: HTTP ${res.status}`);
  }
  return out.slice(0, MAX_TRANSFERS);
}

async function fetchAssets(env, address) {
  const out = [];
  for (let page = 1; page <= MAX_NFTS / 1000; page++) {
    let r;
    try { r = await rpcCall(env, "getAssetsByOwner", { ownerAddress: address, page, limit: 1000, displayOptions: { showUnverifiedCollections: true, showCollectionMetadata: true } }); }
    catch (e) { if (e instanceof HttpError && e.status === 400) throw new HttpError(503, "NFT reads aren't set up on this site yet.", e.detail); throw e; }
    const items = Array.isArray(r?.items) ? r.items : [];
    out.push(...items);
    if (items.length < 1000) break;
  }
  return out;
}

async function cached(url, path, ttl, make) {
  const cache = caches.default, ck = new Request(`${url.origin}${path}`);
  const hit = await cache.match(ck);
  if (hit) return hit;
  const res = await make();
  res.headers.set("cache-control", `public, max-age=${ttl}`);
  await cache.put(ck, res.clone());
  return res;
}

export async function walletscan(req, env, url, { limited, json }) {
  if (req.method === "GET" && url.pathname === "/api/walletscan/poison") {
    const address = addr(url.searchParams.get("address") || "", "wallet address");
    return cached(url, `/api/walletscan/poison?address=${address}`, 60, async () => {
      await limited(env, req, "wallet");
      const txs = await fetchTransfers(env, address);
      const times = txs.map((t) => t?.timestamp).filter(Number.isFinite);
      const r = poison(txs, address);
      return json({ address, scanned: txs.length, max: MAX_TRANSFERS, from: times.length ? Math.min(...times) : null, sent: r.sent.slice(0, 50), sentCount: r.sent.length, lookalikes: r.lookalikes.slice(0, 50) });
    });
  }
  if (req.method === "GET" && url.pathname === "/api/walletscan/nfts") {
    const address = addr(url.searchParams.get("address") || "", "wallet address");
    return cached(url, `/api/walletscan/nfts?address=${address}`, 60, async () => {
      await limited(env, req, "wallet");
      const assets = await fetchAssets(env, address);
      return json({ address, max: MAX_NFTS, capped: assets.length >= MAX_NFTS, ...groupNfts(assets) });
    });
  }
  throw new HttpError(404, "Not found.");
}
