// Money review 5, T28 proof cards (docs/review/MONEY-REVIEW-5-PROOF.md): the public card points back at the wallet.
// A simulated market: 400 wallets trading 40 coins over the same 3 days, all of it public (as it is on chain). The
// attacker reads only GET /api/proof/card/<id> and the public trade list of each coin the card names (Dexscreener /
// GMGN "top traders", or the pool's signatures from any RPC), and runs pnl() from the open-source edgekit on it.
// Each B/N test fails today and should pass once its finding is fixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pnl } from "../../src/wallet.js";
import { roundLamports } from "../../src/proof.js";
import { SOL, DAY, FEE, freshEnv, setHistory, keypair, signedBody, makeCard, swapTx, now, randomAddress, rng } from "./world.js";

const round1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const view = (s) => ({ sig: s.sig, time: s.time, mint: s.mint, decimals: 6, side: s.side, lamports: String(s.side === "buy" ? s.L + FEE : s.L - FEE), raw: String(s.raw) });

// Every trade of `wallet` in `mints`: 1-3 buys, then (mostly) sells of all of it at a random multiple.
function trader(R, wallet, mints, t0, seq) {
  const out = [];
  for (const mint of mints) {
    const price = 1 + R() * 50; // lamports per raw unit
    let t = t0 + Math.floor(R() * DAY), bought = 0;
    for (let i = 1 + Math.floor(R() * 3); i > 0; i--) {
      const L = Math.round(5e7 + R() * 5e9), raw = Math.round((L / price) * (0.8 + 0.4 * R()));
      out.push({ wallet, sig: `w${seq.n++}`, time: (t += 60 + Math.floor(R() * 3600)), mint, side: "buy", L, raw }); bought += raw;
    }
    if (R() < 0.85) {
      const exit = price * (0.2 + R() * 3), parts = 1 + Math.floor(R() * 2);
      for (let i = 0; i < parts; i++) {
        const raw = i === parts - 1 ? bought - Math.floor(bought / parts) * (parts - 1) : Math.floor(bought / parts);
        out.push({ wallet, sig: `w${seq.n++}`, time: (t += 60 + Math.floor(R() * 7200)), mint, side: "sell", L: Math.round(raw * exit), raw });
      }
    }
  }
  return out;
}

async function market() {
  const R = rng(28), seq = { n: 0 }, t0 = (Math.floor(now() / DAY) - 5) * DAY;
  const MINTS = Array.from({ length: 40 }, () => randomAddress());
  const chain = [];
  for (let w = 0; w < 400; w++) {
    const k = 2 + Math.floor(R() * 4), pick = new Set();
    while (pick.size < k) pick.add(MINTS[Math.floor(R() * MINTS.length)]);
    chain.push(...trader(R, randomAddress(), [...pick], t0, seq));
  }
  const kp = await keypair();
  const mine = trader(() => 0.5, kp.address, [MINTS[0], MINTS[1], MINTS[2]], t0, seq) // closes all three
    .concat(trader(R, kp.address, [MINTS[3]], t0, seq).filter((s) => s.side === "buy")); // and holds a fourth
  chain.push(...mine);
  setHistory(mine.slice().sort((a, b) => b.time - a.time).map((s) => swapTx(s.wallet, s.sig, s.time, s.mint, s.side, s.L, s.raw)));
  const r = await makeCard(freshEnv(), await signedBody(kp));
  assert.equal(r.status, 200, r.error);
  return { chain, card: r.card, target: kp.address };
}

// The attacker: for each coin on the card, who closed that coin in those days with that result? Intersect.
function deanon(card, chain, { amounts = true } = {}) {
  const coins = card.coins || [], from = card.from ?? -Infinity, to = card.to == null ? Infinity : card.to + DAY;
  if (!coins.length) return null; // nothing on the card to match on
  let cands = null;
  for (const c of coins) {
    const by = new Map();
    for (const s of chain) if (s.mint === c.mint && s.time >= from && s.time < to) by.set(s.wallet, [...(by.get(s.wallet) || []), view(s)]);
    const ok = new Set();
    for (const [w, sw] of by) {
      const p = pnl(sw).coins[0];
      if (p.realised == null) continue;
      if (amounts && c.realised != null && roundLamports(p.realised) !== c.realised) continue;
      if (amounts && c.pct != null && round1(p.pct) !== c.pct) continue;
      ok.add(w);
    }
    cands = cands ? new Set([...cands].filter((w) => ok.has(w))) : ok;
  }
  return [...cands];
}

// ---------- B1: the public card names the wallet, for anyone with a coin's trade list ----------
test("B1a: the public card data doesn't single out one wallet among the coins' traders", async () => {
  const { chain, card, target } = await market();
  const hits = deanon(card, chain);
  assert.ok(hits == null || hits.length >= 5,
    `card names ${card.coins.length} coins with SOL to 0.001 and % to 0.1; matching them against public trades finds ${hits?.length} wallet(s)${hits?.length === 1 && hits[0] === target ? ": the signer" : ""}`);
});

test("B1b: the shared PNG alone (top three coin names, no amounts) doesn't single out the wallet", async () => {
  const { chain, card, target } = await market();
  const png = { from: card.from, to: card.to, coins: (card.coins || []).slice(0, 3).map((c) => ({ mint: c.mint })) };
  const hits = deanon(png, chain, { amounts: false });
  assert.ok(hits == null || hits.length >= 5,
    `the PNG's three coin names: ${hits?.length} wallet(s) closed all three in those days${hits?.includes(target) ? ", the signer among them" : ""}`);
});

// ---------- N1: exact swap count and exact creation second ----------
// `swaps` is the exact count of SWAP txs read. Under 100 it is the wallet's whole swap history, and `from` is then
// the day of its first swap ever: two strong filters on any candidate list. `created` is to the second and is
// usually minutes after the last trade (the verify page shows it to the minute).
test("N1: a new wallet's card doesn't publish its exact lifetime swap count or the second it was made", async () => {
  const kp = await keypair(), t = now() - 2 * DAY, M = randomAddress();
  setHistory([swapTx(kp.address, "s2", t + 3600, M, "sell", 3 * SOL, 1000e6), swapTx(kp.address, "s1", t, M, "buy", 1 * SOL, 1000e6)]);
  const r = await makeCard(freshEnv(), await signedBody(kp));
  assert.equal(r.status, 200, r.error);
  assert.ok(!(Number.isInteger(r.card.swaps) && r.card.swaps < 100), `card says the wallet has made exactly ${r.card.swaps} swaps`);
  assert.equal(r.card.created % 3600, 0, "created is exact to the second");
});
