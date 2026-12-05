import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, Connection, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createCloseAccountInstruction, createInitializeAccount3Instruction } from "@solana/spl-token";
import { createDbcProgram, DYNAMIC_BONDING_CURVE_PROGRAM_ID, MAX_SQRT_PRICE } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { IX, int, dec, raw, minOut, parseSpec, buildConfig, describe, firstBuy, checkTx, claimWsol, configRefusal, dbcProblem, dbc } from "../src/dbc.js";
import { HttpError } from "../src/http.js";

const pk = () => Keypair.generate().publicKey.toBase58();
const HASH = "11111111111111111111111111111111";
const rejects = (fn, re) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 400 && re.test(e.message), `expected 400 ${re}`);
const fails = (fn) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 500);
const SOLQ = { decimals: 9 };
const base = (over = {}) => ({ curve: { kind: "mcap", initialMcap: "30", migrationMcap: "400" }, ...over });

test("discriminators match the SDK's IDL", () => {
  const idl = createDbcProgram(new Connection("http://127.0.0.1:1")).idl;
  const d = (n) => Buffer.from(idl.instructions.find((i) => i.name === n).discriminator).toString("hex");
  assert.deepEqual(IX, { createConfig2: d("createConfig2"), poolSpl: d("initializeVirtualPoolWithSplToken"), pool2022: d("initializeVirtualPoolWithToken2022"), swap: d("swap"), claimCreator: d("claimCreatorTradingFee"), claimPartner: d("claimTradingFee") });
});

test("int / dec / raw bound every number", () => {
  assert.equal(int("42", "x", 0, 100), 42);
  assert.equal(int(7, "x", 0, 100), 7);
  rejects(() => int(101, "x", 0, 100), /0 to 100/);
  rejects(() => int(1.5, "x", 0, 100), /whole/);
  rejects(() => int("-1", "x", 0, 100), /whole/);
  assert.equal(dec("12.5", "x"), 12.5);
  rejects(() => dec("0", "x"), /above 0/);
  rejects(() => dec("1e5", "x"), /number like/);
  rejects(() => dec("abc", "x"), /number like/);
  assert.equal(raw("18446744073709551615", "x"), 18446744073709551615n);
  rejects(() => raw("18446744073709551616", "x"), /too large/);
  rejects(() => raw("1.5", "x"), /smallest unit/);
  rejects(() => raw(5, "x"), /smallest unit/);
});

test("minOut floors and never exceeds the quote", () => {
  assert.equal(minOut(1000n, 100), 990n);
  assert.equal(minOut(999n, 100), 989n); // 989.01 -> 989
  assert.equal(minOut(1n, 1), 0n);
  assert.equal(minOut(12345n, 0), 12345n);
  rejects(() => minOut(100n, 5001), /Slippage/);
  rejects(() => minOut(100n, -1), /Slippage/);
});

test("parseSpec: simple defaults and refusals", () => {
  const s = parseSpec(base(), SOLQ);
  assert.equal(s.kind, "mcap");
  assert.equal(s.params.token.totalTokenSupply, 1_000_000_000);
  assert.equal(s.params.migration.migrationOption, 1); // DAMM v2 only
  assert.equal(s.params.token.tokenAuthorityOption, 1); // immutable by default
  assert.equal(s.poolCreationFee, 0n);
  rejects(() => parseSpec(base({ curve: { kind: "mcap", initialMcap: "400", migrationMcap: "30" } }), SOLQ), /above the starting/);
  rejects(() => parseSpec(base({ decimals: 5 }), SOLQ), /decimals/);
  rejects(() => parseSpec(base({ authority: 3 }), SOLQ), /token authority/); // mint authority: transfer-hook configs only
  rejects(() => parseSpec(base({ supply: 2e13, decimals: 9 }), SOLQ), /too large/);
  rejects(() => parseSpec(base({ poolCreationFee: "999999" }), SOLQ), /0.001/);
  rejects(() => parseSpec(base({ transferFee: { bps: 100 } }), SOLQ), /Token-2022/);
  rejects(() => parseSpec(base({ curve: { kind: "weights", initialMcap: "1", migrationMcap: "2", weights: [1, 2] } }), SOLQ), /16/);
  rejects(() => parseSpec(base({ fee: { startBps: 10 } }), SOLQ), /25 to 9900/);
});

