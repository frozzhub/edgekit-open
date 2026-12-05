// Money review 5, T26 pay (docs/review/MONEY-REVIEW-5-PAY.md): pricing in POST /api/pay/request (src/pay.js).
// Each S/N test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
// No network: globalThis.fetch is stubbed per call (world.js net()).
import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpError } from "../../src/http.js";
import { ME, TOKEN, USDC, net, request } from "./world.js";

// Resolves to the priced request, or to null when the server refused it with a plain HttpError (4xx/5xx).
const tryRequest = async (b, n) => { try { return await request(b, n); } catch (e) { if (e instanceof HttpError) return null; throw e; } };

// ---------- controls ----------
test("control: a plain SOL request and a fiat request at sane prices are priced as typed", async () => {
  const s = await request({ recipient: ME, token: "SOL", amount: "0.5" });
  assert.equal(s.body.raw, "500000000");
  assert.ok(s.body.link.startsWith(`solana:${ME}?amount=0.5&reference=`));
  const f = await request({ recipient: ME, token: "SOL", fiat: "USD", amount: "100" }, net({ pumpSol: 200, jupSol: 200 }));
  assert.equal(f.body.raw, "500000000"); // 100 USD at $200
  const u = await request({ recipient: ME, token: "USDC", fiat: "EUR", amount: "9" }, net({ jupUsdc: 1 }));
  assert.equal(u.body.raw, "10000000"); // 9 EUR at 0.9 EUR per USD
  assert.equal(u.body.mint, USDC);
  assert.ok(u.body.link.includes(`&spl-token=${USDC}&reference=`));
});

// ---------- S1: amounts typed with a decimal comma, or a dot for thousands, are silently re-read ----------
// toRaw() deletes every comma and accepts extra zero decimals. On a phone set to a comma-decimal region the
// decimal keypad (inputmode="decimal") types ",": "0,5" becomes 5 SOL. In IDR/VND/EUR "150.000" means 150 000,
// but it is read as 150.00. The page shows the re-read number, but nothing stops it.
test("S1: '0,5' SOL is refused or read as 0.5 SOL, never as 5 SOL (buyer asked to pay 10x)", async () => {
  const r = await tryRequest({ recipient: ME, token: "SOL", amount: "0,5" });
  assert.ok(r === null || r.body.raw === "500000000", `asked for ${r?.body.amount} SOL`);
});

test("S1: '150.000' IDR is refused or read as 150 000 IDR, never as 150 IDR (seller asks 1000x too little)", async () => {
  const r = await tryRequest({ recipient: ME, token: "SOL", fiat: "IDR", amount: "150.000" });
  // 150 000 IDR at 16 000 IDR per USD and SOL at $200 = 0.046875 SOL
  assert.ok(r === null || BigInt(r.body.raw) >= 46_875_000n, `asked for ${r?.body.amount} SOL for "${r?.body.fiat?.amount} IDR"`);
});

// ---------- S2: one unchecked upstream price sets the locked amount ----------
// SOL's price comes from pump.fun's unofficial frontend API first, with no second source and no bound; USDC's
// price comes from Jupiter with no bound. A wrong number there is locked into the request as is.
test("S2: a SOL price from pump.fun 10x off Jupiter's is not locked in (seller asks 10x too little)", async () => {
  const r = await tryRequest({ recipient: ME, token: "SOL", fiat: "USD", amount: "100" }, net({ pumpSol: 2000, jupSol: 200 }));
  assert.ok(r === null || BigInt(r.body.raw) >= 490_000_000n, `100 USD priced at ${r?.body.amount} SOL (true price $200 → 0.5 SOL)`);
});

test("S2: a USDC price of $2.00 is not locked in (seller asks half)", async () => {
  const r = await tryRequest({ recipient: ME, token: "USDC", fiat: "USD", amount: "10" }, net({ jupUsdc: 2 }));
  assert.ok(r === null || BigInt(r.body.raw) >= 9_900_000n, `10 USD priced at ${r?.body.amount} USDC`);
});

// ---------- N2: the recipient isn't checked to be a wallet ----------
// Solana Pay's recipient must be a native SOL address (a system account). A token account address typed as
// "Your wallet" makes a link whose USDC lands in an account owned by that token account, and the page says paid.
test("N2: a recipient that is a token account on chain is refused", async () => {
  const r = await tryRequest({ recipient: ME, token: "USDC", amount: "5" }, net({ rpcAccounts: { [ME]: { owner: TOKEN } } }));
  assert.equal(r, null, "the request was made for a token account address");
});

// ---------- N3: a label cut in the middle of an emoji crashes the request ----------
test("N3: a label whose 32nd character is half an emoji gives a link or a plain 400, not a crash", async () => {
  let r;
  try { r = await request({ recipient: ME, token: "SOL", amount: "1", label: "x".repeat(31) + "\u{1F600}" }); }
  catch (e) { assert.ok(e instanceof HttpError, `crashed with ${e?.name}: ${e?.message}`); return; }
  assert.equal(r.status, 200);
});
