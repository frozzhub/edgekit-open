// Money review 4 (docs/review/MONEY-REVIEW-4.md): T14 custom pair. The launch and claim pages
// (public/tools/launch.js) run unchanged against the real /api/launch routes (src/launch.js). The chain is mainnet
// account bytes captured read-only on 2026-12-03 (fixtures/chain.json: pump Global, QuoteControl, FeeConfig and the
// SNDK, TSLAx, USDC and WSOL mints) plus a few token accounts made here. Nothing touches the network.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// web3.js keeps the globalThis.fetch it finds when it loads, so install a dispatcher before importing it.
const realFetch = globalThis.fetch;
let route = null;
globalThis.fetch = (url, init) => (route ? route(String(url), init) : realFetch(url, init));

const { Keypair, PublicKey, SystemProgram, ComputeBudgetProgram, TransactionInstruction } = await import("@solana/web3.js");
const spl = await import("@solana/spl-token");
const { creatorVaultPda, PUMP_PROGRAM_ID } = await import("@pump-fun/pump-sdk");
const { launch, checkTx, trySerialize } = await import("../../src/launch.js");
const http = await import("../../src/http.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const lib = (() => { const module = { exports: {} }; new Function("module", read("../../public/lib/launch.js"))(module); return module.exports; })();

// ---------- chain ----------
const FIX = JSON.parse(read("./fixtures/chain.json"));
const chain = new Map(Object.entries(FIX.accounts).map(([k, v]) => [k, { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data, "base64") }]));
const SNDK = new PublicKey("SNDKbwMUQvZhnLnxLduradgLHG5KrPuKwpnrkkGRhfH"); // Sandisk (Backpack): ScaledUiAmount multiplier 8 on mainnet today
const TSLAX = new PublicKey("XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const T22 = spl.TOKEN_2022_PROGRAM_ID, TOK = spl.TOKEN_PROGRAM_ID;
const W = Keypair.generate().publicKey, WALLET = W.toBase58();
const HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";

function tokenAccount(key, mint, owner, amount, program) {
  const d = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode({ mint, owner, amount: BigInt(amount), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  chain.set(key.toBase58(), { owner: program.toBase58(), lamports: 2_039_280, data: program.equals(T22) ? Buffer.concat([d, Buffer.from([2])]) : d });
}
function splMint(key, decimals) {
  const d = Buffer.alloc(spl.MINT_SIZE);
  spl.MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 1_000_000_000_000n, decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d);
  chain.set(key.toBase58(), { owner: TOK.toBase58(), lamports: 1_461_600, data: d });
}
const ata = (mint, owner, program) => spl.getAssociatedTokenAddressSync(mint, owner, true, program);
tokenAccount(ata(SNDK, W, T22), SNDK, W, 1_000_000, T22); // 1.000000 raw = 8 SNDK as wallets and the RPC show it
tokenAccount(ata(USDC, W, TOK), USDC, W, 10_000_000, TOK); // 10 USDC
tokenAccount(ata(SNDK, creatorVaultPda(W), T22), SNDK, creatorVaultPda(W), 1_000_000, T22); // creator fees: 8 SNDK as wallets show it
// A pump.fun coin the user pairs with by pasting its address (pump accepts any eligible pump coin; it's on no list).
const PCOIN = Keypair.generate().publicKey;
splMint(PCOIN, 6);
tokenAccount(ata(PCOIN, creatorVaultPda(W), TOK), PCOIN, creatorVaultPda(W), 5_000_000, TOK); // 5 PCOIN of creator fees waiting

const BAL = 5_000_000_000;
const info = (k) => { const a = chain.get(k); return a ? { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner, rentEpoch: 0, space: a.data.length } : null; };
const ctx = (value) => ({ context: { slot: FIX.slot }, value });
const rpc = {
  getAccountInfo: ([k]) => ctx(info(k)),
  getMultipleAccounts: ([ks]) => ctx(ks.map(info)),
  getBalance: () => ctx(BAL),
  getLatestBlockhash: () => ctx({ blockhash: HASH, lastValidBlockHeight: 1_000 }),
  getMinimumBalanceForRentExemption: ([n]) => 890_880 + n * 6_960,
  getEpochInfo: () => ({ absoluteSlot: FIX.slot, blockHeight: 1, epoch: 1_100, slotIndex: 0, slotsInEpoch: 432_000, transactionCount: 0 }),
  simulateTransaction: () => ctx({ err: null, logs: [], unitsConsumed: 150_000, accounts: [{ lamports: BAL - 30_000_000, owner: SystemProgram.programId.toBase58(), data: ["", "base64"], executable: false, rentEpoch: 0 }] }),
};
const MEDIA_ID = "abcdefghijklmnop";
route = async (url, init) => {
  if (url.startsWith("https://rpc.test")) {
    const { id, method, params } = JSON.parse(init.body);
    if (!rpc[method]) throw new Error(`unexpected rpc ${method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: rpc[method](params) }), { headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://api.jup.ag/")) return new Response("{}", { status: 429 }); // keyless Jupiter: names fall back to chain
  if (url === "/api/launch/media") { media.set(MEDIA_ID, { httpMetadata: { contentType: "image/png" } }); return new Response(JSON.stringify({ image: `${ORIGIN}/m/${MEDIA_ID}` })); }
  throw new Error(`unexpected fetch ${url}`);
};

// ---------- server (the real routes) ----------
const ORIGIN = "https://basket.test";
const media = new Map();
const env = {
  SOLANA_RPC_URL: "https://rpc.test/",
  MEDIA: {
    get: async (id) => media.get(id) || null, head: async (id) => media.get(id) || null,
    put: async (id, v, o) => { const s = typeof v === "string" ? v : ""; media.set(id, { httpMetadata: o.httpMetadata, json: async () => JSON.parse(s) }); },
  },
};
const overrides = new Map(), log = [];
async function server(path, init = {}) {
  const b = init.body ? JSON.parse(init.body) : null, key = path.split("?")[0];
  const entry = { path, body: b, res: null };
  log.push(entry);
  if (overrides.has(key)) return (entry.res = await overrides.get(key)(b, path));
  const req = new Request(ORIGIN + path, init.body ? { method: "POST", headers: { "content-type": "application/json" }, body: init.body } : {});
  let res;
  try { res = await launch(req, env, new URL(req.url), { body: http.body, limited: http.limited, refuseBlocked: http.refuseBlocked, json: http.json }); }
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
const el = () => ({ innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, className: "", dataset: {}, style: {}, files: [], classList: { toggle() {}, add() {}, remove() {} }, focus() {}, querySelectorAll: () => [], querySelector: () => null, append() {} });
let cur = null; // { root, els }
const $ = (sel) => { if (!cur.els.has(sel)) cur.els.set(sel, el()); return cur.els.get(sel); };
const mem = new Map();
const store = { get: (k, d) => (mem.has(k) ? JSON.parse(mem.get(k)) : d), set: (k, v) => mem.set(k, JSON.stringify(v)) };
const localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const ui = { confirms: [], toasts: [], fails: [], sends: [], confirmAnswer: true, busy: null };
// What a wallet RPC answers for getTokenAccountsByOwner (jsonParsed): uiAmount is scaled by the mint's multiplier.
const walletView = { [SNDK.toBase58()]: { amount: "1000000", decimals: 6, uiAmount: 8, uiAmountString: "8" }, [USDC.toBase58()]: { amount: "10000000", decimals: 6, uiAmount: 10, uiAmountString: "10" } };
const tools = new Map();
const B = {
  $, esc, icon: () => "", fmt, toRaw, store,
  tool: (d) => tools.set(d.id, d),
  api: (p) => server(p), post: (p, b) => server(p, { method: "POST", body: JSON.stringify(b || {}) }),
  rpc: async (method, params) => {
    if (method === "getBalance") return { value: BAL };
    if (method === "getTokenAccountsByOwner") { const t = walletView[params[1].mint]; return { value: t ? [{ account: { data: { parsed: { info: { mint: params[1].mint, tokenAmount: t } } } } }] : [] }; }
    throw new Error(`unexpected browser rpc ${method}`);
  },
  alive: (root) => root === cur?.root, // a page lives until the next tool opens, as with the router
  config: async () => {}, cfg: { blocked: false }, blockedNotice: () => "", connect: async () => {},
  toast: (t, k) => ui.toasts.push([t, k]), fail: (e) => ui.fails.push(e),
  confirm: async (o) => { ui.confirms.push(o); return ui.confirmAnswer; },
  busy: (btn, fn) => (ui.busy = fn(() => {})),
  sendSigned: async (b64) => { const next = ui.sends.shift(); if (!next) throw new Error("unexpected send"); return next(b64); },
  avatar: () => "", copyBtn: (t) => esc(t), solscan: (s) => `https://solscan.io/tx/${s}`, render: () => {},
  needWallet: () => WALLET, skeleton: () => "",
};
const wallet = {
  address: WALLET, connect: async () => {}, cancelled: () => false,
  signAll: async (txs) => txs, // the test wallet returns what it was given (no signatures needed: nothing is broadcast)
  fromB64: (b) => Uint8Array.from(Buffer.from(b, "base64")), toB64: (u) => Buffer.from(u).toString("base64"),
};
const window = { B, wallet, LaunchLib: lib, localStorage, addEventListener() {}, removeEventListener() {} };
const document = { getElementById: () => null, createElement: () => ({}), head: { append() {} } };
new Function("window", "document", "URL", "fetch", "localStorage", read("../../public/tools/launch.js"))(window, document, { createObjectURL: () => "blob:x" }, globalThis.fetch, localStorage);

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function openTool(id) {
  cur = { root: el(), els: new Map() };
  tools.get(id).render(cur.root);
  await settle(50);
}
const click = (m) => $("#lnPairs").onclick({ target: { closest: () => ({ dataset: { m } }) } });
async function submit({ name = "Dog", symbol = "DOG", buy = "" } = {}) {
  $("#lnName").value = name; $("#lnSym").value = symbol; $("#lnBuy").value = buy;
  $("#lnFile").files = [{ type: "image/png", size: 100 }]; $("#lnFile").onchange();
  $("#lnForm").onsubmit({ preventDefault() {} });
  await ui.busy;
}
const lastSent = (path) => [...log].reverse().find((e) => e.path.startsWith(path));
function reset() { log.length = 0; overrides.clear(); ui.confirms.length = 0; ui.toasts.length = 0; ui.fails.length = 0; ui.sends.length = 0; ui.confirmAnswer = true; }

// A pasted pump coin as /api/launch/quote-mint answers for it, and a create the page can mint-sign.
function pastedPumpCoin(mint, extra = {}) {
  overrides.set("/api/launch/quote-mint", async () => ({ ok: true, mint: mint.toBase58(), symbol: "TSLAx", name: "Tesla xStock", icon: null, decimals: 6, program: TOK.toBase58(), stock: true, source: "pumpCoin", ...extra }));
  overrides.set("/api/launch/build", async (b) => {
    const createTx = trySerialize([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), new TransactionInstruction({ programId: PUMP_PROGRAM_ID, keys: [{ pubkey: new PublicKey(b.mint), isSigner: true, isWritable: true }, { pubkey: W, isSigner: true, isWritable: true }], data: Buffer.alloc(8) })], b.wallet, HASH);
    return { createTx, buyTx: null, feeShareTx: null, problem: null, summary: { name: b.name, symbol: b.symbol, uri: b.uri, mint: b.mint, quote: { mint: b.quoteMint, decimals: 6, program: TOK.toBase58(), source: "pumpCoin" }, devBuyAmount: "0", devBuyCapAmount: "0", tokens: "0", supply: "1000000000000000", costLamports: "20000000", feeShares: null } };
  });
}
async function paste(mint) {
  $("#lnPairQ").value = mint.toBase58();
  $("#lnPairQ").oninput();
  await settle(400); // checkCA waits 250 ms
}
async function pastePair(mint) { await paste(mint); click(mint.toBase58()); await settle(50); }
// Each new page ends the last one (B.alive), which stops its timers; the last page is ended here.
after(async () => { cur = { root: el(), els: new Map() }; await settle(700); });

// ---------- B1: ScaledUiAmount ----------
// SNDK's mint carries ScaledUiAmountConfig with multiplier 8 (in force; OURA 2, OPENAI 1.486, ~25 more above 1 in
// pump's list today). Wallets, explorers and the RPC's own uiAmount show raw x 8 / 10^6. The page reads and writes
// raw / 10^6, so it shows an eighth of what the user holds, and a typed "1 SNDK" spends 8 SNDK as the wallet shows it.
test("B1: the SNDK balance on the launch page matches what the wallet and RPC show (8, not 1)", async () => {
  reset();
  await openTool("create");
  click(SNDK.toBase58());
  await settle(50);
  const shown = $("#lnBal").textContent;
  assert.match(shown, /SNDK/, `balance label: "${shown}"`);
  assert.match(shown, /\b8\b/, `the wallet holds 8 SNDK (RPC uiAmountString "8"); the page says "${shown}"`);
});

test("B1: a dev buy typed as 1 SNDK spends at most 1 SNDK as the wallet counts it (125000 raw), not 8", async () => {
  reset();
  ui.confirmAnswer = false; // stop at the confirm: only the amount sent to /build matters here
  await openTool("create");
  click(SNDK.toBase58());
  await settle(50);
  await submit({ buy: "1" });
  const build = lastSent("/api/launch/build");
  assert.ok(build, `no build request; toasts ${JSON.stringify(ui.toasts)} fails ${ui.fails.map((e) => e.message)}`);
  assert.equal(build.body.quoteMint, SNDK.toBase58());
  assert.ok(BigInt(build.body.devBuyAmount) <= 125_000n, `typed "1 SNDK" sent devBuyAmount ${build.body.devBuyAmount} raw = ${Number(build.body.devBuyAmount) * 8 / 1e6} SNDK as the wallet shows it`);
});

test("B1: the claim page shows SNDK creator fees as the wallet will (8 SNDK), not raw/decimals (1)", async () => {
  reset();
  await openTool("claim");
  await settle(50);
  const html = $("#clBody").innerHTML;
  assert.ok(lastSent("/api/launch/claim")?.res?.tokens?.some((t) => t.mint === SNDK.toBase58()), "claim response lists SNDK");
  assert.match(html, /\b8(\.0+)? SNDK/, "the vault holds 1000000 raw SNDK = 8 SNDK in every wallet");
});

// ---------- S1: claim misses pump-coin pairs ----------
// T14 lets a user pair with any eligible pump coin by pasting its address. The SDK's all-quotes balance and collect
// only cover Global + QuoteControl mints; its docs say pump-coin and de-listed quotes must be passed as
// extraQuoteMints. The claim route passes none, so those fees never show and are never claimed here.
test("S1: after launching a coin paired with a pump coin from this page, the claim page shows that coin's creator fees", async () => {
  reset();
  pastedPumpCoin(PCOIN);
  await openTool("create");
  await pastePair(PCOIN);
  ui.sends.push(async () => "SIG_CREATE");
  await submit();
  assert.ok(ui.toasts.some(([t, k]) => k === "ok" && /live/.test(t)), `launch did not finish: fails ${ui.fails.map((e) => e.message)}`);
  overrides.clear();
  await openTool("claim");
  await settle(50);
  const res = lastSent("/api/launch/claim")?.res;
  assert.ok(res, "claim was read");
  assert.ok(res.tokens.some((t) => t.mint === PCOIN.toBase58() && t.total === "5000000"), `5 PCOIN sit in the creator vault; the claim page lists ${JSON.stringify(res.tokens.map((t) => t.symbol))}`);
});

// ---------- S2: unknown dev-buy outcome ----------
// sendSigned marks a send with no answer after ~70 s as .unknown ("never show that as a failure to retry"). The page
// takes only err.message and paints "Didn't go through", so the user buys again from the coin page and may buy twice.
test("S2: a dev buy whose send has no answer yet is not shown as failed", async () => {
  reset();
  await openTool("create");
  click(USDC.toBase58());
  await settle(50);
  ui.sends.push(async () => "SIG_CREATE");
  ui.sends.push(async (b64) => { throw Object.assign(new Error("Not confirmed yet. Check your wallet's activity before trying again."), { signature: "SIG_BUY", unknown: true }); });
  await submit({ buy: "5" });
  const build = lastSent("/api/launch/build")?.res;
  assert.ok(build?.buyTx, `USDC dev buy should be a second tx; fails ${ui.fails.map((e) => e.message)} toasts ${JSON.stringify(ui.toasts)}`);
  assert.equal(lastSent("/api/launch/check")?.res?.problem, null, "the buy passed /check and was sent");
  const html = cur.root.innerHTML;
  assert.match(html, /Coin launched/, "done screen shown");
  assert.doesNotMatch(html, /Didn't go through/, "an unknown outcome is shown as a failure, inviting a second buy");
});

// ---------- S3: a permanent pair confirmed by ticker and icon only ----------
// Any pump coin can carry the name "Tesla xStock" and ticker "TSLAx". Pasting its address puts it beside the real
// TSLAx chip with the same label, and the launch confirm (the last check before a permanent pair) shows only the
// ticker and icon.
test("S3: the launch confirm names the pair token's address for a pasted pump coin", async () => {
  reset();
  const fake = Keypair.generate().publicKey;
  pastedPumpCoin(fake);
  ui.confirmAnswer = false;
  await openTool("create");
  click(TSLAX.toBase58());
  await settle(50);
  await paste(fake);
  assert.equal(($("#lnPairs").innerHTML.match(/<b>TSLAx<\/b>/g) || []).length, 2, "two chips side by side both read TSLAx (control)");
  click(fake.toBase58());
  await settle(50);
  await submit();
  const c = ui.confirms[0];
  assert.ok(c, `no confirm; fails ${ui.fails.map((e) => e.message)}`);
  const a = fake.toBase58();
  assert.ok(c.body.includes(a) || c.body.includes(fmt.short(a)), "confirm shows only the ticker TSLAx and icon; the address it pairs with (permanently) is not shown");
});

// ---------- S4: pasting a token address starts a request loop ----------
// checkCA's answer calls paintPairs, and paintPairs calls checkCA again whenever the search box holds an address
// that is not in pump's list (s.found is never in that list). So one pasted CA asks /api/launch/quote-mint every
// ~250 ms (5-15 RPC calls each) until the route answers 429, and the 429 then also refuses the user's own dev-buy
// quotes (same "launch-quote" bucket) for up to a minute. Any later paintPairs (tapping the chip) starts it again.
test("S4: pasting a token address asks pump about it once, not in a loop", async () => {
  reset();
  pastedPumpCoin(PCOIN);
  await openTool("create");
  await paste(PCOIN);
  await settle(1_500);
  const asks = log.filter((e) => e.path.startsWith("/api/launch/quote-mint")).length;
  assert.ok(asks <= 2, `${asks} quote-mint requests in about 2 s for one paste`);
});

// ---------- N1: checkTx allowlist ----------
// checkTx allows System and both Token programs at the top level without reading the instruction, so a tx that
// pays a stranger, or approves a stranger over a token account, passes. Nothing we build does this today; the
// guard is looser than its comment ("every program a tx we build may call") suggests.
test("N1: checkTx refuses a System transfer or a token approve to someone else", () => {
  const stranger = Keypair.generate().publicKey;
  const pay = trySerialize([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), SystemProgram.transfer({ fromPubkey: W, toPubkey: stranger, lamports: 1_000_000_000 })], WALLET, HASH);
  const approve = trySerialize([spl.createApproveInstruction(ata(USDC, W, TOK), stranger, W, 10_000_000n)], WALLET, HASH);
  assert.throws(() => checkTx(pay, WALLET), "a 1 SOL transfer to a stranger passes checkTx");
  assert.throws(() => checkTx(approve, WALLET), "a USDC approve to a stranger passes checkTx");
});
