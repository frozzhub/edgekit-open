import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { funderOf, counterparties, labelOf, ringsOf, advice, hoursOfDay, bandsOf, parseRegistry, parseReverse, primaryKey, reverseKey, privacy, SOL_ROOT, EXCHANGES } from "../src/privacy.js";

const W = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9";
const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const C = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const BIN = "HXsKP7wrBWaQ8T2Vtjry3Nj3oUgwYcqq9vrHDM12G664";

const sys = (type, info) => ({ program: "system", parsed: { type, info } });
const ptx = (ixs, inner = [], payer = A) => ({ transaction: { message: { accountKeys: [{ pubkey: payer, signer: true }, { pubkey: W }], instructions: ixs } }, meta: { innerInstructions: inner.length ? [{ index: 0, instructions: inner }] : [] } });

test("funderOf: system transfer into the wallet", () => {
  assert.equal(funderOf(ptx([sys("transfer", { source: BIN, destination: W, lamports: 1 })], [], A), W), BIN);
});
test("funderOf: createAccount and inner instructions", () => {
  assert.equal(funderOf(ptx([], [sys("createAccount", { source: C, newAccount: W })]), W), C);
});
test("funderOf: ignores transfers out and non-system programs, falls back to the fee payer", () => {
  const t = ptx([sys("transfer", { source: W, destination: C }), { program: "spl-token", parsed: { type: "transfer", info: { source: BIN, destination: W } } }], [], A);
  assert.equal(funderOf(t, W), A);
  assert.equal(funderOf(ptx([], [], W), W), null, "the wallet paying for itself isn't a funder");
  assert.equal(funderOf(null, W), null);
});

const tx = (native = [], token = [], extra = {}) => ({ type: "TRANSFER", nativeTransfers: native, tokenTransfers: token, ...extra });
const nat = (from, to, amount) => ({ fromUserAccount: from, toUserAccount: to, amount });
test("counterparties: counts per transaction, needs 2+, skips zero value, failed and non-transfers", () => {
  const r = counterparties([
    tx([nat(W, A, 5), nat(W, A, 6)]), tx([nat(A, W, 5)]), tx([nat(W, A, 1)]),
    tx([nat(C, W, 1)]), tx([nat(C, W, 0)]), tx([nat(C, W, 9)], [], { transactionError: {} }), tx([nat(C, W, 9)], [], { type: "SWAP" }),
  ], W);
  assert.deepEqual(r, [{ address: A, sent: 2, received: 1, total: 3 }]);
});
test("counterparties: token transfers count, self moves and junk ignored", () => {
  const r = counterparties([tx([], [{ fromUserAccount: W, toUserAccount: C, tokenAmount: 3 }]), tx([], [{ fromUserAccount: C, toUserAccount: W, tokenAmount: 1 }]), tx([nat(W, W, 5), {}]), null], W);
  assert.deepEqual(r, [{ address: C, sent: 1, received: 1, total: 2 }]);
});

test("labelOf: in-code list wins, Helius identity fills in, exchange flag", () => {
  assert.equal(labelOf(BIN).name, "Binance 1");
  assert.equal(labelOf(BIN).exchange, true);
  assert.ok(Object.values(EXCHANGES).every((e) => e.source), "every labelled wallet has a source");
  assert.deepEqual(labelOf(A, { [A]: { name: "Kraken", type: "exchange", category: "", source: "Helius wallet identity" } }), { name: "Kraken", source: "Helius wallet identity", exchange: true });
  assert.equal(labelOf(A, { [A]: { name: "toly", type: "wallet", category: "Key Opinion Leader", source: "x" } }).exchange, false);
  assert.equal(labelOf(C), null);
});

test("ringsOf: down, and the shape kept from RingScan", () => {
  assert.deepEqual(ringsOf(null), { up: false });
  const r = ringsOf({ count: 3, linkability: 80, sum: { deposits: 1, withdrawals: 2, private: 0 }, links: [{ depositor: A, receiver: W, mint: "m", deposited: 1, withdrawn: 1, dt: 1, wt: 2, score: 80, reasons: ["x"], extra: "dropped" }] });
  assert.equal(r.score, 80);
  assert.equal(r.links[0].extra, undefined);
  assert.equal(ringsOf({ count: 0, linkability: null, links: [] }).score, null);
});

