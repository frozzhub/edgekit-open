// Money review 3 (docs/review/MONEY-REVIEW-3.md), M1 and M2: GET /api/img, the same-origin copy of a public image.
// M1: the Worker checks the upstream Content-Type with an unanchored regex and then sends that header back verbatim.
// "image/png, text/html" passes the regex, and browsers read the LAST type in a comma list (Fetch "extract a MIME
// type"), so the app's own origin serves attacker HTML: script on basket's origin, with the wallet trusting it.
// M2: the whole upstream body is buffered before the 3 MB cap is checked.
// Read at a50df6d, which also caches each answer at the edge for 24 h under the full /api/img URL.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../../src/index.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const env = {};
// The edge cache added in a50df6d: always a miss here, and puts are dropped.
globalThis.caches ??= { default: { match: async () => undefined, put: async () => {} } };
const get = (u) => worker.fetch(new Request("https://basket.test/api/img?url=" + encodeURIComponent(u)), env, { waitUntil() {} });
// The MIME type a browser acts on, by the Fetch spec algorithm (undici implements it; so do Chrome and Firefox).
const browserType = async (res) => (await new Response("", { headers: { "content-type": res.headers.get("content-type") || "" } }).blob()).type;

test("M1: an upstream 'image/png, text/html' must not come back as a page the browser renders as HTML", async () => {
  const html = "<script>/* runs on basket's origin */</script>";
  for (const type of ["image/png, text/html", "image/webp,text/html;charset=utf-8", "image/gif, application/xhtml+xml"]) {
    globalThis.fetch = async () => new Response(html, { status: 200, headers: { "content-type": type } });
    const res = await get("https://evil.test/x.png");
    if (res.status !== 200) continue; // refusing it is a pass
    const t = await browserType(res);
    assert.match(t, /^image\/(png|jpeg|gif|webp|avif)$/, `upstream "${type}" is served as "${res.headers.get("content-type")}", which a browser reads as ${t}`);
  }
});

test("M1: two Content-Type headers upstream (joined with a comma) must not come back as HTML either", async () => {
  globalThis.fetch = async () => { const h = new Headers(); h.append("content-type", "image/png"); h.append("content-type", "text/html"); return new Response("<b>x</b>", { headers: h }); };
  const res = await get("https://evil.test/y.png");
  if (res.status === 200) assert.match(await browserType(res), /^image\//);
});

test("M1 (control): a plain PNG still comes back as image/png with nosniff", async () => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  globalThis.fetch = async () => new Response(png, { headers: { "content-type": "image/png" } });
  const res = await get("https://cdn.test/a.png");
  assert.equal(res.status, 200);
  assert.equal(await browserType(res), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
});

test("M2: a huge image is refused without pulling the whole body into the Worker's memory", async () => {
  let pulled = 0;
  const CHUNK = 64 * 1024, TOTAL = 40 * 1024 * 1024;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull(c) { if (pulled >= TOTAL) return c.close(); pulled += CHUNK; c.enqueue(new Uint8Array(CHUNK)); },
  }), { headers: { "content-type": "image/png" } });
  const res = await get("https://cdn.test/huge.png");
  assert.notEqual(res.status, 200);
  assert.ok(pulled <= 4 * 1024 * 1024, `the Worker read ${(pulled / 1048576).toFixed(0)} MB of a 40 MB body before refusing it (cap is 3 MB)`);
});

// M6: the route serves any https image to anyone, from basket's domain, cached 24 h. A browser marks who asked
// (Sec-Fetch-Site / Sec-Fetch-Dest); the app's own <img> and fetch() calls are same-origin and never a document.
test("M6: another site (or a top-level navigation) can't use /api/img as its image proxy", async () => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  globalThis.fetch = async () => new Response(png, { headers: { "content-type": "image/png" } });
  for (const h of [{ "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" }, { "sec-fetch-site": "none", "sec-fetch-dest": "document" }, { "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" }]) {
    const res = await worker.fetch(new Request("https://basket.test/api/img?url=" + encodeURIComponent("https://anything.test/a.png"), { headers: h }), env, { waitUntil() {} });
    assert.notEqual(res.status, 200, `served to ${JSON.stringify(h)}`);
  }
  // the app's own image load still works
  const ok = await worker.fetch(new Request("https://basket.test/api/img?url=" + encodeURIComponent("https://cdn.test/a.png"), { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" } }), env, { waitUntil() {} });
  assert.equal(ok.status, 200);
});
