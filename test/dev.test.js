// T13 dev tools: revoke tx checks, metadata parsing, route refusals, vanity pattern validation and key format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { AuthorityType, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, createSetAuthorityInstruction } from "@solana/spl-token";
import { checkRevokeTx, parseMetaplex, parseT22Meta, dev, METADATA_PROGRAM_ID } from "../src/dev.js";
import { pack } from "../src/tools.js";
import { HttpError, body, limited, refuseBlocked, json } from "../src/http.js";

const BH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const key = () => Keypair.generate().publicKey;
const wallet = key(), mint = key();
const b64 = (tx) => Buffer.from(tx.serialize()).toString("base64");
const build = (ixs, payer = wallet) => b64(new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: BH, instructions: ixs }).compileToV0Message()));
const revokeIx = (kind = AuthorityType.MintTokens, program = TOKEN_PROGRAM_ID, auth = wallet, to = null) => createSetAuthorityInstruction(mint, auth, kind, to, [], program);
const opts = (which = "mint", program = TOKEN_PROGRAM_ID) => ({ wallet, mint, program, which });

test("checkRevokeTx: the tx the route builds passes, for Token and Token-2022, mint and freeze", () => {
  for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) for (const [which, kind] of [["mint", AuthorityType.MintTokens], ["freeze", AuthorityType.FreezeAccount]]) {
    const [t] = pack(wallet, [{ ixs: [revokeIx(kind, program)], cu: 5_000 }], BH);
    assert.equal(checkRevokeTx(t.b64, opts(which, program)), true, `${which} ${program}`);
  }
});

test("checkRevokeTx refuses every other shape", () => {
  const other = key();
  const cases = {
    "wrong kind": [build([revokeIx(AuthorityType.FreezeAccount)]), opts("mint")],
    "hands authority to someone": [build([revokeIx(AuthorityType.MintTokens, TOKEN_PROGRAM_ID, wallet, other)]), opts()],
    "other fee payer": [build([revokeIx()], other), opts()],
    "extra instruction": [build([revokeIx(), SystemProgram.transfer({ fromPubkey: wallet, toPubkey: other, lamports: 1n })]), opts()],
    "two revokes": [build([revokeIx(), revokeIx()]), opts()],
    "wrong program": [build([revokeIx(AuthorityType.MintTokens, TOKEN_2022_PROGRAM_ID)]), opts("mint", TOKEN_PROGRAM_ID)],
    "unknown which": [build([revokeIx()]), opts("close")],
    "not a token program": [build([revokeIx()]), { ...opts(), program: SystemProgram.programId }],
    "other mint": [build([revokeIx()]), { ...opts(), mint: other }],
    "authority is not the wallet": [build([revokeIx(AuthorityType.MintTokens, TOKEN_PROGRAM_ID, other)]), opts()],
    "garbage": ["AAAA", opts()],
  };
  for (const [name, [tx, o]] of Object.entries(cases)) assert.equal(checkRevokeTx(tx, o), false, name);
  // compute budget alone is still not a revoke
  assert.equal(checkRevokeTx(build([ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 })]), opts()), false);
});

