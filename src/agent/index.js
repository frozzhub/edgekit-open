// Agent API (docs/AGENT-API.md): one tool catalog served as an MCP server (/mcp), plain JSON (/api/agent/*),
// OpenAPI (/openapi.json) and llms.txt. Each tool runs an existing /api route in-process through `route`, so the
// site's validation, rate limits, region block and fees apply unchanged. Non-custodial: transaction tools return
// unsigned transactions for the agent's own wallet to sign.
import { HttpError, json, body, limited } from "../http.js";
import { check, publicSchema } from "./schema.js";
import DEFS from "./defs/index.js";
import NATIVE from "./native.js";
import APP_TOOLS from "./app-tools.js";

export const VERSION = "1.0.0";
const AGENT_MAX_BODY = 3_200_000; // room for one 2 MB image as base64 (upload_image); every field has its own maxLength
export const TOOLS = new Map();
for (const d of [...NATIVE, ...DEFS]) {
  if (TOOLS.has(d.name)) throw new Error(`agent tool ${d.name} defined twice`);
  TOOLS.set(d.name, d);
}
export { APP_TOOLS };

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-protocol-version",
};
const withCors = (res) => { for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v); return res; };

const annotations = (d) => ({
  title: d.title,
  readOnlyHint: d.kind === "read" && !d.writes,
  destructiveHint: !!d.destructive,
  idempotentHint: d.kind === "read",
  openWorldHint: true,
});
// Tools that send an already-signed transaction take signedTransaction: the "unsigned" note would be wrong there.
const describe = (d) => (d.kind === "transaction" && !d.input?.properties?.signedTransaction ? `${d.description} Returns an unsigned transaction: nothing moves until your wallet signs it.` : d.description);

export function catalog() {
  return [...TOOLS.values()].map((d) => ({ name: d.name, title: d.title, group: d.group, kind: d.kind, description: describe(d), inputSchema: publicSchema(d.input), ...(d.next ? { next: d.next } : {}) }));
}

// Run one tool. `route(req)` is the Worker's own handler; inner requests carry the caller's IP and Cloudflare data,
// so per-IP limits and the region block see the real caller, and same-origin checks pass because we are the origin.
export async function callTool(name, args, { req, env, ctx, url, route }) {
  const d = TOOLS.get(name);
  if (!d) throw new HttpError(404, `There's no tool named "${String(name).slice(0, 60)}". List them at /api/agent/tools.`);
  const a = check(d.input, args ?? {});
  await limited(env, req, "agent");
  let data;
  if (d.run) data = await d.run(a, { req, env, ctx, url, route: (r) => route(r).then(readReply), inner: (path, init) => innerRequest(req, url, path, init), call: (n, x) => callTool(n, x, { req, env, ctx, url, route }) });
  else {
    const m = d.map ? d.map(a) : d.route.method === "GET" ? { query: a } : { body: a };
    let path = m.path || d.route.path;
    path = path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(String(a[k] ?? "")));
    if (!path.startsWith("/api/") || path.startsWith("/api/agent")) throw new Error(`agent tool ${name} has a bad path`);
    const qs = m.query ? new URLSearchParams(Object.entries(m.query).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)])).toString() : "";
    const init = { method: d.route.method };
    if (m.body !== undefined) init.json = m.body;
    const res = await route(innerRequest(req, url, `${path}${qs ? `?${qs}` : ""}`, init));
    data = await readReply(res);
  }
  return d.shape ? d.shape(data, a) : data;
}

// An in-process request to one of our own routes, carrying the caller's IP and Cloudflare data (country).
function innerRequest(req, url, path, { method = "GET", json: j, body: b, headers: h = {} } = {}) {
  const headers = new Headers({ origin: url.origin, accept: "application/json", "x-edgekit-agent": "1", ...h });
  for (const k of ["cf-connecting-ip", "user-agent"]) if (req.headers.get(k)) headers.set(k, req.headers.get(k));
  const init = { method, headers, cf: req.cf };
  if (j !== undefined) { headers.set("content-type", "application/json"); init.body = JSON.stringify(j); }
  else if (b !== undefined) init.body = b;
  return new Request(`${url.origin}${path}`, init);
}

