// Shared by the Tools pages and test/tools.test.js: base58, amounts, multisend list parsing.
(() => {
  // Same values as @solana/spl-token TOKEN_PROGRAM_ID / TOKEN_2022_PROGRAM_ID / NATIVE_MINT (test/tools.test.js checks).
  const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
  const WSOL = "So11111111111111111111111111111111111111112";
  const MAX_ROWS = 200;
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

  function b58encode(bytes) {
    let n = 0n, s = "";
    for (const b of bytes) n = n * 256n + BigInt(b);
    while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
    for (const b of bytes) { if (b) break; s = "1" + s; }
    return s;
  }
  function b58decode(str) {
    let n = 0n; const out = [];
    for (const c of str) { const i = A.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
    while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
    for (const c of str) { if (c !== "1") break; out.unshift(0); }
    return Uint8Array.from(out);
  }
  const isAddress = (s) => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && b58decode(s)?.length === 32;

  // "1.5" → raw integer string for the decimals; null if not a positive number or if it has more decimals than allowed.
  function toRaw(text, decimals) {
    const t = String(text ?? "").trim().replace(/,/g, "");
    if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
    const [w, f = ""] = t.split(".");
    if (f.replace(/0+$/, "").length > decimals) return null;
    const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
    return raw > 0n ? raw.toString() : null;
  }
  // pct (1-100) of a raw balance, rounded down.
  const share = (raw, pct) => ((BigInt(raw) * BigInt(pct)) / 100n).toString();

  // "address, amount" per line (comma, space, tab or semicolon). With oneAmount, lines hold the address only.
  // → { rows: [{line, to, amount}], errors: [{line, msg}], total }
  function parseRows(text, decimals, { oneAmount = null, wallet = null } = {}) {
    const rows = [], errors = [], seen = new Map();
    let one = null;
    if (oneAmount != null) { one = toRaw(oneAmount, decimals); if (!one) errors.push({ line: 0, msg: `Enter the amount each wallet gets (up to ${decimals} decimal places).` }); }
    String(text || "").split(/\r?\n/).forEach((raw, i) => {
      const line = i + 1, parts = raw.trim().split(/[\s,;]+/).filter(Boolean);
      if (!parts.length) return;
      const [to, amt, ...extra] = parts;
      if (!isAddress(to)) return errors.push({ line, msg: "not a valid address" });
      if (extra.length || (oneAmount != null && amt != null)) return errors.push({ line, msg: oneAmount != null ? "only the address goes here when everyone gets the same amount" : "too many values; use address, amount" });
      const amount = oneAmount != null ? one : toRaw(amt, decimals);
      if (oneAmount == null && !amount) return errors.push({ line, msg: amt == null ? "missing the amount" : `the amount must be more than 0, with up to ${decimals} decimal places` });
      if (to === wallet) return errors.push({ line, msg: "that's your own wallet" });
      if (seen.has(to)) return errors.push({ line, msg: `same address as line ${seen.get(to)}` });
      seen.set(to, line);
      rows.push({ line, to, amount });
    });
    if (!rows.length && !errors.length) errors.push({ line: 0, msg: "Add at least one address." });
    if (rows.length > MAX_ROWS) errors.push({ line: 0, msg: `Up to ${MAX_ROWS} wallets at a time. This list has ${rows.length}.` });
    const total = rows.reduce((s, r) => s + BigInt(r.amount || 0), 0n).toString();
    return { rows, errors, total };
  }

  const api = { TOKEN_PROGRAMS, WSOL, MAX_ROWS, b58encode, b58decode, isAddress, toRaw, share, parseRows };
  if (typeof window !== "undefined") window.BU = api;
  if (typeof module !== "undefined") module.exports = api;
})();
