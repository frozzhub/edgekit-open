// T10 calculators and converters: exact units, trader maths, pump.fun launch maths, byte formats, QR encoder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { getBuyTokenAmountFromSolAmount } from "@pump-fun/pump-sdk";

const ctx = { module: { exports: {} }, TextEncoder, atob, btoa };
vm.runInNewContext(readFileSync(new URL("../public/lib/calc.js", import.meta.url), "utf8"), ctx);
const C = ctx.module.exports;

test("toRaw / fromRaw are exact, refuse extra decimals, never round", () => {
  assert.equal(C.toRaw("1.5", 9), 1500000000n);
  assert.equal(C.toRaw("0", 9), 0n);
  assert.equal(C.toRaw(".000000001", 9), 1n);
  assert.equal(C.toRaw("0.0000000019", 9), null);
  assert.equal(C.toRaw("1.10000000000", 9), 1100000000n); // trailing zeros are fine
  for (const bad of ["", ".", "-1", "1e9", "abc", "1.2.3"]) assert.equal(C.toRaw(bad, 9), null, bad);
  assert.equal(C.fromRaw(1n, 9), "0.000000001");
  assert.equal(C.fromRaw("123456789012345678901234567890", 6), "123456789012345678901234.56789");
  assert.equal(C.fromRaw("1000000", 6), "1");
  assert.equal(C.fromRaw("1.5", 6), null);
  assert.equal(C.fromRaw(C.toRaw("18446744.073709551615", 12), 12), "18446744.073709551615");
});

test("num reads suffixes and commas", () => {
  assert.equal(C.num("250k"), 250000);
  assert.equal(C.num("1,000"), 1000);
  assert.equal(C.num("$1.2M"), 1.2e6);
  assert.equal(C.num("x"), null);
  assert.equal(C.num(""), null);
});

test("position: no fees doubles at 2x, fees move break-even above entry", () => {
  const p = C.position({ entry: 100000, exit: 200000, size: 1 });
  assert.equal(p.multiple, 2); assert.equal(p.pnl, 1);
  const f = C.position({ entry: 100, exit: 100, size: 1, fee: 1, slip: 1 });
  assert.ok(f.pnl < 0);
  assert.ok(Math.abs(C.position({ entry: 100, exit: f.breakEven, size: 1, fee: 1, slip: 1 }).pnl) < 1e-12);
  assert.equal(C.position({ entry: 0, exit: 1, size: 1 }), null);
  assert.equal(C.position({ entry: 1, exit: 1, size: 1, fee: 60, slip: 40 }), null);
});

test("dca and impact", () => {
  const d = C.dca([{ spent: 1, price: 1 }, { spent: 1, price: 3 }]);
  assert.equal(d.avg, 1.5); // 2 spent / (1 + 1/3) units
  assert.equal(C.dca([{ spent: 0, price: 1 }]), null);
  const i = C.impact({ pool: 9000, trade: 1000, tol: 1 });
  assert.equal(i.impact, 10); assert.equal(i.got, 900); assert.equal(i.min, 891);
  assert.equal(C.impact({ pool: 0, trade: 1 }), null);
});

test("split: rounds down, reports what's left, flags bad rows", () => {
  const s = C.split(1000000000000000n, [{ label: "Team", pct: "33.33" }, { label: "LP", pct: "66.67" }]);
  assert.equal(s.sum, 10000); assert.ok(s.full);
  assert.equal(s.rows[0].raw, 333300000000000n);
  assert.equal(s.left, 0n);
  const odd = C.split(7n, [{ pct: "50" }, { pct: "50" }]);
  assert.equal(odd.rows[0].raw, 3n); assert.equal(odd.left, 1n);
  const bad = C.split(100n, [{ pct: "12.345" }, { pct: "101" }]);
  assert.ok(bad.rows.every((r) => r.bad)); assert.ok(!bad.full);
});

