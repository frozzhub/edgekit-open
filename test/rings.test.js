// T27: Rings proxy (src/rings.js) and the browser helpers (web/rings.js). Run: node --test test/rings.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { rings, checkRpc, sprPath, cluster } from "../src/rings.js";
import { HttpError, json } from "../src/http.js";
import * as R from "../web/rings.js";

const KEY = "abcdefghij0123456789KEYX";
const env = (o = {}) => ({ SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${KEY}`, BLOCKED_COUNTRIES: "US", ...o });
const ok = { limited: async () => {}, json };
const req = (path, init = {}, cf) => { const r = new Request(`https://edgekit.test${path}`, init); if (cf) Object.defineProperty(r, "cf", { value: cf }); return r; };
const call = (r, e = env(), deps = ok) => rings(r, e, new URL(r.url), deps);
const rpcBody = (method, params = []) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const status = async (p) => { try { return (await p).status; } catch (e) { assert.ok(e instanceof HttpError, String(e)); return e.status; } };

function mockFetch(reply = () => new Response('{"jsonrpc":"2.0","id":1,"result":1}', { headers: { "content-type": "application/json" } })) {
  const seen = [], orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => { seen.push({ url: String(u), init }); return reply(String(u), init); };
  return { seen, restore: () => (globalThis.fetch = orig) };
}

test("checkRpc: allowlist, batch cap, program scan only for the two Rings programs, rebuilt body", () => {
  assert.equal(checkRpc(rpcBody("getBalance", ["x"])).calls[0].method, "getBalance");
  for (const bad of ["requestAirdrop", "getSignaturesForAddress", "getLargestAccounts", undefined, "__proto__"])
    assert.throws(() => checkRpc(rpcBody(bad)), (e) => e.status === 403);
  assert.throws(() => checkRpc(rpcBody("getProgramAccounts", ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"])), (e) => e.status === 403);
  // Review 5 S7: the ring program only with the SDK's own filters (fetchSplAssetRegistrations); unfiltered is refused.
  const RING = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW", sdkFilters = [{ dataSize: 48 }, { memcmp: { offset: 0, encoding: "base64", bytes: "BQ==" } }];
  assert.equal(checkRpc(rpcBody("getProgramAccounts", [RING, { commitment: "confirmed", encoding: "base64", filters: sdkFilters }])).calls.length, 1);
  for (const p of [[RING], [RING, { encoding: "base64" }], [RING, { encoding: "base64", filters: [sdkFilters[0]] }], ["regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ", { encoding: "base64", filters: sdkFilters }]])
    assert.throws(() => checkRpc(rpcBody("getProgramAccounts", p)), (e) => e.status === 403);
  // Review 5 S7: one call per request (neither kit nor the SDK batches), so the limiter counts every call.
  assert.throws(() => checkRpc(JSON.stringify(Array(21).fill({ method: "getSlot" }))), (e) => e.status === 413);
  assert.throws(() => checkRpc(JSON.stringify([{ method: "getSlot" }, { method: "getSlot" }])), (e) => e.status === 413);
  assert.throws(() => checkRpc("[]"), (e) => e.status === 413);
  assert.throws(() => checkRpc("x".repeat(20_001)), (e) => e.status === 413);
  assert.throws(() => checkRpc("{nope"), (e) => e.status === 400);
  assert.throws(() => checkRpc(JSON.stringify({ method: "getSlot", params: "x" })), (e) => e.status === 400);
  const g = checkRpc(JSON.stringify({ method: "getSlot", id: { evil: 1 }, extra: "drop me", jsonrpc: "1.0" }));
  assert.deepEqual(JSON.parse(g.body), { jsonrpc: "2.0", id: null, method: "getSlot", params: [] });
  assert.equal(g.sends, false);
  const c = checkRpc(JSON.stringify({ method: "sendTransaction", params: ["a"], extra: 1 }));
  assert.deepEqual(JSON.parse(c.body), { jsonrpc: "2.0", id: null, method: "sendTransaction", params: ["a"] });
  assert.equal(c.sends, true);
});

test("sprPath refuses anything that could leave /v1/spr", () => {
  assert.equal(sprPath("/api/rings/spr"), "");
  assert.equal(sprPath("/api/rings/spr/v2/prove"), "/v2/prove");
  for (const p of ["/api/rings/spr/../x", "/api/rings/spr/a?b", "/api/rings/spr//evil.com", "/api/rings/sprx", "/api/rings/spr/%2e%2e", "/api/rings/spr/a@b"])
    assert.throws(() => sprPath(p), (e) => e.status === 400, p);
});

test("cluster: mainnet unless RINGS_CLUSTER=devnet", () => {
  assert.equal(cluster({}), "mainnet");
  assert.equal(cluster({ RINGS_CLUSTER: "devnet" }), "devnet");
  assert.equal(cluster({ RINGS_CLUSTER: "testnet" }), "mainnet");
});

test("rpc proxy: forwards to the right cluster with the key, never returns it", async () => {
  const m = mockFetch((u) => new Response(`{"jsonrpc":"2.0","id":1,"result":"${u.includes(KEY) ? "keyed" : "nokey"}"}`));
  try {
    let r = await call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }));
    assert.equal(r.status, 200);
    assert.equal(m.seen[0].url, `https://mainnet.helius-rpc.com/?api-key=${KEY}`);
    assert.equal(m.seen[0].init.redirect, "manual");
    r = await call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }), env({ RINGS_CLUSTER: "devnet" }));
    assert.ok(m.seen[1].url.startsWith("https://devnet.helius-rpc.com/"));
    const cfg = await (await call(req("/api/rings/config"), env({ RINGS_CLUSTER: "devnet" }))).json();
    assert.deepEqual(cfg, { cluster: "devnet" });
    assert.ok(!JSON.stringify(cfg).includes(KEY));
  } finally { m.restore(); }
});