const bstr = (s) => { const b = Buffer.from(s); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
test("parseMetaplex reads name, symbol, uri, update authority and is_mutable (with and without creators)", () => {
  const ua = key();
  for (const creators of [Buffer.from([0]), Buffer.concat([Buffer.from([1, 1, 0, 0, 0]), key().toBuffer(), Buffer.from([1, 100])])]) for (const mut of [0, 1]) {
    const buf = Buffer.concat([Buffer.from([4]), ua.toBuffer(), mint.toBuffer(), bstr("Coin\0\0\0"), bstr("CN\0"), bstr("https://x/y.json"), Buffer.from([0, 0]), creators, Buffer.from([0, mut]), Buffer.alloc(20)]);
    assert.deepEqual(parseMetaplex(buf, mint), { source: "Metaplex", name: "Coin", symbol: "CN", uri: "https://x/y.json", updateAuthority: ua.toBase58(), mutable: mut === 1 });
  }
  const wrongMint = Buffer.concat([Buffer.from([4]), ua.toBuffer(), key().toBuffer(), bstr("a"), bstr("b"), bstr("c")]);
  assert.equal(parseMetaplex(wrongMint, mint), null);
  assert.throws(() => parseMetaplex(Buffer.concat([Buffer.from([4]), ua.toBuffer(), mint.toBuffer(), Buffer.from([255, 255, 0, 0])]), mint));
});
test("parseT22Meta: zero update authority means locked", () => {
  const buf = Buffer.concat([Buffer.alloc(32), mint.toBuffer(), bstr("A"), bstr("B"), bstr("u"), Buffer.alloc(4)]);
  assert.deepEqual(parseT22Meta(buf), { source: "Token-2022", name: "A", symbol: "B", uri: "u", updateAuthority: null, mutable: false });
});
test("metadata program id matches the pump-sdk source", () => {
  const src = readFileSync(new URL("../node_modules/@pump-fun/pump-sdk/dist/esm/index.js", import.meta.url), "utf8");
  assert.match(src, new RegExp(`MPL_TOKEN_METADATA_PROGRAM_ID = new PublicKey2\\(\\s*"${METADATA_PROGRAM_ID.toBase58()}"`));
});

// Route refusals that need no chain read.
const call = async (path, b, env = {}, cf = {}) => {
  const req = new Request("http://x" + path, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : {});
  Object.defineProperty(req, "cf", { value: cf });
  try { return await dev(req, env, new URL(req.url), { body, limited, refuseBlocked, json }); } catch (e) { return e; }
};
test("revoke route refuses bad input before touching the chain", async () => {
  const e1 = await call("/api/dev/revoke", { wallet: "nope", mint: mint.toBase58(), which: "mint" });
  assert.ok(e1 instanceof HttpError && e1.status === 400);
  const pda = PublicKey.findProgramAddressSync([Buffer.from("x")], TOKEN_PROGRAM_ID)[0];
  const e2 = await call("/api/dev/revoke", { wallet: pda.toBase58(), mint: mint.toBase58(), which: "mint" });
  assert.ok(e2 instanceof HttpError && /can't sign/.test(e2.message));
  for (const which of ["close", "", 0, null, "__proto__", "toString"]) {
    const e = await call("/api/dev/revoke", { wallet: wallet.toBase58(), mint: mint.toBase58(), which });
    assert.ok(e instanceof HttpError && e.status === 400 && /mint or the freeze/.test(e.message), String(which));
  }
  const e4 = await call("/api/dev/revoke", { wallet: wallet.toBase58(), mint: mint.toBase58(), which: "mint" }, { BLOCKED_COUNTRIES: "US" }, { country: "US" });
  assert.equal(e4.status, 451);
  const e5 = await call("/api/dev/nope");
  assert.equal(e5.status, 404);
});

// ---------- vanity (browser lib) ----------
const ctx = { module: { exports: {} }, crypto: globalThis.crypto };
vm.runInNewContext(readFileSync(new URL("../public/lib/vanity-worker.js", import.meta.url), "utf8"), ctx);
const V = ctx.module.exports;

test("vanity validate: base58 only, length cap, case rules", () => {
  assert.equal(V.validate("", "", true), "Enter a prefix, a suffix or both.");
  for (const bad of ["0", "O", "I", "l", "ab0", "a b", "é"]) assert.match(V.validate(bad, "", true), /can't contain/, bad);
  assert.equal(V.validate("abc", "XYZ", true), null);
  // case-insensitive: O and l are fine because o and L exist; 0 never is
  assert.equal(V.validate("Ol", "", false), null);
  assert.match(V.validate("0", "", false), /can't contain/);
  assert.match(V.validate("abcde", "fghi", true), /8 characters/);
  assert.equal(V.validate("abcd", "efgh", true), null);
});
test("vanity expectedTries and matcher", () => {
  assert.equal(V.expectedTries("ab", "", true), 58 * 58);
  assert.equal(V.expectedTries("a", "", false), 29); // a or A
  assert.equal(V.expectedTries("1", "", false), 58); // digits have one case
  assert.equal(V.expectedTries("L", "", false), 58); // l isn't base58
  const m = V.matcher("ab", "Z", false);
  assert.equal(m("ABcdefz"), true); assert.equal(m("abcdefY"), false);
  assert.equal(V.matcher("ab", "", true)("Abc"), false);
});
test("vanity keys: WebCrypto secret is a valid Solana CLI keypair for the address", async () => {
  for (let i = 0; i < 5; i++) {
    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const secret = await V.secretOf(kp, pub);
    const sol = Keypair.fromSecretKey(Uint8Array.from(secret));
    assert.equal(sol.publicKey.toBase58(), V.b58(pub));
  }
  assert.equal(V.b58(new Uint8Array(32)), "11111111111111111111111111111111");
});
