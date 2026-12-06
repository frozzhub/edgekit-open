// Money review 5, T28 proof cards (docs/review/MONEY-REVIEW-5-PROOF.md): a lucky window. The card reads "the last
// 100 swap txs" and counts only coins bought AND sold inside them, so what's left out is the trader's choice and the
// card doesn't say. Each S/N test fails today and should pass once its finding is fixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SOL, DAY, freshEnv, setHistory, keypair, signedBody, makeCard, swapTx, junkTx, now, randomAddress } from "./world.js";

// ---------- S3: losses hidden by the window, and nothing on the card says so ----------
// The trader bought L for 2 SOL, it fell 95%. Before selling, 96 USDC->USDT dust swaps (~0.0005 SOL of fees in all)
// push L's buy out of the last 100; its sale is now "unmatched" and not counted. H was bought for 5 SOL and is
// still held at a loss: also not counted. Only W (+2 SOL) is. The card: +2 SOL, +100%, win rate 100%.
test("S3a: the card says how many coins were left out (still held, sold with no buy in the window) and how many swaps were skipped", async () => {
  const kp = await keypair(), A = kp.address, t = now() - 3 * DAY;
  const W = randomAddress(), H = randomAddress(), L = randomAddress();
  const junk = Array.from({ length: 96 }, (_, i) => junkTx(A, `j${i}`, t + 3600 - i));
  setHistory([
    swapTx(A, "w2", t + 5 * 3600, W, "sell", 4 * SOL, 1000e6), swapTx(A, "w1", t + 4 * 3600, W, "buy", 2 * SOL, 1000e6),
    swapTx(A, "h1", t + 3 * 3600, H, "buy", 5 * SOL, 1000e6),
    swapTx(A, "l2", t + 2 * 3600, L, "sell", 0.1 * SOL, 1000e6), // its 2 SOL buy is swap #101
    ...junk,
  ]);
  const r = await makeCard(freshEnv(), await signedBody(kp));
  assert.equal(r.status, 200, r.error);
  const c = r.card;
  assert.ok(c.held >= 1 && c.unmatched >= 1 && c.skipped >= 96,
    `card shows ${Number(c.realised) / SOL} SOL, ${c.pct}%, win rate ${c.winRate}%, and nothing about 1 coin still held, 1 sold with its buy pushed out, ${96} swaps skipped (held=${c.held} unmatched=${c.unmatched} skipped=${c.skipped})`);
});

// One card per wallet per window, but a new window after every trade: a trader mints a card after each trade and
// posts only the best. Every one of them verifies, and none says it isn't the wallet's only card.
test("S3b: a wallet's later card says it isn't that wallet's first", async () => {
  const kp = await keypair(), A = kp.address, env = freshEnv(), t = now() - 3 * DAY, M1 = randomAddress(), M2 = randomAddress();
  const loss = [swapTx(A, "a2", t + 3600, M1, "sell", 0.2 * SOL, 1000e6), swapTx(A, "a1", t, M1, "buy", 1 * SOL, 1000e6)];
  setHistory(loss);
  const first = await makeCard(env, await signedBody(kp));
  assert.equal(first.status, 200, first.error);
  setHistory([swapTx(A, "b2", t + 3 * 3600, M2, "sell", 3 * SOL, 1000e6), swapTx(A, "b1", t + 2 * 3600, M2, "buy", 1 * SOL, 1000e6), ...loss]);
  const second = await makeCard(env, await signedBody(kp));
  assert.equal(second.status, 200, second.error);
  assert.notEqual(second.id, first.id);
  const n = second.card.cards ?? second.card.nth ?? second.card.earlier;
  assert.ok(Number.isInteger(n) && n >= 2, "two cards from one wallet, each looks like the only one");
});

// ---------- N2: the coin list keeps the 20 best and silently drops the worst ----------
// cardFrom() takes coins sorted best-first and slices 20. With 25 closed coins the 5 biggest losses vanish from the
// list (the totals still count them) and the verify page's "Coins" header says 20 next to "Coins closed 25".
test("N2: when coins are listed, the list says how many were left off", async () => {
  const kp = await keypair(), A = kp.address, t = now() - 3 * DAY, h = [];
  for (let i = 0; i < 25; i++) {
    const m = randomAddress(), win = i < 20;
    h.push(swapTx(A, `s${i}`, t + 2 * i + 1, m, "sell", win ? 1.2 * SOL : 0.1 * SOL, 1000e6), swapTx(A, `b${i}`, t + 2 * i, m, "buy", 1 * SOL, 1000e6));
  }
  setHistory(h.reverse());
  const r = await makeCard(freshEnv(), await signedBody(kp));
  assert.equal(r.status, 200, r.error);
  const c = r.card;
  if (c.coins.length) assert.ok(c.coins.length === c.closed || Number.isInteger(c.more),
    `list shows ${c.coins.length} coins (losers: ${c.coins.filter((x) => BigInt(x.realised) < 0n).length}) of ${c.closed} closed, and doesn't say 5 losers were cut`);
});
