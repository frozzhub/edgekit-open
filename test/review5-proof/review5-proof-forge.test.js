// Money review 5, T28 proof cards (docs/review/MONEY-REVIEW-5-PROOF.md): cards whose numbers aren't really the
// signer's trading. Each B/S test fails today and should pass once its finding is fixed. Controls pass today and
// must keep passing. Run: node --test test/review5-proof/
import { test } from "node:test";
import assert from "node:assert/strict";
import { SOL, DAY, FEE, POOL, freshEnv, setHistory, keypair, signedBody, call, makeCard, etx, swapTx, now, randomAddress } from "./world.js";

const X = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

// ---------- controls ----------
test("control: an honest buy then sell shows the real result", async () => {
  const kp = await keypair(), env = freshEnv(), t = now() - 3 * DAY;
  setHistory([swapTx(kp.address, "s2", t + 3600, X, "sell", 3 * SOL, 1000e6), swapTx(kp.address, "s1", t, X, "buy", 1 * SOL, 1000e6)]);
  const r = await makeCard(env, await signedBody(kp));
  assert.equal(r.status, 200, r.error);
  assert.equal(r.card.realised, "2000000000"); // 3 SOL out - 1 SOL in - two fees, rounded to 0.001
});

test("control: a signature naming the site it's posted to is accepted", async () => {
  const kp = await keypair(), env = freshEnv(), t = now() - 3 * DAY;
  setHistory([swapTx(kp.address, "s2", t + 3600, X, "sell", 3 * SOL, 1000e6), swapTx(kp.address, "s1", t, X, "buy", 1 * SOL, 1000e6)]);
  const r = await call(env, "POST", "/api/proof/card", await signedBody(kp, { msgArgs: ["edgekit.app"] }), "https://edgekit.app");
  assert.equal(r.status, 200, r.error);
});

// ---------- B2: SOL or tokens that arrive from elsewhere inside a swap tx count as trading profit ----------
// parseSwap (src/wallet.js:20) takes the wallet's whole native balance change as the swap's SOL. Any lamports that
// reach the wallet in the same tx (a transfer from a second wallet the trader controls, a stake withdrawal, a
// fee claim, a loan) become "sale proceeds". Here a 0.0099 SOL sale carries a 100 SOL transfer from wallet B.
test("B2a: a 100 SOL transfer from the trader's other wallet, inside the sell tx, is not counted as profit", async () => {
  const kp = await keypair(), env = freshEnv(), A = kp.address, B = randomAddress(), t = now() - 3 * DAY;
  const proceeds = 9_900_000; // what the pool really paid for the coins
  const sell = etx({
    sig: "s2", ts: t + 3600, wallet: A, sol: proceeds + 100 * SOL - FEE, tokens: [[X, -1000e6]],
    others: [{ account: B, nativeBalanceChange: -100 * SOL, tokenBalanceChanges: [] }],
    nativeTransfers: [{ fromUserAccount: POOL, toUserAccount: A, amount: proceeds }, { fromUserAccount: B, toUserAccount: A, amount: 100 * SOL }],
    tokenTransfers: [{ fromUserAccount: A, toUserAccount: POOL, mint: X, tokenAmount: 1000 }],
    swap: { nativeInput: null, nativeOutput: { account: A, amount: String(proceeds) }, tokenInputs: [{ userAccount: A, mint: X, rawTokenAmount: { tokenAmount: String(1000e6), decimals: 6 } }], tokenOutputs: [], innerSwaps: [] },
  });
  setHistory([sell, swapTx(A, "s1", t, X, "buy", 10_000_000, 1000e6)]);
  const r = await makeCard(env, await signedBody(kp));
  // Fixed = refused, or the card shows what the swap itself did (a ~0.0001 SOL loss), not +100 SOL.
  assert.ok(r.status !== 200 || BigInt(r.card.realised) <= 10_000_000n,
    `card says ${Number(r.card?.realised) / SOL} SOL realised at ${r.card?.pct}% on a 0.01 SOL trade that lost money`);
});

