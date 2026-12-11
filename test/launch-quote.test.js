// T14 custom pair: quote resolution refusals, amount maths in quote decimals, non-SOL create tx checks, claim packing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import BN from "bn.js";
import { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction, AddressLookupTableAccount } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import {
  PUMP_SDK, getBuyTokenAmountFromSolAmount, UnsupportedQuoteMintError, QuoteBondingCurveNotEligibleError, QuoteCurveAwaitingMigrationError,
  QuotePoolNotFoundError, QuoteReservesOutOfRangeError, CurveDepthExceededError, PUMP_PROGRAM_ID,
} from "@pump-fun/pump-sdk";
import { parseRaw, unitsText, quoteRefusal, isStock, devBuyQuote, assertSeed, checkTx, programsOf, trySerialize, claimGroups, packClaim, nameSymbol, parseLamports } from "../src/launch.js";
import { HttpError } from "../src/http.js";

const lib = (() => { const module = { exports: {} }; new Function("module", readFileSync(new URL("../public/lib/launch.js", import.meta.url), "utf8"))(module); return module.exports; })();
const pk = () => Keypair.generate().publicKey;
const HASH = "11111111111111111111111111111111";
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const rejects = (fn, re, status = 400) => assert.throws(fn, (e) => e instanceof HttpError && e.status === status && re.test(e.message));

// A Global shaped like pump's (only the fields the create and buy maths read), with mainnet-like numbers.
const XSTOCK = pk();
const global = {
  initialVirtualTokenReserves: new BN("1073000000000000"), initialRealTokenReserves: new BN("793100000000000"), tokenTotalSupply: new BN("1000000000000000"),
  initialVirtualSolReserves: new BN("30000000000"), initialVirtualQuoteReserves: new BN("4000000000"), whitelistedQuoteMints: [USDC],
  mayhemModeEnabled: false, creatorFeeConfigurable: true, feeBasisPoints: new BN(95), creatorFeeBasisPoints: new BN(30),
  feeRecipient: pk(), feeRecipients: [], reservedFeeRecipient: pk(), reservedFeeRecipients: [], maxConfigurableCreatorFeeBps: new BN(500),
};
const quoteControl = { mints: [{ mint: XSTOCK, initialVirtualQuoteReserves: new BN("10000000000") }] };
const st = { global, feeConfig: null, quoteControl };

