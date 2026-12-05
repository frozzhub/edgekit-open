// Domain check (T20): GET /api/domain?d=<domain or url>. Registration (RDAP), first seen live (Wayback), DNS, the
// site's own page and scripts scanned for phishing and wallet-drainer signs, and two public scam blocklists.
// Read-only: we fetch public pages and never run their code.
import { HttpError } from "./http.js";

const UA = "Mozilla/5.0 (compatible; edgekit-domain-check)";
const MAX_PAGE = 1_500_000, MAX_SCRIPT = 500_000, SCRIPTS = 4, HOPS = 5;
const DAY = 86_400_000;

// Sites traders log into or sign with. A lookalike of one of these is the commonest Solana phishing trick.
export const BRANDS = ["pump.fun", "raydium.io", "jup.ag", "jupiter.ag", "phantom.app", "phantom.com", "solflare.com", "meteora.ag",
  "dexscreener.com", "birdeye.so", "solscan.io", "solana.com", "magiceden.io", "tensor.trade", "backpack.app", "gmgn.ai",
  "axiom.trade", "bullx.io", "photon-sol.tinyastro.io", "letsbonk.fun", "bonk.fun", "orca.so", "kamino.finance", "drift.trade",
  "marginfi.com", "jito.network", "sanctum.so", "x.com", "twitter.com", "telegram.org", "discord.com", "coinbase.com",
  "binance.com", "metamask.io", "uniswap.org", "opensea.io", "payday.direct"];
const SHORTENERS = ["bit.ly", "tinyurl.com", "t.ly", "cutt.ly", "is.gd", "rb.gy", "shorturl.at", "goo.su", "linktr.ee"];
const TWO_LEVEL = new Set(["co.uk", "org.uk", "com.au", "net.au", "co.jp", "com.br", "co.in", "co.kr", "com.cn", "com.tr", "co.za", "com.mx"]);
// Free hosting: anyone gets a subdomain in a minute, with no registration of its own.
export const HOSTING = new Set(["pages.dev", "workers.dev", "vercel.app", "netlify.app", "github.io", "web.app", "firebaseapp.com", "herokuapp.com", "onrender.com", "replit.app", "gitbook.io", "webflow.io", "framer.website", "wixsite.com", "weebly.com", "blogspot.com"]);
for (const h of HOSTING) TWO_LEVEL.add(h);

// ---------- pure helpers (tested in test/domain.test.js) ----------
// "https://Www.Example.com/x?y" -> "www.example.com". null if it isn't a public hostname.
export function hostOf(input) {
  let t = String(input || "").trim().toLowerCase();
  if (!t || t.length > 300) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(t)) t = "https://" + t;
  let u; try { u = new URL(t); } catch { return null; }
  const h = u.hostname.replace(/\.$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || /^\d+(\.\d+){3}$/.test(h) || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) return null;
  return h;
}
// The part someone registers: "app.foo.co.uk" -> "foo.co.uk", "x.vercel.app" -> "x.vercel.app".
// shortcut: a hand list of two-level suffixes, not the full Public Suffix List; upgrade if odd suffixes matter.
export function registrable(host) {
  const p = host.split(".");
  const n = TWO_LEVEL.has(p.slice(-2).join(".")) ? 3 : 2;
  return p.slice(-n).join(".");
}
const label = (domain) => domain.split(".").slice(0, -1).join(".") || domain;
// Letters scammers swap in: digits and look-alike pairs, so "phant0m" and "rnagiceden" read as the real names.
export const skeleton = (s) => s.replace(/rn/g, "m").replace(/vv/g, "w").replace(/0/g, "o").replace(/[1!|]/g, "l").replace(/3/g, "e").replace(/5/g, "s").replace(/-/g, "");
export function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// The brand a domain imitates, or null. Exact brands (and their subdomains) are never lookalikes.
export function lookalike(host) {
  const reg = registrable(host);
  if (BRANDS.some((b) => host === b || host.endsWith("." + b) || reg === b)) return null;
  // The part the owner chose: "phant0m" in phant0m.app, "pumpp-fun" in pumpp-fun.pages.dev.
  const mine = skeleton(reg.split(".")[0]), xn = reg.startsWith("xn--") || host.includes("xn--");
  for (const b of BRANDS) {
    // Both "pump" and "pumpfun": scammers often fold the brand's ending into the name.
    for (const theirs of new Set([label(b).split(".").pop(), b.replace(/\./g, "")])) {
      if (theirs.length < 5) continue; // "x", "pump", "orca": too short or too common to judge by spelling
      const s = skeleton(theirs);
      if (mine === s) return { brand: b, how: xn ? "uses look-alike letters" : "spells it almost the same" };
      if (s.length >= 5 && editDistance(mine, s) <= (s.length >= 8 ? 2 : 1)) return { brand: b, how: "is one or two letters off" };
      if (s.length >= 5 && mine.includes(s)) return { brand: b, how: "puts the name inside another domain" };
    }
  }
  return xn ? { brand: null, how: "uses non-Latin look-alike letters (punycode)" } : null;
}
// Does a blocklist (Set of domains) contain host or any parent domain?
export function listed(set, host) {
  const p = host.split(".");
  for (let i = 0; i < p.length - 1; i++) if (set.has(p.slice(i).join("."))) return p.slice(i).join(".");
  return null;
}
const ageDays = (iso, now) => (iso ? Math.floor((now - Date.parse(iso)) / DAY) : null);

