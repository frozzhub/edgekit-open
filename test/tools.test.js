// T6 tools: tx packing, signer check, multisend validation (server + browser parser), burn amounts, close rules,
// token-check calibration, geoblock. Pure logic only; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, NATIVE_MINT, ExtensionType,
  createCloseAccountInstruction, createTransferCheckedInstruction, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { pack, onlyWalletSigns, validateRows, burnAmount, whyNotClose, reading, tools, CU, MAX_ROWS, MAX_TX } from "../src/tools.js";
import { HttpError, body, limited, refuseBlocked, json } from "../src/http.js";

const BH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"; // any 32-byte base58 works as a blockhash for building
const key = () => Keypair.generate().publicKey;
const wallet = key();

const ctx = { module: { exports: {} } };
vm.runInNewContext(readFileSync(new URL("../public/lib/utilities.js", import.meta.url), "utf8"), ctx);
const U = ctx.module.exports;

test("pack: 300 closes and 200 Token-2022 sends all stay under 1232 bytes, wallet only signer, nothing lost", () => {
  const closes = Array.from({ length: 300 }, () => ({ ixs: [createCloseAccountInstruction(key(), wallet, wallet, [], TOKEN_2022_PROGRAM_ID)], cu: CU.close }));
  const mint = key();
  const sends = Array.from({ length: 200 }, () => {
    const to = key(), ata = getAssociatedTokenAddressSync(mint, to, false, TOKEN_2022_PROGRAM_ID);
    return { ixs: [createAssociatedTokenAccountIdempotentInstruction(wallet, ata, to, mint, TOKEN_2022_PROGRAM_ID), createTransferCheckedInstruction(key(), mint, ata, wallet, 1n, 6, [], TOKEN_2022_PROGRAM_ID)], cu: CU.transfer + CU.ata };
  });
  const sols = Array.from({ length: 200 }, () => ({ ixs: [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: key(), lamports: 1_000_000n })], cu: CU.sol }));
  for (const [groups, name] of [[closes, "close"], [sends, "spl"], [sols, "sol"]]) {
    const txs = pack(wallet, groups, BH);
    assert.equal(txs.reduce((s, t) => s + t.n, 0), groups.length, `${name}: every item packed once`);
    for (const t of txs) {
      assert.ok(Buffer.from(t.b64, "base64").length <= MAX_TX, `${name}: tx under ${MAX_TX}`);
      assert.ok(onlyWalletSigns(t.b64, wallet.toBase58()), `${name}: only the wallet signs`);
      assert.ok(t.fee >= 5000n);
    }
    assert.ok(txs.length > 1, `${name}: split into several txs`);
  }
});

test("pack: an item too big for one tx is refused, not sent half-built", () => {
  const ixs = Array.from({ length: 40 }, () => SystemProgram.transfer({ fromPubkey: wallet, toPubkey: key(), lamports: 1n }));
  assert.throws(() => pack(wallet, [{ ixs, cu: 1 }], BH), HttpError);
});

test("onlyWalletSigns: refuses other fee payers, extra signers and junk", () => {
  const other = key();
  const mk = (payer, from) => new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: BH, instructions: [SystemProgram.transfer({ fromPubkey: from, toPubkey: key(), lamports: 1n })] }).compileToV0Message());
  const b = (tx) => Buffer.from(tx.serialize()).toString("base64");
  assert.equal(onlyWalletSigns(b(mk(wallet, wallet)), wallet.toBase58()), true);
  assert.equal(onlyWalletSigns(b(mk(other, other)), wallet.toBase58()), false, "someone else pays");
  assert.equal(onlyWalletSigns(b(mk(wallet, other)), wallet.toBase58()), false, "a second signer is needed");
  assert.equal(onlyWalletSigns("not a tx", wallet.toBase58()), false);
});