// Same hole with tokens: a dust buy that also carries 1,000,000 coins from wallet B is booked as "bought 1,000,001
// coins for 0.001 SOL". Selling them at market then shows ~+5 SOL at ~+500,000%.
test("B2b: coins moved in from the trader's other wallet, inside the buy tx, don't count as bought at the dust price", async () => {
  const kp = await keypair(), env = freshEnv(), A = kp.address, B = randomAddress(), t = now() - 3 * DAY;
  const dust = 1_000_000, gift = 1_000_000_000_000; // 0.001 SOL; 1,000,000 coins (6 decimals)
  const buy = etx({
    sig: "s1", ts: t, wallet: A, sol: -(dust + FEE), tokens: [[X, 1_000_000 + gift]],
    others: [{ account: B, nativeBalanceChange: 0, tokenBalanceChanges: [{ userAccount: B, mint: X, rawTokenAmount: { tokenAmount: String(-gift), decimals: 6 } }] }],
    nativeTransfers: [{ fromUserAccount: A, toUserAccount: POOL, amount: dust }],
    tokenTransfers: [{ fromUserAccount: POOL, toUserAccount: A, mint: X, tokenAmount: 1 }, { fromUserAccount: B, toUserAccount: A, mint: X, tokenAmount: 1_000_000 }],
    swap: { nativeInput: { account: A, amount: String(dust) }, nativeOutput: null, tokenInputs: [], tokenOutputs: [{ userAccount: A, mint: X, rawTokenAmount: { tokenAmount: "1000000", decimals: 6 } }], innerSwaps: [] },
  });
  setHistory([swapTx(A, "s2", t + 3600, X, "sell", 5 * SOL, 1_000_000 + gift), buy]);
  const r = await makeCard(env, await signedBody(kp));
  assert.ok(r.status !== 200 || BigInt(r.card.realised) <= 10_000_000n,
    `card says ${Number(r.card?.realised) / SOL} SOL realised at ${r.card?.pct}% from a 0.001 SOL buy`);
});

// ---------- S1: the signed text names no site, so a signature taken anywhere mints a card here ----------
// proofMessage() has no domain. A "PnL checker" phishing page (or our own preview deploy, which shares the code
// but not the nonce table) shows the exact edgekit text, then posts the signature itself from its server (no
// Origin header, so sameOrigin() doesn't apply). The card shows the victim's PnL for the phisher to pass off,
// and an `existing: true` answer hands the phisher the id of the victim's own card, linking wallet to card.
// The fix this test expects: proofMessage(nonce, ts, host) names the host (best: Sign In With Solana, so the
// wallet itself checks the domain) and create() refuses a message for another host.
test("S1: a signature made on another site is refused here", async () => {
  const t = now() - 3 * DAY;
  for (const elsewhere of ["pnl-checker.example", "edgekit-preview.example.workers.dev"]) {
    const kp = await keypair(), env = freshEnv();
    setHistory([swapTx(kp.address, "s2", t + 3600, X, "sell", 3 * SOL, 1000e6), swapTx(kp.address, "s1", t, X, "buy", 1 * SOL, 1000e6)]);
    const r = await call(env, "POST", "/api/proof/card", await signedBody(kp, { msgArgs: [elsewhere] }), "https://edgekit.app");
    assert.notEqual(r.status, 200, `a signature given on ${elsewhere} made card ${r.data?.id} on edgekit.app`);
  }
});

// ---------- S2: a card isn't bound to anyone, so anyone can post anyone's card as theirs ----------
// The card and verify page say "Verified by edgekit" and nothing else about who. A good card link posted by one
// trader can be reposted by anyone as "my verified PnL"; nothing on the page tells them apart. The fix this test
// expects: an optional label (an X handle) inside the signed text, stored and shown on the card and verify page.
test("S2: a label the wallet signed (an X handle) is on the public card", async () => {
  const kp = await keypair(), env = freshEnv(), t = now() - 3 * DAY;
  setHistory([swapTx(kp.address, "s2", t + 3600, X, "sell", 3 * SOL, 1000e6), swapTx(kp.address, "s1", t, X, "buy", 1 * SOL, 1000e6)]);
  const r = await makeCard(env, await signedBody(kp, { msgArgs: ["edgekit.test", "@realtrader"], extra: { label: "@realtrader" } }));
  assert.equal(r.status, 200, r.error);
  assert.equal(r.card.label, "@realtrader", "the public card names nobody, so whoever posts the link owns the result");
});
