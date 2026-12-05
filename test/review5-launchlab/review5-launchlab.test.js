// Money review 5 (docs/review/MONEY-REVIEW-5-LAUNCHLAB.md): T15 Raydium LaunchLab. The launch page
// (public/tools/launchlab.js) runs unchanged against the real /api/launchlab routes (src/launchlab.js) and the real
// /api/launch/metadata route. The chain is mainnet account bytes captured read-only on 2026-12-04
// (fixtures/chain.json: the Raydium and LetsBonk platform configs, their CPMM configs, the SOL and USD1 LaunchLab
// configs and mints, and one pair mint with a 3% Token-2022 transfer fee and its config). Nothing touches the network.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// web3.js keeps the globalThis.fetch it finds when it loads, so install a dispatcher before importing it.
const realFetch = globalThis.fetch;
let route = null;
globalThis.fetch = (url, init) => (route ? route(String(url), init) : realFetch(url, init));

const { Keypair, PublicKey, SystemProgram, ComputeBudgetProgram, Transaction } = await import("@solana/web3.js");
const spl = await import("@solana/spl-token");
const SDK = await import("@raydium-io/raydium-sdk-v2");
const BN = (await import("bn.js")).default;
const L = await import("../../src/launchlab.js");
const { launch } = await import("../../src/launch.js");
const http = await import("../../src/http.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const lib = (() => { const module = { exports: {} }; new Function("module", read("../../public/lib/launch.js"))(module); return module.exports; })();

// ---------- chain ----------
const FIX = JSON.parse(read("./fixtures/chain.json"));
const chain = new Map(Object.entries(FIX.accounts).map(([k, v]) => [k, { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data, "base64") }]));
const byName = Object.fromEntries(Object.entries(FIX.accounts).map(([k, v]) => [v.name, k]));
const SOL = "So11111111111111111111111111111111111111112", USD1 = L.USD1, FEE_PAIR = byName.feePairMint;
const RAY = L.PLATFORMS[0].id, BONK = L.PLATFORMS[1].id;
const W = Keypair.generate().publicKey, WALLET = W.toBase58();
const HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const BAL = 100_000_000_000; // 100 SOL