async function readReply(res) {
  const type = res.headers.get("content-type") || "";
  if (/json/.test(type)) {
    const data = await res.json().catch(() => null);
    // Keep what else the route said (code, signature, problem): an agent needs "price moved" apart from "refused".
    if (!res.ok) { const { error, ...rest } = data && typeof data === "object" ? data : {}; throw Object.assign(new HttpError(res.status, error || `That didn't work (HTTP ${res.status}).`), { extra: Object.keys(rest).length ? rest : null }); }
    return data;
  }
  if (!res.ok) throw new HttpError(res.status, `That didn't work (HTTP ${res.status}).`);
  if (/^image\//.test(type)) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > 2_000_000) throw new HttpError(413, "That image is too big to return here.");
    let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { image: btoa(s), mimeType: type.split(";")[0] };
  }
  return { text: (await res.text()).slice(0, 200_000), contentType: type };
}

const errorOf = (e) => (e instanceof HttpError ? { status: e.status, error: e.message, ...(e.extra || {}) } : { status: 500, error: "Something went wrong. Try again." });

// ---------- MCP (Streamable HTTP, stateless: every POST gets one JSON reply, no sessions, no SSE stream) ----------
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = `edgekit: every Solana tool in one place. Read tools return data. Transaction tools build an unsigned Solana transaction (base64) for the wallet you name: sign it with that wallet's key, then send it with send_transaction (for swap_build, use swap_execute with the requestId). edgekit never holds keys or coins. Amounts are raw integers in the token's smallest unit (lamports for SOL) unless a field says otherwise. Call simulate_transaction before signing anything you are unsure of.`;

function mcpResult(data) {
  if (data && typeof data.image === "string" && data.mimeType) return { content: [{ type: "image", data: data.image, mimeType: data.mimeType }] };
  const text = JSON.stringify(data, null, 1);
  return { content: [{ type: "text", text: text.length > 400_000 ? text.slice(0, 400_000) + "…" : text }], ...(data && typeof data === "object" && !Array.isArray(data) ? { structuredContent: data } : {}) };
}

async function mcpOne(msg, deps) {
  const id = msg && typeof msg === "object" ? msg.id ?? null : null;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(-32600, "Invalid request.");
  const isNote = msg.id === undefined || msg.id === null;
  if (isNote) return null; // notifications/initialized, cancelled, ...: nothing to answer
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "edgekit", title: "edgekit", version: VERSION }, instructions: INSTRUCTIONS });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [...TOOLS.values()].map((d) => ({ name: d.name, title: d.title, description: describe(d), inputSchema: publicSchema(d.input), annotations: annotations(d) })) });
    case "tools/call": {
      if (typeof p.name !== "string") return err(-32602, "params.name is required.");
      if (!TOOLS.has(p.name)) return err(-32602, `Unknown tool: ${p.name.slice(0, 60)}`);
      try { return reply(mcpResult(await callTool(p.name, p.arguments || {}, deps))); }
      catch (e) { const x = errorOf(e); if (x.status >= 500 && !(e instanceof HttpError)) console.error(e?.stack || e); return reply({ content: [{ type: "text", text: JSON.stringify(x) }], isError: true }); }
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default:
      return err(-32601, `Method not found: ${msg.method.slice(0, 60)}`);
  }
}

async function mcp(req, deps) {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } });
  let msg;
  try { msg = await body(req, AGENT_MAX_BODY); } catch (e) { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e.message } }, 400); }
  const batch = Array.isArray(msg);
  if (batch && (msg.length === 0 || msg.length > 20)) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send 1 to 20 messages at a time." } }, 400);
  // One call at a time: a batch must not multiply memory or upstream load (review AGENT-1 M4).
  const out = [];
  for (const m of batch ? msg : [msg]) { const r = await mcpOne(m, deps); if (r) out.push(r); }
  if (!out.length) return new Response(null, { status: 202 });
  const v = req.headers.get("mcp-protocol-version");
  return json(batch ? out : out[0], 200, PROTOCOLS.includes(v) ? { "mcp-protocol-version": v } : {});
}

