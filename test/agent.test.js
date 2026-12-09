import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { check } from "../src/agent/schema.js";
import { agent, callTool, TOOLS, catalog, openapi, llms, APP_TOOLS } from "../src/agent/index.js";
import { units, holdingsOf } from "../src/agent/native.js";
import { appTools } from "../scripts/agent-docs.mjs";

const ORIGIN = "https://edgekit.test";
// A stand-in for the Worker's own handler: records what the tool asked for and answers with `reply`.
function fakeRoute(reply = { ok: 1 }, status = 200) {
  const seen = [];
  const route = async (r) => { seen.push({ method: r.method, url: new URL(r.url), origin: r.headers.get("origin"), body: r.body ? await r.json() : null }); return new Response(JSON.stringify(reply), { status, headers: { "content-type": "application/json" } }); };
  return { route, seen };
}
const call = (path, init = {}, route = fakeRoute().route) => {
  const req = new Request(ORIGIN + path, init), url = new URL(req.url);
  return agent(req, {}, {}, url, route);
};
const rpc = (msg, route) => call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg) }, route);

test("check: types, required, extra fields, enum, pattern, limits, defaults", () => {
  const s = { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "string", pattern: "^\\d+$", patternHint: "digits" }, n: { type: "integer", minimum: 1, maximum: 5, default: 2 }, k: { type: "string", enum: ["x", "y"] }, l: { type: "array", maxItems: 2, items: { type: "number" } } } };
  assert.deepEqual(check(s, { a: "12" }), { a: "12", n: 2 });
  assert.throws(() => check(s, {}), /input\.a is required/);
  assert.throws(() => check(s, { a: "1", z: 1 }), /input\.z isn't a field/);
  assert.throws(() => check(s, { a: "1x" }), /input\.a must be digits/);
  assert.throws(() => check(s, { a: "1", n: 9 }), /at most 5/);
  assert.throws(() => check(s, { a: "1", n: 1.5 }), /whole number/);
  assert.throws(() => check(s, { a: "1", k: "z" }), /one of: x, y/);
  assert.throws(() => check(s, { a: "1", l: [1, 2, 3] }), /at most 2 items/);
  assert.throws(() => check(s, { a: "1", l: ["1"] }), /input\.l\[0\] must be a number/);
  assert.throws(() => check(s, "nope"), /must be an object/);
});

test("every definition is well formed", () => {
  const groups = new Set(APP_TOOLS.map((t) => t.group).concat(["Send", "About"]));
  for (const d of TOOLS.values()) {
    assert.match(d.name, /^[a-z][a-z0-9_]{2,63}$/, d.name);
    assert.ok(d.title && d.description && d.description.length >= 30, `${d.name}: title and a real description`);
    assert.ok(["read", "transaction"].includes(d.kind), `${d.name}: kind`);
    assert.ok(groups.has(d.group), `${d.name}: group ${d.group} is one of the app's`);
    assert.equal(d.input?.type, "object", `${d.name}: input is an object schema`);
    assert.equal(d.input.additionalProperties, false, `${d.name}: input refuses unknown fields`);
    for (const [k, p] of Object.entries(d.input.properties || {})) assert.ok(p.description || p.enum || p.type === "object", `${d.name}.${k} has a description`);
    assert.ok(d.run || (d.route && /^(GET|POST)$/.test(d.route.method) && d.route.path.startsWith("/api/") && !d.route.path.startsWith("/api/agent")), `${d.name}: run, or a GET/POST /api route`);
  }
});

