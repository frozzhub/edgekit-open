// Money review 3 (docs/review/MONEY-REVIEW-3.md), M3-M5: the T13 Dev tools (src/dev.js, public/tools/dev.js).
// M3: revoking the freeze authority of a Token-2022 coin whose new accounts start frozen (DefaultAccountState =
//     Frozen) leaves every new holder account frozen for good: thaw and UpdateDefaultAccountState both need the
//     freeze authority (spl-token-2022 6.0.0 processor.rs:740-755, 1248-1260; default_account_state/processor.rs:59-70).
//     The route builds it, and the confirm says "No account of this coin can be frozen again".
// M4: the Launch checklist scores a coin with a permanent delegate, paused transfers or a 100% transfer fee as
//     all green ("6 of 6"); it ignores the /api/tools/check risk lines it already fetched.
// M5: checkRevokeTx lets any compute-budget instruction through, so it would pass a revoke carrying a 6 SOL
//     priority fee. The route's own tx is fine today (pack uses a fixed price); the guard does not guard that.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { AuthorityType, TOKEN_2022_PROGRAM_ID, ExtensionType, AccountState, MintLayout, getMintLen, createSetAuthorityInstruction } from "@solana/spl-token";
import { checkRevokeTx, dev } from "../../src/dev.js";
import { reading } from "../../src/tools.js";
import { HttpError, body, limited, refuseBlocked, json } from "../../src/http.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const BH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const wallet = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;

// A Token-2022 mint account, wallet = mint and freeze authority, optionally with DefaultAccountState.
function t22Mint(defaultState) {
  const exts = defaultState == null ? [] : [ExtensionType.DefaultAccountState];
  const buf = Buffer.alloc(exts.length ? getMintLen(exts) : 82);
  MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: wallet, supply: 1_000_000n, decimals: 6, isInitialized: true, freezeAuthorityOption: 1, freezeAuthority: wallet }, buf);
  if (exts.length) { buf[165] = 1; buf.writeUInt16LE(ExtensionType.DefaultAccountState, 166); buf.writeUInt16LE(1, 168); buf[170] = defaultState; }
  return buf;
}
const env = { SOLANA_RPC_URL: "https://rpc.test/" };
function chain(mintData) {
  globalThis.fetch = async (url, init) => {
    const { method } = JSON.parse(init.body);
    const result = {
      getAccountInfo: { context: { slot: 1 }, value: { data: [mintData.toString("base64"), "base64"], owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 2_000_000, executable: false, rentEpoch: 0, space: mintData.length } },
      getLatestBlockhash: { context: { slot: 1 }, value: { blockhash: BH, lastValidBlockHeight: 100 } },
      getBalance: { context: { slot: 1 }, value: 1_000_000_000 },
    }[method];
    if (!result) throw new Error("unexpected " + method);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
  };
}
async function revoke(which) {
  const req = new Request("http://x/api/dev/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: wallet.toBase58(), mint: mint.toBase58(), which }) });
  Object.defineProperty(req, "cf", { value: {} });
  try { return await (await dev(req, env, new URL(req.url), { body, limited, refuseBlocked, json })).json(); } catch (e) { return e; }
}

test("M3: revoking freeze on a Token-2022 coin whose new accounts start frozen is refused, or at least warned", async () => {
  chain(t22Mint(AccountState.Frozen));
  const r = await revoke("freeze");
  const refused = r instanceof HttpError && r.status >= 400 && r.status < 500;
  const warned = !(r instanceof Error) && /frozen/i.test(JSON.stringify(r.summary || {}));
  const built = !(r instanceof Error) && checkRevokeTx(r.tx, { wallet, mint, program: TOKEN_2022_PROGRAM_ID, which: "freeze" });
  assert.ok(refused || warned, `the route built a permanent revoke (passes checkRevokeTx: ${built}, summary ${JSON.stringify(r.summary)}) that leaves every new holder account frozen for good, with no refusal or warning`);
});

test("M3 (control): the same coin without frozen-by-default accounts still gets a checked revoke tx", async () => {
  for (const state of [null, AccountState.Initialized]) {
    chain(t22Mint(state));
    const r = await revoke("freeze");
    assert.ok(!(r instanceof Error), String(r?.message));
    assert.equal(checkRevokeTx(r.tx, { wallet, mint, program: TOKEN_2022_PROGRAM_ID, which: "freeze" }), true);
  }
  chain(t22Mint(AccountState.Frozen));
  const m = await revoke("mint"); // the mint authority is unaffected by default-frozen accounts
  assert.ok(!(m instanceof Error), String(m?.message));
});

// Lift checklist() out of the browser file unchanged.
function liftChecklist() {
  const src = readFileSync(new URL("../../public/tools/dev.js", import.meta.url), "utf8");
  const at = src.indexOf("function checklist(");
  assert.ok(at >= 0, "checklist() not found in public/tools/dev.js");
  let i = src.indexOf("{", at), depth = 0;
  for (; i < src.length; i++) { if (src[i] === "{") depth++; else if (src[i] === "}" && --depth === 0) break; }
  return new Function(`${src.slice(at, i + 1)}; return checklist;`)();
}

test("M4: the Launch checklist does not score a coin with a live permanent delegate, pause or 100% fee as all green", () => {
  const checklist = liftChecklist();
  const tok = { metadata: { name: "Coin", symbol: "CN", uri: "https://x/y.json", mutable: false } };
  const coin = { twitter: "https://x.com/coin" };
  const holders = [{ kind: "pool", pct: 60 }, { kind: "wallet", pct: 4 }, { kind: "wallet", pct: 3 }];
  const hostile = {
    "permanent delegate": { permanentDelegate: Keypair.generate().publicKey.toBase58() },
    "transfers paused": { paused: true, pauseAuthority: true },
    "100% transfer fee": { transferFeeBps: 10_000, transferFeeAuthority: true },
    "non-transferable": { nonTransferable: true },
    "new accounts frozen": { defaultFrozen: true },
  };
  for (const [name, ext] of Object.entries(hostile)) {
    const facts = { program: "Token-2022", decimals: 6, supply: "1000000", mintAuthority: null, freezeAuthority: null, ext, holders, creator: null, creatorPct: null, pump: "graduated" };
    const chk = { mint: mint.toBase58(), coin: null, ...facts, lines: reading(facts) };
    assert.ok(chk.lines.some((l) => l.level === "risk"), `control: /api/tools/check flags ${name}`);
    const list = checklist(chk, tok, coin);
    const scored = list.filter((x) => x.state !== "info");
    assert.ok(list.some((x) => x.state === "no"), `${name}: the checklist shows ${scored.filter((x) => x.state === "ok").length} of ${scored.length}, all green`);
  }
});

test("M5: checkRevokeTx refuses a revoke that carries an outsized priority fee", () => {
  const ix = createSetAuthorityInstruction(mint, wallet, AuthorityType.MintTokens, null, [], TOKEN_2022_PROGRAM_ID);
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: wallet, recentBlockhash: BH, instructions: [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 6_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000_000_000 }), // 6,000 CU x 1e12 = 6 SOL
    ix,
  ] }).compileToV0Message());
  const b64 = Buffer.from(tx.serialize()).toString("base64");
  assert.equal(checkRevokeTx(b64, { wallet, mint, program: TOKEN_2022_PROGRAM_ID, which: "mint" }), false, "a 6 SOL priority fee passes the revoke check");
});