test("validateRows: bad address, duplicate, zero, own wallet, too many rows; line numbers in the message", () => {
  const a = key().toBase58(), c = key().toBase58();
  const ok = validateRows([{ to: a, amount: "5" }, { to: c, amount: "18446744073709551615" }], wallet);
  assert.equal(ok.length, 2); assert.equal(ok[1].amount, 18446744073709551615n);
  const msg = (rows) => { try { validateRows(rows, wallet); return null; } catch (e) { assert.equal(e.status, 400); return e.message; } };
  assert.match(msg([{ to: "bad", amount: "1", line: 7 }]), /Line 7: not a valid address/);
  assert.match(msg([{ to: a, amount: "1" }, { to: a, amount: "2" }]), /Line 2: same address as line 1/);
  assert.match(msg([{ to: a, amount: "0" }]), /Line 1: the amount must be more than 0/);
  assert.match(msg([{ to: a, amount: "1.5" }]), /more than 0/);
  assert.match(msg([{ to: a, amount: "18446744073709551616" }]), /more than 0/, "over u64 refused");
  assert.match(msg([{ to: wallet.toBase58(), amount: "1" }]), /your own wallet/);
  assert.match(msg(Array.from({ length: MAX_ROWS + 1 }, () => ({ to: key().toBase58(), amount: "1" }))), /Up to 200/);
  assert.match(msg([]), /at least one/);
  assert.match(msg("x"), /at least one/);
  // address with a valid alphabet but not 32 bytes
  assert.match(msg([{ to: "z".repeat(44), amount: "1" }]), /not a valid address/);
});

test("burnAmount: exact, all, over balance, zero, junk", () => {
  assert.equal(burnAmount({ amount: "100" }, 100n), 100n);
  assert.equal(burnAmount({ all: true }, 77n), 77n);
  assert.throws(() => burnAmount({ amount: "101" }, 100n), /more than you hold/);
  assert.throws(() => burnAmount({ amount: "0" }, 100n), /Enter an amount/);
  assert.throws(() => burnAmount({ amount: "1e5" }, 10n ** 9n), /Enter an amount/);
  assert.throws(() => burnAmount({ amount: -5 }, 100n), /Enter an amount/);
  assert.throws(() => burnAmount({ all: true }, 0n), /none of the coin/);
  assert.throws(() => burnAmount({ all: "true", amount: "" }, 5n), /Enter an amount/, "all must be literally true");
});

test("whyNotClose: only empty, unfrozen accounts this wallet may close; withheld Token-2022 fees block it", () => {
  const base = { owner: wallet, amount: 0n, isFrozen: false, closeAuthority: null, tlvData: Buffer.alloc(0) };
  assert.equal(whyNotClose(base, wallet), null);
  assert.equal(whyNotClose({ ...base, owner: key() }, wallet), "owner");
  assert.equal(whyNotClose({ ...base, amount: 1n }, wallet), "balance");
  assert.equal(whyNotClose({ ...base, isFrozen: true }, wallet), "frozen");
  assert.equal(whyNotClose({ ...base, closeAuthority: key() }, wallet), "authority");
  assert.equal(whyNotClose({ ...base, closeAuthority: wallet }, wallet), null);
  const tlv = (type, withheld) => { const b = Buffer.alloc(12); b.writeUInt16LE(type, 0); b.writeUInt16LE(8, 2); b.writeBigUInt64LE(withheld, 4); return b; };
  assert.equal(whyNotClose({ ...base, tlvData: tlv(ExtensionType.TransferFeeAmount, 5n) }, wallet), "withheld");
  assert.equal(whyNotClose({ ...base, tlvData: tlv(ExtensionType.TransferFeeAmount, 0n) }, wallet), null);
});

test("reading: pump coin with curve, pool and burn holding most is all good", () => {
  const L = reading({ mintAuthority: null, freezeAuthority: null, ext: {}, pump: "curve", holders: [
    { kind: "curve", pct: 60 }, { kind: "pool", pct: 25 }, { kind: "program", pct: 30 }, { kind: "burn", pct: 40 }, { kind: "wallet", pct: 4 }] });
  assert.deepEqual(L.filter((l) => l.level === "risk" || l.level === "watch"), []);
  assert.match(L.find((l) => l.label === "Mint authority").why, /pump\.fun/);
});

