// T26 payment request: amounts, fiat quote rounding, the Solana Pay link, and every way the status check
// could say "paid" wrongly (wrong mint, smaller amount, failed tx, paid to someone else, reference reuse).
import { test } from "node:test";
import assert from "node:assert/strict";
import { toRaw, fromRaw, fiatQuote, payLink, checkTx, status, solIn, tokenIn, newReference, pay, USDC, QR_MAX } from "../src/pay.js";
import { HttpError } from "../src/http.js";
import { makeD1 } from "./d1.js";
const db = () => ({ DB: makeD1() }); // status() needs the claim record (MONEY-REVIEW-5 B1)

const ME = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9", OTHER = "5rKwuwACvgLCPR1wxVKdzHieEJWRE8Zr4da9BbqNrJ61";
const PAYER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", REF = "Ref1111111111111111111111111111111111111111";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", SYS = "11111111111111111111111111111111";

// A tx: payer pays `lamports` SOL to `to`, or `tokens` of `mint` into a token account owned by `to`.
function tx({ to = ME, lamports = 0, tokens = 0, mint = USDC, err = null, ref = true, preTok = 0, loaded = false, owner } = {}) {
  const keys = [PAYER, loaded ? "ata1111111111111111111111111111111111111111" : to, SYS, ...(ref && !loaded ? [REF] : [])];
  const tb = (amt) => [{ accountIndex: 1, mint, owner: owner ?? to, uiTokenAmount: { amount: String(amt), decimals: 6 } }];
  return {
    blockTime: 1, transaction: { message: { accountKeys: keys } },
    meta: { err, preBalances: [10_000_000_000, 1_000_000_000, 1, 0], postBalances: [10_000_000_000 - lamports - 5000, 1_000_000_000 + lamports, 1, 0],
      preTokenBalances: tokens || preTok ? (preTok ? tb(preTok) : []) : [], postTokenBalances: tokens ? tb(preTok + tokens) : [],
      loadedAddresses: loaded ? { writable: [], readonly: ref ? [REF] : [] } : undefined },
  };
}
const P = (o = {}) => ({ reference: REF, recipient: ME, amount: 1_000_000_000n, mint: null, ...o });

test("toRaw / fromRaw are exact and refuse junk", () => {
  assert.equal(toRaw("1.5", 9), 1_500_000_000n);
  assert.equal(toRaw("0.000000001", 9), 1n);
  assert.equal(toRaw("0.0000000001", 9), null); // too many decimals
  assert.equal(toRaw("0", 9), null);
  assert.equal(toRaw("-1", 9), null);
  assert.equal(toRaw("1e3", 9), null);
  assert.equal(toRaw("1,000", 6), null); // MONEY-REVIEW-5 S1: commas refused (was 1000)
  assert.equal(toRaw("0,5", 9), null);
  assert.equal(toRaw("150.000", 2, true), null); // fiat: trailing zeros count as decimals
  assert.equal(toRaw("150.00", 2, true), 15_000n);
  assert.equal(toRaw("abc", 6), null);
  assert.equal(fromRaw(1_500_000_000n, 9), "1.5");
  assert.equal(fromRaw(1n, 9), "0.000000001");
  assert.equal(fromRaw(5_000_000n, 6), "5");
});

test("fiatQuote rounds up so the seller is never short, and refuses bad rates", () => {
  // 25 EUR at 1 EUR = 1.08 USD, SOL at $200 → 0.135 SOL exactly
  assert.equal(fiatQuote("25", 1.08, 200, "SOL").raw, 135_000_000n);
  // 10 USD at SOL $150 → 0.0666666.. → rounds UP to 0.06667
  assert.equal(fiatQuote("10", 1, 150, "SOL").raw, 66_670_000n);
  // USDC rounds up to cents: 10 GBP at 1.27 USD, USDC $0.9999 → 12.7012.. → 12.71
  assert.equal(fiatQuote("10", 1.27, 0.9999, "USDC").raw, 12_710_000n);
  // exact case must not gain a unit from float noise: 0.1 * 3 style
  assert.equal(fiatQuote("0.3", 1, 1, "USDC").raw, 300_000n);
  assert.equal(fiatQuote("1.1", 1, 1, "USDC").raw, 1_100_000n); // 1.1 * 100 = 110.00000000000001 in floats
  const q = fiatQuote("1", 1, 100, "SOL");
  assert.ok(q.raw * 100n >= 1_000_000_000n); // value ≥ 1 USD
  for (const bad of [["0", 1, 1], ["1", 0, 1], ["1", 1, 0], ["1", NaN, 1], ["1", 1, Infinity], ["1.001", 1, 1], ["x", 1, 1], ["1", 1, null]]) assert.equal(fiatQuote(bad[0], bad[1], bad[2], "SOL"), null, String(bad));
  assert.equal(fiatQuote("1", 1, 1, "BONK"), null);
});

