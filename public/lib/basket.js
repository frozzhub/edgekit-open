// Basket maths and rules, shared by the Basket tool and test/basket.test.js. Integers only (lamports, bps).
// Each function throws an Error whose message is safe to show the user.
(() => {
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  const MIN_COINS = 2, MAX_COINS = 10;
  const MIN_LEG = 1_000_000n; // 0.001 SOL: the smallest leg we build
  const FEE_BUFFER = 1_000_000n; // per leg on top of token account rent: network + priority fees
  const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  const isMint = (s) => MINT_RE.test(String(s || "")) && s !== SOL_MINT;

  // "#/basket/a,b,c" arg → unique valid mints, in order.
  const parseMints = (arg) => [...new Set(String(arg || "").split(",").map((s) => s.trim()).filter(isMint))];

  function checkCount(n) {
    if (n < MIN_COINS) throw new Error(`Add at least ${MIN_COINS} coins.`);
    if (n > MAX_COINS) throw new Error(`A basket holds up to ${MAX_COINS} coins.`);
  }

  // Returns a new list with coin added. Refuses bad mints, duplicates and an 11th coin.
  function addCoin(coins, coin) {
    if (!coin || !isMint(coin.mint)) throw new Error("That isn't a coin address.");
    if (coins.some((c) => c.mint === coin.mint)) throw new Error(`${coin.symbol || coin.name || "That coin"} is already in the basket.`);
    if (coins.length >= MAX_COINS) throw new Error(`A basket holds up to ${MAX_COINS} coins. Remove one first.`);
    return [...coins, coin];
  }

  // Equal shares in bps: floor(10000 / n) each, remainder to the first. Used to prefill custom shares.
  function equalBps(n) {
    const b = Array(n).fill(Math.floor(10000 / n));
    if (n) b[0] += 10000 - b.reduce((a, x) => a + x, 0);
    return b;
  }

  // "33.33" → 3333 bps, "" → 0. Up to 2 decimals, 0..100. null if not a number we accept.
  function pctToBps(text) {
    const t = String(text ?? "").trim();
    if (t === "") return 0;
    if (!/^\d{1,3}(\.\d{0,2})?$|^\.\d{1,2}$/.test(t)) return null;
    const [w, f = ""] = t.split(".");
    const bps = Number(w || 0) * 100 + Number((f + "00").slice(0, 2));
    return bps <= 10000 ? bps : null;
  }
  const bpsToPct = (b) => (b / 100).toFixed(2).replace(/\.?0+$/, "");

  // Custom shares must each be a whole number of bps >= 1 and add up to exactly 10000.
  function checkBps(bps) {
    if (bps.some((b) => b == null || !Number.isInteger(b))) throw new Error("Enter each share as a percent, up to 2 decimals.");
    if (bps.some((b) => b < 1)) throw new Error("Give every coin a share, or remove it.");
    const sum = bps.reduce((a, b) => a + b, 0);
    if (sum !== 10000) throw new Error(sum < 10000 ? `Shares add up to ${bpsToPct(sum)}%. Place the other ${bpsToPct(10000 - sum)}%.` : `Shares add up to ${bpsToPct(sum)}%. Take off ${bpsToPct(sum - 10000)}%.`);
  }

  // Splits total lamports by weights: leg = floor(total * w / sum(w)), remainder lamports to the first leg,
  // so the legs always add up to the total exactly. Equal mode passes weights [1,1,...]; custom passes bps.
  function split(total, weights) {
    let t; try { t = BigInt(total); } catch { throw new Error("Enter an amount."); }
    if (t <= 0n) throw new Error("Enter an amount.");
    checkCount(weights.length);
    if (weights.some((w) => !Number.isInteger(w) || w < 1)) throw new Error("Give every coin a share, or remove it.");
    const W = BigInt(weights.reduce((a, w) => a + w, 0));
    const legs = weights.map((w) => (t * BigInt(w)) / W);
    legs[0] += t - legs.reduce((a, x) => a + x, 0n);
    if (legs.some((l) => l < MIN_LEG)) throw new Error("Each coin needs at least 0.001 SOL. Raise the total, use fewer coins or even out the shares.");
    return legs;
  }

  // SOL kept aside per leg: rent for a Token-2022 token account (read from chain) plus fees, never under 0.003 SOL.
  const MIN_RESERVE = 3_000_000n;
  const reserveFor = (legs, rentLamports) => { const r = BigInt(rentLamports) + FEE_BUFFER; return BigInt(legs) * (r > MIN_RESERVE ? r : MIN_RESERVE); };

  // Refuses when the balance can't cover total + reserve. Fails closed on an unknown balance or rent.
  function checkFunds(total, legs, rentLamports, balance) {
    if (rentLamports == null || balance == null) throw new Error("Couldn't read your SOL balance. Try again in a moment.");
    const need = BigInt(total) + reserveFor(legs, rentLamports);
    if (need > BigInt(balance)) {
      const max = BigInt(balance) - reserveFor(legs, rentLamports);
      throw new Error(`Not enough SOL. This basket needs ${sol(need)} SOL including about ${sol(reserveFor(legs, rentLamports))} for fees and token accounts.` + (max > 0n ? ` Lower the total to ${sol(max)} or less.` : ""));
    }
  }
  // lamports → "0.1234" (truncated, never rounded up)
  function sol(l) { const v = BigInt(l), w = v / 1_000_000_000n, f = (v % 1_000_000_000n).toString().padStart(9, "0").slice(0, 4).replace(/0+$/, ""); return w + (f ? "." + f : ""); }

  const api = { SOL_MINT, MIN_COINS, MAX_COINS, MIN_LEG, FEE_BUFFER, isMint, parseMints, checkCount, addCoin, equalBps, pctToBps, bpsToPct, checkBps, split, reserveFor, checkFunds, sol };
  if (typeof window !== "undefined") window.BasketLib = api;
  if (typeof module !== "undefined") module.exports = api;
})();