function tokenAccount(key, mint, owner, amount, program) {
  const d = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode({ mint, owner, amount: BigInt(amount), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  chain.set(key.toBase58(), { owner: program.toBase58(), lamports: 2_039_280, data: d });
}
tokenAccount(spl.getAssociatedTokenAddressSync(new PublicKey(USD1), W, true), new PublicKey(USD1), W, 1_000_000_000, spl.TOKEN_PROGRAM_ID); // 1,000 USD1

const info = (k) => { const a = chain.get(k); return a ? { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner, rentEpoch: 0, space: a.data.length } : null; };
const ctx = (value) => ({ context: { slot: FIX.slot }, value });
const sims = [];
const rpc = {
  getAccountInfo: ([k]) => ctx(info(k)),
  getMultipleAccounts: ([ks]) => ctx(ks.map(info)),
  getBalance: () => ctx(BAL),
  getLatestBlockhash: () => ctx({ blockhash: HASH, lastValidBlockHeight: 1_000 }),
  simulateTransaction: ([b64]) => { sims.push(b64); return ctx({ err: null, logs: [], unitsConsumed: 150_000, accounts: [{ lamports: BAL - 30_000_000, owner: SystemProgram.programId.toBase58(), data: ["", "base64"], executable: false, rentEpoch: 0 }] }); },
};
const ORIGIN = "https://basket.test";
const media = new Map();
const IMAGE_ID = "abcdefghijklmnop";
route = async (url, init) => {
  if (url.startsWith("https://rpc.test")) {
    const { id, method, params } = JSON.parse(init.body);
    if (!rpc[method]) throw new Error(`unexpected rpc ${method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: rpc[method](params) }), { headers: { "content-type": "application/json" } });
  }
  if (url === "/api/launch/media") { media.set(IMAGE_ID, { httpMetadata: { contentType: "image/png" } }); return new Response(JSON.stringify({ image: `${ORIGIN}/m/${IMAGE_ID}` })); }
  throw new Error(`unexpected fetch ${url}`);
};

// ---------- server (the real routes) ----------
const env = {
  SOLANA_RPC_URL: "https://rpc.test/",
  MEDIA: {
    get: async (id) => media.get(id) || null, head: async (id) => media.get(id) || null,
    put: async (id, v, o) => { const s = typeof v === "string" ? v : ""; media.set(id, { httpMetadata: o.httpMetadata, json: async () => JSON.parse(s) }); },
  },
};
const log = [];
async function server(path, init = {}) {
  const entry = { path, body: init.body ? JSON.parse(init.body) : null, res: null };
  log.push(entry);
  const req = new Request(ORIGIN + path, init.body ? { method: "POST", headers: { "content-type": "application/json" }, body: init.body } : {});
  const handler = path.startsWith("/api/launchlab/") ? L.launchlab : launch;
  let res;
  try { res = await handler(req, env, new URL(req.url), { body: http.body, limited: http.limited, refuseBlocked: http.refuseBlocked, json: http.json }); }
  catch (e) { if (!(e instanceof http.HttpError)) throw e; res = http.json({ error: e.message }, e.status); }
  const d = await res.json();
  entry.res = d;
  if (!res.ok) throw Object.assign(new Error(d.error), { status: res.status });
  return d;
}

// ---------- browser (the real tool file, a stub DOM) ----------
const appSrc = read("../../public/app.js");
const { fmt } = new Function(`${appSrc.slice(appSrc.indexOf("// ---------- formatting ----------"), appSrc.indexOf("// ---------- network ----------"))}; return { fmt };`)();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const el = () => ({ innerHTML: "", textContent: "", value: "", checked: false, hidden: false, disabled: false, className: "", dataset: {}, style: { setProperty() {} }, parentElement: { style: { setProperty() {} } }, files: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, focus() {}, querySelectorAll: () => [], querySelector: () => null, append() {} });
let cur = null; // { root, els }
const $ = (sel) => { if (!cur.els.has(sel)) cur.els.set(sel, el()); return cur.els.get(sel); };
const mem = new Map();
const store = { get: (k, d) => (mem.has(k) ? JSON.parse(mem.get(k)) : d), set: (k, v) => mem.set(k, JSON.stringify(v)) };
const ui = { confirms: [], toasts: [], fails: [], sends: [], confirmAnswer: false, busy: null, onConnect: null };
const tools = new Map();
const wallet = {
  address: WALLET, connect: async () => {}, cancelled: () => false,
  signAll: async (txs) => txs,
  fromB64: (b) => Uint8Array.from(Buffer.from(b, "base64")), toB64: (u) => Buffer.from(u).toString("base64"),
};
const B = {
  $, esc, icon: () => "", fmt, store,
  tool: (d) => tools.set(d.id, d),
  api: (p) => server(p), post: (p, b) => server(p, { method: "POST", body: JSON.stringify(b || {}) }),
  rpc: async (method) => {
    if (method === "getBalance") return { value: BAL };
    if (method === "getTokenAccountsByOwner") return { value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: "1000000000" } } } } } }] };
    throw new Error(`unexpected browser rpc ${method}`);
  },
  alive: (root) => root === cur?.root,
  config: async () => {}, cfg: { blocked: false }, blockedNotice: () => "",
  connect: async () => { if (ui.onConnect) await ui.onConnect(); wallet.address = WALLET; },
  toast: (t, k) => ui.toasts.push([t, k]), fail: (e) => ui.fails.push(e),
  confirm: async (o) => { ui.confirms.push(o); return ui.confirmAnswer; },
  busy: (btn, fn) => (ui.busy = fn(() => {})),
  sendSigned: async (b64) => { const next = ui.sends.shift(); if (!next) throw new Error("unexpected send"); return next(b64); },
  avatar: () => "", copyBtn: (t) => esc(t), solscan: (s) => `https://solscan.io/tx/${s}`, render: () => {},
  needWallet: () => WALLET, skeleton: () => "",
};
const window = { B, wallet, LaunchLib: lib, addEventListener() {}, removeEventListener() {} };
const document = { getElementById: () => null, createElement: () => ({}), head: { append() {} } };
new Function("window", "document", "URL", "fetch", read("../../public/tools/launchlab.js"))(window, document, { createObjectURL: () => "blob:x" }, globalThis.fetch);

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function openTool(id) {
  cur = { root: el(), els: new Map() };
  tools.get(id).render(cur.root);
  // The HTML's default values (the stub DOM doesn't parse markup).
  $("#llSupply").value = "1,000,000,000"; $("#llSell").value = "79.31"; $("#llSlip").value = "1";
  await settle(80);
}
const pickPlatform = (id) => $("#llPlat").onclick({ target: { closest: () => ({ dataset: { id } }) } });
const pickPair = (m) => $("#llPairs").onclick({ target: { closest: () => ({ dataset: { m } }) } });
async function submit({ name = "Dog", symbol = "DOG", buy = "", t22 = false, fee = "", feeMax = "" } = {}) {
  $("#llName").value = name; $("#llSym").value = symbol; $("#llBuy").value = buy;
  $("#llT22").checked = t22; $("#llTfee").value = fee; $("#llTmax").value = feeMax;
  $("#llFile").files = [{ type: "image/png", size: 100 }]; $("#llFile").onchange();
  $("#llForm").onsubmit({ preventDefault() {} });
  await ui.busy;
}
const lastSent = (path) => [...log].reverse().find((e) => e.path.startsWith(path));
const text = (html) => String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
function reset() { log.length = 0; sims.length = 0; ui.confirms.length = 0; ui.toasts.length = 0; ui.fails.length = 0; ui.sends.length = 0; ui.confirmAnswer = false; ui.onConnect = null; wallet.address = WALLET; }
after(async () => { cur = { root: el(), els: new Map() }; await settle(400); });

// ---------- B1: LetsBonk's CPMM creator fee goes to LetsBonk ----------
// LetsBonk's platform config sets platform_cp_creator = 5jFLVBsJ… (IDL: "If a valid platform_cp_creator is configured
// for the platform, it will be used as the creator for the AMM pool during migration to cpswap pool"). Mainnet
// 2026-12-04: 1,464 of the 1,485 CPMM pools on LetsBonk's CPMM config GtdipqAc… have pool_creator 5jFLVBsJ…. That
// config's creator fee is 0.75% of volume, so after migration 0.75% goes to LetsBonk. The page tells the creator
// the pool pays them that 0.75% and that they claim it on Raydium.
test("B1: on LetsBonk the page doesn't tell the creator they earn the CPMM pool's 0.75% creator fee (LetsBonk's platform_cp_creator gets it)", async () => {
  reset();
  await openTool("launchlab");
  assert.ok(lastSent("/api/launchlab/options")?.res?.platforms, `options did not load: ${JSON.stringify(lastSent("/api/launchlab/options"))}`);
  const rayNote = $("#llCpmmNote").textContent;
  assert.match(rayNote, /0\.05%/, `control: Raydium's CPMM creator fee (0.05%) goes to the coin's creator; note: "${rayNote}"`);
  pickPlatform(BONK);
  await settle(50);
  const note = $("#llCpmmNote").textContent;
  assert.ok(!/You claim it/i.test(note) && /LetsBonk (gets|takes|keeps)|goes to LetsBonk|to LetsBonk|not (to )?you/i.test(note),
    `LetsBonk's platform_cp_creator (5jFLVBsJ…) receives the CPMM creator fee, not the coin's creator; the page says: "${note}"`);
});

// ---------- B2: a Token-2022 transfer fee nobody but LaunchLab/the platform can collect ----------
// Simulated on mainnet 2026-12-04 (initialize_with_token_2022, 1% fee): the new mint's transfer_fee_config_authority
// and withdraw_withheld_authority are both WLHv2UAZ… = LaunchLab's vault_auth PDA. The program has no instruction
// that withdraws withheld fees (on-chain IDL), and at migration both authorities move to the platform's
// transfer_fee_extension_auth, which is 11111111111111111111111111111111 for Raydium and LetsBonk. So the fee is
// withheld in holders' accounts and the creator never receives it. The confirm doesn't say so.
test("B2: the confirm for a Token-2022 coin with a transfer fee says the creator never receives that fee", async () => {
  reset();
  await openTool("launchlab");
  await submit({ t22: true, fee: "1" });
  const build = lastSent("/api/launchlab/build");
  assert.ok(build?.res?.summary?.transferFee, `no build with a transfer fee: ${JSON.stringify(build?.res || ui.toasts)} fails ${ui.fails.map((e) => e.message)}`);
  assert.equal(ui.confirms.length, 1, "the confirm opened");
  const body = text(ui.confirms[0].body);
  assert.match(body, /nobody|no one|can't (be )?collect|cannot (be )?collect|not (paid )?to you|isn't paid to you|never (get|receive)/i,
    `the 1% fee is withheld under LaunchLab's vault authority, then 1111…1111; the confirm only says: "${body.match(/Transfer fee[^]*?transfer/)?.[0]}"`);
});

// ---------- S1: the pair is read after an await ----------
// options() runs before the awaits and builds with the pair chosen then; `pair = s.pair` is read after
// B.connect(). A chip tapped while the wallet's connect popup is open changes s.pair, so the confirm shows another
// pair and reads the amounts with its decimals. The pump.fun page captures the pair before any await (review 4).
test("S1: the confirm shows the pair the transaction uses even if another pair is tapped during wallet connect", async () => {
  reset();
  await openTool("launchlab");
  wallet.address = null;
  ui.onConnect = async () => { pickPair(USD1); await settle(20); };
  await submit({ buy: "0.5" });
  const build = lastSent("/api/launchlab/build");
  assert.ok(build, `no build: toasts ${JSON.stringify(ui.toasts)} fails ${ui.fails.map((e) => e.message)}`);
  assert.equal(build.body.quoteMint, SOL, "the transaction pairs with SOL and spends 0.5 SOL");
  assert.equal(build.body.devBuy, "500000000");
  const body = text(ui.confirms[0]?.body || "");
  assert.ok(!/USD1/.test(body), `the confirm for a SOL launch (dev buy 0.5 SOL) reads: "${body.slice(0, 400)}"`);
});

// ---------- S2: the dev-buy quote ignores the pair token's transfer fee ----------
// 61 of LaunchLab's 682 pair mints carry a Token-2022 transfer fee (20-300 bps, mainnet 2026-12-04). The program
// takes the fee off amount_in before the curve (SDK Curve.buyExactIn: vaultAmountInB = amountB - transferFee). Our
// quote doesn't, so "about X tokens" is ~3% high on a 3% pair and the default 1% slippage floor can't be met.
test("S2: a dev buy paired with a 3% transfer-fee token is quoted as the program computes it", async () => {
  reset();
  const mintAcc = chain.get(FEE_PAIR), decoded = spl.unpackMint(new PublicKey(FEE_PAIR), { ...mintAcc, owner: new PublicKey(mintAcc.owner) }, new PublicKey(mintAcc.owner));
  const tfB = spl.getTransferFeeConfig(decoded);
  assert.ok(tfB && tfB.newerTransferFee.transferFeeBasisPoints === 300, "fixture: the pair mint's transfer fee is 3%");
  const amountB = 1_000n * 10n ** BigInt(decoded.decimals), raise = 1_000_000n * 10n ** BigInt(decoded.decimals);
  const q = await server("/api/launchlab/quote", { method: "POST", body: JSON.stringify({ platform: RAY, quoteMint: FEE_PAIR, raise: raise.toString(), devBuy: amountB.toString() }) });
  const cfg = L.decodeConfig(chain.get(byName.feePairConfig).data);
  const curve = L.initCurve({ supply: L.DEFAULTS.supply, totalSellA: L.DEFAULTS.totalSellA, totalLocked: 0n, raise, migrateFee: cfg.migrateFee });
  const plat = L.decodePlatform(chain.get(RAY).data);
  const bn = (x) => new BN(x.toString());
  const s = SDK.Curve.buyExactIn({ poolInfo: { virtualA: bn(curve.a), virtualB: bn(curve.b), realA: new BN(0), realB: new BN(0), totalSellA: bn(L.DEFAULTS.totalSellA), totalFundRaisingB: bn(raise) }, amountB: bn(amountB), protocolFeeRate: bn(cfg.tradeFeeRate), platformFeeRate: bn(plat.feeRate), creatorFeeRate: bn(plat.creatorFeeRate), shareFeeRate: new BN(0), curveType: 0, transferFeeConfigA: undefined, transferFeeConfigB: tfB, slot: FIX.slot });
  const onChain = BigInt(s.amountA.amount.toString());
  assert.ok(BigInt(q.minTokens) <= onChain, `default 1% slippage floor ${q.minTokens} is above what the program pays (${onChain}): the launch's simulation fails`);
  assert.equal(BigInt(q.tokens), onChain, `quoted ${q.tokens} tokens; the program pays ${onChain} after the pair's 3% transfer fee`);
});

// ---------- N1: checkTx binds only the LaunchLab discriminator and first key ----------
// For LaunchLab instructions checkTx checks keys[0] === wallet and the discriminator. initialize's creator (keys[1],
// not a signer, unconstrained in the IDL) and buy_exact_in's user_base_token (keys[5]) can name anyone and pass.
function launchIxs(w, a, { creator = w, tokensTo = null } = {}) {
  const v = L.validateLaunch({ platform: RAY }, L.decodeConfig(chain.get(byName.solConfig).data), SOL), b = spl.NATIVE_MINT, cfg = L.ids.config(b), plat = new PublicKey(RAY);
  const create = L.createIx({ wallet: w, mintA: a, mintB: b, mintProgramB: spl.TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, name: "Coin", symbol: "C", uri: `${ORIGIN}/m/AAAAAAAAAAAAAAAA`, v });
  create.keys[1] = { pubkey: creator, isSigner: false, isWritable: false };
  const wrap = L.wrapIxs(w, 1_000_000_000n, false);
  const buy = L.buyIx({ wallet: w, mintA: a, mintB: b, mintProgramA: spl.TOKEN_PROGRAM_ID, mintProgramB: spl.TOKEN_PROGRAM_ID, configId: cfg, platformId: plat, creator: w, amountB: 1_000_000_000n, minAmountA: 1n });
  if (tokensTo) buy.keys[5] = { pubkey: spl.getAssociatedTokenAddressSync(a, tokensTo, true), isSigner: false, isWritable: true };
  return [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), create, ...wrap.pre, spl.createAssociatedTokenAccountIdempotentInstruction(w, spl.getAssociatedTokenAddressSync(a, w, true), w, a), buy, ...wrap.post];
}
const serialize = (ixs, payer) => { const tx = new Transaction().add(...ixs); tx.feePayer = payer; tx.recentBlockhash = HASH; return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"); };
const refused = (fn) => assert.throws(fn, (e) => e instanceof http.HttpError && e.status === 500);

test("N1: checkTx refuses a launch whose initialize names someone else as the coin's creator", () => {
  const w = Keypair.generate().publicKey, a = Keypair.generate().publicKey;
  L.checkTx(serialize(launchIxs(w, a), w), w.toBase58(), [a.toBase58()]); // control: what build() makes passes
  refused(() => L.checkTx(serialize(launchIxs(w, a, { creator: Keypair.generate().publicKey }), w), w.toBase58(), [a.toBase58()]));
});

test("N1: checkTx refuses a dev buy that sends the bought tokens to someone else's account", () => {
  const w = Keypair.generate().publicKey, a = Keypair.generate().publicKey;
  refused(() => L.checkTx(serialize(launchIxs(w, a, { tokensTo: Keypair.generate().publicKey }), w), w.toBase58(), [a.toBase58()]));
});

// ---------- N2: a raise so small the curve starts at price zero ----------
// 679 of LaunchLab's 682 pair configs have min_fund_raising_b = 1 raw unit. A raise of 1 gives virtual B = raise²/den = 0.
// Simulated on mainnet 2026-12-04 (pair 88SpBWrp…pump, create only, raise "1"): err null, so the program accepts it,
// and the first buyer of 1 raw unit gets the whole curve (SDK buyExactIn caps at the remaining supply and charges
// buyExactOut = b·amount/(a-amount) = 0). The page shows "min 0.000001" for such pairs and lets it through.
test("N2: a raise so small that the curve's starting price rounds to zero is refused", () => {
  const cfg = L.decodeConfig(chain.get(byName.feePairConfig).data);
  assert.equal(cfg.minFundRaisingB, 1n, "fixture: this pair's config allows a raise of 1 raw unit");
  assert.throws(() => L.validateLaunch({ platform: RAY, raise: "1" }, cfg, FEE_PAIR), (e) => e instanceof http.HttpError && e.status === 400,
    `validateLaunch accepted raise 1: curve b = ${(() => { try { return L.validateLaunch({ platform: RAY, raise: "1" }, cfg, FEE_PAIR).curve.b; } catch { return "?"; } })()}`);
});
