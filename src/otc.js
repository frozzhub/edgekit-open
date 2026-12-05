// OTC (T19, D16): Payday's on-chain OTC locker through Payday's API. Payday builds each unsigned transaction;
// we check every one before the wallet sees it (signer, programs, SOL spent against the quote) and fail closed.
// The API key lives only in the Worker secret PAYDAY_API_KEY: never sent to the browser, logged or put in an error.
import { VersionedTransaction, ComputeBudgetProgram, SystemProgram, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { HttpError, addr } from "./http.js";
import { rpcCall } from "./rpc.js";
import { solPrice } from "./feeds.js";

export const LOCKER = "7TW1MVpj9gMUQLcQRzdnKbc62Hw5Py3YbF7ehKA61j6C";
const BASE = "https://payday.direct/api/v1";
const OFF = "OTC isn't set up here yet.";
const CB = ComputeBudgetProgram.programId.toBase58(), ATA = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58();
const TOKEN_PROGS = new Set([TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
// Locker accounts and layout read from mainnet in money review 5 (docs/review/MONEY-REVIEW-5-OTC.md). Confirm with Payday.
const CONFIG = "8gNXJXVXe1mBu4nTxyVAygii1mWiu1mEUQRrYB4EfWTM", VAULT_AUTH = "Am9RFShJHqBp7VVrnuSfnmfFUzg64aS6Ywf24Mdtojw4";
const MODES = { fixed: 0, usd: 2 }; // market (1) can't be checked yet: its price, offset and floor offsets are unknown
const UNPROVEN = "Market-price offers and a smallest buy are off here until we can check them. Use a market cap or fixed SOL price.";
const KNOWN = new Set([LOCKER, CB, ATA, SystemProgram.programId.toBase58(), TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
// Deposits a tx may open: list = offer + vault (3,347,720 lamports on mainnet, plus margin). The others open at
// most the wallet's own token account, allowed (ATA_RENT) only when it doesn't exist yet.
export const RENT_CAP = { list: 4_000_000n, fill: 0n, cancel: 0n, return: 0n };
export const ATA_RENT = 2_100_000n; // a Token-2022 account with its extension, with room to spare
const PRIORITY_CAP = 100_000n; // lamports of priority fee we accept from Payday's compute-budget settings
const BAD = "Payday sent a transaction we couldn't check, so we didn't show it to your wallet. Nothing was signed.";
const bad = (why) => new HttpError(502, BAD, `otc tx refused: ${why}`);

// ---------- pure checks (tested in test/otc.test.js) ----------

// Signer, programs, instructions and lookups of a tx Payday built. Returns the network fee it allows
// (base fee + priority). Throws 502 on anything else. refs = addresses the locker instruction must touch;
// check(data, accounts) reads the locker instruction itself; mint = the only coin the wallet may open an account for.
export function checkOtcTx(b64, wallet, refs = [], { check, mint } = {}) {
  if (typeof b64 !== "string" || !b64 || b64.length > 2000) throw bad("missing or oversized");
  let tx;
  try { tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64")); } catch { throw bad("unreadable"); }
  const m = tx.message, keys = m.staticAccountKeys.map((k) => k.toBase58());
  if (m.header.numRequiredSignatures !== 1 || keys[0] !== wallet) throw bad(`signers ${keys.slice(0, m.header.numRequiredSignatures).join(",")}`);
  if (tx.signatures.length !== 1 || tx.signatures[0].some((x) => x !== 0)) throw bad("already signed");
  if (m.addressTableLookups?.length) throw bad("lookup tables");
  let locker = 0, cuLimit = null, cuPrice = null, atas = 0;
  for (const ix of m.compiledInstructions) {
    const p = keys[ix.programIdIndex], d = Buffer.from(ix.data), ks = ix.accountKeyIndexes.map((i) => keys[i]);
    if (!KNOWN.has(p)) throw bad(`program ${p}`);
    if (p === LOCKER) { locker++; if (refs.some((r) => !ks.includes(r))) throw bad("locker ix misses the offer or coin"); check?.(d, ks); continue; }
    if (p === CB) {
      if (d[0] === 2 && d.length === 5 && cuLimit == null) cuLimit = BigInt(d.readUInt32LE(1));
      else if (d[0] === 3 && d.length === 9 && cuPrice == null) cuPrice = d.readBigUInt64LE(1);
      else throw bad("compute budget ix");
      continue;
    }
    // Create / CreateIdempotent one token account, paid for and owned by the wallet, for this coin only.
    if (p === ATA && d.length <= 1 && (d[0] ?? 0) <= 1 && ks[0] === wallet && ks[2] === wallet && (!mint || ks[3] === mint) && ++atas <= 1) continue;
    // System, Token and Token-2022 run inside the locker; nothing Payday builds needs them at the top level.
    throw bad(`helper ix on ${p}`);
  }
  if (locker !== 1) throw bad(`${locker} locker instructions`);
  const priority = cuPrice ? ((cuLimit ?? 1_400_000n) * cuPrice + 999_999n) / 1_000_000n : 0n;
  if (priority > PRIORITY_CAP) throw bad(`priority fee ${priority}`);
  return 5_000n + priority;
}

const digits = (v, n = 20) => typeof v === "string" && new RegExp(`^\\d{1,${n}}$`).test(v);
// A fill quote must add up, carry at most a 1% limit over the price, a fee of at most 5%, and the amount asked for.
export function checkFillQuote(r, amountRaw) {
  if (!["pay", "fee", "toSeller", "maxPay", "amountRaw"].every((k) => digits(r?.[k]))) throw bad("fill quote fields");
  const pay = BigInt(r.pay), fee = BigInt(r.fee), toSeller = BigInt(r.toSeller), maxPay = BigInt(r.maxPay);
  if (pay <= 0n || fee + toSeller !== pay) throw bad("fill quote doesn't add up");
  if (maxPay < pay || maxPay > pay + (pay + 99n) / 100n + 1n) throw bad(`maxPay ${maxPay} over pay ${pay} + 1%`);
  if (fee * 10_000n > pay * 500n + 10_000n) throw bad("fee over 5%");
  if (BigInt(r.amountRaw) !== BigInt(amountRaw)) throw bad("fill amount changed");
  return { pay, fee, toSeller, maxPay };
}

// ---------- the locker instruction (layout from mainnet, review 5) ----------
const u64 = (d, o) => d.readBigUInt64LE(o);
function at(ks, want) { for (const [i, v] of Object.entries(want)) if (ks[i] !== v) throw bad(`locker account ${i} is ${ks[i]}, not ${v}`); }
export const ataOf = (mint, owner, program) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true, new PublicKey(program)).toBase58();
// list: tag 2, 87 bytes: amount @9, mode @17, quote @18, price @19, expiresAt @45, buyer @53, feeBps @85.
// Bytes 27-44 hold floor, smallest fill and offset in an unknown order: all zero is the only value we accept.
export const listCheck = (wallet, listing, mint, program, amountRaw, f) => (d, ks) => {
  if (d.length !== 87 || d[0] !== 2 || ks.length !== 14) throw bad(`not a list: tag ${d[0]}, ${d.length} bytes, ${ks.length} accounts`);
  at(ks, { 0: wallet, 1: CONFIG, 2: listing, 4: VAULT_AUTH, 5: mint, 6: ataOf(mint, wallet, program), 7: program });
  const buyer = f.buyer ? new PublicKey(f.buyer).toBuffer() : Buffer.alloc(32);
  if (u64(d, 9) !== amountRaw || d[17] !== MODES[f.mode] || d[18] !== 0 || u64(d, 19) !== BigInt(f.mode === "usd" ? f.totalUsdMicro : f.totalPriceRaw)
    || d.readBigInt64LE(45) !== BigInt(f.expiresAt) || !d.subarray(53, 85).equals(buyer) || d.readUInt16LE(85) !== 500 || d.subarray(27, 45).some((x) => x)) throw bad("list fields differ from the request");
};
// fill: tag 3, 17 bytes: amount @1, maxPay @9. Accounts: buyer, config, offer, vault, vault authority, mint, buyer's
// token account, token program, system, seller, fee, 4 price accounts, instructions sysvar, seller's token account.
export const fillCheck = (wallet, listing, o, program, amountRaw, maxPay) => (d, ks) => {
  if (d.length !== 17 || d[0] !== 3 || ks.length !== 17) throw bad(`not a fill: tag ${d[0]}, ${d.length} bytes, ${ks.length} accounts`);
  at(ks, { 0: wallet, 1: CONFIG, 2: listing, 4: VAULT_AUTH, 5: o.mint, 6: ataOf(o.mint, wallet, program), 7: program, 9: o.seller });
  if (u64(d, 1) !== amountRaw || u64(d, 9) !== maxPay) throw bad(`fill amount ${u64(d, 1)} / limit ${u64(d, 9)} differ from the quote`);
};
// cancel / return: no sample on chain yet, so the layout is unknown. Checked only as far as proven: not another known
// action (0 admin, 2 list, 3 fill), the wallet first, the offer and the wallet's coin account in it. The test run then
// requires exactly the offer's remaining coins back in the wallet.
export const closeCheck = (wallet, listing, mine) => (d, ks) => {
  if ([0, 2, 3].includes(d[0]) || ks[0] !== wallet || !ks.includes(listing) || !ks.includes(mine)) throw bad(`not a cancel or return: tag ${d[0]}`);
};

// The most SOL the wallet may lose to a tx: the quote, the deposits it opens, and its network fee.
export const spendLimit = (kind, quote, fee) => quote + RENT_CAP[kind] + fee;

export function rawAmount(v, what) {
  if (!digits(v) || BigInt(v) <= 0n || BigInt(v) > 18_446_744_073_709_551_615n) throw new HttpError(400, `Enter the ${what} as a whole number of the coin's smallest unit.`);
  return BigInt(v);
}
const usdMicro = (v, what) => {
  if (typeof v !== "string" || !/^\d{1,15}(\.\d{1,6})?$/.test(v.trim())) throw new HttpError(400, `Enter the ${what} in dollars, like 250000.`);
  const [w, f = ""] = v.trim().split(".");
  const n = BigInt(w) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
  if (n <= 0n) throw new HttpError(400, `The ${what} must be above $0.`);
  return n;
};
export function supplyRaw(coin) {
  if (digits(coin?.supply, 30) && BigInt(coin.supply) > 0n) return BigInt(coin.supply);
  if (Number.isInteger(coin?.decimals) && coin.decimals <= 12 && Number.isSafeInteger(coin?.supplyWhole) && coin.supplyWhole > 0) return BigInt(coin.supplyWhole) * 10n ** BigInt(coin.decimals);
  throw new HttpError(502, "Couldn't read this coin's supply. Try again in a moment.", "otc coin supply missing");
}

// Our list form -> Payday's /otc/list price fields. Prices are market caps on the total supply (how pages show
// them); the totals are for the amount listed. b: { mode, mcapUsd | totalLamports | offsetBps, floorMcapUsd?,
// expiresIn, minFillRaw?, buyer? }.
export function listFields(b, coin, amountRaw, wallet, cfg = {}, now = Math.floor(Date.now() / 1000)) {
  const out = { quote: "sol", mode: b?.mode };
  const supply = supplyRaw(coin);
  if (b?.mode === "usd") {
    if (cfg.usd === false) throw new HttpError(400, "Market cap offers are switched off right now.");
    const total = (usdMicro(b.mcapUsd, "market cap") * amountRaw) / supply;
    if (total <= 0n) throw new HttpError(400, "That price is too small for this amount. Raise the market cap or the amount.");
    out.totalUsdMicro = total.toString();
  } else if (b?.mode === "fixed") {
    const lamports = rawAmount(b.totalLamports, "price");
    out.totalPriceRaw = lamports.toString();
  } else if (b?.mode === "market") {
    if (cfg.marketOff) throw new HttpError(400, "Market-price offers are switched off for now. Use a market cap price.");
    if (!coin.marketPriced) throw new HttpError(400, "This coin doesn't trade against SOL, so it can't take a market-price offer. Use a market cap price.");
    const max = Number.isInteger(cfg.maxOffsetBps) ? Math.min(cfg.maxOffsetBps, 500) : 500;
    if (!Number.isInteger(b.offsetBps) || Math.abs(b.offsetBps) > max) throw new HttpError(400, `Set the price between -${max / 100}% and +${max / 100}% of the market.`);
    out.offsetBps = b.offsetBps;
    if (b.floorMcapUsd != null && b.floorMcapUsd !== "") {
      const solUsd = BigInt(Math.round(Number(coin.solUsd) * 1e6));
      if (!(solUsd > 0n)) throw new HttpError(502, "Couldn't read SOL's price to set the floor. Try again in a moment.", "otc solUsd missing");
      const floor = (usdMicro(b.floorMcapUsd, "floor") * amountRaw * 1_000_000_000n) / (supply * solUsd);
      if (floor <= 0n) throw new HttpError(400, "That floor is too small for this amount.");
      out.floorTotalRaw = floor.toString();
    }
  } else throw new HttpError(400, "Pick how to price the offer.");
  const min = Number.isInteger(cfg.minExpirySecs) ? cfg.minExpirySecs : 600, max = Number.isInteger(cfg.maxExpirySecs) ? cfg.maxExpirySecs : 7_776_000;
  if (!Number.isInteger(b.expiresIn) || b.expiresIn < min || b.expiresIn > max) throw new HttpError(400, "Pick an expiry from 10 minutes to 90 days.");
  out.expiresAt = now + b.expiresIn;
  if (b.minFillRaw != null && b.minFillRaw !== "") {
    const mf = rawAmount(b.minFillRaw, "smallest fill");
    if (mf > amountRaw) throw new HttpError(400, "The smallest fill can't be more than the amount you list.");
    out.minFillRaw = mf.toString();
  }
  if (b.buyer != null && b.buyer !== "") {
    out.buyer = addr(b.buyer, "buyer wallet");
    if (out.buyer === wallet) throw new HttpError(400, "The private buyer can't be your own wallet.");
  }
  return out;
}

// Plain words for Payday's refusal codes (guide: "Codes to branch on").
const CODES = {
  NOT_HELD: "Your wallet doesn't hold that much of this coin.",
  NOT_ALLOWED: "The locker doesn't take this coin. It only takes pump.fun coins that can't be minted or frozen.",
  SOL_ONLY: "Offers are priced in SOL only.",
  QUOTE_MISMATCH: "This coin doesn't trade against SOL, so it can't take a market-price offer. Use a market cap price.",
  MARKET_OFF: "Market-price offers are switched off for now. Market cap offers still work.",
  ABOVE_MARKET: "This offer's price sits above the market right now. It comes down about 3% a minute: try again shortly.",
  NO_FILL_BELOW_FLOOR: "The market is under the seller's floor, so this offer can't fill right now.",
  BAD_EXPIRY: "Pick an expiry from 10 minutes to 90 days.",
  BAD_OFFSET: "Set the price between -5% and +5% of the market.",
  NOT_BUYER: "This is a private offer for another wallet.",
  NOT_SELLER: "Only the seller can cancel this offer.",
  NO_FILL_BELOW_MIN: "That's under this offer's smallest fill.",
  NO_FILL_TAKE_REST: "That would leave less than the smallest fill behind. Buy all that's left instead.",
  NO_FILL_PRICE_MOVED: "The price changed just now. Try again in a moment and check the new price.",
  USD_OFF: "Market cap offers are switched off right now.",
  PAUSED: "New offers and buys are paused for now. Cancel and return still work.",
};
const ERR_CODES = { 6016: "The price moved past your limit. Check the new price and try again.", 6022: CODES.NO_FILL_PRICE_MOVED, 6032: "SOL's price feed is out of date. Try again in a moment.", 6033: "SOL's price feed is out of date. Try again in a moment.", 6034: "SOL's price is moving too fast. Try again in a moment." };
// Payday's own words are data, shown only as escaped text and only when we have none of our own.
const clean = (s) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) : "");
export function refusal(b) {
  return ERR_CODES[b?.errCode] || CODES[b?.code] || clean(b?.error) || "Payday refused that.";
}

// Plain words for a failed simulation.
export function simWords(err, logs = []) {
  if (!err) return null;
  const all = JSON.stringify(err) + " " + logs.join(" ");
  if (/AccountNotFound/.test(all)) return "Your wallet has no SOL yet. Add some SOL for fees, then try again.";
  if (/insufficient lamports|InsufficientFunds/i.test(all)) return "Not enough SOL in your wallet for this.";
  const n = all.match(/"Custom":(\d+)/)?.[1];
  if (n && ERR_CODES[n]) return ERR_CODES[n];
  if (/BlockhashNotFound/.test(all)) return "The network moved on before we could check it. Try again.";
  return `Solana's test run of this failed (${JSON.stringify(err).slice(0, 120)}). Nothing was sent.`;
}

// ---------- Payday + chain ----------
async function pd(env, path, init = {}) {
  const key = env.PAYDAY_API_KEY;
  if (!key) throw new HttpError(503, OFF);
  const where = `payday ${init.method || "GET"} ${path.split("?")[0]}`;
  let res;
  try {
    res = await fetch(BASE + path, { ...init, redirect: "manual", headers: { authorization: `Bearer ${key}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(15_000) });
  } catch (e) { throw new HttpError(502, "Couldn't reach Payday right now. Try again in a moment.", `${where}: ${e?.name}`); }
  const no = (why) => new HttpError(502, "Payday didn't answer properly. Try again in a moment.", `${where}: ${why}`);
  if (res.status >= 300 && res.status < 400) throw no(`redirect ${res.status}`); // never follow with the key attached
  const text = await res.text().catch(() => "");
  if (text.includes(key)) throw no("reply carried the key"); // not even its error text goes further
  let b = null;
  try { b = JSON.parse(text); } catch {}
  if (res.ok && b && b.ok !== false) return b;
  if (res.status === 400) throw Object.assign(new HttpError(400, refusal(b)), { code: b?.code || "REFUSED" });
  if (res.status === 401) throw new HttpError(503, "OTC isn't working here right now. Try again later.", `${where}: 401 ${clean(b?.error?.code)}`);
  if (res.status === 403 || res.status === 404) throw new HttpError(404, "That offer doesn't exist, or it's private to another site.");
  if (res.status === 429) throw new HttpError(429, "OTC is busy right now. Try again in a minute.", `${where}: 429`);
  throw new HttpError(502, "Payday didn't answer properly. Try again in a moment.", `${where}: ${res.status}`);
}
const memo = new Map(); // short per-isolate cache for public reads (Payday has a daily quota per key)
export const resetOtcCache = () => memo.clear(); // tests
async function cachedPd(env, path, ttl) {
  const hit = memo.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  const v = await pd(env, path);
  if (memo.size > 500) memo.clear();
  memo.set(path, { at: Date.now(), v });
  return v;
}
async function lockerConfig(env) {
  const c = await cachedPd(env, "/otc/config", 60_000);
  // Our RPC is mainnet: a locker anywhere else, or another program, gets nothing built here.
  if (c.programId !== LOCKER || c.cluster !== "mainnet" || c.ready === false) throw new HttpError(503, "Payday's OTC locker isn't ready on mainnet right now.", `otc config ${clean(c.programId)} ${clean(c.cluster)} ${c.ready}`);
  return c;
}

// ---------- chain reads (never Payday's numbers) ----------
const acct = (v) => (v ? { owner: v.owner, data: Buffer.from(v.data?.[0] || "", "base64") } : null);
const account = async (env, a) => acct((await rpcCall(env, "getAccountInfo", [a, { encoding: "base64", commitment: "confirmed" }]))?.value);
const tokAmount = (a) => (a && TOKEN_PROGS.has(a.owner) && a.data.length >= 72 ? u64(a.data, 64) : null);
const heldBy = async (env, ata) => tokAmount(await account(env, ata)) ?? 0n;
const b58 = (d, o) => new PublicKey(d.subarray(o, o + 32)).toBase58();
// The coin's decimals, supply and token program, from its mint.
export async function mintInfo(env, mint) {
  const a = await account(env, mint);
  if (!a || !TOKEN_PROGS.has(a.owner) || a.data.length < 82 || a.data[45] !== 1) throw new HttpError(502, "Couldn't read this coin on chain. Try again in a moment.", `otc mint ${mint}`);
  return { decimals: a.data[44], supply: u64(a.data, 36), program: a.owner };
}
// An offer as the locker stores it: magic, seller @22, mint @54, remaining @134.
export async function offerInfo(env, listing) {
  const a = await account(env, listing);
  if (!a || a.owner !== LOCKER || a.data.length < 142 || a.data.toString("latin1", 0, 8) !== "OTCLIST1") throw new HttpError(404, "That offer isn't open on chain.");
  return { seller: b58(a.data, 22), mint: b58(a.data, 54), remaining: u64(a.data, 134) };
}

// Test-runs the tx and refuses it if the wallet would lose more SOL than `limit`, or (tok) if the wallet's coin
// account doesn't change by exactly tok.change. tok.rent is allowed on top when that account doesn't exist yet.
export async function simulateSpend(env, b64, wallet, limit, tok = null) {
  const addresses = tok ? [wallet, tok.account] : [wallet];
  const [bal, sim, pre] = await Promise.all([
    rpcCall(env, "getBalance", [wallet, { commitment: "confirmed" }]),
    rpcCall(env, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses } }]),
    tok ? account(env, tok.account) : null,
  ]);
  const v = sim?.value;
  if (v?.err) return { problem: simWords(v.err, v.logs || []), cost: null };
  const post = v?.accounts?.[0]?.lamports;
  if (post == null || bal?.value == null) throw bad("no balance from the test run");
  if (tok) {
    const before = pre ? tokAmount(pre) : 0n, after = tokAmount(acct(v.accounts[1]));
    if (before == null || after == null || after - before !== tok.change) throw bad(`coins ${before} -> ${after}, expected a change of ${tok.change}`);
    if (!pre) limit += tok.rent;
  }
  const cost = BigInt(bal.value) - BigInt(post);
  if (cost > limit) throw bad(`spends ${cost} over limit ${limit}`);
  return { problem: null, cost: cost.toString() };
}

// ---------- routes ----------
const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
export async function otc(req, env, url, { body, limited, refuseBlocked, json }) {
  const path = url.pathname, method = req.method, sp = url.searchParams;
  if (!env.PAYDAY_API_KEY) throw new HttpError(503, OFF);
  try {
    await limited(env, req, "otc");
    let m;
    if (method === "GET") {
      if (path === "/api/otc/config") return json(await cachedPd(env, "/otc/config", 60_000));
      if (path === "/api/otc/listings") {
        const q = new URLSearchParams();
        if (sp.get("mint")) q.set("mint", addr(sp.get("mint"), "coin address"));
        if (sp.get("mine") === "1") { q.set("wallet", addr(sp.get("wallet") || "", "wallet")); q.set("mine", "1"); return json(await pd(env, `/otc/listings?${q}`)); }
        return json(await cachedPd(env, `/otc/listings?${q}`, 15_000));
      }
      if ((m = path.match(/^\/api\/otc\/listing\/([^/]+)$/))) {
        const id = addr(m[1], "offer address"), r = await pd(env, `/otc/listing/${id}`);
        // An open offer's coin, seller and decimals come from chain; a closed one has no account left to read.
        const o = r.listing && (await offerInfo(env, id).catch((e) => { if (e.status === 404) return null; throw e; }));
        if (!o) return json(r);
        const { decimals } = await mintInfo(env, o.mint);
        return json({ ...r, listing: { ...r.listing, mint: o.mint, seller: o.seller, coin: { ...r.listing.coin, mint: o.mint, decimals } } });
      }
      if ((m = path.match(/^\/api\/otc\/coin\/([^/]+)$/))) {
        const mint = addr(m[1], "coin address"), w = sp.get("wallet") && addr(sp.get("wallet"), "wallet");
        const r = w ? await pd(env, `/otc/coin/${mint}?wallet=${w}`) : await cachedPd(env, `/otc/coin/${mint}`, 15_000);
        if (!r.coin || r.coin.problem || r.blocked) return json(r);
        // Decimals, supply, holdings and SOL's price are ours; Payday's would set the amount and price listed.
        const [mi, solUsd] = await Promise.all([mintInfo(env, mint), solPrice(env).catch(() => null)]);
        const coin = { ...r.coin, decimals: mi.decimals, supply: String(mi.supply), supplyWhole: Number(mi.supply) / 10 ** mi.decimals, solUsd };
        return json({ ...r, coin, ...(w ? { held: String(await heldBy(env, ataOf(mint, w, mi.program))) } : {}) });
      }
      if ((m = path.match(/^\/api\/otc\/holdings\/([^/]+)$/))) return json(await pd(env, `/otc/holdings/${addr(m[1], "wallet")}`));
      if ((m = path.match(/^\/api\/otc\/history\/([^/]+)$/))) return json(await pd(env, `/otc/history/${addr(m[1], "wallet")}`));
      // After our own send confirms: lets Payday's offer list catch up (index=1). Read-only for us.
      if ((m = path.match(/^\/api\/otc\/confirm\/([^/]+)$/)) && SIG.test(m[1])) return json(await pd(env, `/otc/confirm/${m[1]}?index=1`));
    }

    if (method === "POST" && (m = path.match(/^\/api\/otc\/(list|fill|cancel|return)$/))) {
      const kind = m[1];
      refuseBlocked(env, req);
      await limited(env, req, "otc-build");
      const b = await body(req), wallet = addr(b.wallet, "wallet");
      const cfg = await lockerConfig(env);
      const post = (p, x) => pd(env, p, { method: "POST", body: JSON.stringify(x) });

      if (kind === "list") {
        const mint = addr(b.mint, "coin address"), amountRaw = rawAmount(b.amountRaw, "amount");
        const c = await pd(env, `/otc/coin/${mint}?wallet=${wallet}`);
        if (!c.coin || c.coin.problem || c.blocked) throw Object.assign(new HttpError(400, CODES.NOT_ALLOWED), { code: "NOT_ALLOWED" });
        const [mi, solUsd] = await Promise.all([mintInfo(env, mint), b.mode === "market" ? solPrice(env).catch(() => null) : null]);
        const mine = ataOf(mint, wallet, mi.program);
        if ((await heldBy(env, mine)) < amountRaw) throw Object.assign(new HttpError(400, CODES.NOT_HELD), { code: "NOT_HELD" });
        const coin = { ...c.coin, decimals: mi.decimals, supply: String(mi.supply), solUsd };
        const fields = listFields(b, coin, amountRaw, wallet, cfg);
        if (!(fields.mode in MODES) || fields.minFillRaw) throw new HttpError(503, UNPROVEN);
        const r = await post("/otc/list", { wallet, mint, amountRaw: amountRaw.toString(), ...fields });
        const listing = addr(r.listing, "offer address");
        const fee = checkOtcTx(r.tx, wallet, [listing, mint], { mint, check: listCheck(wallet, listing, mint, mi.program, amountRaw, fields) });
        const sim = await simulateSpend(env, r.tx, wallet, spendLimit("list", 0n, fee), { account: mine, change: -amountRaw, rent: 0n });
        if (sim.problem) return json({ problem: sim.problem });
        return json({ tx: r.tx, listing, costLamports: sim.cost, networkFeeLamports: Number(r.networkFeeLamports) || 0, summary: { ...fields, mint, amountRaw: amountRaw.toString(), decimals: mi.decimals, name: coin.name, symbol: coin.symbol, image: coin.image } });
      }

      const listing = addr(b.listing, "offer address");
      if (kind === "fill") {
        const amountRaw = rawAmount(b.amountRaw, "amount");
        const r = await post("/otc/fill", { wallet, listing, amountRaw: amountRaw.toString() });
        const q = checkFillQuote(r, amountRaw);
        const o = await offerInfo(env, listing), mi = await mintInfo(env, o.mint), mine = ataOf(o.mint, wallet, mi.program);
        const fee = checkOtcTx(r.tx, wallet, [listing], { mint: o.mint, check: fillCheck(wallet, listing, o, mi.program, amountRaw, q.maxPay) });
        const sim = await simulateSpend(env, r.tx, wallet, spendLimit("fill", q.maxPay, fee), { account: mine, change: amountRaw, rent: ATA_RENT });
        if (sim.problem) return json({ problem: sim.problem });
        return json({ tx: r.tx, pay: r.pay, fee: r.fee, toSeller: r.toSeller, maxPay: r.maxPay, amountRaw: r.amountRaw, mint: o.mint, decimals: mi.decimals, floored: !!r.floored, costLamports: sim.cost, rentLamports: Number(r.rentLamports) || 0, networkFeeLamports: Number(r.networkFeeLamports) || 0 });
      }
      const r = await post(`/otc/${kind}`, { wallet, listing });
      const o = await offerInfo(env, listing);
      if (o.seller !== wallet) throw Object.assign(new HttpError(400, CODES.NOT_SELLER), { code: "NOT_SELLER" });
      const mi = await mintInfo(env, o.mint), mine = ataOf(o.mint, wallet, mi.program);
      const fee = checkOtcTx(r.tx, wallet, [listing], { mint: o.mint, check: closeCheck(wallet, listing, mine) });
      const sim = await simulateSpend(env, r.tx, wallet, spendLimit(kind, 0n, fee), { account: mine, change: o.remaining, rent: ATA_RENT });
      if (sim.problem) return json({ problem: sim.problem });
      return json({ tx: r.tx, costLamports: sim.cost, networkFeeLamports: Number(r.networkFeeLamports) || 0 });
    }
  } catch (e) {
    // Refusals carry Payday's stable code so the page can branch (rebuild a fill whose price moved).
    if (e instanceof HttpError && e.code) return json({ error: e.message, code: e.code }, e.status);
    throw e;
  }
  throw new HttpError(404, "Not found.");
}
