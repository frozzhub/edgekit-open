import { test } from "node:test";
import assert from "node:assert/strict";
import { isCoin } from "../src/feeds.js";

test("volume feed keeps coins, drops stocks, stables, LSTs and LP tokens", () => {
  const c = (symbol, tags = []) => isCoin({ symbol, tags });
  for (const s of ["WIF", "BONK", "PUMP", "USELESS", "TRUMP"]) assert.ok(c(s, ["meme"]), s);
  for (const s of ["USDC", "USDT", "USDGO", "apxUSD", "PYUSD", "EURC", "JLP", "jitoSOL", "mSOL"]) assert.equal(c(s), false, s);
  for (const s of ["cbBTC", "ZEC", "HYPE", "wNEAR", "WETH", "DOGE"]) assert.equal(c(s), false, s);
  assert.equal(c("NVDAx", ["xstocks", "stocks"]), false);
  assert.equal(c("SPCX", ["stocks", "rwa"]), false);
  assert.equal(c("INF", ["lst"]), false);
});