test("advice: one line per finding", () => {
  const base = { rings: { up: true, count: 0, score: null }, funder: { found: false }, name: null, counterparties: [] };
  assert.deepEqual(advice(base), []);
  const all = advice({ rings: { up: true, count: 4, score: 90 }, funder: { found: true, label: { name: "Binance 1", exchange: true } }, name: { name: "me.sol" }, counterparties: [{}] });
  assert.equal(all.length, 4);
  assert.match(all[0], /different amount/);
  assert.match(all[1], /Binance 1/);
  assert.match(all[2], /me\.sol/);
  assert.equal(advice({ ...base, rings: { up: false } }).length, 0, "RingScan down gives no Rings advice");
});

test("hoursOfDay: last 24 hours only, deposits and withdrawals, by UTC hour", () => {
  const now = 1000 * 3600 + 10; // unix hour 1000 = 16:00 UTC
  const r = hoursOfDay([{ h: 1000, kind: "deposit", n: 2 }, { h: 1000, kind: "withdraw", n: 3 }, { h: 1000, kind: "private", n: 50 }, { h: 990, kind: "deposit", n: 1 }, { h: 976, kind: "deposit", n: 9 }], now);
  assert.equal(r.length, 24);
  assert.equal(r[1000 % 24].n, 5);
  assert.equal(r[990 % 24].n, 1);
  assert.equal(r.reduce((s, x) => s + x.n, 0), 6, "hour 976 is 24h old and left out");
});

test("bandsOf: busiest band, empty bands dropped", () => {
  assert.deepEqual(bandsOf([{ band: 0, deposit: 2, withdraw: 1 }, { band: 1, deposit: 5, withdraw: 5 }, { band: 2, deposit: 0, withdraw: 0 }]).best, 1);
  assert.equal(bandsOf([]).best, null);
  assert.equal(bandsOf(null).rows.length, 0);
});

test("SNS: registry and reverse record parsing", () => {
  const reg = new Uint8Array(96 + 4 + 5);
  reg.set(new PublicKey(SOL_ROOT).toBytes(), 0); reg.set(new PublicKey(W).toBytes(), 32);
  new DataView(reg.buffer).setUint32(96, 5, true); reg.set(new TextEncoder().encode("alice"), 100);
  const p = parseRegistry(reg);
  assert.equal(p.parent, SOL_ROOT); assert.equal(p.owner, W);
  assert.equal(parseReverse(p.data), "alice");
  assert.equal(parseRegistry(new Uint8Array(10)), null);
  const bad = new Uint8Array(8); new DataView(bad.buffer).setUint32(0, 99, true);
  assert.equal(parseReverse(bad), null, "length past the end");
  assert.equal(parseReverse(new Uint8Array(4)), null, "empty name");
});
test("SNS: key derivation is stable (checked live against couponvault.sol on 2026-12-05)", async () => {
  // Live on mainnet: Fw1ETan... (owner of bonfida.sol) has couponvault.sol as primary; these keys returned real accounts.
  assert.equal(primaryKey("Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v"), "Fr1TcmHD8FWssXcJwvSH2pzT14xn21KSQqTytmtXzws8");
  assert.equal(await reverseKey("AgJujvNQgYESUwBPitq2VUrfTaT2bvueHbgvsxqZ2sHg"), "J6wTHc6Pe7mwc3576jiE3TVLTT7UfMLmvXLbtmFff3sL");
});