test("launch maths matches the pump SDK and the live /api/launch/quote", () => {
  const P = C.PUMP;
  const global = { initialVirtualTokenReserves: new BN(P.virtualToken.toString()), initialVirtualSolReserves: new BN(P.virtualSol.toString()), initialVirtualQuoteReserves: new BN(P.virtualSol.toString()), initialRealTokenReserves: new BN(P.realToken.toString()), tokenTotalSupply: new BN(P.supply.toString()), feeBasisPoints: new BN(95), creatorFeeBasisPoints: new BN(5), creatorFeeConfigurable: true, mayhemModeEnabled: false, whitelistedQuoteMints: [] };
  const tier = { marketCapLamportsThreshold: new BN(0), fees: { lpFeeBps: new BN(0), protocolFeeBps: new BN(P.protocolBps.toString()), creatorFeeBps: new BN(P.creatorBps.toString()) } };
  const feeConfig = { feeTiers: [tier], stableFeeTiers: [tier], flatFees: tier.fees, exoticFlatFees: tier.fees };
  const NATIVE = new PublicKey("So11111111111111111111111111111111111111112");
  for (const lamports of [10000000n, 500000000n, 1000000000n, 7300000000n, 50000000000n]) {
    const r = C.launch(lamports);
    const sdk = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: new BN(r.quote.toString()), quoteMint: NATIVE });
    assert.equal(r.tokens.toString(), sdk.toString(), `${lamports}`);
    assert.ok(r.cap <= lamports);
  }
  // GET /api/launch/quote?lamports=1000000000 on 2026-12-03 → tokens 33871285878371, capLamports 999999999.
  const one = C.launch(1000000000n);
  assert.equal(one.tokens, 33871285878371n); assert.equal(one.cap, 999999999n);
  assert.ok(one.mcapLamports > one.startMcapLamports);
  assert.equal(C.launch(0n).tokens, 0n);
  const huge = C.launch(1000000000000n);
  assert.ok(huge.full); assert.equal(huge.tokens, P.realToken);
});

test("bytes: formats round-trip; 64 bytes is refused as a likely private key", () => {
  const pk = "So11111111111111111111111111111111111111112";
  const b = C.parseBytes(pk, "base58").bytes;
  assert.equal(b.length, 32);
  const f = C.allFormats(b);
  for (const k of ["hex", "base64", "array"]) assert.equal(C.b58enc(C.parseBytes(f[k], k).bytes), pk, k);
  assert.equal(C.parseBytes("0x0aff", "hex").bytes.length, 2);
  assert.ok(C.parseBytes("zz", "hex").error);
  assert.ok(C.parseBytes("[256]", "array").error);
  assert.ok(C.parseBytes("0OIl", "base58").error);
  const s = C.parseBytes(JSON.stringify(new Array(64).fill(7)), "array");
  assert.ok(s.secret && /private key/.test(s.error));
  assert.ok(C.parseBytes("ab".repeat(64), "hex").secret);
});

test("time and json", () => {
  assert.equal(C.parseTime("1733200000"), 1733200000000);
  assert.equal(C.parseTime("1733200000123"), 1733200000123);
  assert.equal(C.parseTime("2024-12-03T04:26:40Z"), 1733200000000);
  assert.equal(C.parseTime("not a date"), null);
  assert.equal(C.json('{"a":[1,2]}', 0).out, '{"a":[1,2]}');
  assert.equal(C.json('{"a":1}').out, '{\n  "a": 1\n}');
  assert.ok(C.json('{"a":}').error);
});

