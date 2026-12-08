// AGENT-REVIEW-1 M2. body(req, max) only compares the declared content-length. A chunked (or HTTP/2) body has no
// content-length, so req.json() reads and parses whatever arrives (Cloudflare lets up to 100 MB through). Reproduced
// in workerd too: a 5 MB streamed JSON body to /api/agent/tools/list_app_tools got the schema's 400, not 413.
// A big enough body pushes the isolate past 128 MB, which ends every request in flight on it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { body } from "../../src/http.js";

const streamed = (text) => new Request("https://edgekit.test/api/agent/tools/list_app_tools", {
  method: "POST", headers: { "content-type": "application/json" }, duplex: "half",
  body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } }),
});

test("M2 body(req, max) refuses a body over max that has no content-length", async () => {
  const req = streamed(JSON.stringify({ group: "x".repeat(10_000) }));
  assert.equal(req.headers.get("content-length"), null);
  await assert.rejects(body(req, 1_000), (e) => e.status === 413);
});
test("M2 a small streamed body is still read", async () => {
  assert.deepEqual(await body(streamed('{"a":1}'), 1_000), { a: 1 });
});
