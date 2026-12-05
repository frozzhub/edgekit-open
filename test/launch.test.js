import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { imageType, validateMeta, parseLamports, validateShares, signersOf, assertSigners, simProblem, mediaId, launch } from "../src/launch.js";
import { HttpError } from "../src/http.js";

// public/lib/launch.js is a browser IIFE; run it with a module object like the browser would with window.
const lib = (() => { const module = { exports: {} }; new Function("module", readFileSync(new URL("../public/lib/launch.js", import.meta.url), "utf8"))(module); return module.exports; })();

const ORIGIN = "https://basket.example";
const IMG = `${ORIGIN}/m/abcdefghijklmnop`;
const rejects = (fn, re) => assert.throws(fn, (e) => e instanceof HttpError && e.status === 400 && re.test(e.message));
const pk = () => Keypair.generate().publicKey.toBase58();
const HASH = "11111111111111111111111111111111";

test("imageType checks magic bytes, not names", () => {
  const b = (...x) => Uint8Array.from(x);
  assert.equal(imageType(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), "image/png");
  assert.equal(imageType(b(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  assert.equal(imageType(new TextEncoder().encode("GIF89a....")), "image/gif");
  assert.equal(imageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(imageType(new TextEncoder().encode("<svg xmlns=")), null);
  assert.equal(imageType(b(0x89, 0x50)), null);
});

test("validateMeta: limits, our image only, https links only", () => {
  const ok = validateMeta({ name: " Dog Coin ", symbol: "DOG", description: "d", image: IMG, twitter: "https://x.com/dog", website: "" }, ORIGIN);
  assert.deepEqual(ok, { name: "Dog Coin", symbol: "DOG", description: "d", image: IMG, showName: true, createdOn: ORIGIN, twitter: "https://x.com/dog" });
  rejects(() => validateMeta({ name: "", symbol: "A", image: IMG }, ORIGIN), /name/);
  rejects(() => validateMeta({ name: "x".repeat(33), symbol: "A", image: IMG }, ORIGIN), /at most 32/);
  rejects(() => validateMeta({ name: "é".repeat(17), symbol: "A", image: IMG }, ORIGIN), /at most 32/); // 34 bytes
  rejects(() => validateMeta({ name: "A", symbol: "ELEVENCHARS", image: IMG }, ORIGIN), /at most 10/);
  rejects(() => validateMeta({ name: "A", symbol: "A B", image: IMG }, ORIGIN), /spaces/);
  rejects(() => validateMeta({ name: "A\u0007", symbol: "A", image: IMG }, ORIGIN), /characters/);
  rejects(() => validateMeta({ name: "A", symbol: "A", description: "x".repeat(501), image: IMG }, ORIGIN), /500/);
  rejects(() => validateMeta({ name: "A", symbol: "A", image: "https://evil.example/m/abcdefghijklmnop" }, ORIGIN), /image/);
  rejects(() => validateMeta({ name: "A", symbol: "A", image: `${ORIGIN}/m/../../x` }, ORIGIN), /image/);
  rejects(() => validateMeta({ name: "A", symbol: "A", image: IMG, website: "http://a.com" }, ORIGIN), /https/);
  rejects(() => validateMeta({ name: "A", symbol: "A", image: IMG, telegram: "javascript:alert(1)" }, ORIGIN), /https/);
  rejects(() => validateMeta({ name: "A", symbol: "A", image: IMG, twitter: "https://u:p@x.com" }, ORIGIN), /https/);
  assert.equal(mediaId(IMG, ORIGIN), "abcdefghijklmnop");
});

test("parseLamports: whole numbers only, 0 allowed, capped", () => {
  assert.equal(parseLamports("0"), 0n);
  assert.equal(parseLamports("100000000"), 100000000n);
  assert.equal(parseLamports("50000000000"), 50000000000n);
  for (const v of ["", "1.5", "-1", "1e9", 5, null]) rejects(() => parseLamports(v), /whole number/);
  rejects(() => parseLamports("50000000001"), /50 SOL/);
});

test("validateShares: 2..10 wallets, bps sum exactly 10000, no duplicates, on-curve wallets", () => {
  const w = pk(), [a, b] = [pk(), pk()];
  assert.equal(validateShares(undefined, w), null);
  assert.deepEqual(validateShares([{ address: a, bps: 6000 }, { address: b, bps: 4000 }], w), [{ address: a, bps: 6000 }, { address: b, bps: 4000 }]);
  assert.equal(validateShares(Array.from({ length: 10 }, () => ({ address: pk(), bps: 1000 })), w).length, 10);
  rejects(() => validateShares([{ address: a, bps: 10000 }], w), /2 to 10/);
  rejects(() => validateShares(Array.from({ length: 11 }, () => ({ address: pk(), bps: 909 })), w), /2 to 10/);
  rejects(() => validateShares([{ address: a, bps: 6000 }, { address: b, bps: 3999 }], w), /exactly 100%.*99\.99/);
  rejects(() => validateShares([{ address: a, bps: 6000 }, { address: b, bps: 4001 }], w), /exactly 100%/);
  rejects(() => validateShares([{ address: a, bps: 5000 }, { address: a, bps: 5000 }], w), /only once/);
  rejects(() => validateShares([{ address: a, bps: 0 }, { address: b, bps: 10000 }], w), /more than 0/);
  rejects(() => validateShares([{ address: a, bps: 50.5 }, { address: b, bps: 9949.5 }], w), /more than 0/);
  rejects(() => validateShares([{ address: "nope", bps: 5000 }, { address: b, bps: 5000 }], w), /valid/);
  const pda = PublicKey.findProgramAddressSync([Buffer.from("x")], SystemProgram.programId)[0].toBase58();
  rejects(() => validateShares([{ address: pda, bps: 5000 }, { address: b, bps: 5000 }], w), /normal wallets/);
});

// A tx shaped like the create: fee payer = wallet, the mint also signs.
function txWith(payer, signers, extra = []) {
  const ix = new TransactionInstruction({ programId: SystemProgram.programId, keys: [...signers, ...extra].map((k) => ({ pubkey: new PublicKey(k), isSigner: signers.includes(k), isWritable: true })), data: Buffer.alloc(4) });
  const t = new Transaction().add(ix);
  t.feePayer = new PublicKey(payer); t.recentBlockhash = HASH;
  return t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

test("assertSigners: wallet pays, signers exactly wallet (+ mint)", () => {
  const w = pk(), m = pk(), other = pk();
  const create = txWith(w, [w, m], [other]);
  assert.deepEqual(signersOf(create), [w, m]);
  assertSigners(create, w, [m]);
  const fail = (b64, extra) => assert.throws(() => assertSigners(b64, w, extra), (e) => e instanceof HttpError && e.status === 500);
  fail(create, []); // mint signs but wasn't expected
  fail(txWith(w, [w]), [m]); // mint missing
  fail(txWith(w, [w, m, other]), [m]); // an extra signer
  fail(txWith(other, [other, w, m]), [m]); // someone else pays
  assertSigners(txWith(w, [w]), w);
});

test("simProblem gives plain words", () => {
  assert.equal(simProblem(null), null);
  assert.match(simProblem("AccountNotFound"), /no SOL/);
  assert.match(simProblem({ InstructionError: [0, { Custom: 1 }] }, ["Transfer: insufficient lamports 5, need 10"]), /Not enough SOL/);
  assert.match(simProblem({ InstructionError: [0, { Custom: 0 }] }, ["Allocate: account Address { address: x } already in use"]), /already used/);
  assert.match(simProblem({ InstructionError: [2, { Custom: 6002 }] }), /6002.*Nothing was sent/);
});

test("build refuses blocked regions before anything else", async () => {
  const req = new Request(`${ORIGIN}/api/launch/build`, { method: "POST" });
  Object.defineProperty(req, "cf", { value: { country: "US" } });
  const { refuseBlocked } = await import("../src/http.js");
  await assert.rejects(launch(req, { BLOCKED_COUNTRIES: "US", MEDIA: {} }, new URL(req.url), { body: async () => ({}), limited: async () => {}, refuseBlocked, json: () => null }), (e) => e.status === 451);
});

// ---------- browser wire-format parser + mint signature insertion ----------
test("lib.b58 matches web3.js", () => {
  for (let i = 0; i < 20; i++) { const k = Keypair.generate().publicKey; assert.equal(lib.b58(k.toBytes()), k.toBase58()); }
  assert.equal(lib.b58(new Uint8Array(32)), "11111111111111111111111111111111");
});

test("lib.compactU16 reads 1-3 byte lengths", () => {
  assert.deepEqual(lib.compactU16(Uint8Array.from([0x02]), 0), [2, 1]);
  assert.deepEqual(lib.compactU16(Uint8Array.from([0x80, 0x01]), 0), [128, 2]);
  assert.deepEqual(lib.compactU16(Uint8Array.from([0xff, 0xff, 0x03]), 0), [65535, 3]);
});

test("lib.parse finds signers in legacy and v0 txs built by web3.js", () => {
  const payer = Keypair.generate(), mint = Keypair.generate(), other = pk();
  const legacy = Buffer.from(txWith(payer.publicKey.toBase58(), [payer.publicKey.toBase58(), mint.publicKey.toBase58()], [other]), "base64");
  const p = lib.parse(legacy);
  assert.equal(p.numSigs, 2); assert.equal(p.numRequired, 2); assert.equal(p.sigStart, 1); assert.equal(p.msgStart, 129);
  assert.deepEqual(p.signers, [payer.publicKey.toBase58(), mint.publicKey.toBase58()]);
  assert.equal(lib.signerIndex(legacy, mint.publicKey.toBase58()), 1);
  assert.throws(() => lib.signerIndex(legacy, other), /doesn't ask/);

  const ix = new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: mint.publicKey, isSigner: true, isWritable: true }], data: Buffer.alloc(1) });
  const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: HASH, instructions: [ix] }).compileToV0Message()).serialize();
  const q = lib.parse(v0);
  assert.deepEqual(q.signers, [payer.publicKey.toBase58(), mint.publicKey.toBase58()]);
  assert.throws(() => lib.parse(v0.subarray(0, 100)), /Bad transaction/);
});