test("rpc proxy: refusals happen before any upstream call", async () => {
  const m = mockFetch();
  try {
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("requestAirdrop") }))), 403);
    // blocked region can read but not send
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("sendTransaction", ["x"]) }, { country: "US" }))), 451);
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }, { country: "US" }))), 200);
    // no Helius key configured
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }), env({ SOLANA_RPC_URL: "https://rpc.example.com/" }))), 503);
    // another provider's key is never sent to Helius (review 5 N7)
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }), env({ SOLANA_RPC_URL: "https://rpc.example.com/?api-key=theirs" }))), 503);
    // a send that isn't a decodable transaction for the allowed programs is refused before anything is forwarded (S7)
    assert.equal(await status(call(req("/api/rings/rpc", { method: "POST", body: rpcBody("sendTransaction", ["x", { encoding: "base64" }]) }))), 403);
    assert.equal(await status(call(req("/api/rings/rpc", { method: "GET" }))), 404);
    assert.equal(await status(call(req("/api/rings/nope"))), 404);
    assert.equal(m.seen.length, 1); // only the allowed getSlot read went out
  } finally { m.restore(); }
});

test("rate limit: limiter is called with an existing bucket and its 429 is marked as ours", async () => {
  const m = mockFetch();
  try {
    const buckets = [];
    const limitedNo = { json, limited: async (_e, _r, b) => { buckets.push(b); throw new HttpError(429, "Slow down a little and try again."); } };
    const r = await call(req("/api/rings/rpc", { method: "POST", body: rpcBody("getSlot") }), env(), limitedNo);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("x-edgekit-limit"), "1");
    const r2 = await call(req("/api/rings/spr/v1/x"), env(), limitedNo);
    assert.equal(r2.status, 429);
    assert.deepEqual(buckets, ["rpc", "rpc"]);
    assert.equal(m.seen.length, 0);
  } finally { m.restore(); }
});

test("spr proxy: key added server-side, caller's api-key/cookies dropped, redirects and big bodies refused", async () => {
  let reply = () => new Response("{}", { headers: { "content-type": "application/json", "set-cookie": "a=b", location: "x" } });
  const m = mockFetch((u, i) => reply(u, i));
  try {
    const r = await call(req("/api/rings/spr/v1/utxos?owner=abc&api-key=theirs", { headers: { cookie: "s=1", authorization: "Bearer x" } }));
    assert.equal(r.status, 200);
    const u = new URL(m.seen[0].url);
    assert.equal(u.origin + u.pathname, "https://mainnet.helius-rpc.com/v1/spr/v1/utxos");
    assert.equal(u.searchParams.get("api-key"), KEY);
    assert.equal(u.searchParams.getAll("api-key").length, 1);
    assert.equal(u.searchParams.get("owner"), "abc");
    assert.equal(m.seen[0].init.headers.get("cookie"), null);
    assert.equal(m.seen[0].init.headers.get("authorization"), null);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(r.headers.get("location"), null);
    assert.equal(await status(call(req("/api/rings/spr/x", { method: "POST", body: new Uint8Array(300_001) }))), 413);
    assert.equal(await status(call(req("/api/rings/spr/x", { method: "PUT", body: "x" }))), 405);
    assert.equal(await status(call(req("/api/rings/spr/x", { method: "POST", body: "x" }, { country: "US" }))), 451);
    reply = () => new Response(null, { status: 302, headers: { location: `https://mainnet.helius-rpc.com/?api-key=${KEY}` } });
    const e = await call(req("/api/rings/spr/x")).catch((x) => x);
    assert.equal(e.status, 502);
    assert.ok(!e.message.includes(KEY) && !String(e.detail).includes(KEY));
    reply = () => { throw new TypeError(`fetch failed https://mainnet.helius-rpc.com/?api-key=${KEY}`); };
    const e2 = await call(req("/api/rings/spr/x")).catch((x) => x);
    assert.equal(e2.status, 502);
    assert.ok(!e2.message.includes(KEY) && !String(e2.detail).includes(KEY));
  } finally { m.restore(); }
});

