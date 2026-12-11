// Shared by the Calculators / Dev converter pages and test/calc.test.js: trader maths, pump.fun launch maths,
// exact unit conversion, byte formats and a small QR encoder. Raw amounts are BigInt; never rounds up.
(() => {
  // ---------- numbers ----------
  // "1.5", "1,000", "250k", "1.2m", "3b" → Number, or null. For estimates only (USD, mcaps, percents).
  function num(text) {
    const m = /^(\d*\.?\d+|\d+\.)\s*([kmb]?)$/i.exec(String(text ?? "").trim().replace(/[,$\s]/g, ""));
    if (!m) return null;
    const n = parseFloat(m[1]) * { "": 1, k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()];
    return isFinite(n) ? n : null;
  }
  // Exact decimal text → raw BigInt at `decimals`. Zero allowed. null if not a plain number or too many decimals.
  function toRaw(text, decimals) {
    const t = String(text ?? "").trim().replace(/,/g, "");
    if (!/^\d+\.?\d*$|^\.\d+$/.test(t)) return null;
    const [w, f = ""] = t.split(".");
    if (f.replace(/0+$/, "").length > decimals) return null;
    return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  }
  // Raw BigInt (or integer string) → exact decimal text, trailing zeros trimmed. null if not a whole number.
  function fromRaw(raw, decimals) {
    let v; try { v = BigInt(String(raw).trim()); } catch { return null; }
    if (!/^-?\d+$/.test(String(raw).trim())) return null;
    const neg = v < 0n; if (neg) v = -v;
    const base = 10n ** BigInt(decimals), frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
    return (neg ? "-" : "") + (v / base).toString() + (frac ? "." + frac : "");
  }

  // ---------- trader maths ----------
  // Same-unit entry/exit (price or mcap). fee and slip are percents paid on each side.
  function position({ entry, exit, size, fee = 0, slip = 0 }) {
    if (!(entry > 0) || exit == null || exit === "" || !(exit >= 0) || !(size > 0) || fee < 0 || slip < 0 || fee + slip >= 100) return null;
    const keep = 1 - (fee + slip) / 100;
    const value = size * keep * (exit / entry) * keep;
    return { value, pnl: value - size, pct: (value / size - 1) * 100, multiple: value / size, breakEven: entry / (keep * keep) };
  }
  // DCA: buys of {spent, price}; price may be a price or an mcap, as long as every row uses the same one.
  function dca(buys) {
    const ok = buys.filter((b) => b.spent > 0 && b.price > 0);
    if (!ok.length) return null;
    const spent = ok.reduce((s, b) => s + b.spent, 0), units = ok.reduce((s, b) => s + b.spent / b.price, 0);
    return { spent, units, avg: spent / units, n: ok.length };
  }
  // Constant-product pool: `pool` = USD value of the side you pay into (half the total liquidity), `trade` in USD.
  function impact({ pool, trade, tol = 0 }) {
    if (!(pool > 0) || !(trade > 0) || tol < 0 || tol >= 100) return null;
    const imp = trade / (pool + trade); // out = y·dx/(x+dx) against the spot y·dx/x
    const got = trade * (1 - imp);
    return { impact: imp * 100, got, lost: trade - got, min: got * (1 - tol / 100) };
  }

  // ---------- supply split ----------
  // pct text "12.5" → hundredths of a percent (1250); 10000 = 100 %. null if invalid or > 2 decimals.
  const bp = (t) => { const r = toRaw(t, 2); return r == null || r > 10000n ? null : Number(r); };
  // total raw supply (BigInt) + rows [{label, pct}] → amounts rounded down; left = what rounding and gaps leave.
  function split(total, rows) {
    let sum = 0, used = 0n;
    const out = rows.map((r) => { const b = bp(r.pct); if (b == null) return { ...r, bad: true, raw: 0n }; sum += b; const raw = (total * BigInt(b)) / 10000n; used += raw; return { ...r, bp: b, raw }; });
    return { rows: out, sum, left: total - used, full: sum === 10000 && !out.some((r) => r.bad) };
  }

  // ---------- pump.fun launch (SOL curve) ----------
  // Live values decoded with @pump-fun/pump-sdk 4.3.1 decodeGlobal (src/sdk.ts:803) and decodeFeeConfig (src/sdk.ts:821)
  // from Global 4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf and FeeConfig 8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt
  // on 2026-12-03 (also research/rail.md:51-52). The SDK has no hardcoded reserves; fields are Global in src/state.ts:59-63.
  const PUMP = {
    virtualToken: 1073000000000000n, // Global.initialVirtualTokenReserves (src/state.ts:59)
    virtualSol: 30000000000n, // Global.initialVirtualSolReserves (src/state.ts:60)
    realToken: 793100000000000n, // Global.initialRealTokenReserves (src/state.ts:61)
    supply: 1000000000000000n, // Global.tokenTotalSupply; = ONE_BILLION_SUPPLY (src/fees.ts:8)
    decimals: 6,
    protocolBps: 95n, // FeeConfig.feeTiers[0].fees.protocolFeeBps (one tier, threshold 0)
    creatorBps: 30n, // FeeConfig.feeTiers[0].fees.creatorFeeBps
  };
  // Mirrors getBuyTokenAmountFromSolAmount for a new curve (src/bondingCurve.ts:508-589, quote at :464-476) and
  // src/launch.js devBuyQuote: the launch quotes on devBuy/1.01 so its 1% SOL cap never exceeds what was typed.
  function launch(devBuy, P = PUMP) {
    if (typeof devBuy !== "bigint" || devBuy < 0n) return null;
    const quote = (devBuy * 1000n) / 1010n, cap = quote + (quote * 10n) / 1000n;
    let input = quote > 0n ? ((quote - 1n) * 10000n) / (P.protocolBps + P.creatorBps + 10000n) : 0n;
    let tokens = (input * P.virtualToken) / (P.virtualSol + input);
    const full = tokens >= P.realToken;
    // The curve sells only realToken: past that, the SOL in is what buying it all costs, not what was typed.
    let spend = cap, fee = quote - input;
    if (full) { tokens = P.realToken; input = (P.realToken * P.virtualSol + P.virtualToken - P.realToken - 1n) / (P.virtualToken - P.realToken); fee = (input * (P.protocolBps + P.creatorBps) + 9999n) / 10000n; spend = input + fee; }
    const vSol = P.virtualSol + input, vTok = P.virtualToken - tokens;
    return {
      quote, cap, spend, input, fee, tokens, full,
      shareBp: Number((tokens * 10000n) / P.supply), // hundredths of a percent of supply
      mcapLamports: (vSol * P.supply) / vTok, // bondingCurveMarketCap (src/bondingCurve.ts:766-779)
      startMcapLamports: (P.virtualSol * P.supply) / P.virtualToken,
    };
  }

  // ---------- bytes ----------
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function b58enc(bytes) { let n = 0n, s = ""; for (const b of bytes) n = n * 256n + BigInt(b); while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b) break; s = "1" + s; } return s; }
  function b58dec(str) { let n = 0n; const out = []; for (const c of str) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); } while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; } for (const c of str) { if (c !== "1") break; out.unshift(0); } return Uint8Array.from(out); }
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const b64 = (b) => btoa(String.fromCharCode(...b));
  // Text in a format → bytes, or { error }. format: base58 | hex | base64 | array.
  function parseBytes(text, format) {
    const t = String(text ?? "").trim();
    if (!t) return { error: "Paste something to convert." };
    let b = null;
    if (format === "base58") b = b58dec(t);
    else if (format === "hex") { const h = t.replace(/^0x/i, "").replace(/\s+/g, ""); b = /^([0-9a-f]{2})+$/i.test(h) ? Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16)) : null; }
    else if (format === "base64") { try { b = /^[A-Za-z0-9+/_-]+={0,2}$/.test(t) ? Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) : null; } catch { b = null; } }
    else if (format === "array") { try { const a = JSON.parse(t); b = Array.isArray(a) && a.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? Uint8Array.from(a) : null; } catch { b = null; } }
    if (!b) return { error: `That isn't valid ${format === "array" ? "byte array (like [1,2,3])" : format}.` };
    if (b.length === 64) return { error: "That is 64 bytes, the size of a Solana private key. This page only converts public data. To make or check a wallet, use the Wallet maker.", secret: true };
    return { bytes: b };
  }
  const allFormats = (b) => ({ base58: b58enc(b), hex: hex(b), base64: b64(b), array: JSON.stringify([...b]) });

  // ---------- time ----------
  // "1733200000" (s) or 13-digit ms, or a date string → ms since epoch, or null.
  function parseTime(text) {
    const t = String(text ?? "").trim();
    if (/^-?\d{1,11}$/.test(t)) return Number(t) * 1000;
    if (/^-?\d{12,16}$/.test(t)) return Number(t);
    const ms = Date.parse(t);
    return isFinite(ms) ? ms : null;
  }

  // ---------- JSON ----------
  function json(text, indent = 2) {
    try { return { out: JSON.stringify(JSON.parse(text), null, indent || undefined) }; }
    catch (e) {
      const m = /position (\d+)/.exec(e.message), at = m ? +m[1] : null;
      if (at == null) return { error: e.message };
      const before = text.slice(0, at), line = before.split("\n").length, col = at - before.lastIndexOf("\n");
      return { error: e.message.replace(/ in JSON at position \d+.*$/, ""), line, col };
    }
  }

  // ---------- QR code (byte mode, error correction M, versions 1-10: up to 213 bytes) ----------
  // Written from ISO/IEC 18004; test/calc.test.js decodes the output with an independent reader.
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function rsEc(data, n) {
    let g = [1];
    for (let i = 0; i < n; i++) { const r = new Array(g.length + 1).fill(0); g.forEach((c, j) => { r[j] ^= c; r[j + 1] ^= gmul(c, EXP[i]); }); g = r; }
    const m = [...data, ...new Array(n).fill(0)];
    for (let i = 0; i < data.length; i++) { const c = m[i]; if (c) for (let j = 1; j < g.length; j++) m[i + j] ^= gmul(g[j], c); }
    return m.slice(data.length);
  }
  // Level M per version: [ec codewords per block, [blocks, data codewords]...]
  const QR_M = [null, [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
  const qrData = (v) => QR_M[v].slice(1).reduce((s, [n, d]) => s + n * d, 0);
  const qrCap = (v) => qrData(v) - (v < 10 ? 2 : 3); // bytes after mode + count header
  function qrAlign(v) {
    if (v === 1) return [];
    const n = Math.floor(v / 7) + 2, size = v * 4 + 17, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, out = [6];
    for (let p = size - 7; out.length < n; p -= step) out.splice(1, 0, p);
    return out;
  }
  function qr(text) {
    const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
    let v = 1; while (v <= 10 && bytes.length > qrCap(v)) v++;
    if (v > 10) return null;
    const size = v * 4 + 17, cap = qrData(v);
    // Data bits: mode 0100, length, bytes, terminator, pad.
    const bits = []; const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
    put(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const data = []; for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    for (let p = 0; data.length < cap; p ^= 1) data.push(p ? 0x11 : 0xec);
    // Blocks, EC, interleave.
    const [ecn, ...groups] = QR_M[v], blocks = []; let k = 0;
    for (const [n, d] of groups) for (let i = 0; i < n; i++) { const dat = data.slice(k, (k += d)); blocks.push({ dat, ec: rsEc(dat, ecn) }); }
    const code = [];
    for (let i = 0; i < Math.max(...blocks.map((b) => b.dat.length)); i++) for (const b of blocks) if (i < b.dat.length) code.push(b.dat[i]);
    for (let i = 0; i < ecn; i++) for (const b of blocks) code.push(b.ec[i]);
    // Function patterns. m[y][x]: true = dark. fn marks reserved modules.
    const m = Array.from({ length: size }, () => new Array(size).fill(false)), fn = m.map((r) => r.map(() => false));
    const set = (x, y, d) => { m[y][x] = d; fn[y][x] = true; };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
    const al = qrAlign(v), last = al.length - 1;
    al.forEach((ax, i) => al.forEach((ay, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    const format = (mask) => {
      const d = mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); // level M = 00
      const f = ((d << 10) | r) ^ 0x5412, bit = (i) => ((f >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) set(8, i, bit(i));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
      set(8, size - 8, true);
    };
    format(0);
    if (v >= 7) {
      let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
      const f = (v << 12) | r;
      for (let i = 0; i < 18; i++) { const b = ((f >>> i) & 1) === 1, a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, b); set(c, a, b); }
    }
    // Codewords in the zigzag.
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x] && i < code.length * 8) { m[y][x] = ((code[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
      }
    }
    // Pick the mask with the lowest penalty (runs, 2x2 blocks, dark balance).
    const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0, (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];
    const apply = (k) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[k](x, y)) m[y][x] = !m[y][x]; };
    const penalty = () => {
      let p = 0, dark = 0;
      for (let a = 0; a < size; a++) for (const get of [(b) => m[a][b], (b) => m[b][a]]) { let run = 1; for (let b = 1; b <= size; b++) { if (b < size && get(b) === get(b - 1)) run++; else { if (run >= 5) p += run - 2; run = 1; } } }
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { if (m[y][x]) dark++; if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3; }
      return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    };
    let best = 0, bestP = Infinity;
    for (let k = 0; k < 8; k++) { apply(k); format(k); const p = penalty(); if (p < bestP) { bestP = p; best = k; } apply(k); }
    apply(best); format(best);
    return { version: v, size, mask: best, modules: m };
  }

  const api = { num, toRaw, fromRaw, position, dca, impact, bp, split, PUMP, launch, b58enc, b58dec, parseBytes, allFormats, parseTime, json, qr, qrCap, rsEc, QR_M, qrAlign };
  if (typeof window !== "undefined") window.BC = api;
  if (typeof module !== "undefined") module.exports = api;
})();