test("reading: flags only real risks", () => {
  const lv = (f, label) => reading({ mintAuthority: null, freezeAuthority: null, ext: {}, ...f }).find((l) => l.label === label)?.level;
  assert.equal(lv({ mintAuthority: key().toBase58() }, "Mint authority"), "risk");
  assert.equal(lv({ freezeAuthority: key().toBase58() }, "Freeze authority"), "risk");
  assert.equal(lv({ ext: { permanentDelegate: key().toBase58() } }, "Permanent delegate"), "risk");
  assert.equal(lv({ ext: { hookProgram: key().toBase58() } }, "Transfer hook"), "risk");
  assert.equal(lv({ ext: { hookAuthority: true } }, "Transfer hook"), "watch");
  assert.equal(lv({ ext: { transferFeeBps: 100 } }, "Transfer fee"), "risk");
  assert.equal(lv({ ext: { transferFeeBps: 0, transferFeeAuthority: true } }, "Transfer fee"), "watch");
  assert.equal(lv({ ext: { transferFeeBps: 0 } }, "Transfer fee"), undefined, "no fee, no authority: no line");
  assert.equal(lv({ holders: [{ kind: "wallet", pct: 20.01 }] }, "Largest wallet"), "risk");
  assert.equal(lv({ holders: [{ kind: "wallet", pct: 20 }] }, "Largest wallet"), "good");
  assert.equal(lv({ holders: [{ kind: "creator", pct: 35 }] }, "Largest wallet"), "risk", "a creator wallet counts");
  assert.equal(lv({ holders: [{ kind: "pool", pct: 90 }, { kind: "wallet", pct: 2 }] }, "Largest wallet"), "good");
  assert.equal(lv({ creator: key().toBase58(), creatorPct: 50 }, "Creator holds"), "info", "not double flagged");
});

test("tools(): blocked country gets 451 before any chain read; unknown route 404", async () => {
  const env = { BLOCKED_COUNTRIES: "US,GB" };
  const url = new URL("http://x/api/tools/close");
  const req = { method: "POST", cf: { country: "US" }, headers: new Headers({ "content-type": "application/json" }) };
  await assert.rejects(tools(req, env, url, { body, limited, refuseBlocked, json }), (e) => e.status === 451);
  await assert.rejects(tools({ ...req, cf: { country: "TH" } }, env, new URL("http://x/api/tools/nope"), { body, limited, refuseBlocked, json }), (e) => e.status === 404);
});

test("lib: program ids match spl-token; base58 round-trips; toRaw never rounds up; share floors", () => {
  assert.deepEqual([...U.TOKEN_PROGRAMS], [TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
  assert.equal(U.WSOL, NATIVE_MINT.toBase58());
  for (let i = 0; i < 20; i++) { const k = Keypair.generate(); assert.equal(U.b58encode(k.publicKey.toBytes()), k.publicKey.toBase58()); assert.deepEqual([...U.b58decode(k.publicKey.toBase58())], [...k.publicKey.toBytes()]); }
  assert.equal(U.b58encode(new Uint8Array([0, 0, 1])), "112");
  assert.equal(U.isAddress(PublicKey.default.toBase58()), true);
  assert.equal(U.isAddress("1".repeat(32) + "0"), false);
  assert.equal(U.toRaw("1.5", 6), "1500000");
  assert.equal(U.toRaw("0.0000019", 6), null, "too many decimals is refused, not truncated");
  assert.equal(U.toRaw("1.500000", 6), "1500000");
  assert.equal(U.toRaw("0", 6), null);
  assert.equal(U.share("999", 25), "249");
  assert.equal(U.share("1000", 100), "1000");
});

test("lib parseRows: per-line errors, duplicates, one amount mode, row cap", () => {
  const a = key().toBase58(), b = key().toBase58(), me = wallet.toBase58();
  let p = U.parseRows(`${a}, 1.5\n\n${b} 2\n`, 6);
  assert.equal(p.errors.length, 0); assert.equal(p.rows.length, 2); assert.equal(p.total, "3500000"); assert.equal(p.rows[1].line, 3);
  p = U.parseRows(`${a}, 1\nnope, 2\n${a}, 3\n${b}, 0\n${me}, 1\n${key().toBase58()}`, 6, { wallet: me });
  assert.equal(JSON.stringify(p.errors.map((e) => e.line)), "[2,3,4,5,6]");
  assert.match(p.errors[1].msg, /same address as line 1/);
  assert.match(p.errors[4].msg, /missing the amount/);
  p = U.parseRows(`${a}\n${b}`, 9, { oneAmount: "0.5" });
  assert.equal(p.total, "1000000000"); assert.equal(p.errors.length, 0);
  p = U.parseRows(`${a}, 1`, 9, { oneAmount: "0.5" });
  assert.match(p.errors[0].msg, /only the address/);
  p = U.parseRows(`${a}`, 9, { oneAmount: "" });
  assert.equal(p.errors[0].line, 0);
  p = U.parseRows(Array.from({ length: 201 }, () => `${key().toBase58()},1`).join("\n"), 6);
  assert.ok(p.errors.some((e) => /Up to 200/.test(e.msg)));
  assert.ok(U.parseRows("", 6).errors.length);
});
