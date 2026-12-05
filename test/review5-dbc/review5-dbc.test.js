// Money review 5 (docs/review/MONEY-REVIEW-5-DBC.md): T17 Meteora DBC. The launch page (public/tools/dbc.js,
// unchanged, with a stub DOM) runs against the real /api/dbc/* routes (src/dbc.js). The chain is mainnet account
// bytes read with the public RPC on 2026-12-04 (fixtures/chain.json: the public DBC config BBNoZV2Q...Qj8u the spike
// launched on, and the SOL and USDC mints), plus configs and pools encoded here with the SDK's own Anchor coder.
// Nothing touches the network; nothing is signed by a real wallet or sent.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// web3.js keeps the globalThis.fetch it finds when it loads, so install a dispatcher before importing it.
const realFetch = globalThis.fetch;
let route = null;
globalThis.fetch = (url, init) => (route ? route(String(url), init) : realFetch(url, init));

const { Keypair, PublicKey, SystemProgram, Connection, Transaction } = await import("@solana/web3.js");
const spl = await import("@solana/spl-token");
const BN = (await import("bn.js")).default;
const sdk = await import("@meteora-ag/dynamic-bonding-curve-sdk");
const { utils } = await import("@coral-xyz/anchor");
const { dbc, checkTx, describe: describeCfg, parseSpec, buildConfig } = await import("../../src/dbc.js");
const http = await import("../../src/http.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const lib = (() => { const module = { exports: {} }; new Function("module", read("../../public/lib/launch.js"))(module); return module.exports; })();
const bs58 = utils.bytes.bs58;

// ---------- chain ----------
const FIX = JSON.parse(read("./fixtures/chain.json"));
const chain = new Map(Object.entries(FIX.accounts).map(([k, v]) => [k, { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data, "base64") }]));
const DBC = sdk.DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58();
const coder = sdk.createDbcProgram(new Connection("http://127.0.0.1:1")).coder.accounts;
// Anchor 0.31's encode() writes into a fixed 1000-byte buffer; a poolConfig is 1048 bytes, so encode by the layout here.
const encode = (name, obj) => { const L = coder.accountLayouts.get(name), buf = Buffer.alloc(4096), n = L.layout.encode(obj, buf); return Buffer.concat([Buffer.from(L.discriminator), buf.subarray(0, n)]); };
const CONFIG = "BBNoZV2Q733vLJ8fdtwWzD5U24qyd2fy7qw3YYu6Qj8u"; // public config on mainnet (spikes/dbc/REPORT.md)
const PARTNER = "5iWSnFzhCWTjVM5AhWWvHgFxpKvPcZqZdXrWDBzjd56H"; // its feeClaimer and leftoverReceiver
const SOL = "So11111111111111111111111111111111111111112";
const W = Keypair.generate().publicKey, WALLET = W.toBase58();
const HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const pk = () => Keypair.generate().publicKey;

// A copy of the real config with some fields changed, stored at a new address. kind "hook" wraps it as a
// configWithTransferHook (the transfer-hook variant the SDK lists beside plain configs).
async function putConfig(edit = () => {}, kind = "plain") {
  const c = coder.decode("poolConfig", chain.get(CONFIG).data);
  edit(c);
  const key = pk().toBase58();
  const data = kind === "hook"
    ? encode("configWithTransferHook", { config: c, transferHookProgram: pk(), padding0: Array.from({ length: 6 }, () => new BN(0)) })
    : encode("poolConfig", c);
  chain.set(key, { owner: DBC, lamports: 9_000_000, data });
  return key;
}
// A DBC pool account (virtualPool, or transferHookPool for kind "hook").
async function putPool({ config, creator, quoteFee = 0, partnerFee = 0 }, kind = "plain") {
  const name = kind === "hook" ? "transferHookPool" : "virtualPool";
  const p = coder.decodeUnchecked(name, Buffer.alloc(coder.size(name)));
  const key = pk(), s = p.poolState;
  Object.assign(s, { config: new PublicKey(config), creator: new PublicKey(creator), baseMint: pk(), sqrtPrice: new BN("2000000000000000000") });
  s.baseVault = sdk.deriveDbcTokenVaultAddress(key, s.baseMint);
  s.quoteVault = sdk.deriveDbcTokenVaultAddress(key, new PublicKey(SOL));
  s.creatorQuoteFee = new BN(quoteFee); s.partnerQuoteFee = new BN(partnerFee);
  chain.set(key.toBase58(), { owner: DBC, lamports: 3_000_000, data: encode(name, p) });
  return key.toBase58();
}