// ---------- QR: an independent reader built from the spec, so the test proves the code decodes ----------
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
const FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0]; // level M, masks 0-7 (ISO 18004 table C.1)
function readQr({ modules: m, size }) {
  const v = (size - 17) / 4;
  let f = 0; for (let i = 0; i < 15; i++) { const [x, y] = i <= 5 ? [8, i] : i === 6 ? [8, 7] : i === 7 ? [8, 8] : i === 8 ? [7, 8] : [14 - i, 8]; f |= (m[y][x] ? 1 : 0) << i; }
  const mask = FORMAT_M.indexOf(f); assert.ok(mask >= 0, "format bits are a valid level-M word");
  const fn = (x, y) => {
    if ((x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8) || x === 6 || y === 6) return true;
    if (v >= 7 && ((x >= size - 11 && x < size - 8 && y < 6) || (y >= size - 11 && y < size - 8 && x < 6))) return true;
    const al = C.qrAlign(v), last = al.length - 1;
    return al.some((ax, i) => al.some((ay, j) => !((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) && Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2));
  };
  const masks = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0, (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
      if (!fn(x, y)) bits.push((m[y][x] !== masks[mask](x, y)) ? 1 : 0);
    }
  }
  const words = []; for (let i = 0; i + 8 <= bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const [ecn, ...groups] = C.QR_M[v], lens = groups.flatMap(([n, d]) => new Array(n).fill(d));
  const blocks = lens.map(() => []); let k = 0;
  for (let i = 0; i < Math.max(...lens); i++) lens.forEach((d, b) => { if (i < d) blocks[b].push(words[k++]); });
  for (let i = 0; i < ecn; i++) blocks.forEach((b) => b.push(words[k++]));
  for (const b of blocks) for (let r = 0; r < ecn; r++) { // every syndrome must be zero
    let s = 0; for (const c of b) s = mul(s, EXP[r]) ^ c;
    assert.equal(s, 0, "Reed-Solomon syndrome");
  }
  const data = blocks.flatMap((b, i) => b.slice(0, lens[i]));
  const dbits = data.flatMap((w) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (w >> i) & 1));
  const take = (n) => dbits.splice(0, n).reduce((a, b) => (a << 1) | b, 0);
  assert.equal(take(4), 4, "byte mode");
  const len = take(v < 10 ? 8 : 16);
  return new TextDecoder().decode(Uint8Array.from({ length: len }, () => take(8)));
}

test("QR: Reed-Solomon matches the ISO 18004 example (01234567, 1-M)", () => {
  const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
  assert.deepEqual([...C.rsEc(data, 10)], [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
});

test("QR: block table matches the spec's codeword count per version", () => {
  for (let v = 1; v <= 10; v++) {
    let raw = (16 * v + 128) * v + 64;
    if (v >= 2) { const n = Math.floor(v / 7) + 2; raw -= (25 * n - 10) * n - 55; if (v >= 7) raw -= 36; }
    const [ecn, ...g] = C.QR_M[v];
    assert.equal(g.reduce((s, [n, d]) => s + n * (d + ecn), 0), Math.floor(raw / 8), `v${v}`);
  }
  assert.deepEqual([...C.qrAlign(7)], [6, 22, 38]);
  assert.deepEqual([...C.qrAlign(10)], [6, 28, 50]);
});

test("QR: encodes and decodes text, CAs, UTF-8 and every version up to 10", () => {
  const cases = ["a", "HELLO WORLD", "So11111111111111111111111111111111111111112", "https://pump.fun/coin/So11111111111111111111111111111111111111112", "café ₿ 🍀", "x".repeat(C.qrCap(10))];
  for (let v = 1; v <= 10; v++) cases.push("q".repeat(C.qrCap(v)));
  for (const t of cases) {
    const q = C.qr(t);
    assert.ok(q, t.slice(0, 20));
    assert.equal(q.size, q.version * 4 + 17);
    assert.equal(readQr(q), t);
  }
  assert.equal(C.qr("x".repeat(C.qrCap(10) + 1)), null);
  assert.equal(C.qr("So11111111111111111111111111111111111111112").version, 4); // 43 bytes > 42 (3-M)
});

test("position: a missing exit is no result, not a -100% loss", () => {
  assert.equal(C.position({ entry: 100000, exit: null, size: 1 }), null);
  assert.equal(C.position({ entry: 100000, exit: "", size: 1 }), null);
  assert.equal(C.position({ entry: 1, exit: 0, size: 1 }).pct, -100);
});

test("launch: a dev buy past the curve costs what buying the whole curve costs", () => {
  const r = C.launch(100_000_000_000n), P = C.PUMP;
  assert.equal(r.full, true);
  assert.equal(r.tokens, P.realToken);
  // the SOL in buys at least realToken, and one lamport less does not
  const out = (i) => (i * P.virtualToken) / (P.virtualSol + i);
  assert.ok(out(r.input) >= P.realToken && out(r.input - 1n) < P.realToken);
  assert.equal(r.spend, r.input + r.fee);
  assert.ok(r.spend < 90_000_000_000n && r.spend > 80_000_000_000n);
  const small = C.launch(1_000_000_000n);
  assert.equal(small.spend, small.cap);
});
