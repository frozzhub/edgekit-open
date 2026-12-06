// T28 proof cards: signature checks, nonce reuse and age, no-closed-trades refusal, one card per wallet per window,
// and that the wallet address is never stored or returned.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { proof, proofMessage, roundLamports, cardFrom, MAX_AGE } from "../src/proof.js";
import { HttpError, json } from "../src/http.js";
import { makeD1 } from "./d1.js";

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
globalThis.caches = { default: { match: async () => null, put: async () => {} } };

async function keypair() {
  const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const address = new PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))).toBase58();
  const sign = async (msg) => Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(msg))).toString("base64");
  return { address, sign };
}
const swapTx = (w, sig, ts, lamports, tokens) => ({ signature: sig, timestamp: ts, accountData: [{ account: w, nativeBalanceChange: lamports, tokenBalanceChanges: [{ userAccount: w, mint: MINT, rawTokenAmount: { tokenAmount: String(tokens), decimals: 5 } }] }] });
let history = []; // what the fake Helius returns
globalThis.fetch = async (u) => {
  assert.match(String(u), /api\.helius\.xyz/);
  return new Response(JSON.stringify(/before=/.test(String(u)) ? [] : history)); // one page, then the end
};
const closed = (w) => [swapTx(w, "s2", 1_764_900_000, 1_500_123_456, -1000), swapTx(w, "s1", 1_764_800_000, -1_000_000_000, 1000)];

let env;
beforeEach(() => { env = { DB: makeD1(), PROOF_SALT: "test-salt", SOLANA_RPC_URL: "https://rpc.example/?api-key=k" }; history = []; });
const limited = async () => {};
const nonce = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
async function call(method, path, b) {
  const url = new URL(path, "https://edgekit.test");
  const req = new Request(url, method === "POST" ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : { method });
  const body = async (r) => r.json();
  try { const res = await proof(req, env, url, { body, limited, json }); return { status: res.status, data: await res.json() }; }
  catch (e) { if (e instanceof HttpError) return { status: e.status, error: e.message }; throw e; }
}
async function signed(kp, o = {}) {
  const n = o.nonce ?? nonce(), ts = o.ts ?? Math.floor(Date.now() / 1000);
  return { address: kp.address, nonce: n, ts, signature: await kp.sign(o.message ?? proofMessage(n, ts, "edgekit.test")) };
}

test("message text is fixed (the browser builds the same string)", () => {
  assert.equal(proofMessage("ab".repeat(16), 0, "edgekit.test"), `edgekit proof card\nSite: edgekit.test\nSign to prove this wallet's trading results. The card shows totals, not your address.\nThis doesn't send a transaction or move coins.\nNonce: ${"ab".repeat(16)}\nTime: 1970-01-01T00:00:00.000Z`);
  assert.match(proofMessage("ab".repeat(16), 0, "edgekit.test", "@me", true), /\nList my coins: yes\. Listing coins lets anyone find your wallet from public trade lists\.\nCard for: @me\n/);
});

test("roundLamports rounds half away from zero to 0.001 SOL", () => {
  assert.equal(roundLamports("1500123456"), "1500000000");
  assert.equal(roundLamports("1500500000"), "1501000000");
  assert.equal(roundLamports("-1500500000"), "-1501000000");
  assert.equal(roundLamports("499999"), "0");
  assert.equal(roundLamports("-499999"), "0");
});

test("cardFrom keeps only closed coins, rounds, drops exact times", () => {
  const c = cardFrom({ scanned: 7, from: 1_764_800_123, to: 1_764_900_000, totals: { realised: "500123456", cost: "1000000000", pct: 50.01, wins: 1, closed: 1, winRate: 100 },
    coins: [{ mint: MINT, realised: "500123456", pct: 50.01 }, { mint: "x", realised: null, pct: null }] });
  assert.deepEqual(c.coins, []); // coins are opt-in (review 5, B1)
  assert.deepEqual(cardFrom({ scanned: 7, totals: { realised: "1", pct: 1, wins: 1, closed: 1 }, coins: [{ mint: MINT, realised: "500123456", pct: 50.01 }] }, { coins: true }).coins, [{ mint: MINT, pct: 50 }]);
  assert.equal(c.from % 86400, 0); assert.equal(c.to % 86400, 0);
  assert.equal(c.realised, "500000000"); assert.equal(c.pct, 50); assert.equal(c.swaps, 0);
});