// ---------- router, with fetch and caches mocked ----------
const store = new Map();
globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, res) => { store.set(r.url, res.clone()); } } };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
const env = { SOLANA_RPC_URL: "https://rpc.test/?api-key=k", RINGSCAN_URL: "https://ringscan.test" };
const ctx = { limited: async () => {}, json };
const call = (path) => privacy(new Request(`https://e.test${path}`), env, new URL(`https://e.test${path}`), ctx);
let ringscanUp, calls;
beforeEach(() => {
  store.clear(); ringscanUp = true; calls = [];
  globalThis.fetch = async (u, init) => {
    u = String(u); calls.push(u);
    if (u.startsWith("https://ringscan")) {
      if (!ringscanUp) throw new Error("down");
      if (u.endsWith("/api/overview")) return json({ day: { deposit: 3 }, wallets: 2, tvl: [{ mint: "M1", symbol: "USDC", usd: 10 }, { mint: "M2", symbol: "SOL", usd: 0 }], hours: [] });
      if (u.endsWith("/api/address/M1")) return json({ coin: { sizes: [{ band: 1, deposit: 4, withdraw: 1 }], crowd: { day: 3, week: 9 } } });
      return json({ count: 2, linkability: 70, sum: { deposits: 1, withdrawals: 1, private: 0 }, links: [] });
    }
    if (u.startsWith("https://rpc.test")) {
      const b = JSON.parse(init.body);
      const result = b.method === "getSignaturesForAddress" ? [{ signature: "S2", err: null }, { signature: "S1", err: null, blockTime: 5 }]
        : b.method === "getTransaction" ? ptx([sys("transfer", { source: BIN, destination: W })])
        : { value: null };
      return json({ jsonrpc: "2.0", id: 1, result });
    }
    if (u.includes("/v0/addresses/")) return json([tx([nat(W, A, 5)]), tx([nat(A, W, 5)])]);
    if (u.includes("batch-identity")) return json({ error: "paid plan" }, 403);
    throw new Error("unexpected " + u);
  };
});

test("check: full report", async () => {
  const d = await (await call(`/api/privacy/check?address=${W}`)).json();
  assert.equal(d.rings.up, true); assert.equal(d.rings.score, 70);
  assert.equal(d.funder.address, BIN); assert.equal(d.funder.label.name, "Binance 1"); assert.equal(d.funder.time, 5);
  assert.equal(d.name, null); assert.equal(d.nameError, false);
  assert.deepEqual(d.counterparties.map((c) => c.address), [A]);
  assert.ok(d.advice.length >= 3);
  assert.ok(!JSON.stringify(d).includes("api-key"), "key never in the answer");
});
test("check: RingScan down still returns the doxx part", async () => {
  ringscanUp = false;
  const d = await (await call(`/api/privacy/check?address=${W}`)).json();
  assert.deepEqual(d.rings, { up: false });
  assert.equal(d.funder.address, BIN);
});
test("check: cached 60 s, so a repeat makes no upstream calls", async () => {
  await call(`/api/privacy/check?address=${W}`);
  const n = calls.length;
  await call(`/api/privacy/check?address=${W}`);
  assert.equal(calls.length, n);
});
test("check: refuses a bad address, unknown paths and POST", async () => {
  await assert.rejects(call("/api/privacy/check?address=nope"), { status: 400 });
  await assert.rejects(call("/api/privacy/other"), { status: 404 });
  await assert.rejects(privacy(new Request("https://e.test/api/privacy/rings", { method: "POST" }), env, new URL("https://e.test/api/privacy/rings"), ctx), { status: 404 });
});
test("check: more than the signature cap gives Unknown, not a guess", async () => {
  const f = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    if (String(u).startsWith("https://rpc.test") && JSON.parse(init.body).method === "getSignaturesForAddress") return json({ result: Array.from({ length: 1000 }, (_, i) => ({ signature: "X" + i, err: null })) });
    return f(u, init);
  };
  const d = await (await call(`/api/privacy/check?address=${W}`)).json();
  assert.equal(d.funder.found, false); assert.match(d.funder.reason, /More than 5,000/);
});
test("rings: overview, top coins, bands", async () => {
  const d = await (await call("/api/privacy/rings")).json();
  assert.equal(d.day.deposit, 3);
  assert.deepEqual(d.top.map((t) => t.symbol), ["USDC"], "zero-value coins left out");
  assert.equal(d.bands[0].best, 1); assert.equal(d.bands[0].crowd.day, 3);
  assert.equal(d.hours.length, 24);
});
test("rings: RingScan down is a plain 502", async () => {
  ringscanUp = false;
  await assert.rejects(call("/api/privacy/rings"), { status: 502, message: /RingScan isn't answering/ });
});
