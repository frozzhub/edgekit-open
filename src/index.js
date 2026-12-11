// edgekit Worker: static site + JSON API. Non-custodial: we build or fetch transactions, the user's wallet signs.
import { HttpError, json, body, sameOrigin, limited, addr, blocked, refuseBlocked } from "./http.js";
import * as F from "./feeds.js";
import * as R from "./rpc.js";
import * as S from "./swap.js";
import { tools } from "./tools.js";
import { launch, imageType } from "./launch.js";
import { ai } from "./ai.js";
import { data } from "./data.js";
import { dev } from "./dev.js";
import { wallet } from "./wallet.js";
import { domain } from "./domain.js";
import { sites, serveSite } from "./sites.js";
import { launchlab } from "./launchlab.js";
import { otc } from "./otc.js";
import { meteora } from "./meteora.js";
import { dbc } from "./dbc.js";
import { tokenFlow } from "./flow.js";
import { wrapped } from "./wrapped.js";
import { walletscan } from "./walletscan.js";
import { markets } from "./markets.js";
import { pay } from "./pay.js";
import { proof } from "./proof.js";
import { privacy } from "./privacy.js";
import { rings } from "./rings.js";
import { agent, AGENT_PATH } from "./agent/index.js";

const edge = (s) => ({ "cache-control": `public, max-age=${s}` });

async function cached(req, ctx, seconds, make) {
  const cache = caches.default, key = new Request(req.url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = json(await make(), 200, edge(seconds));
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function api(req, env, ctx, url) {
  const path = url.pathname, method = req.method;
  if (method !== "GET") sameOrigin(req, url);

  if (path === "/api/config" && method === "GET") {
    return json({ name: env.SITE_NAME || "edgekit", feeOn: !!env.JUP_REFERRAL_ACCOUNT, feeBps: S.feeBps(env), plannedFeeBps: Number(env.SWAP_FEE_BPS) || 100, blocked: blocked(env, req), otc: !!env.PAYDAY_API_KEY, country: req.cf?.country || null });
  }
  let m;
  if ((m = path.match(/^\/api\/feed\/(trending|traded|volume|new|live)$/)) && method === "GET") return cached(req, ctx, 30, () => F.feed(env, m[1]));
  if (path === "/api/search" && method === "GET") { await limited(env, req, "search"); return cached(req, ctx, 30, () => F.search(env, url.searchParams.get("q"))); }
  if ((m = path.match(/^\/api\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})$/)) && method === "GET") return cached(req, ctx, 20, () => F.coin(env, m[1]));
  if (path === "/api/prices" && method === "GET") return cached(req, ctx, 20, () => F.prices(env, url.searchParams.get("ids")));
  if (path === "/api/tokens" && method === "GET") return cached(req, ctx, 120, () => F.tokens(env, url.searchParams.get("ids")));
  if (path === "/api/sol-price" && method === "GET") return cached(req, ctx, 60, async () => ({ usd: await F.solPrice(env) }));

  // Same-origin copy of a public image (coin icons), so canvases that draw it can still be downloaded.
  // Only for this site's own image loads; the type comes from the bytes, never from upstream (review 3, M1).
  if (path === "/api/img" && method === "GET") {
    const site = req.headers.get("sec-fetch-site"), dest = req.headers.get("sec-fetch-dest");
    if (dest === "document" || (site && site !== "same-origin")) throw new HttpError(403, "Requests must come from this site.");
    const key = new Request(url.toString() + "&v=2", { method: "GET" }), hit = await caches.default.match(key);
    if (hit) return hit;
    await limited(env, req, "img");
    let u;
    try { u = new URL(url.searchParams.get("url") || ""); } catch { throw new HttpError(400, "That isn't an image link."); }
    if (u.protocol !== "https:") throw new HttpError(400, "That isn't an image link.");
    const get = (s) => fetch(s, { cf: { cacheTtl: 86400, cacheEverything: true } }).catch(() => null);
    let r = await get(u.toString());
    // ipfs.io rate-limits hard; retry the same CID on a second public gateway.
    const cid = u.pathname.match(/^\/ipfs\/([A-Za-z0-9]{40,100})$/)?.[1];
    if (!r?.ok && cid) r = await get(`https://gateway.pinata.cloud/ipfs/${cid}`);
    if (!r?.ok || !r.body) throw new HttpError(404, "Couldn't load that image.");
    const MAX = 3_000_000;
    if (Number(r.headers.get("content-length") || 0) > MAX) throw new HttpError(413, "That image is too big.");
    const reader = r.body.getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > MAX) { reader.cancel().catch(() => {}); throw new HttpError(413, "That image is too big."); }
      parts.push(value);
    }
    const buf = new Uint8Array(n);
    let o = 0; for (const p of parts) { buf.set(p, o); o += p.byteLength; }
    const type = imageType(buf);
    if (!type) throw new HttpError(404, "Couldn't load that image.");
    const res = new Response(buf, { headers: { "content-type": type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" } });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }

  if (path === "/api/rpc" && method === "POST") {
    await limited(env, req, "rpc");
    const b = await body(req);
    if (b?.method === "sendTransaction") refuseBlocked(env, req);
    return json({ result: await R.proxy(env, b) });
  }

  // ---- swaps (also the legs of a basket) ----
  if (path === "/api/swap/order" && method === "GET") {
    const sp = url.searchParams, taker = sp.get("taker");
    if (taker) { refuseBlocked(env, req); await limited(env, req, "order"); addr(taker, "wallet"); }
    return json(await S.order(env, {
      inputMint: addr(sp.get("inputMint") || "", "token"), outputMint: addr(sp.get("outputMint") || "", "token"),
      amount: sp.get("amount"), taker, slippageBps: sp.get("slippageBps") ? Number(sp.get("slippageBps")) : null,
    }));
  }
  if (path === "/api/swap/execute" && method === "POST") {
    refuseBlocked(env, req);
    const b = await body(req);
    if (typeof b.signedTransaction !== "string" || b.signedTransaction.length > 4000 || typeof b.requestId !== "string") throw new HttpError(400, "That isn't a signed swap.");
    if (b.wallet && !S.signedBy(b.signedTransaction, addr(b.wallet, "wallet"))) throw new HttpError(400, "That swap isn't signed by your wallet.");
    const r = await S.execute(env, b);
    // Unknown outcome: 504 with the signature, so the browser never offers a retry that would buy twice.
    if (r.unknown) return json({ error: r.error, signature: r.signature }, 504);
    if (!r.ok) throw new HttpError(422, r.error || "The swap didn't go through.");
    return json(r);
  }

  if (path.startsWith("/api/tools/")) return tools(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/data/")) return data(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/wallet/")) return wallet(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/dev/")) return dev(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/ai/")) return ai(req, env, url, { body, json });
  if (path === "/api/domain") return domain(req, env, url, { limited, json });
  if (path.startsWith("/api/sites/")) return sites(req, env, ctx, url, { body, limited, json });
  if (path.startsWith("/api/launchlab/")) return launchlab(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/meteora/")) return meteora(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/dbc/")) return dbc(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/otc/")) return otc(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/flow/")) return tokenFlow(req, env, url, { body, limited, json });
  if (path.startsWith("/api/wrapped/")) return wrapped(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/rings/")) return rings(req, env, url, { body, limited, json });
  if (path.startsWith("/api/privacy/")) return privacy(req, env, url, { limited, json });
  if (path.startsWith("/api/proof/")) return proof(req, env, url, { body, limited, json });
  if (path.startsWith("/api/pay/")) return pay(req, env, url, { body, limited, json });
  if (path.startsWith("/api/markets/")) return markets(req, env, url, { body, limited, refuseBlocked, json });
  if (path.startsWith("/api/walletscan/")) return walletscan(req, env, url, { limited, json });
  if (path.startsWith("/api/launch/")) return launch(req, env, url, { body, limited, refuseBlocked, json });

  throw new HttpError(404, "Not found.");
}