const BAL = 50_000_000_000;
const info = (k) => { const a = chain.get(k); return a ? { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner, rentEpoch: 0, space: a.data.length } : null; };
const ctx = (value) => ({ context: { slot: FIX.slot }, value });
const memcmpOk = (data, f) => {
  if (f.dataSize != null) return data.length === f.dataSize;
  const want = f.memcmp.encoding === "base64" ? Buffer.from(f.memcmp.bytes, "base64") : Buffer.from(bs58.decode(f.memcmp.bytes));
  return want.equals(data.subarray(f.memcmp.offset, f.memcmp.offset + want.length));
};
let simulate = () => ({ err: null, logs: [] });
const rpc = {
  getAccountInfo: ([k]) => ctx(info(k)),
  getMultipleAccounts: ([ks]) => ctx(ks.map(info)),
  getProgramAccounts: ([program, o = {}]) => {
    const list = [...chain].filter(([, a]) => a.owner === program && (o.filters || []).every((f) => memcmpOk(a.data, f))).map(([k]) => ({ pubkey: k, account: info(k) }));
    return o.withContext ? ctx(list) : list;
  },
  getBalance: () => ctx(BAL),
  getLatestBlockhash: () => ctx({ blockhash: HASH, lastValidBlockHeight: 1_000 }),
  getMinimumBalanceForRentExemption: ([n]) => 890_880 + n * 6_960,
  getEpochInfo: () => ({ absoluteSlot: FIX.slot, blockHeight: 1, epoch: 1_100, slotIndex: 0, slotsInEpoch: 432_000, transactionCount: 0 }),
  simulateTransaction: ([b64]) => ctx({ ...simulate(b64), unitsConsumed: 150_000, accounts: [{ lamports: BAL - 30_000_000, owner: SystemProgram.programId.toBase58(), data: ["", "base64"], executable: false, rentEpoch: 0 }] }),
};