test("every route a definition uses is a route the Worker serves", () => {
  const src = readdirSync(new URL("../src/", import.meta.url)).filter((f) => f.endsWith(".js")).map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")).join("\n");
  // Route regexes as written in the source, e.g. /^\/api\/otc\/(list|fill|cancel|return)$/
  const regexes = (src.match(/\/\^\\\/api\\\/[^\s]*?\$\//g) || []).map((r) => { try { return new RegExp(r.slice(1, -1)); } catch { return null; } }).filter(Boolean);
  for (const d of TOOLS.values()) {
    if (!d.route) continue;
    const sample = d.route.path.replace(/\{(\w+)\}/g, (_, k) => d.input.properties?.[k]?.enum?.[0] ?? "So11111111111111111111111111111111111111112");
    const served = src.includes(`"${d.route.path}"`) || src.includes(`"${sample}"`) || regexes.some((r) => r.test(sample));
    assert.ok(served, `${d.name}: ${d.route.path} isn't served by any src/*.js route`);
  }
});

test("app tools list is in sync with public/tools (npm run agent-docs)", () => {
  assert.deepEqual(APP_TOOLS, appTools());
  assert.ok(APP_TOOLS.length >= 90);
});

test("callTool maps GET input to a query, keeps the caller's IP, and passes the same-origin check", async () => {
  const { route, seen } = fakeRoute({ inAmount: "1", outAmount: "2", transaction: "AAA", requestId: "r" });
  const req = new Request(`${ORIGIN}/api/agent/tools/swap_quote`, { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" } });
  const out = await callTool("swap_quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", amount: "1000" }, { req, env: {}, ctx: {}, url: new URL(req.url), route });
  assert.equal(seen[0].url.pathname, "/api/swap/order");
  assert.equal(seen[0].url.searchParams.get("amount"), "1000");
  assert.equal(seen[0].origin, ORIGIN);
  assert.equal(out.transaction, undefined, "a quote never hands out a transaction");
  assert.equal(out.outAmount, "2");
});

test("callTool turns a route error into the route's message and status", async () => {
  const { route } = fakeRoute({ error: "No route for this coin right now." }, 422);
  const req = new Request(`${ORIGIN}/mcp`, { method: "POST" });
  await assert.rejects(callTool("swap_quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", amount: "5" }, { req, env: {}, ctx: {}, url: new URL(req.url), route }), (e) => e.status === 422 && /No route/.test(e.message));
  await assert.rejects(callTool("no_such_tool", {}, { req, env: {}, ctx: {}, url: new URL(req.url), route }), (e) => e.status === 404);
});

test("JSON door: list, call, bad input, unknown tool, CORS", async () => {
  const list = await (await call("/api/agent/tools")).json();
  assert.equal(list.tools.length, TOOLS.size);
  const res = await call("/api/agent/tools/swap_quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inputMint: "So11111111111111111111111111111111111111112", outputMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", amount: "1000" }) }, fakeRoute({ outAmount: "7" }).route);
  const foreign = await call("/api/agent/tools/swap_quote", { method: "POST", headers: { "content-type": "application/json", origin: "https://someone-else.example" }, body: "{}" });
  assert.equal(foreign.status, 403, "another website can't call tools through its visitors");
  assert.equal(foreign.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await res.json(), { ok: true, result: { outAmount: "7" } });
  const bad = await call("/api/agent/tools/swap_quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: "1" }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /inputMint is required/);
  assert.equal((await call("/api/agent/tools/nope", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 404);
  assert.equal((await call("/api/agent/tools", { method: "OPTIONS" })).status, 204);
});

test("MCP: initialize, notifications, tools/list, tools/call, errors, batch", async () => {
  const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).json();
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(init.result.serverInfo.name, "edgekit");
  assert.ok(init.result.capabilities.tools);
  const odd = await (await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })).json();
  assert.equal(odd.result.protocolVersion, "2025-06-18");
  assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const tl = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" })).json();
  assert.equal(tl.result.tools.length, TOOLS.size);
  const sb = tl.result.tools.find((t) => t.name === "swap_build");
  assert.equal(sb.annotations.readOnlyHint, false);
  assert.match(sb.description, /unsigned transaction/);
  assert.ok(!JSON.stringify(tl).includes("patternHint"));
  const ok = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "swap_quote", arguments: { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", amount: "9" } } }, fakeRoute({ outAmount: "3" }).route)).json();
  assert.deepEqual(ok.result.structuredContent, { outAmount: "3" });
  assert.equal(ok.result.isError, undefined);
  const badArgs = await (await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "swap_quote", arguments: {} } })).json();
  assert.equal(badArgs.result.isError, true);
  assert.match(badArgs.result.content[0].text, /is required/);
  assert.equal((await (await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } })).json()).error.code, -32602);
  assert.equal((await (await rpc({ jsonrpc: "2.0", id: 7, method: "what" })).json()).error.code, -32601);
  const batch = await (await rpc([{ jsonrpc: "2.0", id: 8, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }])).json();
  assert.deepEqual(batch, [{ jsonrpc: "2.0", id: 8, result: {} }]);
  assert.equal((await call("/mcp", { method: "GET" })).status, 405);
  assert.equal((await call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" })).status, 400);
});

test("OpenAPI and llms.txt list every tool", () => {
  const o = openapi(ORIGIN);
  assert.equal(Object.keys(o.paths).length, TOOLS.size);
  assert.equal(o.servers[0].url, ORIGIN);
  const t = llms(ORIGIN);
  for (const d of TOOLS.values()) assert.ok(t.includes(`\`${d.name}\``), d.name);
  assert.ok(t.includes(`${ORIGIN}/mcp`));
  assert.equal(catalog().length, TOOLS.size);
});

test("portfolio helpers: exact units and per-mint sums, frozen flagged", () => {
  assert.equal(units("1500000000", 9), "1.5");
  assert.equal(units("123", 0), "123");
  assert.equal(units("100000000000000000001", 6), "100000000000000.000001");
  const acct = (mint, amount, state = "initialized", decimals = 6) => ({ account: { data: { parsed: { info: { mint, state, tokenAmount: { amount, decimals } } } } } });
  const h = holdingsOf({ value: [acct("A", "5"), acct("A", "7"), acct("B", "1", "frozen")] }, { value: [acct("C", "0", "frozen"), { account: {} }] });
  assert.equal(h.get("A").raw, 12n);
  assert.equal(h.get("B").frozen, true);
  assert.equal(h.get("C").frozen, false, "an empty frozen account doesn't make the coin frozen");
});

test("client: builtTxs finds wallet-only transactions in every reply shape and skips multi-signer ones", async () => {
  const { builtTxs } = await import("../agent/edgekit.js");
  assert.deepEqual(builtTxs({ tx: "A" }), { key: "tx", list: ["A"], together: false });
  assert.deepEqual(builtTxs({ transaction: "A" }), { key: "transaction", list: ["A"], together: false });
  assert.deepEqual(builtTxs({ txs: ["A", "B"] }), { key: "txs", list: ["A", "B"], together: true });
  assert.deepEqual(builtTxs({ transactions: ["A"] }), { key: "transactions", list: ["A"], together: false });
  assert.equal(builtTxs({ transactions: [{ tx: "A", sign: ["mint"] }] }), null);
  assert.equal(builtTxs({ txs: [] }), null);
});
