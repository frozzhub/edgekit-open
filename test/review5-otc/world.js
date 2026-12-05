// Money review 5 (docs/review/MONEY-REVIEW-5-OTC.md): a small fake world for the OTC routes. No tests in this file.
// - The locker instructions use the layout read (read-only) from mainnet locker txs on 2026-12-04:
//   list = tag 2, 87 bytes: id u64 @1, amount u64 @9, mode u8 @17 (0 fixed, 1 market, 2 usd), quote u8 @18,
//   price u64 @19 (lamports or micro-USD), expiresAt i64 @45, buyer @53 (zeros = public), feeBps u16 @85.
//   Accounts: seller, config, listing, vault, vault authority, mint, seller token account, token program, system,
//   4 price accounts, instructions sysvar.
//   fill = tag 3, 17 bytes: amount u64 @1, maxPay u64 @9. Accounts: buyer, config, listing, vault, vault authority,
//   mint, buyer token account, token program, system, seller, fee destination, 4 price accounts, instructions
//   sysvar, seller token account.
//   Listing account: magic "OTCLIST1", decimals u8 @13, seller @22, mint @54, buyer @86, amount @126, remaining @134.
// - The chain: pre-state for reads, post-state for simulateTransaction (what the tx would do).
// - Payday: a stub of the documented /otc/* answers, overridable per test.
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { LOCKER, otc, resetOtcCache } from "../../src/otc.js";
import * as http from "../../src/http.js";

export const T22 = spl.TOKEN_2022_PROGRAM_ID;
const pk = () => Keypair.generate().publicKey;
export const K = {
  W: pk(), SELLER: pk(), ATTACKER: pk(), MINT: pk(), OTHER: pk(), JUNK: pk(),
  LISTING: pk(), VAULT: pk(), MY_LISTING: pk(), MY_VAULT: pk(), NEW_LISTING: pk(), NEW_VAULT: pk(), JUNK_LISTING: pk(), JUNK_VAULT: pk(),
  CURVE: pk(), OTHER_CURVE: pk(), JUNK_CURVE: pk(),
  CONFIG: new PublicKey("8gNXJXVXe1mBu4nTxyVAygii1mWiu1mEUQRrYB4EfWTM"),
  VAULT_AUTH: new PublicKey("Am9RFShJHqBp7VVrnuSfnmfFUzg64aS6Ywf24Mdtojw4"),
  FEE_DEST: new PublicKey("J3rNJ3qzKFpRY5F9kGVs7VwspHxyrSd38643pTHU8MTA"),
};
export const s = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, v.toBase58()]));
export const ata = (mint, owner) => spl.getAssociatedTokenAddressSync(mint, owner, true, T22);
export const KEY = "pd_review5_secret_key_0123456789";
export const RPC = "https://rpc.test/";
export const PD = "https://payday.direct/api/v1";
export const DEPOSIT = 1_859_280 + 1_488_440; // listing + vault rent, as the mainnet lists above paid
export const ATA_RENT = 2_039_280;
export const NETFEE = 5_000 + 2_400; // 120k CU x 20,000 micro-lamports, as Payday's txs set
export const MODE = { fixed: 0, market: 1, usd: 2 };