// ---------- server (the real routes) ----------
const ORIGIN = "https://edgekit-preview.example-account.workers.dev"; // as long as a real preview origin: the uri goes in the tx
const media = new Map();
let mediaN = 0;
const env = { SOLANA_RPC_URL: "https://rpc.test/", MEDIA: { get: async (id) => media.get(id) || null, head: async (id) => media.get(id) || null } };
route = async (url, init) => {
  if (url.startsWith("https://rpc.test")) {
    const { id, method, params } = JSON.parse(init.body);
    if (!rpc[method]) throw new Error(`unexpected rpc ${method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: rpc[method](params) }), { headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://api.jup.ag/")) return new Response("{}", { status: 429 }); // keyless Jupiter: names fall back
  if (url === "/api/launch/media") return new Response(JSON.stringify({ image: `${ORIGIN}/m/imageimageimage1` }));
  throw new Error(`unexpected fetch ${url}`);
};
const log = [];
async function server(path, init = {}) {
  const b = init.body ? JSON.parse(init.body) : null;
  const entry = { path, body: b, res: null, status: 200 };
  log.push(entry);
  if (path === "/api/launch/metadata") { // T5's route: stores the details JSON in R2 and answers its /m/ link
    const id = `meta${String(++mediaN).padStart(12, "0")}`;
    media.set(id, { httpMetadata: { contentType: "application/json" }, json: async () => b });
    return (entry.res = { uri: `${ORIGIN}/m/${id}` });
  }
  const req = new Request(ORIGIN + path, init.body ? { method: "POST", headers: { "content-type": "application/json" }, body: init.body } : {});
  let res;
  try { res = await dbc(req, env, new URL(req.url), { body: http.body, limited: http.limited, refuseBlocked: http.refuseBlocked, json: http.json }); }
  catch (e) { if (!(e instanceof http.HttpError)) throw e; res = http.json({ error: e.message }, e.status); }
  const d = await res.json();
  entry.res = d; entry.status = res.status;
  if (!res.ok) throw Object.assign(new Error(d.error), { status: res.status });
  return d;
}
const post = (path, b) => server(path, { method: "POST", body: JSON.stringify(b) });

// ---------- browser (the real tool file, a stub DOM) ----------
const appSrc = read("../../public/app.js");
const { fmt } = new Function(`${appSrc.slice(appSrc.indexOf("// ---------- formatting ----------"), appSrc.indexOf("// ---------- network ----------"))}; return { fmt };`)();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const el = () => { const e = { innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, className: "", dataset: {}, style: {}, files: [], classList: { toggle() {}, add() {}, remove() {} }, focus() {}, querySelectorAll: () => [], querySelector: () => null, append() {}, addEventListener() {} }; e.closest = () => e; return e; };
let cur = null; // { root, els }
const $ = (sel) => { if (!cur.els.has(sel)) cur.els.set(sel, el()); return cur.els.get(sel); };
const mem = new Map();
const store = { get: (k, d) => (mem.has(k) ? JSON.parse(mem.get(k)) : d), set: (k, v) => mem.set(k, JSON.stringify(v)) };
const ui = { confirms: [], toasts: [], fails: [], sends: [], confirmAnswer: true, busy: null };
const tools = new Map();
const B = {
  $, esc, icon: () => "", fmt, store,
  tool: (d) => tools.set(d.id, d),
  api: (p) => server(p), post: (p, b) => post(p, b || {}),
  rpc: async (method) => { if (method === "getBalance") return { value: BAL }; throw new Error(`unexpected browser rpc ${method}`); },
  alive: (root) => root === cur?.root,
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
  signAll: async (txs) => txs, // the test wallet returns what it was given (nothing is broadcast)
  fromB64: (b) => Uint8Array.from(Buffer.from(b, "base64")), toB64: (u) => Buffer.from(u).toString("base64"),
};
const window = { B, wallet, LaunchLib: lib, addEventListener() {}, removeEventListener() {} };
const document = { getElementById: () => null, createElement: () => ({}), head: { append() {} } };
new Function("window", "document", "URL", "fetch", read("../../public/tools/dbc.js"))(window, document, { createObjectURL: () => "blob:x" }, globalThis.fetch);

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function openTool(id) {
  const root = el();
  cur = { root, els: new Map() };
  root.querySelector = (s) => $(s);
  tools.get(id).render(root);
  await settle(80); // the mint and config keys are made with WebCrypto
}
async function configMode(address, buy = "") {
  await openTool("dbc");
  $("#dbMode").onclick({ target: { closest: () => ({ dataset: { v: "config" } }) } });
  $("#dbCfgAddr").value = address; $("#dbCfgAddr").oninput();
  await settle(450); // refresh waits 350 ms
  if (buy) { $("#dbBuy").value = buy; $("#dbBuy").oninput(); await settle(450); }
}
async function submit({ name = "Dog", symbol = "DOG", file = true } = {}) {
  $("#dbName").value = name; $("#dbSym").value = symbol;
  if (file) { $("#dbFile").files = [{ type: "image/png", size: 100 }]; $("#dbFile").onchange(); }
  $("#dbForm").onsubmit({ preventDefault() {} });
  await ui.busy;
}
const builds = () => log.filter((e) => e.path === "/api/dbc/build");
const why = () => `fails ${JSON.stringify(ui.fails.map((e) => e.message))} toasts ${JSON.stringify(ui.toasts)} builds ${JSON.stringify(builds().map((b) => b.res?.error || "ok"))}`;
function reset() { log.length = 0; ui.confirms.length = 0; ui.toasts.length = 0; ui.fails.length = 0; ui.sends.length = 0; ui.confirmAnswer = true; simulate = () => ({ err: null, logs: [] }); }
const shortOf = (a) => fmt.short(a);
after(async () => { cur = { root: el(), els: new Map() }; await settle(500); });

// ---------- B1: an existing config's leftover goes to its partner, unseen ----------
// The public config the spike launched on (BBNoZV2Q...Qj8u, read from mainnet today) mints 1,000,000,000 tokens
// per coin but uses only 100,000,000 of them (69,999,998 sold on the curve + 30,000,000 to the DAMM v2 pool).
// The other 900,000,000 (90% of supply) are leftover, paid at graduation to the config's leftoverReceiver
// (5iWSnFz...d56H) by withdrawLeftover. The confirm lists "Supply 1,000,000,000" and "Locked tokens: None" and never
// mentions the leftover or who gets it.
test("B1: the confirm for an existing config says how many tokens go to its leftover receiver at graduation, and who that is", async () => {
  reset();
  const c = coder.decode("poolConfig", chain.get(CONFIG).data);
  const lv = c.lockedVestingConfig, locked = BigInt(lv.amountPerPeriod.toString()) * BigInt(lv.numberOfPeriod.toString()) + BigInt(lv.cliffUnlockAmount.toString());
  const leftover = BigInt(c.preMigrationTokenSupply.toString()) - BigInt(c.swapBaseAmount.toString()) - BigInt(c.migrationBaseThreshold.toString()) - locked;
  assert.equal(c.fixedTokenSupplyFlag, 1);
  assert.equal(c.leftoverReceiver.toBase58(), PARTNER);
  assert.ok(leftover * 10n >= BigInt(c.preMigrationTokenSupply.toString()) * 9n, `control: leftover ${leftover} is 90% of supply`);
  ui.confirmAnswer = false;
  await configMode(CONFIG, "0.1");
  await submit();
  const body = ui.confirms[0]?.body;
  assert.ok(body, `no confirm; ${why()}`);
  const mentionsReceiver = body.includes(PARTNER) || body.includes(shortOf(PARTNER));
  const mentionsAmount = /900,000,00\d|90(\.\d+)?%/.test(body);
  assert.ok(mentionsReceiver && mentionsAmount, `900,000,000 of 1,000,000,000 tokens (90%) go to ${PARTNER} at graduation; the confirm names the receiver: ${mentionsReceiver}, the amount: ${mentionsAmount}`);
});

// ---------- S1: the coin and config keys are dropped before the send ----------
// The page sets s.mint = s.cfgKey = null before sendSigned. When the send has no answer yet (.unknown, it may still
// land), the user is told to check their wallet and the form stays. Pressing Launch again says "Reload the page";
// a reload makes a new coin key, so the second launch (and its dev buy) cannot collide with the first. If the first
// lands late, the user has two coins and paid two dev buys. The pump.fun page keeps the key until the create
// confirms (review 1 R4), so a retry reuses it and only one launch can land.
test("S1: after a launch with no answer yet, launching again reuses the same coin key (only one can land)", async () => {
  reset();
  ui.sends.push(async () => { throw Object.assign(new Error("Not confirmed yet. Check your wallet's activity before trying again."), { signature: "SIG1", unknown: true }); });
  await configMode(CONFIG, "0.1");
  await submit();
  assert.equal(builds().length, 1, `first launch built; ${why()}`);
  const first = builds()[0].body.mint;
  ui.sends.push(async () => "SIG2");
  await submit({ file: false });
  const second = builds()[1]?.body?.mint;
  assert.equal(second, first, `the retry ${second ? `used a new coin key ${second}` : `was refused: ${JSON.stringify(ui.fails.at(-1)?.message)}`}; after a reload it would be a second coin with a second dev buy`);
});

// ---------- S2: the partner list stops at 20 configs ----------
// Every "My own curve" launch makes a new config. The partner list reads only the first 20 configs the RPC returns
// (configs.slice(0, 20)), so partner fees on the 21st and later never show, even after the others are claimed. Anyone
// can also add configs naming the wallet as feeClaimer to push the real ones out.
test("S2: partner fees on a wallet's 21st own config are listed", async () => {
  reset();
  const w = Keypair.generate().publicKey;
  for (let i = 0; i < 20; i++) await putConfig((c) => { c.feeClaimer = w; c.leftoverReceiver = w; });
  const last = await putConfig((c) => { c.feeClaimer = w; c.leftoverReceiver = w; });
  const pool = await putPool({ config: last, creator: pk().toBase58(), partnerFee: 2_000_000_000 }); // 2 SOL of partner fees
  const res = await post("/api/dbc/claim", { wallet: w.toBase58() });
  assert.ok(res.pools.some((p) => p.pool === pool && p.role === "partner"), `2 SOL of partner fees on the 21st config are never listed: ${JSON.stringify(res.pools)}`);
});

// ---------- S3: one pool blocks the whole claim ----------
// Anyone can make a wallet the creator of a pool (transferPoolCreator: only the old creator signs) or the partner of
// a config (createConfig2: feeClaimer does not sign). The claim route lists every such pool and fails as a whole when
// one of them can't be read or built: a transfer-hook pool's config breaks the listing (poolConfig.fetchMultiple
// throws on the configWithTransferHook discriminator: 502), and a transfer-hook pool in the partner list breaks the
// build (the SDK refuses it: 400). The wallet's own fees can then never be claimed here.
test("S3: a transfer-hook pool pushed onto the wallet (transferPoolCreator) doesn't hide the wallet's own creator fees", async () => {
  reset();
  const w = Keypair.generate().publicKey.toBase58();
  const own = await putPool({ config: CONFIG, creator: w, quoteFee: 1_000_000_000 }); // 1 SOL of creator fees
  const hookCfg = await putConfig((c) => { c.feeClaimer = pk(); }, "hook");
  await putPool({ config: hookCfg, creator: w }, "hook"); // a stranger's transfer-hook pool, creator moved to w
  let res, err;
  try { res = await post("/api/dbc/claim", { wallet: w }); } catch (e) { err = e; }
  assert.ok(res, `the claim list failed for everything: ${err?.status} ${err?.message}`);
  assert.ok(res.pools.some((p) => p.pool === own && p.quoteAmount === "1000000000"), `own pool listed: ${JSON.stringify(res.pools)}`);
});

test("S3: a stranger's transfer-hook config naming the wallet as partner doesn't block claiming the wallet's own fees", async () => {
  reset();
  const w = Keypair.generate().publicKey.toBase58();
  const own = await putPool({ config: CONFIG, creator: w, quoteFee: 1_000_000_000 });
  const hookCfg = await putConfig((c) => { c.feeClaimer = new PublicKey(w); }, "hook"); // createConfig2 needs no signature from feeClaimer
  await putPool({ config: hookCfg, creator: pk().toBase58(), partnerFee: 1_000 }, "hook");
  const list = await post("/api/dbc/claim", { wallet: w });
  assert.ok(list.pools.some((p) => p.pool === own), "control: own pool listed");
  let res, err;
  try { res = await post("/api/dbc/claim", { wallet: w, build: true }); } catch (e) { err = e; }
  assert.ok(res?.transactions?.length, `Claim all failed for every pool: ${err?.status} ${err?.message}`);
});

// Any one pool whose claim fails its test run (a quote token whose issuer froze the pool's vault, say) stops the
// page's "Claim all" before anything is signed: the route returns one problem for the batch and the page bails.
test("S3: 'Claim all' still claims the pools that pass their test run when one pool fails it", async () => {
  reset();
  const good = await putPool({ config: CONFIG, creator: WALLET, quoteFee: 1_000_000_000 });
  const bad = await putPool({ config: CONFIG, creator: WALLET, quoteFee: 5_000 });
  const { VersionedTransaction } = await import("@solana/web3.js");
  simulate = (b64) => (VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message.staticAccountKeys.some((k) => k.toBase58() === bad) ? { err: { InstructionError: [4, { Custom: 17 }] }, logs: ["Program log: Error: Account is frozen"] } : { err: null, logs: [] });
  const sent = [];
  ui.sends.push(async (tx) => { sent.push(tx); return "SIG_A"; }, async (tx) => { sent.push(tx); return "SIG_B"; });
  await openTool("dbc-claim");
  await settle(80);
  assert.ok(log.some((e) => e.path === "/api/dbc/claim" && e.res?.pools?.some((p) => p.pool === good)), "control: the good pool is listed");
  $("#dcGo").onclick();
  await ui.busy;
  const claimed = sent.some((b64) => VersionedTransaction.deserialize(Buffer.from(b64, "base64")).message.staticAccountKeys.some((k) => k.toBase58() === good));
  assert.ok(claimed, `nothing was claimed; the page said ${JSON.stringify(ui.toasts.at(-1))}`);
});

// ---------- S4: the confirm doesn't say who gets the partner's share ----------
// On an existing config every partner share (trading fees: 100% here, graduation fee remainder, partner LP, pool
// creation fee, the leftover in B1, any transfer fee withheld for the partner) goes to the config's feeClaimer.
// The form shows it once in a note above; the confirm, the last screen before a permanent launch, never does.
test("S4: the confirm for an existing config names the partner who takes the partner fee share", async () => {
  reset();
  ui.confirmAnswer = false;
  await configMode(CONFIG);
  await submit();
  const body = ui.confirms[0]?.body;
  assert.ok(body, `no confirm; ${why()}`);
  assert.match(body, /partner 100%/, "control: the confirm says the partner takes 100% of trading fees");
  assert.ok(body.includes(PARTNER) || body.includes(shortOf(PARTNER)), `the confirm never says who the partner is (${PARTNER})`);
});

// A Token-2022 config with a 1% transfer fee withheld for the partner, whose transfer-fee authority passes to the
// partner at graduation (migratedTransferFeeAuthorityOption 3): after graduation the partner can raise the coin's
// transfer fee on every transfer. The confirm shows only "Transfer fee 1%".
test("S4: the confirm says who collects an existing config's transfer fee and who can change it after graduation", async () => {
  reset();
  const cfg = await putConfig((c) => { c.transferFeeFlag = 1; c.transferFeeBasisPoints = 100; c.transferFeeWithheldAuthority = 0; c.migratedTransferFeeAuthorityOption = 3; });
  ui.confirmAnswer = false;
  await configMode(cfg);
  await submit();
  const body = ui.confirms[0]?.body;
  assert.ok(body, `no confirm; ${why()}`);
  assert.match(body, /Transfer fee/, "control: the 1% transfer fee is listed");
  assert.match(body, /partner can change|partner can raise|partner can set/i, "the confirm doesn't say the partner gets the transfer-fee authority at graduation");
});

// ---------- S5: what the dev buy pays in fees, and to whom, isn't shown ----------
// The first buy happens at the pool's activation, so it pays the fee schedule's starting fee unless the config sets
// enableFirstSwapWithMinFee. Anti-sniper schedules start high (the program allows 99%). On this config (99% falling
// to 1%, fees in SOL, creator share 0%), a 1 SOL dev buy pays 0.99 SOL in fees: 0.792 SOL to the partner, 0.198 to
// Meteora, and buys tokens with the other 0.01 SOL.
// The confirm shows the schedule in the settings block and "Dev buy 1 SOL, you get about N"; it never shows the fee.
test("S5: the confirm shows what the dev buy pays in trading fees (0.99 of 1 SOL at a 99% starting fee)", async () => {
  reset();
  const cfg = await putConfig((c) => {
    c.collectFeeMode = 0; // fees in the pair token, so the dev buy's fee is in SOL
    const b = c.poolFees.baseFee;
    b.cliffFeeNumerator = new BN(990_000_000); b.baseFeeMode = 0; b.firstFactor = 98; b.secondFactor = new BN(1); b.thirdFactor = new BN(10_000_000); // 99% -> 1% over 98 slots
  });
  ui.confirmAnswer = false;
  await configMode(cfg, "1");
  await submit();
  const body = ui.confirms[0]?.body;
  assert.ok(body, `no confirm; ${why()}`);
  assert.match(body, /99%/, "control: the 99% starting fee is in the settings block");
  assert.match(body, /0\.99\d*\s*SOL/, "the confirm never says the 1 SOL dev buy pays 0.99 SOL in fees (about 0.79 SOL of it to the partner)");
});

// ---------- N1: checkTx's helper-program rules ----------
// An ATA create passes if the wallet pays, whoever the owner is, and the swap's referral account is not read.
// Nothing we build does this today; the guard is looser than "only what we build".
test("N1: checkTx refuses an ATA create for someone else's account in a launch tx", () => {
  const mint = pk(), config = pk(), stranger = pk();
  const tx = new Transaction().add(spl.createAssociatedTokenAccountIdempotentInstruction(W, spl.getAssociatedTokenAddressSync(spl.NATIVE_MINT, stranger, true), stranger, spl.NATIVE_MINT));
  tx.feePayer = W; tx.recentBlockhash = HASH;
  const b64 = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  assert.throws(() => checkTx(b64, WALLET, { kind: "create", config: config.toBase58(), mint: mint.toBase58(), signers: [] }), "an ATA for a stranger, paid by the wallet, passes checkTx");
});

// ---------- N2: own-curve transfer fee missing from the confirm ----------
// describe() sets transferFeeBps to null for an own config, so the confirm never lists the transfer fee the user
// chose (a permanent fee on every transfer of the coin), nor who collects it or who can change it later.
test("N2: an own-curve config with a transfer fee describes it for the confirm", () => {
  const spec = parseSpec({ tokenType: 1, curve: { kind: "mcap", initialMcap: "30", migrationMcap: "400" }, fee: { collect: 0 }, migration: { feeOption: 6, pool: { collectFeeMode: 2 } }, transferFee: { bps: 500, withheld: 0, after: 3 } }, { decimals: 9 });
  const cfg = buildConfig(spec, { decimals: 9 }, WALLET);
  const d = describeCfg(cfg, 9);
  assert.equal(d.transferFeeBps, 500, `5% transfer fee chosen; describe() gives ${d.transferFeeBps}, so the confirm shows no transfer fee`);
});

// ---------- N3: Meteora's cut of trading fees isn't shown ----------
// The program pays 20% of every trading fee to Meteora (PROTOCOL_FEE_PERCENT) before the creator/partner split. The
// confirm says "Creator's share 0% (partner 100%)", and on an own config "both fee shares come to you", so the
// user expects all of the fee; they get 80% of it.
test("N3: the confirm says Meteora keeps 20% of trading fees before the creator/partner split", async () => {
  reset();
  assert.equal(sdk.PROTOCOL_FEE_PERCENT, 20);
  ui.confirmAnswer = false;
  await configMode(CONFIG);
  await submit();
  const body = ui.confirms[0]?.body;
  assert.ok(body, `no confirm; ${why()}`);
  assert.match(body, /Meteora[^<]{0,40}20%|20%[^<]{0,40}Meteora/, "the confirm splits 100% of trading fees between creator and partner; Meteora takes 20% first");
});