// ---------- browser helpers ----------

test("toRaw / fromRaw: truncates, never rounds up, refuses junk", () => {
  assert.equal(R.toRaw("1.5", 9), 1_500_000_000n);
  assert.equal(R.toRaw("0.0000000019", 9), 1n);
  assert.equal(R.toRaw("0.00000000019", 9), null);
  for (const bad of ["", ".", "0", "-1", "1e3", "1,5", "abc", "1.2.3"]) assert.equal(R.toRaw(bad, 6), null, bad);
  assert.equal(R.fromRaw(1_500_000_000n, 9), "1.5");
  assert.equal(R.fromRaw(1n, 6), "0.000001");
  assert.equal(R.fromRaw(5_000_000n, 6), "5");
});

test("assetMint: shortcuts per cluster, mints pass, junk is null", () => {
  assert.equal(R.assetMint("SOL", "mainnet"), R.SOL);
  assert.equal(R.assetMint("", "devnet"), R.SOL);
  assert.equal(R.assetMint("usdc", "mainnet"), R.USDC.mainnet);
  assert.equal(R.assetMint("USDC", "devnet"), R.USDC.devnet);
  assert.equal(R.assetMint("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "mainnet"), "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  assert.equal(R.assetMint("not a mint", "mainnet"), null);
});

const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", B2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

test("pay link round trip, and bad input refused", () => {
  assert.equal(R.payLink(A, "1.5", "USDC"), `private-send/${A}?amount=1.5&asset=USDC`);
  assert.equal(R.payLink(A), `private-send/${A}`);
  assert.equal(R.payLink(A, "2", "SOL"), `private-send/${A}?amount=2`);
  assert.deepEqual(R.parsePayLink(`${A}?amount=1.5&asset=USDC`), { recipient: A, amount: "1.5", asset: "USDC" });
  assert.deepEqual(R.parsePayLink(A), { recipient: A, amount: null, asset: null });
  assert.throws(() => R.payLink("bad"), /BAD_RECIPIENT/);
  assert.throws(() => R.payLink(A, "-1"), /BAD_AMOUNT/);
  assert.throws(() => R.payLink(A, "0"), /BAD_AMOUNT/);
  assert.throws(() => R.payLink(A, "1", "<script>"), /BAD_ASSET/);
  // a tampered link fills nothing it shouldn't
  assert.deepEqual(R.parsePayLink(`x<img>?amount=1e9&asset=<b>`), { recipient: null, amount: null, asset: null });
  assert.deepEqual(R.parsePayLink(`${A}?amount=0`), { recipient: A, amount: null, asset: null });
});

test("checkRows: every refusal", () => {
  const rows = R.checkRows([{ to: A, amount: "1" }, { to: B2, amount: "0.5" }, { to: "", amount: "" }], 9, 2_000_000_000n);
  assert.deepEqual(rows.map((r) => [r.to, r.raw]), [[A, 1_000_000_000n], [B2, 500_000_000n]]);
  const err = (f, re, row) => assert.throws(f, (e) => re.test(e.message) && (row === undefined || e.row === row));
  err(() => R.checkRows([], 9), /at least one/);
  err(() => R.checkRows([{ to: "nope", amount: "1" }], 9), /Row 1: that isn't a valid address/, 0);
  err(() => R.checkRows([{ to: A, amount: "1" }, { to: A, amount: "1" }], 9), /Row 2: that address is already/, 1);
  err(() => R.checkRows([{ to: A, amount: "0" }], 9), /Row 1: enter an amount/, 0);
  err(() => R.checkRows([{ to: A, amount: "" }], 9), /Row 1: enter an amount/, 0);
  err(() => R.checkRows([{ to: A, amount: "1" }, { to: B2, amount: "1.000000001" }], 9, 2_000_000_000n), /more than your private balance/);
  err(() => R.checkRows(Array.from({ length: 11 }, (_, i) => ({ to: A.slice(0, -2) + "1" + "23456789ABCDEFGHJK"[i], amount: "1" })), 9), /Up to 10/);
  // blank (or already-sent, passed blank) rows are skipped and src points at the row on screen
  const gap = R.checkRows([{ to: "", amount: "" }, { to: A, amount: "1" }, { to: "", amount: "" }, { to: B2, amount: "1" }], 9);
  assert.deepEqual(gap.map((r) => r.src), [1, 3]);
  err(() => R.checkRows([{ to: "", amount: "" }, { to: "bad", amount: "1" }], 9), /Row 2:/, 1);
  // exactly the balance is fine
  assert.equal(R.checkRows([{ to: A, amount: "2" }], 9, 2_000_000_000n).length, 1);
});

test("privateAccountSeed: same signature same seed, different signature different seed, junk refused", async () => {
  const s1 = new Uint8Array(64).fill(7), s2 = new Uint8Array(64).fill(8);
  const a = await R.privateAccountSeed(s1), b = await R.privateAccountSeed(s1.slice()), c = await R.privateAccountSeed(s2);
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  await assert.rejects(R.privateAccountSeed(new Uint8Array(63)), /BAD_SIGNATURE/);
  assert.match(R.PRIVATE_ACCOUNT_MESSAGE, /^edgekit private balance v1/);
});

test("land: confirmed, failed on chain, and NeverLanded only after three empty history reads", async () => {
  const sleep = async () => {};
  let n = 0;
  const r = await R.land({ send: async () => {}, status: async () => (++n >= 2 ? { confirmationStatus: "confirmed", slot: 5 } : null), height: async () => 1, lastValid: 10, sleep });
  assert.equal(r.slot, 5n);
  await assert.rejects(R.land({ send: async () => {}, status: async () => ({ err: { x: 1 } }), height: async () => 1, lastValid: 10, sleep }), /failed on chain/);
  await assert.rejects(R.land({ send: async () => {}, status: async () => null, height: async () => 11, lastValid: 10, sleep }), (e) => e instanceof R.NeverLanded);
  // one unreadable history read: ambiguous, not NeverLanded
  let k = 0;
  await assert.rejects(R.land({ send: async () => {}, status: async (h) => { if (h && k++ === 1) throw new Error("x"); return null; }, height: async () => 11, lastValid: 10, sleep }), (e) => !(e instanceof R.NeverLanded) && /could not be read/.test(e.message));
  // first send refused surfaces at once
  await assert.rejects(R.land({ send: async () => { throw new Error("preflight"); }, status: async () => null, height: async () => 1, lastValid: 10, sleep }), /preflight/);
});

test("whileProverBusy retries only the prover's 429", async () => {
  let n = 0;
  const v = await R.whileProverBusy(async () => { if (++n < 3) throw Object.assign(new Error("busy"), { details: { status: 429 } }); return "tx"; }, { sleep: async () => {} });
  assert.equal(v, "tx"); assert.equal(n, 3);
  n = 0;
  await assert.rejects(R.whileProverBusy(async () => { n++; throw new Error("other"); }, { sleep: async () => {} }), /other/);
  assert.equal(n, 1);
});

test("limiterFetch retries only edgekit's own 429", async () => {
  let n = 0;
  const f = R.limiterFetch(async () => (++n < 3 ? new Response("", { status: 429, headers: { "x-edgekit-limit": "1" } }) : new Response("ok")), { sleep: async () => {} });
  assert.equal(await (await f("/x")).text(), "ok"); assert.equal(n, 3);
  n = 0;
  const g = R.limiterFetch(async () => (n++, new Response("", { status: 429 })), { sleep: async () => {} });
  assert.equal((await g("/x")).status, 429); assert.equal(n, 1); // Helius's 429 is passed through, not retried here
});

test("explain: plain words for each failure", () => {
  assert.match(R.explain(new Error("NOT_REGISTERED")), /no private balance set up/);
  assert.match(R.explain(new Error("User rejected the request")), /declined/);
  assert.match(R.explain(new R.NeverLanded("x")), /Nothing was sent/);
  assert.match(R.explain(Object.assign(new Error("Sent, but not confirmed yet."), { api: true, sent: true })), /not confirmed/);
  assert.match(R.explain(new Error("WALLET_CHANGED")), /wallet changed/);
});
