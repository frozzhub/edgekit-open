import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, SystemProgram, ComputeBudgetProgram, AddressLookupTableAccount } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LOCKER, checkOtcTx, checkFillQuote, spendLimit, listFields, simulateSpend, refusal, simWords, rawAmount, supplyRaw, otc, resetOtcCache } from "../src/otc.js";
import { HttpError, json, body } from "../src/http.js";
import { fresh, s, K, KEY as WKEY, tx as wtx, fillIx, NETFEE } from "./review5-otc/world.js";

const pk = () => Keypair.generate().publicKey;
const W = pk(), LISTING = pk(), MINT = pk(), HASH = "11111111111111111111111111111111";
const locker = (keys = [W, LISTING, MINT]) => new TransactionInstruction({ programId: new PublicKey(LOCKER), keys: keys.map((k, i) => ({ pubkey: k, isSigner: i === 0, isWritable: true })), data: Buffer.from([1, 2, 3]) });
const cuLimit = (u = 90_000) => ComputeBudgetProgram.setComputeUnitLimit({ units: u });
const cuPrice = (p = 100_000) => ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p });
const ata = (payer = W) => createAssociatedTokenAccountIdempotentInstruction(payer, getAssociatedTokenAddressSync(MINT, W, true), W, MINT);
function tx(ixs, payer = W, luts = []) {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: HASH, instructions: ixs }).compileToV0Message(luts);
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}
const good = () => tx([cuLimit(), cuPrice(), ata(), locker()]);
const refused = (fn) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 502 && /Nothing was signed/.test(e.message));
const w = W.toBase58(), L = LISTING.toBase58(), M = MINT.toBase58();

test("checkOtcTx passes Payday's shape and returns the fee it allows", () => {
  // 90k CU x 100k micro-lamports = 9,000 lamports priority, + 5,000 base
  assert.equal(checkOtcTx(good(), w, [L, M]), 14_000n);
  assert.equal(checkOtcTx(tx([locker()]), w, [L]), 5_000n);
});

test("checkOtcTx refuses every other signer, program and instruction", () => {
  refused(() => checkOtcTx(good(), pk().toBase58(), [L])); // fee payer isn't the wallet
  const other = pk();
  const twoSigners = new TransactionInstruction({ programId: new PublicKey(LOCKER), keys: [{ pubkey: W, isSigner: true, isWritable: true }, { pubkey: other, isSigner: true, isWritable: false }, { pubkey: LISTING, isSigner: false, isWritable: true }], data: Buffer.from([1]) });
  refused(() => checkOtcTx(tx([twoSigners]), w, [L])); // a second signer
  refused(() => checkOtcTx(tx([locker(), new TransactionInstruction({ programId: pk(), keys: [], data: Buffer.from([0]) })]), w, [L])); // unknown program
  refused(() => checkOtcTx(tx([locker(), SystemProgram.transfer({ fromPubkey: W, toPubkey: pk(), lamports: 1_000_000 })]), w, [L])); // SOL out at top level
  refused(() => checkOtcTx(tx([locker(), createTransferInstruction(getAssociatedTokenAddressSync(MINT, W), pk(), W, 1n)]), w, [L])); // coins out at top level
  refused(() => checkOtcTx(tx([locker(), locker()]), w, [L])); // two locker calls
  refused(() => checkOtcTx(tx([cuLimit()]), w, [])); // no locker call
  refused(() => checkOtcTx(tx([locker([W, MINT])]), w, [L, M])); // locker ix not on this offer
  refused(() => checkOtcTx(tx([ata(pk()), locker()]), w, [L])); // ATA paid by someone else (and a second signer)
  refused(() => checkOtcTx(tx([ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }), locker()]), w, [L])); // other compute-budget ix
  refused(() => checkOtcTx(tx([cuLimit(), cuLimit(), locker()]), w, [L])); // duplicate limit
  refused(() => checkOtcTx(tx([cuLimit(1_400_000), cuPrice(1_000_000), locker()]), w, [L])); // 1.4M lamports priority
  refused(() => checkOtcTx(tx([cuPrice(1_000_000), locker()]), w, [L])); // no limit: priced at 1.4M CU
  const lut = new AddressLookupTableAccount({ key: pk(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [MINT] } });
  refused(() => checkOtcTx(tx([locker([W, LISTING, MINT])], W, [lut]), w, [L])); // lookup table
  refused(() => checkOtcTx("not a tx", w, [L]));
  refused(() => checkOtcTx("", w, [L]));
  // Already signed by someone: the wallet's slot must be empty.
  const v = VersionedTransaction.deserialize(Buffer.from(good(), "base64")); v.signatures[0] = new Uint8Array(64).fill(7);
  refused(() => checkOtcTx(Buffer.from(v.serialize()).toString("base64"), w, [L]));
});