// Scan one HTML page. Returns { title, description, links: [host], scripts: [url], forms: [host], flags: [] }.
export function scanHtml(html, baseUrl) {
  const out = { title: null, description: null, links: [], scripts: [], forms: [], flags: [] };
  const text = html.slice(0, MAX_PAGE);
  out.title = (text.match(/<title[^>]*>([^<]{0,200})/i)?.[1] || "").trim() || null;
  out.description = (text.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']{0,300})/i)?.[1] || "").trim() || null;
  const abs = (h) => { try { return new URL(h, baseUrl); } catch { return null; } };
  for (const m of text.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) { const u = abs(m[1]); if (u && /^https?:$/.test(u.protocol)) out.links.push(u.hostname); }
  for (const m of text.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)) { const u = abs(m[1]); if (u && /^https?:$/.test(u.protocol)) out.scripts.push(u.href); }
  for (const m of text.matchAll(/<form\b[^>]*action=["']([^"']+)["']/gi)) { const u = abs(m[1]); if (u && /^https?:$/.test(u.protocol)) out.forms.push(u.hostname); }
  out.links = [...new Set(out.links)]; out.forms = [...new Set(out.forms)];
  out.flags.push(...scanCode(text, "page"));
  // A seed box is a textarea or a 12/24-word grid of inputs; one search box beside a "never share your seed" warning is not.
  const inputs = (text.match(/<textarea\b/gi) || []).length * 12 + (text.match(/<input\b/gi) || []).length;
  if (/\b(seed|recovery|secret|backup|mnemonic)[\s-]*(phrase|words?)\b|\bprivate[\s-]*key\b|\b(12|24)[\s-]*words?\b/i.test(text) && inputs >= 12)
    out.flags.push({ level: "red", text: "The page asks for a seed phrase or private key. No real site ever does." });
  if (/\b(claim|eligible|airdrop|allocation)\b/i.test(text) && /\b(connect|verify|validate|sync|rectify|migrate)\s+(your\s+)?wallet\b/i.test(text))
    out.flags.push({ level: "yellow", text: "Claim-your-airdrop and connect-your-wallet wording, which drainer pages use." });
  return out;
}
// Signs inside page or script code: known drainer kits, obfuscation, wallet-draining calls.
export function scanCode(code, where) {
  const f = [];
  if (/\b(inferno|angel|pink|venom|monkey|medusa|ace|chick|nova|rainbow)[\s_-]*drainer\b|\bdrainer[\s_-]*(kit|panel|config|contract)\b/i.test(code))
    f.push({ level: "red", text: `The ${where} names a known wallet-drainer kit.` });
  const obf = (code.match(/\b_0x[a-f0-9]{4,6}\b/g) || []).length;
  if (obf > 40 || /eval\s*\(\s*(atob|unescape|decodeURIComponent)\s*\(/.test(code) || /[A-Za-z0-9+/]{3000,}={0,2}/.test(code))
    f.push({ level: "yellow", text: `The ${where} has heavily hidden (obfuscated) code. Real apps rarely hide it this hard.` });
  const wallet = /signAllTransactions|signTransaction|setApprovalForAll|increaseAllowance|\bpermit\s*\(/.test(code);
  if (wallet && /SystemProgram\.transfer|createTransferInstruction|transferChecked/.test(code) && obf > 40)
    f.push({ level: "red", text: `Hidden code in the ${where} builds token transfers and asks the wallet to sign them.` });
  return f;
}

// The verdict: worst level wins.
export function verdict(flags) {
  if (flags.some((f) => f.level === "red")) return "red";
  if (flags.some((f) => f.level === "yellow")) return "yellow";
  return "green";
}

// ---------- network ----------
const get = (url, init = {}) => fetch(url, { headers: { "user-agent": UA, ...(init.headers || {}) }, redirect: init.redirect || "follow", signal: AbortSignal.timeout(init.ms || 10_000), cf: init.cf }).catch(() => null);
async function json(url, init) { const r = await get(url, init); if (!r?.ok) return null; try { return await r.json(); } catch { return null; } }
async function readCapped(res, max) {
  if (!res?.body) return "";
  const reader = res.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.byteLength; parts.push(value); if (n > max) { reader.cancel().catch(() => {}); break; } }
  return new TextDecoder().decode(new Uint8Array(parts.reduce((a, p) => { const b = new Uint8Array(a.length + p.length); b.set(a); b.set(p, a.length); return b; }, new Uint8Array())));
}

async function rdap(reg) {
  const j = await json(`https://rdap.org/domain/${reg}`, { ms: 12_000, cf: { cacheTtl: 3600 } });
  if (!j) return null;
  const ev = (a) => j.events?.find((e) => e.eventAction === a)?.eventDate || null;
  const registrar = (j.entities || []).find((e) => (e.roles || []).includes("registrar"));
  return {
    registered: ev("registration"), expires: ev("expiration"), changed: ev("last changed"),
    registrar: registrar?.vcardArray?.[1]?.find((v) => v[0] === "fn")?.[3] || null,
    status: (j.status || []).map(String), nameservers: (j.nameservers || []).map((n) => String(n.ldhName || "").toLowerCase()).filter(Boolean),
  };
}
// .io, .so, .ag and other country domains have no RDAP: ask their WHOIS server on port 43 instead.
export function parseWhois(t) {
  const f = (re) => t.match(re)?.[1]?.trim() || null;
  const d = (v) => { if (!v) return null; const x = Date.parse(v.replace(/^(\d{4})\.(\d\d)\.(\d\d)/, "$1-$2-$3")); return Number.isFinite(x) ? new Date(x).toISOString() : null; };
  const registered = d(f(/^\s*(?:Creation Date|created|Registered on|Registration Time|Domain Registration Date|registered):\s*(.+)$/im));
  if (!registered) return null;
  return {
    registered, expires: d(f(/^\s*(?:Registry Expiry Date|Registrar Registration Expiration Date|Expiration Date|Expiry date|expires|paid-till):\s*(.+)$/im)),
    changed: d(f(/^\s*(?:Updated Date|last-update|Last updated|changed):\s*(.+)$/im)),
    registrar: f(/^\s*Registrar:\s*(.+)$/im),
    status: [...t.matchAll(/^\s*Domain Status:\s*(\S+)/gim)].map((m) => m[1]), nameservers: [],
  };
}
async function whois(reg) {
  let connect; try { ({ connect } = await import("cloudflare:sockets")); } catch { return null; }
  const ask = async (server, q) => {
    const sock = connect({ hostname: server, port: 43 });
    try {
      const w = sock.writable.getWriter(); await w.write(new TextEncoder().encode(q + "\r\n")); w.releaseLock();
      return await Promise.race([readCapped(new Response(sock.readable), 64_000), new Promise((ok) => setTimeout(() => ok(""), 8000))]);
    } catch { return ""; } finally { sock.close().catch(() => {}); }
  };
  const server = (await ask("whois.iana.org", reg.split(".").pop())).match(/^whois:\s*(\S+)/m)?.[1];
  return server && /^[a-z0-9.-]+$/i.test(server) ? parseWhois(await ask(server, reg)) : null;
}
async function firstSeen(host) {
  const j = await json(`https://archive.org/wayback/available?url=${encodeURIComponent(host)}&timestamp=19960101`, { ms: 12_000, cf: { cacheTtl: 86400 } });
  const ts = j?.archived_snapshots?.closest?.timestamp;
  return ts ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T00:00:00Z` : null;
}
async function dns(host) {
  // One retry on Google's resolver: a single slow answer shouldn't read as "points nowhere".
  const q = async (t) => (await json(`https://cloudflare-dns.com/dns-query?name=${host}&type=${t}`, { headers: { accept: "application/dns-json" }, ms: 6000 }))
    || json(`https://dns.google/resolve?name=${host}&type=${t}`, { ms: 6000 });
  const [a, aaaa] = await Promise.all([q("A"), q("AAAA")]);
  return [...(a?.Answer || []), ...(aaaa?.Answer || [])].filter((x) => x.type === 1 || x.type === 28).map((x) => x.data);
}

// Blocklists, cached per isolate for 6 h (the edge cache keeps the files a day). One download shared by
// concurrent checks; a failed list is retried after a minute instead of being cached as empty for hours.
let lists = null, loading = null;
function blocklists() {
  if (lists && Date.now() - lists.at < (lists.ok.phantom && lists.ok.sniffer ? 6 * 3600_000 : 60_000)) return lists;
  return (loading ||= loadLists().finally(() => (loading = null)));
}
async function loadLists() {
  const cf = { cacheTtl: 86400, cacheEverything: true };
  const [phantom, sniffer] = await Promise.all([
    get("https://raw.githubusercontent.com/phantom/blocklist/master/blocklist.yaml", { ms: 15_000, cf }).then((r) => (r?.ok ? r.text() : "")),
    get("https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json", { ms: 30_000, cf }).then((r) => (r?.ok ? r.json() : [])).catch(() => []),
  ]);
  const p = new Set([...phantom.matchAll(/url:\s*["']?([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()));
  const s = new Set(Array.isArray(sniffer) ? sniffer.map((d) => String(d).toLowerCase()) : []);
  return (lists = { at: Date.now(), phantom: p, sniffer: s, ok: { phantom: p.size > 0, sniffer: s.size > 0 } });
}

// Follow redirects by hand (to report each hop), then read the page.
async function fetchSite(host) {
  const chain = [];
  let url = `https://${host}/`, res = null;
  for (let i = 0; i <= HOPS; i++) {
    res = await get(url, { redirect: "manual", ms: 10_000 });
    if (!res && i === 0 && url.startsWith("https:")) { url = `http://${host}/`; res = await get(url, { redirect: "manual", ms: 10_000 }); }
    if (!res) return { chain, error: "The site didn't answer." };
    chain.push({ url, status: res.status });
    const loc = res.status >= 300 && res.status < 400 && res.headers.get("location");
    if (!loc) break;
    try { url = new URL(loc, url).href; } catch { break; }
    if (!/^https?:/.test(url) || !hostOf(url)) break;
  }
  const type = res.headers.get("content-type") || "";
  if (!/text\/html|application\/xhtml/i.test(type)) return { chain, finalUrl: url, status: res.status, error: res.ok ? "The site answers with something other than a web page." : `The site answers with an error (${res.status}).` };
  return { chain, finalUrl: url, status: res.status, html: await readCapped(res, MAX_PAGE) };
}

export async function check(input, now = Date.now()) {
  const host = hostOf(input);
  if (!host) throw new HttpError(400, "Enter a website address, like example.com.");
  const reg = registrable(host), hosted = HOSTING.has(reg.split(".").slice(1).join("."));
  const [reg_, seen, ips, bl, site] = await Promise.all([hosted ? null : rdap(reg).then((r) => r || whois(reg)), firstSeen(host), dns(host), blocklists(), fetchSite(host)]);
  const flags = [];
  const add = (level, text) => flags.push({ level, text });

  // Blocklists and look-alikes
  const hitP = listed(bl.phantom, host), hitS = listed(bl.sniffer, host);
  if (hitP) add("red", `Phantom's wallet blocklist lists ${hitP} as a scam.`);
  if (hitS) add("red", `ScamSniffer's scam database lists ${hitS}.`);
  const like = lookalike(host);
  if (like) add("red", like.brand ? `The address imitates ${like.brand}: it ${like.how}.` : `The address ${like.how}.`);

  // Age
  const regDays = ageDays(reg_?.registered, now), liveDays = ageDays(seen, now);
  if (regDays != null && regDays < 30) add("red", `Registered ${regDays} day${regDays === 1 ? "" : "s"} ago.`);
  else if (regDays != null && regDays < 90) add("yellow", `Registered ${regDays} days ago.`);
  if (reg_?.expires && ageDays(reg_.expires, now) > -30) add("yellow", "The registration runs out within a month.");
  if (reg_?.changed && regDays != null && regDays > 180 && ageDays(reg_.changed, now) < 14) add("yellow", "An older domain whose registration changed in the last two weeks (new owner or new settings?).");
  if ((reg_?.status || []).some((s) => /hold|redemption|pending ?delete/i.test(s))) add("red", `The registry has the domain on hold or being deleted (${reg_.status.filter((s) => /hold|redemption|delete/i.test(s)).join(", ")}).`);
  if (hosted) add("yellow", `It's a free subdomain of ${reg.split(".").slice(1).join(".")}: anyone can make one in a minute, and it has no registration date. Most real projects use their own domain.`);
  else if (!reg_) add("info", "The registry didn't answer, so the registration date is unknown.");
  if (!ips.length) add("yellow", "The domain doesn't point anywhere (no DNS address).");

  // The site itself
  let page = null;
  if (site.error) add(site.chain?.length ? "info" : "yellow", site.error);
  const finalHost = site.finalUrl && hostOf(site.finalUrl);
  if (finalHost && registrable(finalHost) !== reg) {
    add("yellow", `It sends you on to another site: ${finalHost}.`);
    if (listed(bl.phantom, finalHost) || listed(bl.sniffer, finalHost)) add("red", `The site it sends you to (${finalHost}) is on a scam blocklist.`);
    const l2 = lookalike(finalHost); if (l2) add("red", `The site it sends you to imitates ${l2.brand || "another site"}.`);
  }
  if (site.html) {
    page = scanHtml(site.html, site.finalUrl);
    for (const f of page.flags) flags.push(f);
    // A brand linking its own sister sites (birdeye.so -> birdeyeterminal.com) isn't imitation.
    const own = BRANDS.find((b) => reg === b);
    const badLinks = page.links.filter((h) => listed(bl.phantom, h) || listed(bl.sniffer, h) || (lookalike(h) && lookalike(h).brand !== own));
    if (badLinks.length) add("red", `It links to scam or look-alike sites: ${badLinks.slice(0, 5).join(", ")}.`);
    const short = page.links.filter((h) => SHORTENERS.includes(registrable(h)));
    if (short.length) add("info", `It uses link shorteners (${[...new Set(short)].join(", ")}), which hide where a link goes.`);
    const off = page.forms.filter((h) => registrable(h) !== reg);
    if (off.length) add("yellow", `A form on the page sends what you type to another site: ${off.slice(0, 3).join(", ")}.`);
    // Same-site and third-party scripts, a few, size-capped: where drainer kits hide.
    const scripts = page.scripts.slice(0, SCRIPTS);
    for (const s of page.scripts) { const h = hostOf(s); if (h && (listed(bl.phantom, h) || listed(bl.sniffer, h))) add("red", `It loads code from a blocklisted site: ${h}.`); }
    const codes = await Promise.all(scripts.map(async (s) => { const r = await get(s, { ms: 8000 }); return r?.ok ? readCapped(r, MAX_SCRIPT) : ""; }));
    const seenFlag = new Set(flags.map((f) => f.text));
    codes.forEach((c) => { for (const f of scanCode(c, "site's code")) if (!seenFlag.has(f.text)) { seenFlag.add(f.text); flags.push(f); } });
  }
  if (!bl.ok.phantom || !bl.ok.sniffer) add("info", `Couldn't load ${[!bl.ok.phantom && "Phantom's blocklist", !bl.ok.sniffer && "ScamSniffer's database"].filter(Boolean).join(" or ")} this time.`);

  return {
    host, domain: reg, verdict: verdict(flags), flags: flags.filter((f, i) => flags.findIndex((g) => g.text === f.text) === i),
    registration: reg_ ? { ...reg_, ageDays: regDays } : null,
    firstSeen: seen, liveDays,
    dns: ips.slice(0, 6),
    site: { finalUrl: site.finalUrl || null, status: site.status || null, redirects: (site.chain || []).slice(0, -1).map((c) => c.url), title: page?.title || null, description: page?.description || null, links: page?.links.length || 0, scripts: page?.scripts.length || 0 },
    checkedAt: new Date(now).toISOString(),
  };
}

export async function domain(req, env, url, { limited, json: send }) {
  if (req.method !== "GET") throw new HttpError(405, "Use GET.");
  const host = hostOf(url.searchParams.get("d"));
  if (!host) throw new HttpError(400, "Enter a website address, like example.com.");
  const c = globalThis.caches?.default, key = new Request(`https://domain.edgekit.cache/${host}`);
  const hit = c && (await c.match(key).catch(() => null));
  if (hit) return hit;
  await limited(env, req, "domain");
  const res = send(await check(host), 200, { "cache-control": "public, max-age=600" });
  if (c) await c.put(key, res.clone()).catch(() => {});
  return res;
}