test("quoteRefusal: plain words for every SDK refusal, null for unknown errors", () => {
  const m = pk();
  const cases = [
    [new UnsupportedQuoteMintError(m), /doesn't accept this token/],
    [new QuoteBondingCurveNotEligibleError(m), /mayhem mode/],
    [new QuoteCurveAwaitingMigrationError(m), /moving to PumpSwap/],
    [new QuotePoolNotFoundError(m, pk()), /pool can't be found/],
    [new QuoteReservesOutOfRangeError(m, new BN(0)), /out of the range/],
    [new CurveDepthExceededError(6, 5), /longest pair chain/],
    [new Error(`Quote mint account not found: ${m.toBase58()}`), /no token at that address/],
    [new Error(`Quote mint ${m.toBase58()} is owned by 1111, not by SPL Token or Token-2022`), /isn't a token/],
    [new Error(`Quote chain of ${m.toBase58()}: coin 1 is x, expected y`), /pair chain can't be read/],
  ];
  for (const [e, re] of cases) assert.match(quoteRefusal(e), re, e.name);
  assert.equal(quoteRefusal(new Error("fetch failed")), null); // network trouble is a 502, not a refusal
});

test("parseRaw: whole base units only, up to u64; unitsText never rounds", () => {
  assert.equal(parseRaw("0"), 0n);
  assert.equal(parseRaw("18446744073709551615"), 18446744073709551615n);
  for (const v of ["", "1.5", "-1", "1e6", 5, null, "123456789012345678901"]) rejects(() => parseRaw(v), /whole number/);
  rejects(() => parseRaw("18446744073709551616"), /too large/);
  assert.equal(unitsText(9999999n, 6), "9.999999");
  assert.equal(unitsText(10000000n, 6), "10");
  assert.equal(unitsText(5n, 8), "0.00000005");
  assert.equal(unitsText(0n, 6), "0");
});

test("devBuyQuote: SOL path is unchanged; a token quote uses its own curve seed and decimals", () => {
  const lam = 100_000_000n;
  const sol = devBuyQuote(st, lam);
  const direct = BigInt(getBuyTokenAmountFromSolAmount({ global, feeConfig: null, mintSupply: null, bondingCurve: null, amount: new BN(((lam * 1000n) / 1010n).toString()), quoteMint: NATIVE_MINT }).toString());
  assert.equal(sol.tokens, direct);
  // 10 USDC (6 decimals) and 0.1 of an 8-decimal xStock: cap never above what was typed, tokens > 0.
  for (const [mint, amount] of [[USDC, 10_000_000n], [XSTOCK, 10_000_000n]]) {
    const q = devBuyQuote(st, amount, { mint, transferFee: null, pumpQuote: null });
    assert.ok(q.cap <= amount, "cap within the typed amount");
    assert.ok(q.cap + 1n >= (amount * 1000n) / 1010n, "cap is the 1% buy_v2 slippage over the quote");
    assert.ok(q.tokens > 0n);
  }
  // Same raw amount, different seeds: USDC (whitelisted, Global seed 4e9) vs the xStock (QuoteControl seed 1e10).
  const a = devBuyQuote(st, 10_000_000n, { mint: USDC, transferFee: null }), b = devBuyQuote(st, 10_000_000n, { mint: XSTOCK, transferFee: null });
  assert.ok(a.tokens > b.tokens, "bigger seed, fewer tokens per raw unit");
  assert.deepEqual(devBuyQuote(st, 0n, { mint: USDC }), { quote: 0n, cap: 0n, tokens: 0n });
  // A mint neither list knows (and no pump-coin data) fails closed inside the SDK maths.
  assert.throws(() => devBuyQuote(st, 1_000_000n, { mint: pk(), transferFee: null }), (e) => e.name === "UnsupportedQuoteMintError");
});

test("devBuyQuote: an exotic quote pays the exotic flat fee tier", () => {
  const fees = (p) => ({ lpFeeBps: new BN(0), protocolFeeBps: new BN(p), creatorFeeBps: new BN(0) });
  const fc = (exotic) => ({ feeTiers: [{ marketCapLamportsThreshold: new BN(0), fees: fees(95) }], stableFeeTiers: [], flatFees: fees(95), exoticFlatFees: fees(exotic) });
  const cheap = devBuyQuote({ ...st, feeConfig: fc(100) }, 10_000_000n, { mint: XSTOCK, transferFee: null });
  const dear = devBuyQuote({ ...st, feeConfig: fc(1000) }, 10_000_000n, { mint: XSTOCK, transferFee: null });
  assert.ok(dear.tokens < cheap.tokens);
});

test("assertSeed: our seed must match the one read from chain", () => {
  assertSeed(st, { mint: USDC, initial: global.initialVirtualQuoteReserves, pumpQuote: null });
  assertSeed(st, { mint: XSTOCK, initial: new BN("10000000000"), pumpQuote: null });
  rejects(() => assertSeed(st, { mint: XSTOCK, initial: new BN("10000000001"), pumpQuote: null }), /changed/, 502);
  rejects(() => assertSeed({ ...st, quoteControl: null }, { mint: XSTOCK, initial: new BN("10000000000"), pumpQuote: null }), /changed/, 502);
});

// The non-SOL create as build makes it: createV2AndBuyV2Instructions split into [CU, create] and [CU, ATA, buy_v2].
async function tokenCreate(quoteMint, quoteTokenProgram, name = "x".repeat(32), symbol = "y".repeat(10)) {
  const wallet = pk(), mint = pk();
  const all = await PUMP_SDK.createV2AndBuyV2Instructions({ global, mint, name, symbol, uri: "https://basket.example/m/abcdefghijklmnop", creator: wallet, user: wallet, mayhemMode: false, quoteMint, quoteTokenProgram, amount: new BN(1000), quoteAmount: new BN(1000) });
  const cu = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });
  return { wallet: wallet.toBase58(), mint: mint.toBase58(), all, cu };
}

test("non-SOL create: one tx is too big, the split fits; signers, fee payer and programs check out", async () => {
  for (const [q, prog] of [[USDC, TOKEN_PROGRAM_ID], [XSTOCK, TOKEN_2022_PROGRAM_ID]]) {
    const { wallet, mint, all, cu } = await tokenCreate(q, prog);
    assert.equal(all.length, 3);
    assert.equal(trySerialize([cu(), ...all], wallet, HASH), null, "create + buy_v2 is over 1232 bytes");
    const create = trySerialize([cu(), all[0]], wallet, HASH), buy = trySerialize([cu(), ...all.slice(1)], wallet, HASH);
    assert.ok(create && buy);
    checkTx(create, wallet, [mint]);
    checkTx(buy, wallet);
    assert.deepEqual(programsOf(create).sort(), [ComputeBudgetProgram.programId.toBase58(), "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"].sort());
    // The create carries the quote mint, the curve's quote ATA under the quote's program, the program and QuoteControl.
    const keys = all[0].keys.map((k) => k.pubkey.toBase58());
    assert.ok(keys.includes(q.toBase58()) && keys.includes(prog.toBase58()));
    const fail = (b64, w, extra) => assert.throws(() => checkTx(b64, w, extra), (e) => e instanceof HttpError && e.status === 500);
    fail(create, wallet, []); // the mint signs but wasn't expected
    fail(buy, wallet, [mint]); // the buy must not need the mint
    fail(create, pk().toBase58(), [mint]); // someone else pays
  }
});

test("checkTx refuses programs off the allowlist and lookup tables", () => {
  const w = pk(), ix = (programId) => new TransactionInstruction({ programId, keys: [{ pubkey: w, isSigner: true, isWritable: true }], data: Buffer.alloc(1) });
  const legacy = (programId) => trySerialize([ix(programId)], w.toBase58(), HASH);
  checkTx(legacy(PUMP_PROGRAM_ID), w.toBase58());
  assert.throws(() => checkTx(legacy(SystemProgram.programId), w.toBase58()), (e) => e.status === 500); // not a Transfer into the wallet's WSOL
  assert.throws(() => checkTx(legacy(pk()), w.toBase58()), (e) => e.status === 500);
  const lut = new AddressLookupTableAccount({ key: pk(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [pk()] } });
  const withLut = new TransactionInstruction({ programId: PUMP_PROGRAM_ID, keys: [{ pubkey: w, isSigner: true, isWritable: true }, { pubkey: lut.state.addresses[0], isSigner: false, isWritable: false }], data: Buffer.alloc(1) });
  const v0 = Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: w, recentBlockhash: HASH, instructions: [withLut] }).compileToV0Message([lut])).serialize()).toString("base64");
  assert.throws(() => checkTx(v0, w.toBase58()), (e) => e.status === 500);
});

