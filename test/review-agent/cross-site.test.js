// AGENT-REVIEW-1 M3. The agent doors answer every origin with CORS * and skip sameOrigin, so a page on any other site
// can run our paid tools from its visitors' browsers: each visitor brings a fresh IP and so a fresh rate-limit bucket
// (AIRL 10/min, RL 60/min), and there is no global cap. Before the agent layer, sameOrigin stopped browsers on other
// sites from POSTing to /api/ai/*, /api/rpc and /api/launch/media. MCP (2025-06-18, Streamable HTTP) also says servers
// MUST validate Origin. Server-side agents send no Origin header, so refusing a foreign Origin costs them nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agent } from "../../src/agent/index.js";

const ORIGIN = "https://edgekit.test";
function fakeRoute() {
  const seen = [];
  return { seen, route: async (r) => { seen.push(new URL(r.url).pathname); return new Response(JSON.stringify({ text: "hi", image: "data:image/jpeg;base64,AAAA" }), { headers: { "content-type": "application/json" } }); } };
}
const fromOtherSite = (path, payload, route) => {
  const req = new Request(ORIGIN + path, { method: "POST", headers: { "content-type": "application/json", origin: "https://other-site.example", "sec-fetch-site": "cross-site" }, body: JSON.stringify(payload) });
  return agent(req, {}, {}, new URL(req.url), route);
};

test("M3 a browser on another site can't spend the AI writer through the JSON door", async () => {
  const { seen, route } = fakeRoute();
  await fromOtherSite("/api/agent/tools/write_copy", { kind: "tweets", name: "x" }, route);
  assert.deepEqual(seen, [], "the AI route ran for a page on another site");
});
test("M3 a browser on another site can't spend the image maker through MCP", async () => {
  const { seen, route } = fakeRoute();
  await fromOtherSite("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "generate_image", arguments: { kind: "logo", prompt: "a frog" } } }, route);
  assert.deepEqual(seen, [], "the AI route ran for a page on another site");
});
test("M3 a server-side agent (no Origin header) still works", async () => {
  const { seen, route } = fakeRoute();
  const req = new Request(ORIGIN + "/api/agent/tools/write_copy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "tweets", name: "x" }) });
  const res = await agent(req, {}, {}, new URL(req.url), route);
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ["/api/ai/write"]);
});