test("payLink follows Solana Pay and shrinks to fit the QR", () => {
  const ref = newReference();
  assert.match(ref, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.notEqual(ref, newReference()); // fresh every request
  const s = payLink({ recipient: ME, amount: "1.5", mint: null, reference: REF, label: "My shop", message: "Order #42 & more" });
  assert.equal(s.link, `solana:${ME}?amount=1.5&reference=${REF}&label=My%20shop&message=Order%20%2342%20%26%20more`);
  assert.equal(s.qr, s.link); assert.deepEqual(s.dropped, []);
  const u = payLink({ recipient: ME, amount: "12.71", mint: USDC, reference: REF, label: "A long shop name here", message: "A long note that will not fit in the QR" });
  assert.ok(u.link.includes(`&spl-token=${USDC}`));
  assert.ok(new TextEncoder().encode(u.qr).length <= QR_MAX);
  assert.ok(u.dropped.includes("note"));
  assert.ok(u.qr.includes(`reference=${REF}`) && u.qr.includes(`spl-token=${USDC}`) && u.qr.includes("amount=12.71"));
});

test("checkTx: a real SOL payment of the full amount is paid", () => {
  assert.deepEqual(checkTx(tx({ lamports: 1_000_000_000 }), P()), { ok: true, got: 1_000_000_000n });
  assert.equal(checkTx(tx({ lamports: 2_000_000_000 }), P()).ok, true); // overpay is fine
});

test("checkTx: a real USDC payment is paid, including into a new token account and via a lookup table", () => {
  assert.equal(checkTx(tx({ tokens: 5_000_000 }), P({ mint: USDC, amount: 5_000_000n })).ok, true);
  assert.equal(checkTx(tx({ tokens: 5_000_000, preTok: 7 }), P({ mint: USDC, amount: 5_000_000n })).ok, true);
  assert.equal(checkTx(tx({ tokens: 5_000_000, loaded: true }), P({ mint: USDC, amount: 5_000_000n })).ok, true);
});

test("checkTx never says paid for: smaller amount", () => {
  assert.deepEqual(checkTx(tx({ lamports: 999_999_999 }), P()), { ok: false, reason: "short", got: 999_999_999n });
  assert.equal(checkTx(tx({ tokens: 4_999_999 }), P({ mint: USDC, amount: 5_000_000n })).reason, "short");
  // balance already held doesn't count: only the change
  assert.equal(checkTx(tx({ tokens: 1, preTok: 10_000_000 }), P({ mint: USDC, amount: 5_000_000n })).reason, "short");
});

test("checkTx never says paid for: wrong token", () => {
  // asked USDC, got SOL
  assert.equal(checkTx(tx({ lamports: 5_000_000_000 }), P({ mint: USDC, amount: 5_000_000n })).reason, "token");
  // asked USDC, got a different SPL token
  assert.equal(checkTx(tx({ tokens: 5_000_000, mint: BONK }), P({ mint: USDC, amount: 5_000_000n })).reason, "token");
  // asked SOL, got USDC (or wrapped SOL in a token account)
  assert.equal(checkTx(tx({ tokens: 5_000_000_000 }), P()).reason, "token");
  assert.equal(checkTx(tx({ tokens: 5_000_000_000, mint: "So11111111111111111111111111111111111111112" }), P()).reason, "token");
});

test("checkTx never says paid for: failed tx, or a tx without the reference", () => {
  assert.equal(checkTx(tx({ lamports: 1_000_000_000, err: { InstructionError: [0, "Custom"] } }), P()).reason, "failed");
  assert.equal(checkTx(tx({ lamports: 1_000_000_000, ref: false }), P()).ok, false);
  assert.equal(checkTx(null, P()).reason, "pending");
  assert.equal(checkTx({ transaction: {} }, P()).reason, "pending");
});

test("checkTx never says paid for: paid to someone else", () => {
  assert.equal(checkTx(tx({ to: OTHER, lamports: 1_000_000_000 }), P()).reason, "elsewhere");
  // tokens land in an account the seller doesn't own (owner field is someone else)
  assert.equal(checkTx(tx({ tokens: 5_000_000, owner: OTHER }), P({ mint: USDC, amount: 5_000_000n })).reason, "elsewhere");
  // token balance with no owner field at all is not trusted
  const t = tx({ tokens: 5_000_000 }); delete t.meta.postTokenBalances[0].owner;
  assert.equal(checkTx(t, P({ mint: USDC, amount: 5_000_000n })).ok, false);
  // seller's balance falling (seller paid out) is not a payment
  const o = tx({ lamports: -2_000_000_000 });
  assert.equal(checkTx(o, P()).ok, false);
});

test("solIn / tokenIn ignore malformed balances", () => {
  const t = tx({ lamports: 1_000_000_000 }); t.meta.postBalances[1] = "9999999999999";
  assert.equal(solIn(t, ME), 0n);
  const u = tx({ tokens: 5 }); u.meta.postTokenBalances[0].uiTokenAmount.amount = "1e30";
  assert.equal(tokenIn(u, ME, USDC), 0n);
});

// Fake RPC: signature list for the reference, and txs by signature.
const rpcOf = (sigs, txs) => async (env, method, params) => {
  if (method === "getSignaturesForAddress") { assert.equal(params[0], REF); assert.equal(params[1].commitment, "confirmed"); return sigs; }
  if (method === "getTransaction") { assert.equal(params[1].commitment, "confirmed"); return txs[params[0]] ?? null; }
  throw new Error("unexpected " + method);
};
const sig = (signature, o = {}) => ({ signature, err: null, confirmationStatus: "confirmed", ...o });

test("status: waiting with no transactions, paid with a matching one", async () => {
  assert.deepEqual(await status(db(), P(), rpcOf([], {})), { status: "waiting" });
  const r = await status(db(), P(), rpcOf([sig("A")], { A: tx({ lamports: 1_000_000_000 }) }));
  assert.equal(r.status, "paid"); assert.equal(r.signature, "A"); assert.equal(r.received, "1000000000");
});

test("status: only-processed, failed, short and elsewhere txs never read as paid", async () => {
  assert.equal((await status(db(), P(), rpcOf([sig("A", { confirmationStatus: "processed" })], { A: tx({ lamports: 1_000_000_000 }) }))).status, "waiting");
  assert.equal((await status(db(), P(), rpcOf([sig("A", { err: { x: 1 } })], { A: tx({ lamports: 1_000_000_000 }) }))).reason, "failed");
  // signature list says ok but the tx itself failed
  assert.equal((await status(db(), P(), rpcOf([sig("A")], { A: tx({ lamports: 1_000_000_000, err: { x: 1 } }) }))).status, "mismatch");
  assert.equal((await status(db(), P(), rpcOf([sig("A")], { A: tx({ lamports: 5 }) }))).reason, "short");
  assert.equal((await status(db(), P(), rpcOf([sig("A")], { A: tx({ to: OTHER, lamports: 1_000_000_000 }) }))).reason, "elsewhere");
  // tx not visible yet at confirmed
  assert.equal((await status(db(), P(), rpcOf([sig("A")], {}))).status, "waiting");
  // two partial payments don't add up to paid (each tx must cover the amount on its own)
  assert.equal((await status(db(), P(), rpcOf([sig("B"), sig("A")], { A: tx({ lamports: 600_000_000 }), B: tx({ lamports: 600_000_000 }) }))).status, "mismatch");
});

test("status: a real payment is found among junk txs on the same reference", async () => {
  const r = await status(db(), P(), rpcOf([sig("C"), sig("B", { err: { x: 1 } }), sig("A")], { A: tx({ lamports: 1 }), C: tx({ lamports: 1_000_000_000 }) }));
  assert.equal(r.status, "paid"); assert.equal(r.signature, "C");
});

test("status: a payment for one request doesn't confirm another (different reference / amount / recipient / mint)", async () => {
  const paidSol = { A: tx({ lamports: 1_000_000_000 }) };
  // same tx, but this request asked for more
  assert.notEqual((await status(db(), P({ amount: 2_000_000_000n }), rpcOf([sig("A")], paidSol))).status, "paid");
  // same tx, but this request is for USDC
  assert.notEqual((await status(db(), P({ mint: USDC, amount: 1n }), rpcOf([sig("A")], paidSol))).status, "paid");
  // same tx, other seller
  assert.notEqual((await status(db(), P({ recipient: OTHER }), rpcOf([sig("A")], paidSol))).status, "paid");
  // the RPC returns a tx that doesn't carry this reference
  assert.notEqual((await status(db(), P(), rpcOf([sig("A")], { A: tx({ lamports: 1_000_000_000, ref: false }) }))).status, "paid");
});

// Router: input validation at the trust boundary.
const env = {}, limited = async () => {}, json = (d, s = 200) => new Response(JSON.stringify(d), { status: s });
const call = async (path, init = {}) => { const url = new URL("https://x.test" + path); const req = new Request(url, init); return pay(req, env, url, { body: (r) => r.json(), limited, json }); };

test("router: request makes a link, rejects bad input", async () => {
  const r = await (await call("/api/pay/request", { method: "POST", body: JSON.stringify({ recipient: ME, token: "SOL", amount: "0.25", label: "x\u0000y" }) })).json();
  assert.equal(r.amount, "0.25"); assert.equal(r.raw, "250000000"); assert.equal(r.mint, null); assert.equal(r.label, "xy");
  assert.ok(r.link.startsWith(`solana:${ME}?amount=0.25&reference=`));
  const u = await (await call("/api/pay/request", { method: "POST", body: JSON.stringify({ recipient: ME, token: "USDC", amount: "5" }) })).json();
  assert.equal(u.mint, USDC); assert.equal(u.raw, "5000000");
  for (const b of [{ recipient: "nope", token: "SOL", amount: "1" }, { recipient: ME, token: "BONK", amount: "1" }, { recipient: ME, token: "SOL", amount: "0" }, { recipient: ME, token: "USDC", amount: "1.0000001" }, { recipient: ME, token: "SOL", fiat: "XXX", amount: "1" }, { recipient: ME, token: "SOL", fiat: "EUR", amount: "1.001" }])
    await assert.rejects(call("/api/pay/request", { method: "POST", body: JSON.stringify(b) }), HttpError, JSON.stringify(b));
});

test("router: status rejects bad params before any RPC call", async () => {
  const q = (o) => "/api/pay/status?" + new URLSearchParams({ reference: REF, recipient: ME, amount: "1", ...o });
  for (const o of [{ reference: "bad" }, { recipient: "bad" }, { amount: "0" }, { amount: "-1" }, { amount: "1.5" }, { amount: "18446744073709551616" }, { mint: BONK }])
    await assert.rejects(call(q(o)), HttpError, JSON.stringify(o));
  await assert.rejects(call("/api/pay/nope"), (e) => e.status === 404);
});

test("status: one tx the RPC can't return doesn't stop the check, and is never paid", async () => {
  const rpc = async (env, method, params) => {
    if (method === "getSignaturesForAddress") return [sig("B"), sig("A")];
    if (params[0] === "A") throw new HttpError(400, "Transaction version (2) is not supported");
    return tx({ lamports: 1_000_000_000 });
  };
  assert.equal((await status(db(), P(), rpc)).signature, "B");
  const none = async (env, method) => (method === "getSignaturesForAddress" ? [sig("A")] : Promise.reject(new HttpError(502, "down")));
  assert.equal((await status(db(), P(), none)).status, "waiting");
});

// MONEY-REVIEW-5 fixes: no claim record → never paid; a capped scan says "too many", not "doesn't match";
// balances that don't line up with the keys count as nothing.
test("status: no DB binding never answers paid", async () => {
  await assert.rejects(status({}, P(), rpcOf([sig("A")], { A: tx({ lamports: 1_000_000_000 }) })), (e) => e instanceof HttpError && e.status === 503);
});

test("status: more junk than the cap reads 'too many', never 'doesn't match'", async () => {
  const sigs = Array.from({ length: 60 }, (_, i) => sig("J" + i)), txs = Object.fromEntries(sigs.map((s) => [s.signature, tx({ lamports: 1 })]));
  const r = await status(db(), P(), rpcOf(sigs, txs));
  assert.equal(r.status, "mismatch"); assert.equal(r.reason, "toomany");
});

test("solIn: balance lists that don't line up with the keys count as nothing (N4)", () => {
  const t = tx({ lamports: 1_000_000_000 }); t.meta.preBalances.push(0); t.meta.postBalances.push(0);
  assert.equal(solIn(t, ME), 0n);
});
