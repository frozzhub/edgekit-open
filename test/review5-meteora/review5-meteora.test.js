// Money review 5, Meteora DAMM v2 (docs/review/MONEY-REVIEW-5-METEORA.md). The launch and claim pages
// (public/tools/meteora.js) run unchanged, with a stub DOM, against the real /api/meteora routes (src/meteora.js).
// The chain is a stub: USDC's mint bytes are the mainnet capture in ../review4/fixtures/chain.json (read only), plus
// token accounts made here. Nothing touches the network.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// web3.js keeps the globalThis.fetch it finds when it loads, so install a dispatcher before importing it.
const realFetch = globalThis.fetch;
let route = null;
globalThis.fetch = (url, init) => (route ? route(String(url), init) : realFetch(url, init));

const { Keypair, PublicKey, SystemProgram, Connection } = await import("@solana/web3.js");
const spl = await import("@solana/spl-token");
const SDK = await import("@meteora-ag/cp-amm-sdk");
const M = await import("../../src/meteora.js");
const { trySerialize } = await import("../../src/launch.js");
const http = await import("../../src/http.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const lib = (() => { const module = { exports: {} }; new Function("module", read("../../public/lib/launch.js"))(module); return module.exports; })();

// ---------- chain ----------
const FIX = JSON.parse(read("../review4/fixtures/chain.json"));
const chain = new Map();
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), SOL = "So11111111111111111111111111111111111111112";
for (const k of [USDC.toBase58()]) { const v = FIX.accounts[k]; chain.set(k, { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data, "base64") }); }
const TOK = spl.TOKEN_PROGRAM_ID;
const W = Keypair.generate().publicKey, WALLET = W.toBase58();
const HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
function tokenAccount(key, mint, owner, amount, program = TOK) {
  const d = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode({ mint, owner, amount: BigInt(amount), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  chain.set(key.toBase58(), { owner: program.toBase58(), lamports: 2_039_280, data: d });
}
tokenAccount(spl.getAssociatedTokenAddressSync(USDC, W, true), USDC, W, 50_000_000); // 50 USDC
// A token the user pastes as the quote (8 decimals, like a wrapped BTC).
const XBTC = Keypair.generate().publicKey;
{ const d = Buffer.alloc(spl.MINT_SIZE); spl.MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 10n ** 15n, decimals: 8, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d); chain.set(XBTC.toBase58(), { owner: TOK.toBase58(), lamports: 1_461_600, data: d }); }
tokenAccount(spl.getAssociatedTokenAddressSync(XBTC, W, true), XBTC, W, 100_000_000); // 1 XBTC

const sim = { bal: 5_000_000_000, cost: 15_000_000 }; // wallet lamports; what the simulated tx spends
const info = (k) => { const a = chain.get(k); return a ? { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner, rentEpoch: 0, space: a.data.length } : null; };
const ctx = (value) => ({ context: { slot: FIX.slot }, value });
const rpc = {
  getMultipleAccounts: ([ks]) => ctx(ks.map(info)),
  getAccountInfo: ([k]) => ctx(info(k)),
  getBalance: () => ctx(sim.bal),
  getSlot: () => FIX.slot,
  getLatestBlockhash: () => ctx({ blockhash: HASH, lastValidBlockHeight: 1_000 }),
  simulateTransaction: () => ctx({ err: null, logs: [], unitsConsumed: 120_000, accounts: [{ lamports: sim.bal - sim.cost, owner: SystemProgram.programId.toBase58(), data: ["", "base64"], executable: false, rentEpoch: 0 }] }),
};
const ORIGIN = "https://basket.test", MEDIA_ID = "abcdefghijklmnop", META_ID = "metadata12345678";
const media = new Map();
route = async (url, init) => {
  if (url.startsWith("https://rpc.test")) {
    const { id, method, params } = JSON.parse(init.body);
    if (!rpc[method]) throw new Error(`unexpected rpc ${method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: rpc[method](params) }), { headers: { "content-type": "application/json" } });
  }
  if (url === "/api/launch/media") { media.set(MEDIA_ID, { httpMetadata: { contentType: "image/png" } }); return new Response(JSON.stringify({ image: `${ORIGIN}/m/${MEDIA_ID}` })); }
  throw new Error(`unexpected fetch ${url}`);
};

// ---------- server (the real routes) ----------
const env = { SOLANA_RPC_URL: "https://rpc.test/", MEDIA: { get: async (id) => media.get(id) || null } };
const overrides = new Map(), log = [];
async function server(path, init = {}) {
  const b = init.body ? JSON.parse(init.body) : null, key = path.split("?")[0];
  const entry = { path, body: b, res: null };
  log.push(entry);
  if (overrides.has(key)) return (entry.res = await overrides.get(key)(b, path));
  if (key === "/api/launch/metadata") { // the shared R2 metadata route, as it stores what it was given
    const s = JSON.stringify(b);
    media.set(META_ID, { httpMetadata: { contentType: "application/json" }, json: async () => JSON.parse(s) });
    return (entry.res = { uri: `${ORIGIN}/m/${META_ID}` });
  }
  const req = new Request(ORIGIN + path, init.body ? { method: "POST", headers: { "content-type": "application/json" }, body: init.body } : {});
  let res;
  try { res = await M.meteora(req, env, new URL(req.url), { body: http.body, limited: http.limited, refuseBlocked: http.refuseBlocked, json: http.json }); }
  catch (e) { if (!(e instanceof http.HttpError)) throw e; res = http.json({ error: e.message }, e.status); }
  const d = await res.json();
  entry.res = d;
  if (!res.ok) throw Object.assign(new Error(d.error), { status: res.status });
  return d;
}

// ---------- browser (the real tool file, a stub DOM) ----------
const appSrc = read("../../public/app.js");
const { fmt, toRaw } = new Function(`${appSrc.slice(appSrc.indexOf("// ---------- formatting ----------"), appSrc.indexOf("// ---------- network ----------"))}; return { fmt, toRaw };`)();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const el = () => ({ innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, checked: false, className: "", dataset: {}, style: { setProperty() {} }, files: [], classList: { toggle() {}, add() {}, remove() {} }, focus() {}, setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [], querySelector: () => null, append() {} });
let cur = null; // { root, els }
const $ = (sel) => { if (!cur.els.has(sel)) cur.els.set(sel, el()); return cur.els.get(sel); };
const ui = { confirms: [], toasts: [], fails: [], sends: [], confirmAnswer: true, busy: null };
const tools = new Map();
const B = {
  $, esc, icon: () => "", fmt, toRaw,
  tool: (d) => tools.set(d.id, d),
  api: (p) => server(p), post: (p, b) => server(p, { method: "POST", body: JSON.stringify(b || {}) }),
  rpc: async (method, params) => {
    if (method === "getBalance") return { value: sim.bal };
    if (method === "getTokenAccountsByOwner") return { value: [] };
    throw new Error(`unexpected browser rpc ${method}`);
  },
  alive: (root) => root === cur?.root,
  config: async () => {}, cfg: { blocked: false }, blockedNotice: () => "", connect: async () => {},
  toast: (t, k) => ui.toasts.push([t, k]), fail: (e) => ui.fails.push(e),
  confirm: async (o) => { ui.confirms.push(o); return ui.confirmAnswer; },
  busy: (btn, fn) => (ui.busy = fn(() => {})),
  sendSigned: async (b64) => { const next = ui.sends.shift(); if (!next) throw new Error("unexpected send"); return next(b64); },
  watch: () => new Promise(() => {}),
  copyBtn: (t) => esc(t), solscan: (s) => `https://solscan.io/tx/${s}`,
  needWallet: () => WALLET, skeleton: () => "",
};
const wallet = {
  address: WALLET, connect: async () => {}, cancelled: () => false,
  signAll: async (txs) => txs, // returns what it was given: nothing here is broadcast
  fromB64: (b) => Uint8Array.from(Buffer.from(b, "base64")), toB64: (u) => Buffer.from(u).toString("base64"),
};
const window = { B, wallet, LaunchLib: lib, addEventListener() {}, removeEventListener() {} };
const document = { getElementById: () => null, createElement: () => ({}), head: { append() {} } };
new Function("window", "document", "URL", "fetch", read("../../public/tools/meteora.js"))(window, document, { createObjectURL: () => "blob:x" }, globalThis.fetch);

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function openTool(id, arg) {
  cur = { root: el(), els: new Map() };
  tools.get(id).render(cur.root, arg);
  // The form's HTML defaults (the stub DOM has no HTML).
  for (const [k, v] of Object.entries({ mtSupply: "1000000000", mtDec: "6", mtFee: "1", mtEndFee: "0.25", mtSteps: "10", mtStep: "6", mtMult: "10", mtExp: "24", mtDynMove: "15", mtComp: "50" })) $(`#${k}`).value = v;
  $("#mtFull").checked = true; $("#mtRevoke").checked = true;
  await settle(400); // the two browser keys (WebCrypto Ed25519; the first one in a process is slow)
}
const seg = (id, v) => $(`#${id}`).onclick({ target: { closest: () => ({ dataset: { v } }) } });
const chip = (m) => $("#mtQuotes").onclick({ target: { closest: () => ({ dataset: { m } }) } });
function fillNewCoin({ coins = "1000000000", quote = "" } = {}) {
  $("#mtName").value = "Dog Coin"; $("#mtSym").value = "DOG";
  $("#mtFile").files = [{ type: "image/png", size: 100 }]; $("#mtFile").onchange();
  $("#mtAmt").value = coins; $("#mtAmt").dataset.touched = "1";
  if (quote) { seg("mtStart", "both"); $("#mtQAmt").value = quote; } else $("#mtPrice").value = "0.0000001";
}
const submit = () => $("#mtForm").onsubmit({ preventDefault() {} });
const lastSent = (path) => [...log].reverse().find((e) => e.path.startsWith(path));
function reset() { log.length = 0; overrides.clear(); ui.confirms.length = 0; ui.toasts.length = 0; ui.fails.length = 0; ui.sends.length = 0; ui.confirmAnswer = true; sim.bal = 5_000_000_000; sim.cost = 15_000_000; }
after(async () => { cur = { root: el(), els: new Map() }; await settle(500); });

// ---------- B1: the confirm reads the live form, not what was built ----------
// read() captures the quote before the first await, and /build makes the pool tx for that quote. The confirm then
// takes `quote = s.quote`, the form's state at that moment. Any quote change while the image uploads, the details
// save and /build runs (a chip tap, or a pasted quote address whose lookup answers in that window) makes the confirm
// name a different quote token, with its address, unit and decimals, than the pool tx the wallet then signs.
test("B1: the launch confirm names the quote the pool tx is built with, even if the form changed during the build", async () => {
  reset();
  ui.confirmAnswer = false; // stop at the confirm: what it says is the point
  await openTool("meteora");
  fillNewCoin({ quote: "1" }); // coins + 1 SOL
  submit();
  chip(USDC.toBase58()); // the user taps USDC while it says "Checking…"
  await ui.busy;
  const build = lastSent("/api/meteora/build");
  assert.ok(build?.res?.poolTx, `no build; fails ${ui.fails.map((e) => e.message)} toasts ${JSON.stringify(ui.toasts)}`);
  assert.equal(build.body.quoteMint, SOL, "control: the pool tx is a SOL pool with 1 SOL (1000000000 lamports) in it");
  assert.equal(build.res.summary.tokenB, "1000000000");
  const c = ui.confirms[0];
  assert.ok(c, "no confirm shown");
  const quoteLine = c.body.match(/<span>Quote token<\/span><span class="num">([^<]*)/)?.[1]?.trim();
  const putIn = c.body.match(/<span>You put in<\/span><span class="num">([^<]*)/)?.[1]?.trim();
  assert.equal(quoteLine, "SOL", `confirm says the quote is "${quoteLine}" and you put in "${putIn}"; the tx it approves is a SOL pool taking 1 SOL`);
});

// The same, the natural way: paste a quote token's address and press Launch straight away. read() takes SOL (the
// lookup hasn't answered), the lookup answers during the upload/build and swaps s.quote, and the confirm then
// offers a pool against the pasted token, with its address, while the pool tx is a SOL pool at the typed number.
test("B1: pasting a quote address and pressing Launch at once: the confirm and the pool tx agree on the quote", async () => {
  reset();
  ui.confirmAnswer = false;
  await openTool("meteora");
  fillNewCoin(); // coins only, start price 0.0000001 (meant in the pasted token)
  $("#mtQuoteQ").value = XBTC.toBase58(); $("#mtQuoteQ").oninput();
  submit();
  await ui.busy;
  const build = lastSent("/api/meteora/build");
  assert.ok(build?.res?.poolTx, `no build; fails ${ui.fails.map((e) => e.message)}`);
  const c = ui.confirms[0];
  assert.ok(c, "no confirm shown");
  const quoteLine = c.body.match(/<span>Quote token<\/span><span class="num">([^<]*)/)?.[1]?.trim();
  const price = c.body.match(/<span>Start price<\/span><span class="num">([^<]*)/)?.[1]?.trim();
  assert.ok(!c.body.includes(XBTC.toBase58()) || build.body.quoteMint === XBTC.toBase58(), `confirm: quote "${quoteLine}" (with the pasted token's address), start price "${price}"; the pool tx it approves is quoted in ${build.body.quoteMint === SOL ? "SOL" : build.body.quoteMint}`);
});

// ---------- N1: guard gaps in checkTx ----------
// checkTx("claim") checks the program and the discriminator, not where the claimed fees go. The SDK's own
// claimPositionFee takes a `receiver`; with it (or any builder change) the fees of a non-SOL pair go to another
// wallet and the tx still passes. We pass no receiver today.
test("N1: checkTx refuses a claim tx that pays the fees to another wallet", async () => {
  const cp = new SDK.CpAmm(new Connection("http://127.0.0.1:1"));
  const pool = Keypair.generate().publicKey, nft = Keypair.generate().publicKey, A = Keypair.generate().publicKey, stranger = Keypair.generate().publicKey;
  const tx = await cp.claimPositionFee({ owner: W, receiver: stranger, position: SDK.derivePositionAddress(nft), pool, positionNftAccount: SDK.derivePositionNftAccount(nft), tokenAMint: A, tokenBMint: USDC, tokenAVault: SDK.deriveTokenVaultAddress(A, pool), tokenBVault: SDK.deriveTokenVaultAddress(USDC, pool), tokenAProgram: TOK, tokenBProgram: TOK });
  const b64 = trySerialize(tx.instructions, WALLET, HASH);
  const claimIx = tx.instructions.find((ix) => ix.programId.equals(SDK.CP_AMM_PROGRAM_ID));
  assert.ok(claimIx.keys[3].pubkey.equals(spl.getAssociatedTokenAddressSync(A, stranger, true)), "control: the claim's token A account is the stranger's");
  assert.throws(() => M.checkTx(b64, WALLET, "claim"), "a claim paying a stranger passes checkTx");
});

// checkTx("token") lets MintTo go to any account and lets InitializeMint2 set any freeze authority, so a builder
// change that mints part of the supply to someone else, or keeps a freeze authority, passes.
test("N1: checkTx refuses a token tx that mints to another wallet or sets a freeze authority", () => {
  const mint = Keypair.generate().publicKey, stranger = Keypair.generate().publicKey, m = mint.toBase58();
  const args = { wallet: WALLET, mint: m, t22: false, decimals: 6, supply: 10n ** 15n, name: "Dog Coin", symbol: "DOG", uri: `${ORIGIN}/m/${META_ID}`, revokeMint: true, mutable: false };
  const ixs = M.tokenIxs(args);
  const theirs = spl.getAssociatedTokenAddressSync(mint, stranger);
  const skim = [...ixs.slice(0, -1), spl.createAssociatedTokenAccountIdempotentInstruction(W, theirs, stranger, mint), spl.createMintToInstruction(mint, theirs, W, 10n ** 14n), ixs.at(-1)];
  assert.throws(() => M.checkTx(trySerialize(skim, WALLET, HASH), WALLET, "token", [m]), "minting 10% of the supply to a stranger passes checkTx");
  const freeze = ixs.map((ix) => (ix.programId.equals(TOK) && ix.data[0] === 20 ? spl.createInitializeMint2Instruction(mint, 6, W, stranger) : ix));
  assert.throws(() => M.checkTx(trySerialize(freeze, WALLET, HASH), WALLET, "token", [m]), "a mint with a stranger as freeze authority passes checkTx");
});

// ---------- N2: a new coin with a non-SOL quote: no SOL check for the pool ----------
// For SOL-quoted new coins /build checks the wallet holds the token tx's cost + the deposit + a 0.03 SOL margin for
// the pool's rent. For any other quote it checks nothing, so a wallet with enough SOL for the coin but not for the
// pool's accounts (about 0.02 SOL) gets "problem: null", makes the coin, and only then hears the pool can't be paid.
test("N2: a USDC-quoted new coin is refused up front when the wallet can't pay the pool's rent", async () => {
  reset();
  sim.bal = 20_000_000; sim.cost = 15_000_000; // 0.02 SOL; the coin costs 0.015, the pool ~0.017-0.022 more
  ui.confirmAnswer = false;
  await openTool("meteora");
  chip(USDC.toBase58());
  fillNewCoin();
  submit();
  await ui.busy;
  const build = lastSent("/api/meteora/build");
  assert.ok(build?.res?.tokenTx, `no build; fails ${ui.fails.map((e) => e.message)}`);
  assert.equal(build.body.quoteMint, USDC.toBase58());
  assert.ok(build.res.problem, `wallet holds 0.02 SOL, the coin alone costs 0.015 SOL and the pool needs ~0.02 more; /build said problem ${build.res.problem}`);
});

// ---------- N3: a coin whose create has no answer yet: its address is never shown ----------
// The token tx goes out, sendSigned answers .unknown, and the page only toasts "Not confirmed yet". The form stays,
// the signed pool tx is dropped, and nothing on screen names the coin address that may now be live, which the user
// needs for "Coin I have" if it lands.
test("N3: when the coin's create has no answer yet, the page shows the coin address it may have made", async () => {
  reset();
  await openTool("meteora");
  fillNewCoin();
  ui.sends.push(async (b64) => { throw Object.assign(new Error("Not confirmed yet. Check your wallet's activity before trying again."), { signature: "SIG_TOKEN", unknown: true }); });
  submit();
  await ui.busy;
  const build = lastSent("/api/meteora/build");
  assert.ok(build?.res?.tokenTx, `no build; fails ${ui.fails.map((e) => e.message)}`);
  const mint = build.body.mint;
  const said = [...ui.toasts.map(([t]) => t), ...ui.fails.map((e) => e.message)].join(" | ");
  const onScreen = cur.root.innerHTML + " " + said;
  assert.ok(onScreen.includes(mint) || onScreen.includes(fmt.short(mint)), `the coin ${mint} may be live; the form is still up and the page says only: "${said}"`);
});

// ---------- N4: claim rows for a pool this site can't read ----------
// /positions sends feeAShown/symbolA null when a pool token can't be read (e.g. a Token-2022 transfer-fee coin made on
// Meteora). The claim page prints them as text.
test("N4: the claim page never prints 'null' for a position whose token can't be read", async () => {
  reset();
  overrides.set("/api/meteora/positions", async () => ({ positions: [{ position: "P1", nftAccount: "N1", pool: "POOL", mintA: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", mintB: SOL, symbolA: null, symbolB: "SOL", feeA: "5000000", feeB: "1000", feeAShown: null, feeBShown: "0.000001", locked: false, readable: false }] }));
  cur = { root: el(), els: new Map() };
  tools.get("meteora-claim").render(cur.root);
  await settle(50);
  const html = $("#mcBody").innerHTML;
  assert.match(html, /AAAA/, "control: the row is shown");
  assert.doesNotMatch(html, /null/, "fee text reads 'null null + 0.000001 SOL'");
});