// The app page with this site's own address in the share-card tags (X and Telegram need absolute image links).
async function homePage(env, req, url) {
  const res = await env.ASSETS.fetch(req);
  if (!res.ok || !(res.headers.get("content-type") || "").includes("text/html")) return res;
  return new Response((await res.text()).replaceAll("__ORIGIN__", url.origin), res);
}

// The whole Worker. The agent API (src/agent) runs tools by calling this again with an in-process request.
export async function handle(req, env, ctx) {
    const url = new URL(req.url);
    try {
      // Agents call from anywhere (CORS open, no cookies or sessions exist), so these skip the same-origin check.
      if (AGENT_PATH.test(url.pathname)) return await agent(req, env, ctx, url, (r) => handle(r, env, ctx));
      if (url.pathname.startsWith("/m/")) return await launch(req, env, url, { body, limited, refuseBlocked, json });
      if (url.pathname.startsWith("/api/")) return await api(req, env, ctx, url);
      if (/^\/[sp]\//.test(url.pathname)) return await serveSite(env, url);
      if (url.pathname === "/") return await homePage(env, req, url);
      return env.ASSETS.fetch(req);
    } catch (e) {
      if (e instanceof HttpError) { if (e.detail) console.error(e.detail); return json({ error: e.message }, e.status); }
      console.error(e?.stack || e);
      return json({ error: "Something went wrong. Try again." }, 500);
    }
}

export default { fetch: handle };