test("lib.signWith: a WebCrypto Ed25519 mint signs in place, then the wallet signs, and web3.js verifies both", async () => {
  const mint = await lib.newMint(); // same WebCrypto calls the browser makes
  const payer = Keypair.generate();
  const bytes = Buffer.from(txWith(payer.publicKey.toBase58(), [payer.publicKey.toBase58(), mint.pubkey]), "base64");
  const signed = await lib.signWith(bytes, mint.pubkey, mint.privateKey);
  assert.equal(signed.length, bytes.length);
  const at = lib.parse(bytes).msgStart;
  assert.ok(Buffer.from(signed.subarray(at)).equals(bytes.subarray(at))); // message untouched
  const tx = Transaction.from(signed);
  assert.equal(tx.signatures[1].publicKey.toBase58(), mint.pubkey);
  assert.ok(tx.signatures[1].signature && tx.signatures[1].signature.some((x) => x));
  tx.partialSign(payer); // the wallet's step
  assert.equal(tx.verifySignatures(), true);
  // The check bites: one flipped bit in the mint signature fails verification.
  const flipped = new Uint8Array(signed); flipped[70] ^= 1;
  const bad = Transaction.from(flipped); bad.partialSign(payer);
  assert.equal(bad.verifySignatures(), false);
});

test("lib.pctToBps: two decimals, truncates, rejects junk", () => {
  assert.equal(lib.pctToBps("50"), 5000);
  assert.equal(lib.pctToBps("12.5"), 1250);
  assert.equal(lib.pctToBps("33.33"), 3333);
  assert.equal(lib.pctToBps("100"), 10000);
  for (const v of ["", "0", "0.00", "100.01", "101", "1.234", "-1", "a", "1e2"]) assert.equal(lib.pctToBps(v), null, v);
});
