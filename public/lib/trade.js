// Trade maths shared by the Swap and Portfolio tools. Integers only (BigInt), never rounds up.
// Browser: window.TradeMath. Node tests: module.exports.
(function () {
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  // Copied from @solana/spl-token lib/esm/constants.js (TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID).
  const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
  const SOL_RESERVE = 10000000n; // 0.01 SOL left for network fees and account rent

  const big = (v) => { const s = String(v ?? ""); if (!/^\d+$/.test(s)) throw new Error("not a raw amount: " + s); return BigInt(s); };

  // pct (1-100) of a raw balance, rounded down. 100% is the exact balance.
  function pctOf(raw, pct) {
    const p = BigInt(pct);
    if (p < 1n || p > 100n) throw new Error("percent out of range");
    return (big(raw) * p / 100n).toString();
  }
  // Most SOL a buy may spend, keeping the fee reserve. null when the wallet holds no more than the reserve.
  function maxSol(lamports, reserve = SOL_RESERVE) {
    const v = big(lamports) - BigInt(reserve);
    return v > 0n ? v.toString() : null;
  }
  const tooMuch = (raw, balance) => big(raw) > big(balance);
  const sum = (list) => list.reduce((a, v) => a + big(v), 0n).toString();

  // Raw → text with up to dp decimals, truncated (never rounded up). "–" for anything that isn't a raw amount.
  function units(raw, decimals, dp = 4) {
    let v; try { v = big(raw); } catch { return "–"; }
    if (!Number.isInteger(decimals) || decimals < 0) return "–";
    const base = 10n ** BigInt(decimals), whole = v / base;
    const frac = (v % base).toString().padStart(decimals, "0").slice(0, dp).replace(/0+$/, "");
    return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
  }
  // Exact text for a raw amount (all decimals), so typing it back gives the same raw amount.
  const exact = (raw, decimals) => units(raw, decimals, decimals).replace(/,/g, "");

  // "Minimum received" from Jupiter's otherAmountThreshold. Truncated, so it never shows more than the floor.
  function minReceived(threshold, decimals, symbol) {
    const t = units(threshold, decimals, decimals > 6 ? 6 : decimals);
    return t === "–" ? "–" : `${t} ${symbol || ""}`.trim();
  }

  // getTokenAccountsByOwner (jsonParsed) results from both token programs → Map mint → { raw, decimals, program, frozen }.
  // Several accounts of one mint are summed. Decimals come from the account data.
  function holdings(...results) {
    const out = new Map();
    for (const r of results) for (const a of r?.value || []) {
      const info = a?.account?.data?.parsed?.info, ta = info?.tokenAmount;
      if (!info?.mint || !ta || !/^\d+$/.test(String(ta.amount)) || !Number.isInteger(ta.decimals)) continue;
      const prev = out.get(info.mint);
      out.set(info.mint, {
        raw: ((prev ? BigInt(prev.raw) : 0n) + BigInt(ta.amount)).toString(),
        decimals: ta.decimals, program: a.account.owner, frozen: !!prev?.frozen || info.state === "frozen",
      });
    }
    return out;
  }
  // A rebuilt order may be signed only if its minimum is at least the minimum the user was shown (R6).
  // No shown quote, or an unreadable one, fails closed: show the new one first.
  function keepsShownMin(shownThreshold, freshThreshold) {
    try { return big(freshThreshold) >= big(shownThreshold); } catch { return false; }
  }
  const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

  // fn over groups of n ids, `at` at a time; a failed group is tried once more after `pause` ms, then left out.
  // Jupiter refuses at about four calls in one burst, so a wallet with thousands of coins can't fire them all at once.
  async function inGroups(ids, n, fn, at = 2, pause = 1500) {
    const groups = chunks(ids, n), out = [];
    let next = 0;
    const run = async () => {
      while (next < groups.length) {
        const i = next++;
        try { out[i] = await fn(groups[i]); }
        catch { await new Promise((r) => setTimeout(r, pause)); try { out[i] = await fn(groups[i]); } catch {} }
      }
    };
    await Promise.all(Array.from({ length: Math.min(at, groups.length) }, run));
    return out.filter((x) => x !== undefined);
  }
  const M = { SOL_MINT, TOKEN_PROGRAMS, SOL_RESERVE, pctOf, maxSol, tooMuch, sum, units, exact, minReceived, keepsShownMin, holdings, chunks, inGroups };
  if (typeof window !== "undefined") window.TradeMath = M;
  if (typeof module !== "undefined") module.exports = M;
})();
