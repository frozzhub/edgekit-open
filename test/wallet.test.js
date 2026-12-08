import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSwap, pnl, pricedCoins } from "../src/wallet.js";

const W = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9", SOL = "So11111111111111111111111111111111111111112", M = "5rKwuwACvgLCPR1wxVKdzHieEJWRE8Zr4da9BbqNrJ61";
const tc = (mint, amt, user = W) => ({ userAccount: user, mint, rawTokenAmount: { tokenAmount: String(amt), decimals: mint === SOL ? 9 : 6 } });
const tx = (native, changes, extra = {}) => ({ signature: "s", timestamp: 1, accountData: [{ account: W, nativeBalanceChange: native, tokenBalanceChanges: [] }, { account: "ata", nativeBalanceChange: 0, tokenBalanceChanges: changes }], ...extra });

test("parseSwap reads buys and sells, native plus wrapped SOL", () => {
  assert.deepEqual(parseSwap(tx(-1_005_000, [tc(M, 500)]), W), { sig: "s", time: 1, mint: M, decimals: 6, side: "buy", lamports: "1005000", raw: "500" });
  assert.equal(parseSwap(tx(-5000, [tc(SOL, 2_000_000), tc(M, -300)]), W).lamports, "1995000");
  assert.equal(parseSwap(tx(-5000, [tc(SOL, 2_000_000), tc(M, -300)]), W).side, "sell");
});

test("parseSwap skips what isn't a plain SOL <-> coin swap", () => {
  assert.equal(parseSwap(tx(0, [tc(M, 500)]), W), null); // tokens sent in, no SOL spent
  assert.equal(parseSwap(tx(0, []), W), null); // wallet only listed
  assert.equal(parseSwap(tx(-1000, [tc(M, 5), tc("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", -5)]), W), null); // two coins
  assert.equal(parseSwap(tx(-1000, [tc(M, 5, "someoneElse")]), W), null); // another wallet's tokens
  assert.equal(parseSwap(tx(1000, [tc(M, 5)]), W), null); // coin and SOL both in
  assert.equal(parseSwap(tx(-1000, [tc(M, 5)], { transactionError: { x: 1 } }), W), null);
  assert.equal(parseSwap(tx(-1000, [tc(M, "1.5")]), W), null);
});

const sw = (side, lamports, raw, mint = M) => ({ mint, decimals: 6, side, lamports: String(lamports), raw: String(raw) });

test("pnl: full round trip, partial sell, sell with no buy in the window", () => {
  const r = pnl([sw("buy", 1000, 100), sw("sell", 1500, 100), sw("buy", 2000, 1000, "B"), sw("sell", 500, 250, "B"), sw("sell", 900, 10, "C")]);
  const by = Object.fromEntries(r.coins.map((c) => [c.mint, c]));
  assert.equal(by[M].realised, "500"); assert.equal(by[M].pct, 50); assert.equal(by[M].held, false);
  assert.equal(by.B.realised, "0"); assert.equal(by.B.pct, 0); assert.equal(by.B.held, true); // cost of 250/1000 of 2000 = 500
  assert.equal(by.C.realised, null); assert.equal(by.C.unmatched, true);
  assert.deepEqual({ ...r.totals }, { realised: "500", cost: "1500", pct: 33.33, wins: 1, closed: 2, winRate: 50 });
  assert.deepEqual(r.coins.map((c) => c.mint), [M, "B", "C"]); // best first, unknown cost last
});

test("pnl: sold more than bought counts only the matched part; truncates, never rounds up", () => {
  const c = pnl([sw("buy", 1000, 100), sw("sell", 3000, 300)]).coins[0];
  assert.equal(c.realised, "0"); // 3000*100/300 - 1000
  assert.equal(c.unmatched, true);
  const d = pnl([sw("buy", 10, 3), sw("sell", 7, 1)]).coins[0];
  assert.equal(d.realised, "4"); // 7 - floor(10/3)=3
  assert.deepEqual({ ...pnl([]).totals }, { realised: "0", cost: "0", pct: null, wins: 0, closed: 0, winRate: null });
});

test("pricedCoins keeps fungible coins with a price and drops NFTs, unpriced coins and http icons", () => {
  const coin = (id, extra = {}) => ({ id, interface: "FungibleToken", content: { metadata: { name: "N" + id, symbol: "S" + id }, links: { image: "https://x/" + id } }, token_info: { decimals: 6, price_info: { price_per_token: 1.5 } }, ...extra });
  const out = pricedCoins([
    coin("A"),
    coin("B", { token_info: { decimals: 6 } }), // no price
    coin("C", { interface: "V1_NFT" }),
    coin("D", { content: { metadata: { name: "ND" }, links: { image: "http://x/D" } } }),
    { interface: "FungibleAsset", id: "E", token_info: { symbol: "SE", decimals: 9, price_info: { price_per_token: 0 } } }, // zero price
  ]);
  assert.deepEqual(out.map((c) => c.mint), ["A", "D"]);
  assert.deepEqual(out[0], { mint: "A", name: "NA", symbol: "SA", icon: "https://x/A", decimals: 6 });
  assert.equal(out[1].icon, null);
});