test("checkFillQuote: the documented quote passes; anything over +1%, over 5% fee or off-amount is refused", () => {
  const doc = { pay: "8100000", fee: "405000", toSeller: "7695000", maxPay: "8181001", amountRaw: "250000000000" };
  assert.deepEqual(checkFillQuote(doc, 250000000000n), { pay: 8100000n, fee: 405000n, toSeller: 7695000n, maxPay: 8181001n });
  refused(() => checkFillQuote({ ...doc, maxPay: "8181002" }, 250000000000n));
  refused(() => checkFillQuote({ ...doc, maxPay: "8000000" }, 250000000000n));
  refused(() => checkFillQuote({ ...doc, toSeller: "7695001" }, 250000000000n));
  refused(() => checkFillQuote({ ...doc, fee: "810000", toSeller: "7290000" }, 250000000000n)); // 10% fee
  refused(() => checkFillQuote({ ...doc, amountRaw: "1" }, 250000000000n));
  refused(() => checkFillQuote({ ...doc, pay: 8100000 }, 250000000000n));
  refused(() => checkFillQuote(null, 1n));
});

test("spendLimit: quote + deposit cap + fee", () => {
  // Review 5 N1: a fill opens no deposit beyond the wallet's own token account (allowed in the test run only when
  // it doesn't exist yet); a list's cap is the mainnet deposit (3,347,720) plus margin.
  assert.equal(spendLimit("fill", 8181001n, 5000n), 8181001n + 5000n);
  assert.equal(spendLimit("list", 0n, 5000n), 4_005_000n);
});

const RPC = "https://rpc.test/";
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (u, init = {}) => {
    const url = String(u), b = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, init, b });
    for (const [match, fn] of routes) if (url.startsWith(match) && (typeof fn !== "object" || !fn.method || fn.method === b?.method)) {
      const [status, data] = (fn.fn || fn)(url, b, init);
      return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return calls;
}
const rpc = (post, err = null) => [RPC, (u, b) => [200, { jsonrpc: "2.0", id: 1, result: b.method === "getBalance" ? { value: 1_000_000_000 } : { value: { err, logs: [], accounts: [post == null ? null : { lamports: post }] } } }]];

test("simulateSpend refuses a tx that takes more SOL than the quote allows", async () => {
  const env = { SOLANA_RPC_URL: RPC };
  stubFetch([rpc(1_000_000_000 - 8_000_000)]);
  assert.deepEqual(await simulateSpend(env, good(), w, 9_000_000n), { problem: null, cost: "8000000" });
  stubFetch([rpc(1_000_000_000 - 9_000_001)]);
  await assert.rejects(simulateSpend(env, good(), w, 9_000_000n), (e) => e.status === 502);
  stubFetch([rpc(null)]);
  await assert.rejects(simulateSpend(env, good(), w, 9_000_000n), (e) => e.status === 502); // no balance back: fail closed
  stubFetch([rpc(0, { InstructionError: [3, { Custom: 6016 }] })]);
  assert.match((await simulateSpend(env, good(), w, 9_000_000n)).problem, /price moved/);
});

