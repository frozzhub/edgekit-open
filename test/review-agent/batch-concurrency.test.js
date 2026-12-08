// AGENT-REVIEW-1 M4 (memory part suspected). An MCP batch runs up to 20 tools/call at the same time in one request
// (Promise.all in mcp()). upload_image holds about 5 copies of a 2 MB image (parts, bytes, Blob, the inner form, the
// route's arrayBuffer), so 20 URL uploads in one batch is ~200 MB in one isolate, over the 128 MB limit, which ends
// every request in flight on that isolate. JSON-RPC batching was dropped from MCP in 2025-06-18; running batch entries
// one after another keeps the feature and caps the memory at one tool.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agent } from "../../src/agent/index.js";

test("M4 an MCP batch of tools/call runs one tool at a time", async () => {
  let live = 0, peak = 0;
  const route = async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 20)); live--; return new Response(JSON.stringify({ outAmount: "1" }), { headers: { "content-type": "application/json" } }); };
  const args = { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "1000" };
  const batch = Array.from({ length: 20 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: "swap_quote", arguments: args } }));
  const req = new Request("https://edgekit.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch) });
  const out = await (await agent(req, {}, {}, new URL(req.url), route)).json();
  assert.equal(out.length, 20);
  assert.equal(peak, 1, `${peak} tool calls ran at once in one request`);
});
