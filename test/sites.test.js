// T21 website builder: output parsing, link names, the never-publish patterns, and that only the key holder can edit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractHtml, extractSummary, slugOk, checkSafety, sites, serveSite } from "../src/sites.js";
import { HttpError, json } from "../src/http.js";

test("extractHtml and extractSummary read the model's page", () => {
  const page = "<!doctype html>\n<!-- SUMMARY: hero | chart | copy CA -->\n<html><body>x</body></html>";
  assert.equal(extractHtml("Sure! " + page + "\nhope you like it"), page);
  assert.equal(extractHtml("no page here"), null);
  assert.deepEqual(extractSummary(page), ["hero", "chart", "copy CA"]);
});

test("slugOk takes plain names and refuses reserved or odd ones", () => {
  for (const ok of ["wif", "my-coin", "abc123"]) assert.ok(slugOk(ok), ok);
  for (const bad of ["ab", "-wif", "wif-", "a--b", "api", "phantom", "Wif!", "x".repeat(33)]) assert.ok(!slugOk(bad), bad);
});

test("checkSafety blocks wallet-draining and seed-phrase code", () => {
  assert.ok(checkSafety("<script>window.solana.connect()</script>"));
  assert.ok(checkSafety("<p>enter your seed phrase</p>"));
  assert.ok(checkSafety(`<form action="https://evil.example/x">`));
  assert.equal(checkSafety("<p>buy $WIF on jupiter</p>"), null);
});

// A tiny D1 stand-in: enough for owned() and the history read.
function fakeDb(site) {
  return {
    prepare(sql) {
      return { bind: (...a) => ({
        first: async () => (sql.startsWith("SELECT * FROM sites WHERE id") ? (a[0] === site.id ? site : null) : null),
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 1 } }),
      }) };
    },
  };
}
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

test("only the browser holding the edit key can read or change a site", async () => {
  const key = "k".repeat(48);
  const site = { id: "11111111-1111-4111-8111-111111111111", key_hash: await sha(key), current_version: 1, slug: null, published_version: null };
  const env = { DB: fakeDb(site) };
  const helpers = { body: (r) => r.json(), limited: async () => {}, json };
  const call = (b) => sites(new Request("https://x/api/sites/mine", { method: "POST", body: JSON.stringify(b) }), env, null, new URL("https://x/api/sites/mine"), helpers);
  const r = await call({ id: site.id, key });
  assert.equal((await r.json()).site.id, site.id);
  for (const bad of [{ id: site.id, key: "w".repeat(48) }, { id: site.id }, { id: "nope", key }]) {
    await assert.rejects(call(bad), (e) => e instanceof HttpError && e.status === 403);
  }
});

test("served sites carry the sandbox CSP; unknown links are a plain 404", async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ html: "<!doctype html><html></html>" }) }) }) } };
  const r = await serveSite(env, new URL("https://x/s/wif"));
  assert.match(r.headers.get("content-security-policy"), /^sandbox allow-scripts/);
  assert.match(r.headers.get("content-security-policy"), /form-action 'none'/);
  const miss = await serveSite({ DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } }, new URL("https://x/s/nope"));
  assert.equal(miss.status, 404);
  assert.equal((await serveSite(env, new URL("https://x/p/not-a-uuid"))).status, 404);
});