// ---------- locker instructions (inferred layout, see the header) ----------
const LOCKER_PK = new PublicKey(LOCKER);
const m = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
export function listIx({ seller = K.W, listing = K.NEW_LISTING, vault = K.NEW_VAULT, mint = K.MINT, curve = K.CURVE, id = 7n, amount, mode = MODE.usd, price = 0n, expiresAt = 0, buyer = null, feeBps = 500, extra = [] }) {
  const d = Buffer.alloc(87);
  d[0] = 2; d.writeBigUInt64LE(BigInt(id), 1); d.writeBigUInt64LE(BigInt(amount), 9); d[17] = mode; d[18] = 0;
  d.writeBigUInt64LE(BigInt(price), 19); d.writeBigInt64LE(BigInt(expiresAt), 45);
  if (buyer) new PublicKey(buyer).toBuffer().copy(d, 53);
  d.writeUInt16LE(feeBps, 85);
  return new TransactionInstruction({ programId: LOCKER_PK, data: d, keys: [m(seller, true, true), m(K.CONFIG), m(listing, false, true), m(vault, false, true), m(K.VAULT_AUTH), m(mint), m(ata(mint, seller), false, true), m(T22), m(SystemProgram.programId), m(curve), m(curve), m(curve), m(curve), m(SYSVAR_INSTRUCTIONS_PUBKEY), ...extra.map((k) => m(k))] });
}
export function fillIx({ buyer = K.W, listing = K.LISTING, vault = K.VAULT, mint = K.MINT, to = null, seller = K.SELLER, curve = K.CURVE, amount, maxPay, extra = [] }) {
  const d = Buffer.alloc(17);
  d[0] = 3; d.writeBigUInt64LE(BigInt(amount), 1); d.writeBigUInt64LE(BigInt(maxPay), 9);
  return new TransactionInstruction({ programId: LOCKER_PK, data: d, keys: [m(buyer, true, true), m(K.CONFIG), m(listing, false, true), m(vault, false, true), m(K.VAULT_AUTH), m(mint), m(to || ata(mint, buyer), false, true), m(T22), m(SystemProgram.programId), m(seller, false, true), m(K.FEE_DEST, false, true), m(curve), m(curve), m(curve), m(curve), m(SYSVAR_INSTRUCTIONS_PUBKEY), m(ata(mint, seller), false, true), ...extra.map((k) => m(k))] });
}
export const ataIx = (owner, mint, payer = K.W) => spl.createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, owner), owner, mint, T22);
export function tx(ixs, payer = K.W) {
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs];
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: "11111111111111111111111111111111", instructions: all }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}