test("a good signature makes a card with no wallet address in it, and the verify read works", async () => {
  const kp = await keypair(); history = closed(kp.address);
  const r = await call("POST", "/api/proof/card", await signed(kp));
  assert.equal(r.status, 200, r.error); assert.match(r.data.id, /^[0-9a-f]{24}$/); assert.equal(r.data.existing, false);
  const row = env.DB.raw.prepare("SELECT * FROM proof_cards").get();
  assert.ok(!JSON.stringify(row).includes(kp.address), "address stored");
  assert.notEqual(row.owner_key, kp.address);
  const v = await call("GET", `/api/proof/card/${r.data.id}`);
  assert.equal(v.status, 200);
  assert.equal(v.data.realised, "500000000"); assert.equal(v.data.closed, 1); assert.deepEqual(v.data.coins, []); assert.equal(v.data.nth, 1);
  assert.equal(v.data.owner_key, undefined);
  assert.ok(!JSON.stringify(v.data).includes(kp.address));
});

test("same wallet, same window: the second signing returns the first card, not a new one", async () => {
  const kp = await keypair(); history = closed(kp.address);
  const a = await call("POST", "/api/proof/card", await signed(kp));
  const b = await call("POST", "/api/proof/card", await signed(kp));
  assert.equal(b.status, 200); assert.equal(b.data.id, a.data.id); assert.equal(b.data.existing, true);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM proof_cards").get().n, 1);
  // A new trade = a new window = a new card is allowed.
  history = [swapTx(kp.address, "s3", 1_765_000_000, -1000, 5), ...closed(kp.address)];
  const c = await call("POST", "/api/proof/card", await signed(kp));
  assert.notEqual(c.data.id, a.data.id);
});

test("refuses a bad signature: other wallet, edited message, junk", async () => {
  const kp = await keypair(), other = await keypair(); history = closed(kp.address);
  const s = await signed(other); s.address = kp.address;
  assert.equal((await call("POST", "/api/proof/card", s)).status, 401);
  assert.equal((await call("POST", "/api/proof/card", await signed(kp, { message: "something else" }))).status, 401);
  const j = await signed(kp); j.signature = "not base64!!";
  assert.equal((await call("POST", "/api/proof/card", j)).status, 401);
  const short = await signed(kp); short.signature = Buffer.alloc(63).toString("base64");
  assert.equal((await call("POST", "/api/proof/card", short)).status, 401);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM proof_cards").get().n, 0);
});

test("refuses an old, future or reused nonce, and bad input", async () => {
  const kp = await keypair(); history = closed(kp.address);
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await call("POST", "/api/proof/card", await signed(kp, { ts: now - MAX_AGE - 1 }))).status, 400);
  assert.equal((await call("POST", "/api/proof/card", await signed(kp, { ts: now + 120 }))).status, 400);
  const s = await signed(kp);
  assert.equal((await call("POST", "/api/proof/card", s)).status, 200);
  const again = await call("POST", "/api/proof/card", s);
  assert.equal(again.status, 409, again.error);
  assert.equal((await call("POST", "/api/proof/card", await signed(kp, { nonce: "xyz" }))).status, 400);
  assert.equal((await call("POST", "/api/proof/card", { ...(await signed(kp)), ts: "1" })).status, 400);
  assert.equal((await call("POST", "/api/proof/card", { ...(await signed(kp)), address: "nope" })).status, 400);
});

test("refuses a wallet with no closed trades", async () => {
  const kp = await keypair(); history = [swapTx(kp.address, "s1", 1_764_800_000, -1_000_000_000, 1000)];
  const r = await call("POST", "/api/proof/card", await signed(kp));
  assert.equal(r.status, 422); assert.match(r.error, /no closed trades/);
  history = [];
  assert.equal((await call("POST", "/api/proof/card", await signed(kp))).status, 422);
});

test("refuses when the salt or DB is missing, and unknown ids / paths", async () => {
  const kp = await keypair(); history = closed(kp.address);
  delete env.PROOF_SALT;
  assert.equal((await call("POST", "/api/proof/card", await signed(kp))).status, 503);
  assert.equal((await call("GET", "/api/proof/card/" + "a".repeat(24))).status, 404);
  assert.equal((await call("GET", "/api/proof/card/../x")).status, 404);
  assert.equal((await call("GET", "/api/proof/other")).status, 404);
});