test("listFields: market cap, fixed and market prices; expiry, smallest fill, private buyer", () => {
  const coin = { decimals: 6, supplyWhole: 1_000_000_000, marketPriced: true, solUsd: 140 };
  const amount = 10_000_000n * 1_000_000n; // 1% of supply
  const now = 1_000;
  assert.equal(supplyRaw(coin), 10n ** 15n);
  assert.deepEqual(listFields({ mode: "usd", mcapUsd: "5000000", expiresIn: 604800 }, coin, amount, w, {}, now), { quote: "sol", mode: "usd", totalUsdMicro: "50000000000", expiresAt: 605800 }); // $50k for 1%
  assert.equal(listFields({ mode: "fixed", totalLamports: "1000000000", expiresIn: 600 }, coin, amount, w, {}, now).totalPriceRaw, "1000000000");
  const mk = listFields({ mode: "market", offsetBps: -150, floorMcapUsd: "1400000", expiresIn: 600, minFillRaw: "1000000", buyer: L }, coin, amount, w, {}, now);
  assert.deepEqual(mk, { quote: "sol", mode: "market", offsetBps: -150, floorTotalRaw: "100000000000", expiresAt: 1600, minFillRaw: "1000000", buyer: L }); // 1% of a $1.4M floor = $14k = 100 SOL at $140
  const no = (b, re, c = coin, cfg = {}) => assert.throws(() => listFields(b, c, amount, w, cfg, now), (e) => e.status === 400 && re.test(e.message));
  no({ mode: "market", offsetBps: 600, expiresIn: 600 }, /-5% and \+5%/);
  no({ mode: "market", offsetBps: 1.5, expiresIn: 600 }, /-5% and \+5%/);
  no({ mode: "market", offsetBps: 0, expiresIn: 600 }, /doesn't trade against SOL/, { ...coin, marketPriced: false });
  no({ mode: "market", offsetBps: 0, expiresIn: 600 }, /switched off/, coin, { marketOff: true });
  no({ mode: "usd", mcapUsd: "5000000", expiresIn: 600 }, /switched off/, coin, { usd: false });
  no({ mode: "usd", mcapUsd: "-1", expiresIn: 600 }, /dollars/);
  no({ mode: "usd", mcapUsd: "0.000001", expiresIn: 600 }, /too small/);
  no({ mode: "fixed", totalLamports: "0", expiresIn: 600 }, /whole number/);
  no({ mode: "usd", mcapUsd: "1000", expiresIn: 599 }, /10 minutes to 90 days/);
  no({ mode: "usd", mcapUsd: "1000", expiresIn: 7_776_001 }, /10 minutes to 90 days/);
  no({ mode: "usd", mcapUsd: "1000", expiresIn: 600, minFillRaw: String(amount + 1n) }, /smallest fill/);
  no({ mode: "usd", mcapUsd: "1000", expiresIn: 600, buyer: w }, /own wallet/);
  no({ mode: "swap", expiresIn: 600 }, /Pick how/);
  assert.throws(() => rawAmount("1.5", "amount"), (e) => e.status === 400);
});

test("refusal and simWords give our words first, Payday's as cleaned text last", () => {
  assert.match(refusal({ code: "NOT_HELD", error: "x" }), /doesn't hold/);
  assert.match(refusal({ code: "SIMULATION_FAILED", errCode: 6034 }), /moving too fast/);
  assert.equal(refusal({ code: "NEW_ONE", error: "Line\u0000two" }), "Line two");
  assert.match(simWords({ InstructionError: [0, { Custom: 6022 }] }), /price changed/);
  assert.match(simWords("InsufficientFundsForRent"), /Not enough SOL/);
  assert.equal(simWords(null), null);
});

// ---------- routes ----------
const KEY = "pd_test_secret_value_123";
const helpers = { body, json, limited: async () => {}, refuseBlocked: () => {} };
const req = (path, b, method = b ? "POST" : "GET") => new Request(`https://edge.example${path}`, { method, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
const call = async (env, path, b) => {
  const r = req(path, b);
  try { return await otc(r, env, new URL(r.url), helpers); }
  catch (e) { if (e instanceof HttpError) return json({ error: e.message, detail: e.detail }, e.status); throw e; }
};
const CONFIG = { ok: true, cluster: "mainnet", programId: LOCKER, ready: true, paused: false, marketOff: false, feeBps: 500, minExpirySecs: 600, maxExpirySecs: 7776000, maxOffsetBps: 500, usd: true };
const PD = "https://payday.direct/api/v1";

test("without PAYDAY_API_KEY every OTC route answers 503 and calls nobody", async () => {
  const calls = stubFetch([]);
  for (const [p, b] of [["/api/otc/config"], ["/api/otc/listings"], [`/api/otc/holdings/${w}`], ["/api/otc/fill", { wallet: w, listing: L, amountRaw: "1" }], ["/api/otc/list", { wallet: w }]]) {
    const r = await call({}, p, b);
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "OTC isn't set up here yet.");
  }
  assert.equal(calls.length, 0);
});

// Review 5 made the checks read the locker instruction and the chain, so the route tests run in its fake world
// (test/review5-otc/world.js: real layout, chain pre/post state) instead of a 3-byte stand-in instruction.
test("fill: Payday's tx is checked and test-run before it's returned; the key goes only to Payday", async () => {
  const wd = fresh(), seen = [], f0 = wd.fetch;
  globalThis.fetch = (u, init = {}) => { seen.push({ url: String(u), init }); return f0(u, init); };
  const r = await wd.server("/api/otc/fill", { wallet: s.W, listing: s.LISTING, amountRaw: "250000000000" });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const d = JSON.parse(text), sent = wd.sent.find((x) => x.path === "/otc/fill");
  assert.ok(d.tx); assert.equal(d.maxPay, "8181001"); assert.equal(d.costLamports, String(8_100_000 + NETFEE)); assert.equal(d.mint, s.MINT); assert.equal(d.decimals, 6);
  assert.ok(!text.includes(WKEY));
  assert.ok(wd.sent.every((c) => c.headers.authorization === `Bearer ${WKEY}`));
  assert.ok(seen.filter((c) => !c.url.startsWith(PD)).every((c) => !JSON.stringify(c.init).includes(WKEY)));
  assert.deepEqual(sent.b, { wallet: s.W, listing: s.LISTING, amountRaw: "250000000000" });
});

test("fill: a drain added by Payday, a fat limit or a spend over the quote never reaches the wallet", async () => {
  const run = async (answer) => {
    const wd = fresh();
    wd.payday.set("/otc/fill", (b) => [200, answer(wd, b)]);
    const r = await wd.server("/api/otc/fill", { wallet: s.W, listing: s.LISTING, amountRaw: "250000000000" });
    const d = await r.json();
    assert.equal(r.status, 502); assert.equal(d.tx, undefined); assert.ok(!JSON.stringify(d).includes(WKEY));
  };
  const honest = (wd, b) => fillIx({ amount: b.amountRaw, maxPay: wd.quote.maxPay });
  await run((wd, b) => ({ ...wd.honestFill(b), tx: wtx([honest(wd, b), SystemProgram.transfer({ fromPubkey: K.W, toPubkey: pk(), lamports: 5_000_000_000 })]) }));
  await run((wd, b) => ({ ...wd.honestFill(b), maxPay: "9000000" }));
  await run((wd, b) => { const q = wd.honestFill(b); wd.after({ sol: { [s.W]: -(8_181_001 + NETFEE + 1) }, tokens: [[s.W, s.MINT, BigInt(b.amountRaw)]] }); return q; }); // one lamport over the limit
});

test("Payday refusals keep their code; a bad key reads as 'not working', never shows the key", async () => {
  const env = { PAYDAY_API_KEY: KEY, SOLANA_RPC_URL: RPC };
  stubFetch([[`${PD}/otc/config`, () => [200, CONFIG]], [`${PD}/otc/fill`, () => [400, { ok: false, code: "NO_FILL_PRICE_MOVED", error: "moved" }]]]);
  let r = await call(env, "/api/otc/fill", { wallet: w, listing: L, amountRaw: "1" });
  assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: "The price changed just now. Try again in a moment and check the new price.", code: "NO_FILL_PRICE_MOVED" });
  stubFetch([[`${PD}/otc/listings`, () => [401, { error: { code: "invalid_key", message: "no" } }]]]);
  r = await call(env, "/api/otc/listings");
  const t = await r.text();
  assert.equal(r.status, 503); assert.ok(!t.includes(KEY));
});

test("list: the price is turned into Payday's fields, a locker on another network or program is refused", async () => {
  const req = { wallet: s.W, mint: s.MINT, amountRaw: "1000000000000", mode: "usd", mcapUsd: "4000000", expiresIn: 604800 };
  let wd = fresh();
  const r = await wd.server("/api/otc/list", req);
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.ok(d.tx); assert.equal(d.listing, s.NEW_LISTING);
  const sent = wd.sent.find((c) => c.path === "/otc/list").b;
  assert.equal(sent.totalUsdMicro, "4000000000"); // 0.1% of supply at a $4M cap = $4,000
  assert.equal(sent.quote, "sol"); assert.equal(sent.mode, "usd");
  // Not enough held on chain: refused before Payday builds anything.
  wd = fresh(); wd.token(s.W, s.MINT, 1n);
  assert.equal((await wd.server("/api/otc/list", req)).status, 400);
  assert.ok(!wd.sent.some((c) => c.path === "/otc/list"));
  // The locker isn't the one we checked for: nothing is built.
  wd = fresh(); wd.config = { ...wd.config, programId: pk().toBase58() };
  assert.equal((await wd.server("/api/otc/cancel", { wallet: s.W, listing: s.MY_LISTING })).status, 503);
});