// ---------- accounts ----------
const SYS = SystemProgram.programId.toBase58();
function mintData(decimals, supply) {
  const d = Buffer.alloc(spl.MINT_SIZE);
  spl.MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: BigInt(supply), decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d);
  return d;
}
function tokData(mint, owner, amount) {
  const d = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode({ mint: new PublicKey(mint), owner: new PublicKey(owner), amount: BigInt(amount), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  return Buffer.concat([d, Buffer.from([2])]); // Token-2022 account type byte
}
function listingData({ seller, mint, amount, remaining, buyer = null, decimals = 6, mode = MODE.usd }) {
  const d = Buffer.alloc(238);
  d.write("OTCLIST1", 0, "latin1"); d[10] = mode; d[11] = 0; d[12] = 1; d[13] = decimals; d.writeUInt16LE(500, 16);
  new PublicKey(seller).toBuffer().copy(d, 22); new PublicKey(mint).toBuffer().copy(d, 54); if (buyer) new PublicKey(buyer).toBuffer().copy(d, 86);
  d.writeBigUInt64LE(7n, 118); d.writeBigUInt64LE(BigInt(amount), 126); d.writeBigUInt64LE(BigInt(remaining), 134);
  return d;
}

export function makeWorld() {
  const pre = new Map();
  let post = new Map();
  const w = {
    pre, logs: [], unknown: [], sent: [], solUsd: 140, payday: new Map(), browserCalls: [],
    sol(a, lamports) { pre.set(String(a), { lamports, owner: SYS, data: Buffer.alloc(0) }); },
    mint(a, decimals, supply) { pre.set(String(a), { lamports: 1_461_600, owner: T22.toBase58(), data: mintData(decimals, supply) }); },
    token(owner, mint, amount) { pre.set(ata(new PublicKey(mint), new PublicKey(owner)).toBase58(), { lamports: ATA_RENT, owner: T22.toBase58(), data: tokData(mint, owner, amount) }); },
    listing(a, o) { pre.set(String(a), { lamports: 1_859_280, owner: LOCKER, data: listingData(o) }); },
    // What the next test run shows: SOL deltas by address and token deltas by [owner, mint].
    after({ sol = {}, tokens = [] } = {}) {
      post = new Map();
      for (const [a, dl] of Object.entries(sol)) { const p = pre.get(a) || { lamports: 0, owner: SYS, data: Buffer.alloc(0) }; post.set(a, { ...p, lamports: p.lamports + dl }); }
      for (const [owner, mint, dl] of tokens) {
        const key = ata(new PublicKey(mint), new PublicKey(owner)).toBase58(), p = pre.get(key);
        const amt = (p ? spl.AccountLayout.decode(p.data.subarray(0, spl.ACCOUNT_SIZE)).amount : 0n) + BigInt(dl);
        post.set(key, { lamports: ATA_RENT, owner: T22.toBase58(), data: tokData(mint, owner, amt) });
      }
    },
  };
  const tok = (a) => { const x = a && a.owner === T22.toBase58() && a.data.length > spl.MINT_SIZE + 1 ? spl.AccountLayout.decode(a.data.subarray(0, spl.ACCOUNT_SIZE)) : null; return x; };
  const decOf = (mint) => { const a = pre.get(mint.toBase58()); return a ? spl.MintLayout.decode(a.data).decimals : 0; };
  function info(a, enc) {
    if (!a) return null;
    const t = tok(a);
    if (enc === "jsonParsed" && t) {
      const decimals = decOf(t.mint);
      return { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: a.data.length, data: { program: "spl-token-2022", space: a.data.length, parsed: { type: "account", info: { mint: t.mint.toBase58(), owner: t.owner.toBase58(), state: "initialized", tokenAmount: { amount: t.amount.toString(), decimals, uiAmount: Number(t.amount) / 10 ** decimals, uiAmountString: String(Number(t.amount) / 10 ** decimals) } } } } };
    }
    return { lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0, space: a.data.length, data: [a.data.toString("base64"), "base64"] };
  }
  const ctx = (value) => ({ context: { slot: 477_232_282, apiVersion: "4.4.2" }, value });
  const encOf = (o) => o?.encoding;
  const rpc = {
    getBalance: ([a]) => ctx(pre.get(a)?.lamports ?? 0),
    getAccountInfo: ([a, o]) => ctx(info(pre.get(a), encOf(o))),
    getMultipleAccounts: ([as, o]) => ctx(as.map((a) => info(pre.get(a), encOf(o)))),
    getTokenAccountBalance: ([a]) => { const t = tok(pre.get(a)); if (!t) return { error: { code: -32602, message: "Invalid param: could not find account" } }; const d = decOf(t.mint); return ctx({ amount: t.amount.toString(), decimals: d, uiAmount: Number(t.amount) / 10 ** d, uiAmountString: String(Number(t.amount) / 10 ** d) }); },
    getTokenSupply: ([mint]) => { const a = pre.get(mint); if (!a) return { error: { code: -32602, message: "Invalid param: not a Token mint" } }; const x = spl.MintLayout.decode(a.data); return ctx({ amount: x.supply.toString(), decimals: x.decimals, uiAmount: Number(x.supply) / 10 ** x.decimals, uiAmountString: String(Number(x.supply) / 10 ** x.decimals) }); },
    getTokenAccountsByOwner: ([owner, f, o]) => ctx([...pre.entries()].filter(([, a]) => { const t = tok(a); return t && t.owner.toBase58() === owner && (!f?.mint || t.mint.toBase58() === f.mint); }).map(([pubkey, a]) => ({ pubkey, account: info(a, encOf(o)) }))),
    getMinimumBalanceForRentExemption: ([n]) => 890_880 + n * 6_960,
    getLatestBlockhash: () => ctx({ blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", lastValidBlockHeight: 1_000 }),
    simulateTransaction: ([, o]) => ctx({ err: null, logs: [], unitsConsumed: 88_000, accounts: o?.accounts?.addresses ? o.accounts.addresses.map((a) => info(post.get(a) || pre.get(a), o.accounts.encoding)) : null }),
  };

  // ---------- Payday (documented shapes) ----------
  w.config = { ok: true, cluster: "mainnet", programId: LOCKER, ready: true, paused: false, marketOff: false, feeBps: 500, vaultAuthority: s.VAULT_AUTH, presets: [{ key: "7d", secs: 604800, label: "7 days", def: true }], minExpirySecs: 600, maxExpirySecs: 7776000, maxOffsetBps: 500, slippageBps: 100, farBps: 1500, origin: "https://payday.direct", usd: true };
  w.coin = (mint) => ({ ok: true, coin: { mint, name: "Example Coin", symbol: "EXMPL", image: "https://payday.direct/img/example.png", decimals: 6, tokenProgram: T22.toBase58(), isPump: true, problem: null, venue: "curve", quote: "sol", pair: "sol", marketPriced: true, price: 0.0000312, priceUsd: 0.0044, mcapSol: 31200, mcapUsd: 4368000, liqUsd: 7240, reliable: true, supplyWhole: 1_000_000_000, solUsd: 140 }, held: "5000000000000", blocked: false, problemText: null });
  w.quote = { pay: "8100000", fee: "405000", toSeller: "7695000", maxPay: "8181001", amountRaw: "250000000000" };
  // An honest fill of LISTING: the wallet pays `pay` and the network fee and receives the coins in its own account.
  w.honestFill = (b) => {
    const q = { ...w.quote, amountRaw: b.amountRaw };
    w.after({ sol: { [b.wallet]: -(Number(q.pay) + NETFEE) }, tokens: [[b.wallet, s.MINT, BigInt(b.amountRaw)]] });
    return { ok: true, tx: tx([fillIx({ buyer: new PublicKey(b.wallet), amount: b.amountRaw, maxPay: q.maxPay })]), units: 88112, networkFeeLamports: NETFEE, ...q, lockedPrice: { num: "30000000000", den: "1000000000000000" }, floored: false, rentLamports: 0, rentNote: null };
  };
  // An honest list: exactly what we asked for, the coins move into the new vault, the wallet pays the deposit.
  w.honestList = (b) => {
    const price = b.mode === "fixed" ? b.totalPriceRaw : b.mode === "usd" ? b.totalUsdMicro : 0;
    w.after({ sol: { [b.wallet]: -(DEPOSIT + NETFEE) }, tokens: [[b.wallet, b.mint, -BigInt(b.amountRaw)]] });
    return { ok: true, tx: tx([listIx({ seller: new PublicKey(b.wallet), mint: new PublicKey(b.mint), amount: b.amountRaw, mode: MODE[b.mode], price, expiresAt: b.expiresAt, buyer: b.buyer || null })]), units: 61240, networkFeeLamports: NETFEE, listing: s.NEW_LISTING, rentLamports: DEPOSIT, rentNote: "Comes back to you when the offer closes." };
  };
  w.offer = { id: s.LISTING, seller: s.SELLER, mint: s.MINT, coin: { mint: s.MINT, name: "Example Coin", symbol: "EXMPL", image: "https://payday.direct/img/example.png", decimals: 6 }, status: "open", mode: "usd", quote: "sol", amount: 1000000, remaining: 1000000, amountRaw: "1000000000000", remainingRaw: "1000000000000", totalPrice: 0, offsetBps: 0, floor: null, minFill: 0, minFillRaw: "0", private: false, buyer: null, feeBps: 500, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: new Date().toISOString(), fills: 0, ask: 0.0000307, askMcapUsd: 4298000, floorMcapUsd: null, floorAboveMarket: false, vsMarket: -0.015, market: { price: 0.0000312, mcapUsd: 4368000, pair: "sol", priceUsd: 0.0044, liqUsd: 7240, reliable: true, venue: "curve", solUsd: 140, supply: 1000000000 }, vaultOk: true, vaultNote: null, listSig: null, closeSig: null };
  const defaults = [
    ["/otc/config", () => [200, w.config]],
    ["/otc/coin/", (b, url) => [200, w.coin(url.split("/otc/coin/")[1].split("?")[0])]],
    ["/otc/holdings/", () => [200, { ok: true, coins: [{ mint: s.MINT, name: "Example Coin", symbol: "EXMPL", amount: "5000000000000", decimals: 6 }] }]],
    ["/otc/listings", () => [200, { ok: true, listings: [] }]],
    ["/otc/listing/", () => [200, { ok: true, listing: w.offer, fills: [] }]],
    ["/otc/list", (b) => [200, w.honestList(b)]],
    ["/otc/fill", (b) => [200, w.honestFill(b)]],
    ["/otc/confirm/", () => [200, { ok: true, status: "confirmed" }]],
  ];

  // The world as the Worker sees it: chain, Payday, pump.fun and Jupiter for SOL's price. Anything else is recorded.
  w.server = async (path, b) => {
    const req = new Request(`https://edge.test${path}`, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : {});
    try { return await otc(req, w.env, new URL(req.url), { body: http.body, json: http.json, limited: async () => {}, refuseBlocked: () => {} }); }
    catch (e) {
      if (!(e instanceof http.HttpError)) throw e;
      if (e.detail) w.logs.push(String(e.detail)); // src/index.js logs e.detail with console.error
      return http.json({ error: e.message }, e.status);
    }
  };
  w.env = { PAYDAY_API_KEY: KEY, SOLANA_RPC_URL: RPC };
  w.fetch = async (u, init = {}) => {
    const url = String(u), b = init.body ? JSON.parse(init.body) : null;
    const res = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith(PD)) {
      const path = url.slice(PD.length);
      w.sent.push({ path, b, headers: init.headers });
      const all = [...w.payday.entries(), ...defaults].filter(([p]) => path.startsWith(p)).sort((x, y) => y[0].length - x[0].length);
      if (!all.length) { w.unknown.push(url); return res(404, { ok: false }); }
      const [status, data] = all[0][1](b, url);
      return res(status, data);
    }
    if (url.startsWith(RPC)) {
      const fn = rpc[b.method];
      if (!fn) { w.unknown.push(`rpc ${b.method}`); return res(200, { jsonrpc: "2.0", id: b.id, error: { code: -32601, message: "Method not found" } }); }
      const out = fn(b.params || []);
      return res(200, out?.error ? { jsonrpc: "2.0", id: b.id, error: out.error } : { jsonrpc: "2.0", id: b.id, result: out });
    }
    if (url.startsWith("https://frontend-api-v3.pump.fun/sol-price")) return res(200, { solPrice: w.solUsd });
    if (url.startsWith("https://api.jup.ag/price/")) return res(200, { So11111111111111111111111111111111111111112: { usdPrice: w.solUsd } });
    if (url.startsWith("/api/otc/")) { w.browserCalls.push({ path: url, b }); return w.server(url, b); }
    w.unknown.push(url);
    return res(404, {});
  };

  // Default chain: the wallet, two coins it holds, an open offer by someone else, one by the wallet.
  w.sol(s.W, 1_000_000_000);
  w.mint(s.MINT, 6, 1_000_000_000_000_000n);
  w.mint(s.OTHER, 6, 1_000_000_000_000_000n);
  w.mint(s.JUNK, 6, 1_000_000_000_000_000n);
  w.token(s.W, s.MINT, 5_000_000_000_000n);
  w.token(s.W, s.OTHER, 90_000_000_000_000n);
  w.token(s.SELLER, s.MINT, 0n);
  w.token(s.ATTACKER, s.MINT, 0n);
  w.listing(s.LISTING, { seller: s.SELLER, mint: s.MINT, amount: 1_000_000_000_000n, remaining: 1_000_000_000_000n });
  w.listing(s.MY_LISTING, { seller: s.W, mint: s.MINT, amount: 1_000_000_000_000n, remaining: 1_000_000_000_000n });
  w.listing(s.JUNK_LISTING, { seller: s.ATTACKER, mint: s.JUNK, amount: 1_000_000_000_000n, remaining: 1_000_000_000_000n });
  return w;
}

// Each test gets a fresh world, a clean Payday cache and the world's fetch.
export function fresh() {
  const w = makeWorld();
  resetOtcCache();
  globalThis.fetch = w.fetch;
  return w;
}
