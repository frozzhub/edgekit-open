// AGENT-REVIEW-1 L2. A JSON-RPC message that is null (body "null" or "[null]") reaches err(), which reads msg.id of
// null: a TypeError, logged with its stack, and an HTTP 500 instead of a JSON-RPC "Invalid request".
import { test } from "node:test";
import assert from "node:assert/strict";
import { agent } from "../../src/agent/index.js";

const mcp = (raw) => { const req = new Request("https://edgekit.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: raw }); return agent(req, {}, {}, new URL(req.url), async () => new Response("{}")); };

for (const raw of ["null", "[null]", "[1]", "\"x\""]) {
  test(`L2 MCP body ${raw} gets a JSON-RPC -32600, not a 500`, async () => {
    const res = await mcp(raw);
    assert.notEqual(res.status, 500);
    const out = await res.json(), one = Array.isArray(out) ? out[0] : out;
    assert.equal(one.error?.code, -32600);
  });
}