test("SOL launch path: parseLamports and the v1 create+buy are unchanged", async () => {
  assert.equal(parseLamports("50000000000"), 50000000000n);
  const wallet = pk(), mint = pk();
  const ixs = await PUMP_SDK.createV2AndBuyInstructions({ global, mint, name: "x".repeat(32), symbol: "y".repeat(10), uri: "https://basket.example/m/abcdefghijklmnop", creator: wallet, user: wallet, mayhemMode: false, amount: new BN(1), solAmount: new BN(1) });
  const tx = trySerialize(ixs, wallet.toBase58(), HASH);
  assert.ok(tx, "SOL create + v1 buy still fits one tx");
  checkTx(tx, wallet.toBase58(), [mint.toBase58()]);
});

// ---------- claim ----------
const ixWith = (mint, n = 1) => new TransactionInstruction({ programId: PUMP_PROGRAM_ID, keys: [{ pubkey: pk(), isSigner: false, isWritable: true }, ...(mint ? [{ pubkey: mint, isSigner: false, isWritable: false }] : []), ...Array.from({ length: n }, () => ({ pubkey: pk(), isSigner: false, isWritable: true }))], data: Buffer.alloc(8) });

test("claimGroups: instructions grouped by the quote mint they touch; SOL legs (no mint, or WSOL) are SOL", () => {
  const A = pk(), B2 = pk();
  const ixs = [ixWith(null), ixWith(NATIVE_MINT), ixWith(A), ixWith(A), ixWith(B2)];
  const g = claimGroups(ixs, [NATIVE_MINT.toBase58(), A.toBase58(), B2.toBase58()]);
  assert.deepEqual(g.map((x) => [x.key, x.ixs.length]), [["SOL", 2], [A.toBase58(), 2], [B2.toBase58(), 1]]);
});