// ---------- OpenAPI and llms.txt ----------
export function openapi(origin) {
  const paths = {};
  for (const d of TOOLS.values()) {
    paths[`/api/agent/tools/${d.name}`] = {
      post: {
        operationId: d.name, summary: d.title, description: describe(d), tags: [d.group],
        requestBody: { required: true, content: { "application/json": { schema: publicSchema(d.input) } } },
        responses: {
          200: { description: "The tool's result", content: { "application/json": { schema: { type: "object", properties: { ok: { const: true }, result: {}, next: { type: "string" } } } } } },
          default: { description: "An error, with a message to show or act on", content: { "application/json": { schema: { type: "object", properties: { ok: { const: false }, error: { type: "string" }, status: { type: "integer" } } } } } },
        },
      },
    };
  }
  return { openapi: "3.1.0", info: { title: "edgekit agent API", version: VERSION, description: INSTRUCTIONS }, servers: [{ url: origin }], paths };
}

export function llms(origin) {
  const by = (list, key) => list.reduce((m, x) => ((m[x[key]] ||= []).push(x), m), {});
  const callable = Object.entries(by([...TOOLS.values()], "group")).map(([g, l]) => `### ${g}\n${l.map((d) => `- \`${d.name}\`${d.kind === "transaction" ? " (transaction)" : ""}: ${d.description}`).join("\n")}`).join("\n\n");
  const app = Object.entries(by(APP_TOOLS, "group")).map(([g, l]) => `### ${g}\n${l.map((t) => `- [${t.title}](${origin}/#/${t.id}): ${t.desc}`).join("\n")}`).join("\n\n");
  return `# edgekit

> Every Solana tool in one place: trade, launch, check a coin, clean up a wallet, and more. Non-custodial: you sign everything; edgekit never holds keys or coins.

## For AI agents

- MCP server (Streamable HTTP): ${origin}/mcp
- Tool list (JSON): ${origin}/api/agent/tools
- Call a tool: POST ${origin}/api/agent/tools/<name> with the tool's arguments as JSON. Reply: {"ok":true,"result":...} or {"ok":false,"error":"..."}
- OpenAPI 3.1: ${origin}/openapi.json
- No API key. Rate limited per IP.

${INSTRUCTIONS}

## Tools agents can call

${callable}

## Every tool in the app (open in a browser)

${app}
`;
}

// ---------- routes ----------
export const AGENT_PATH = /^\/(mcp|openapi\.json|llms\.txt|api\/agent(\/.*)?)$/;

export async function agent(req, env, ctx, url, route) {
  if (req.method === "OPTIONS") return withCors(new Response(null, { status: 204, headers: { "access-control-max-age": "86400" } }));
  const deps = { req, env, ctx, url, route };
  const p = url.pathname;
  try {
    // A browser on another site can't spend our AI, RPC and storage through its visitors (MCP spec: validate Origin).
    // Server-side agents send no Origin. Discovery GETs stay open to everyone.
    if (req.method === "POST") { const o = req.headers.get("origin"); if (o && o !== url.origin) throw new HttpError(403, "Call edgekit's agent API from a server or an agent, not from another website."); }
    if (p === "/mcp") return withCors(await mcp(req, deps));
    if (p === "/openapi.json" && req.method === "GET") return withCors(json(openapi(url.origin), 200, { "cache-control": "public, max-age=300" }));
    if (p === "/llms.txt" && req.method === "GET") return withCors(new Response(llms(url.origin), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } }));
    if ((p === "/api/agent" || p === "/api/agent/tools") && req.method === "GET") return withCors(json({ name: "edgekit", version: VERSION, mcp: `${url.origin}/mcp`, openapi: `${url.origin}/openapi.json`, instructions: INSTRUCTIONS, tools: catalog() }, 200, { "cache-control": "public, max-age=300" }));
    const m = p.match(/^\/api\/agent\/tools\/([a-z0-9_]{1,64})$/);
    if (m && req.method === "POST") {
      const args = await body(req, AGENT_MAX_BODY);
      const d = TOOLS.get(m[1]);
      const result = await callTool(m[1], args, deps);
      return withCors(json({ ok: true, result, ...(d?.next ? { next: d.next } : {}) }));
    }
    if (m && req.method === "GET") { const d = TOOLS.get(m[1]); if (!d) throw new HttpError(404, `There's no tool named "${m[1]}".`); return withCors(json(catalog().find((t) => t.name === d.name))); }
    throw new HttpError(404, "Not found. Start at /api/agent/tools or /mcp.");
  } catch (e) {
    const x = errorOf(e);
    if (!(e instanceof HttpError)) console.error(e?.stack || e);
    return withCors(json({ ok: false, ...x }, x.status));
  }
}