test("buildConfig: exact supply, creation fee and vesting in raw units", () => {
  const w = pk();
  const spec = parseSpec(base({ decimals: 9, supply: "123456789", vesting: { amount: 1000001, periods: 7, cliffAmount: 5, duration: 700, cliff: 0 }, poolCreationFee: "1234567" }), SOLQ);
  const cfg = buildConfig(spec, SOLQ, w);
  assert.equal(cfg.tokenSupply.preMigrationTokenSupply.toString(), (123456789n * 10n ** 9n).toString());
  assert.equal(cfg.poolCreationFee.toString(), "1234567");
  const lv = cfg.lockedVesting;
  assert.equal(BigInt(lv.amountPerPeriod.toString()) * 7n + BigInt(lv.cliffUnlockAmount.toString()), 1000001n * 10n ** 9n);
  const d = describe(cfg, 9);
  assert.equal(d.threshold, cfg.migrationQuoteThreshold.toString());
  assert.equal(d.supply, (123456789n * 10n ** 9n).toString());
  assert.equal(Number(d.startMcap).toFixed(0), "30");
  assert.equal(Number(d.graduationMcap).toFixed(0), "400");
});

test("buildConfig: the SDK's combination checks come back in plain words", () => {
  const w = pk();
  rejects(() => buildConfig(parseSpec(base({ lp: { creatorLocked: 50, creator: 40 } }), SOLQ), SOLQ, w), /100%/);
  rejects(() => buildConfig(parseSpec(base({ lp: { creatorLocked: 5, creator: 95 } }), SOLQ), SOLQ, w), /10%/);
  rejects(() => buildConfig(parseSpec(base({ fee: { startBps: 100, endBps: 200, periods: 1, duration: 10 } }), SOLQ), SOLQ, w), /ending fee/);
  rejects(() => buildConfig(parseSpec(base({ curve: { kind: "two", initialMcap: "30", migrationMcap: "400", pctOnMigration: "20" } }), SOLQ), SOLQ, w), /leftover/);
  const ok = buildConfig(parseSpec(base({ leftover: 1000, curve: { kind: "two", initialMcap: "30", migrationMcap: "400", pctOnMigration: "20" } }), SOLQ), SOLQ, w);
  assert.ok(ok.curve.length >= 2);
  assert.equal(configRefusal(new Error("something new")), null);
});

test("firstBuy: zero, too big, and a floor on the minimum", () => {
  const cfg = buildConfig(parseSpec(base(), SOLQ), SOLQ, pk());
  assert.deepEqual(firstBuy(cfg, 0n, 100), { amount: 0n, tokens: 0n, min: 0n });
  rejects(() => firstBuy(cfg, BigInt(cfg.migrationQuoteThreshold.toString()), 100), /whole curve/);
  const r = firstBuy(cfg, 100_000_000n, 100);
  assert.ok(r.tokens > 0n);
  assert.equal(r.min, (r.tokens * 9900n) / 10000n);
  // 0.1 SOL at a 30 SOL start buys a little under 0.33% of 1B (fee 1%).
  assert.ok(r.tokens < 3_300_000n * 10n ** 6n && r.tokens > 3_200_000n * 10n ** 6n);
});

test("dbcProblem: plain words", () => {
  assert.match(dbcProblem({ InstructionError: [2, { Custom: 6005 }] }, ["Program log: Error Code: ExceededSlippage"]), /slippage/);
  assert.match(dbcProblem("AccountNotFound"), /no SOL/);
  assert.equal(dbcProblem(null), null);
});