test("packClaim: whole groups per tx, split when over the size limit, every tx checks out", () => {
  const w = pk().toBase58(), mints = Array.from({ length: 8 }, pk);
  const groups = mints.map((m) => ({ key: m.toBase58(), ixs: [ixWith(m, 4), ixWith(m, 4)] }));
  const txs = packClaim(groups, w, HASH);
  assert.ok(txs.length > 1, "8 groups don't fit one tx");
  const seen = txs.flatMap((b64) => { checkTx(b64, w); const m = VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message; return m.compiledInstructions.length; });
  assert.equal(seen.reduce((a, b) => a + b, 0), 16, "no instruction dropped or duplicated");
  const keysOf = (b64) => VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message.staticAccountKeys.map((k) => k.toBase58());
  for (const m of mints) assert.equal(txs.filter((b64) => keysOf(b64).includes(m.toBase58())).length, 1, "a quote's group is never split across txs");
  assert.throws(() => packClaim([{ key: "X", ixs: [ixWith(pk(), 40)] }], w, HASH), (e) => e.status === 500);
});

// ---------- display helpers ----------
test("nameSymbol reads u32-length strings (Token-2022 metadata at 64, Metaplex at 65)", () => {
  const str = (s, pad = 0) => { const b = Buffer.from(s + "\0".repeat(pad)); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
  assert.deepEqual(nameSymbol(Buffer.concat([Buffer.alloc(64), str("Tesla xStock"), str("TSLAx")]), 64), { name: "Tesla xStock", symbol: "TSLAx" });
  assert.deepEqual(nameSymbol(Buffer.concat([Buffer.alloc(65), str("Bonk", 28), str("Bonk", 6)]), 65), { name: "Bonk", symbol: "Bonk" });
  assert.throws(() => nameSymbol(Buffer.concat([Buffer.alloc(64), Buffer.from([255, 255, 0, 0])]), 64));
  assert.equal(nameSymbol(Buffer.concat([Buffer.alloc(64), str("x"), str("")]), 64), null);
});

test("isStock: Jupiter's stocks tag or a tokenized-stock issuer name", () => {
  assert.equal(isStock({ tags: ["verified", "stocks"], name: "Netflix - Backpack Securities" }), true);
  assert.equal(isStock({ tags: ["verified"], name: "Berkshire Hathaway Inc. Class B - Backpack Securities" }), true);
  assert.equal(isStock({ name: "Tesla xStock" }), true);
  assert.equal(isStock({ name: "Zipline PreStocks" }), true);
  assert.equal(isStock({ tags: ["verified"], name: "USD Coin" }), false);
  assert.equal(isStock(null), false);
});

test("lib.toUnits: quote decimals, truncates, never rounds up; matches the SOL path for 9 decimals", () => {
  assert.equal(lib.toUnits("10", 6), "10000000");
  assert.equal(lib.toUnits("0.12345678", 8), "12345678");
  assert.equal(lib.toUnits("0.123456789", 8), "12345678");
  assert.equal(lib.toUnits("1,000.5", 6), "1000500000");
  assert.equal(lib.toUnits("0.5", 9), "500000000");
  for (const v of ["", " ", "0", "0.0", "."]) assert.equal(lib.toUnits(v, 6), "0", JSON.stringify(v));
  for (const v of ["-1", "1e3", "abc", "1.2.3", "0.0000001"]) assert.equal(lib.toUnits(v, 6), null, v);
});

test("lib.filterQuotes: tabs, search across all, exact ticker first, selected stays visible", () => {
  const row = (symbol, name, stock = false) => ({ mint: pk().toBase58(), symbol, name, stock });
  const list = [row("SOL", "Solana"), row("USDC", "USD Coin"), row("WIF", "dogwifhat"), row("TSLAx", "Tesla xStock", true), row("NVDAx", "NVIDIA xStock", true), row("TSLA", "Tesla Backpack", true)];
  assert.deepEqual(lib.filterQuotes(list).rows.map((r) => r.symbol), ["SOL", "USDC", "WIF"]);
  assert.deepEqual(lib.filterQuotes(list, { tab: "stocks" }).rows.map((r) => r.symbol), ["TSLAx", "NVDAx", "TSLA"]);
  assert.deepEqual(lib.filterQuotes(list, { q: "tsla" }).rows.map((r) => r.symbol), ["TSLA", "TSLAx"]);
  assert.deepEqual(lib.filterQuotes(list, { q: "coin" }).rows.map((r) => r.symbol), ["USDC"]);
  assert.deepEqual(lib.filterQuotes(list, { q: list[2].mint }).rows.map((r) => r.symbol), ["WIF"]);
  const r = lib.filterQuotes(list, { q: "x", limit: 1, selected: list[0] });
  assert.equal(r.rows[0].symbol, "SOL"); // selected kept
  assert.equal(r.more, 1); // TSLAx, NVDAx match; one shown
});