// ---- the allowlist, against hand-built instructions in the SDK's account order ----
const DBC = DYNAMIC_BONDING_CURVE_PROGRAM_ID;
const P = (s) => new PublicKey(s);
const dbcIx = (name, keys, signers = []) => new TransactionInstruction({ programId: DBC, data: Buffer.concat([Buffer.from(IX[name], "hex"), Buffer.alloc(16)]), keys: keys.map((k) => ({ pubkey: P(k), isSigner: signers.includes(k), isWritable: true })) });
const ser = (ixs, payer) => { const t = new Transaction().add(...ixs); t.feePayer = P(payer); t.recentBlockhash = HASH; return t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"); };
function createIxs({ wallet, config, mint, feeClaimer = wallet, swapPayer = wallet, out }) {
  const W = P(wallet), M = P(mint), wsol = getAssociatedTokenAddressSync(NATIVE_MINT, W, true);
  const F = pk(), x = () => F; // one filler key keeps the tx under 1232 bytes
  return [
    dbcIx("createConfig2", [config, feeClaimer, wallet, NATIVE_MINT.toBase58(), wallet, x(), x(), x()], [config, wallet]),
    dbcIx("poolSpl", [config, x(), wallet, mint, NATIVE_MINT.toBase58(), x(), x(), x(), x(), x(), wallet, x(), x(), x(), x(), x()], [wallet, mint]),
    createAssociatedTokenAccountIdempotentInstruction(W, wsol, W, NATIVE_MINT),
    createAssociatedTokenAccountIdempotentInstruction(W, getAssociatedTokenAddressSync(M, W, true), W, M),
    SystemProgram.transfer({ fromPubkey: W, toPubkey: wsol, lamports: 100 }),
    createSyncNativeInstruction(wsol),
    dbcIx("swap", [x(), config, x(), wsol.toBase58(), out || getAssociatedTokenAddressSync(M, W, true).toBase58(), x(), x(), mint, NATIVE_MINT.toBase58(), swapPayer, x(), x(), DBC.toBase58(), x(), x()], [swapPayer]),
    createCloseAccountInstruction(wsol, W, W),
  ];
}

test("checkTx: our create tx passes; wrong signers, accounts and programs fail closed", () => {
  const wallet = pk(), config = pk(), mint = pk(), exp = { kind: "create", config, mint, signers: [config, mint] };
  checkTx(ser(createIxs({ wallet, config, mint }), wallet), wallet, exp);
  checkTx(ser([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...createIxs({ wallet, config, mint }).slice(2)], wallet), wallet, { ...exp, signers: [] }); // pool+buy tail with a CU limit
  fails(() => checkTx(ser(createIxs({ wallet, config, mint }), wallet), wallet, { ...exp, signers: [mint] })); // config also signs
  fails(() => checkTx(ser(createIxs({ wallet, config, mint }), pk()), wallet, exp)); // someone else pays
  fails(() => checkTx(ser(createIxs({ wallet, config, mint, feeClaimer: pk() }), wallet), wallet, exp)); // fees to a stranger
  fails(() => checkTx(ser(createIxs({ wallet, config, mint, out: pk() }), wallet), wallet, exp)); // tokens to a stranger
  fails(() => checkTx(ser(createIxs({ wallet, config: pk(), mint }), wallet), wallet, exp)); // a config we didn't make
  const W = P(wallet);
  fails(() => checkTx(ser([...createIxs({ wallet, config, mint }), SystemProgram.transfer({ fromPubkey: W, toPubkey: P(pk()), lamports: 1 })], wallet), wallet, exp)); // a stray transfer
  fails(() => checkTx(ser([...createIxs({ wallet, config, mint }), new TransactionInstruction({ programId: P(pk()), keys: [], data: Buffer.alloc(1) })], wallet), wallet, exp)); // unknown program
  fails(() => checkTx(ser([...createIxs({ wallet, config, mint }), createCloseAccountInstruction(getAssociatedTokenAddressSync(NATIVE_MINT, W, true), P(pk()), W)], wallet), wallet, exp)); // close to a stranger
  const claim = dbcIx("claimCreator", [pk(), pk(), pk(), pk(), pk(), pk(), mint, NATIVE_MINT.toBase58(), wallet, pk(), pk(), pk(), DBC.toBase58()], [wallet]);
  fails(() => checkTx(ser([...createIxs({ wallet, config, mint }), claim], wallet), wallet, exp)); // claim ix in a create tx
  const unknown = new TransactionInstruction({ programId: DBC, keys: [], data: Buffer.alloc(8, 7) });
  fails(() => checkTx(ser([...createIxs({ wallet, config, mint }), unknown], wallet), wallet, exp));
});

test("checkTx: claim tx with the SDK's temporary WSOL account", async () => {
  const wallet = pk(), W = P(wallet), base = P(pk()), seed = await claimWsol(wallet), S = P(seed);
  const baseAta = getAssociatedTokenAddressSync(base, W, true, TOKEN_2022_PROGRAM_ID);
  const ixs = (claimer = wallet, to = wallet) => [
    createAssociatedTokenAccountIdempotentInstruction(W, baseAta, W, base, TOKEN_2022_PROGRAM_ID),
    SystemProgram.transfer({ fromPubkey: W, toPubkey: S, lamports: 2039280 }),
    SystemProgram.allocate({ accountPubkey: S, basePubkey: W, seed: "dbc-claim-wsol", space: 165, programId: TOKEN_PROGRAM_ID }),
    createInitializeAccount3Instruction(S, NATIVE_MINT, W),
    dbcIx("claimPartner", [pk(), pk(), pk(), baseAta.toBase58(), seed, pk(), pk(), base.toBase58(), NATIVE_MINT.toBase58(), claimer, pk(), pk(), pk(), DBC.toBase58()], [claimer]),
    createCloseAccountInstruction(S, P(to), W),
  ];
  const exp = { kind: "claim", seed, signers: [] };
  checkTx(ser(ixs(), wallet), wallet, exp);
  fails(() => checkTx(ser(ixs(wallet, pk()), wallet), wallet, exp)); // SOL closed to a stranger
  fails(() => checkTx(ser(ixs(), wallet), wallet, { ...exp, seed: pk() })); // a different temp account
  fails(() => checkTx(ser(ixs(), wallet), wallet, { kind: "create", config: pk(), mint: pk(), signers: [] })); // claim ix where a create is expected
});

test("routes: 404, bad mode and reused keys refused before any network call", async () => {
  const url = (p) => new URL("https://x.example" + p);
  const ctx = { body: async (r) => r.json(), limited: async () => {}, refuseBlocked: () => {}, json: (d) => new Response(JSON.stringify(d)) };
  await assert.rejects(dbc(new Request(url("/api/dbc/nope")), {}, url("/api/dbc/nope"), ctx), (e) => e.status === 404);
  const post = (b) => { const u = url("/api/dbc/build"); return dbc(new Request(u, { method: "POST", body: JSON.stringify(b) }), { MEDIA: {} }, u, ctx); };
  const wallet = pk(), mint = pk();
  await assert.rejects(post({ wallet, mint, mode: "x" }), /Pick a config/);
  await assert.rejects(post({ wallet, mint, mode: "own", configKey: mint }), /config key can't be used/);
  await assert.rejects(post({ wallet, mint: wallet, mode: "own", configKey: pk() }), /coin address can't be used/);
  await assert.rejects(post({ wallet, mint, mode: "own", configKey: pk(), name: "A", symbol: "A B" }), /spaces/);
  assert.ok(MAX_SQRT_PRICE); // SDK import sanity
});
