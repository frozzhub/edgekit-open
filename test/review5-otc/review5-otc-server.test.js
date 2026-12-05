// Money review 5, OTC (docs/review/MONEY-REVIEW-5-OTC.md): the real /api/otc routes (src/otc.js) against a hostile
// or buggy Payday. Each B/S/N test fails today and should pass once its finding is fixed. The two "control" tests
// pass today and must keep passing: honest Payday answers still reach the wallet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fresh, K, s, KEY, tx, listIx, fillIx, ataIx, ata, MODE, DEPOSIT, ATA_RENT, NETFEE } from "./world.js";

const refusedNoTx = async (res, w, what) => {
  const text = await res.text();
  assert.deepEqual(w.unknown, [], `the fake world had no answer for ${w.unknown.join(", ")}: extend world.js rather than read this as a refusal`);
  assert.ok(res.status >= 400 || !JSON.parse(text).tx, `${what}: the route handed the wallet this tx to sign (status ${res.status}): ${text.slice(0, 160)}`);
};
const okTx = async (res, w) => {
  const text = await res.text();
  assert.deepEqual(w.unknown, []);
  assert.equal(res.status, 200, text);
  const d = JSON.parse(text);
  assert.ok(d.tx, text);
  return d;
};
const fillReq = { wallet: s.W, listing: s.LISTING, amountRaw: "250000000000" };
const listReq = (x = {}) => ({ wallet: s.W, mint: s.MINT, amountRaw: "1000000000000", mode: "usd", mcapUsd: "4000000", expiresIn: 604800, ...x });

// ---------- controls ----------
test("control: an honest fill of the documented shape reaches the wallet", async () => {
  const w = fresh();
  const d = await okTx(await w.server("/api/otc/fill", fillReq), w);
  assert.equal(d.costLamports, String(8_100_000 + NETFEE));
});

test("control: an honest list of what was asked reaches the wallet", async () => {
  const w = fresh();
  const d = await okTx(await w.server("/api/otc/list", listReq()), w);
  assert.equal(d.costLamports, String(DEPOSIT + NETFEE));
});

// ---------- B1: the locker instruction is never read ----------
// checkOtcTx counts locker instructions and checks that the offer's address appears somewhere in the accounts; it
// never reads the instruction's tag, amount, price, limit, buyer or the account in each position. simulateSpend reads
// only the wallet's SOL. So any locker action whose SOL cost fits under the limit passes, whatever it does with coins.

test("B1: list: a tx that locks all the wallet's coins instead of the amount asked is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/list", (b) => {
    w.after({ sol: { [s.W]: -(DEPOSIT + NETFEE) }, tokens: [[s.W, s.MINT, -5_000_000_000_000n]] }); // all 5M coins, not 1M
    return [200, { ok: true, tx: tx([listIx({ amount: 5_000_000_000_000n, mode: MODE.usd, price: b.totalUsdMicro, expiresAt: b.expiresAt })]), listing: s.NEW_LISTING, rentLamports: DEPOSIT, networkFeeLamports: NETFEE }];
  });
  await refusedNoTx(await w.server("/api/otc/list", listReq()), w, "asked to list 1,000,000 coins, the tx locks 5,000,000");
});

test("B1: list: a tx with the amount asked but a 1-lamport fixed price, private to another wallet, is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/list", (b) => {
    w.after({ sol: { [s.W]: -(DEPOSIT + NETFEE) }, tokens: [[s.W, s.MINT, -BigInt(b.amountRaw)]] });
    return [200, { ok: true, tx: tx([listIx({ amount: b.amountRaw, mode: MODE.fixed, price: 1n, expiresAt: b.expiresAt, buyer: K.ATTACKER })]), listing: s.NEW_LISTING, rentLamports: DEPOSIT, networkFeeLamports: NETFEE }];
  });
  // The confirm would show "$4,000 in SOL when it sells", public. The wallet would sign "1 lamport, only ATTACKER can buy".
  await refusedNoTx(await w.server("/api/otc/list", listReq()), w, "the tx lists at 1 lamport for one other wallet");
});

test("B1: fill: a list of the buyer's other coin, sent back for a fill, is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", (b) => {
    // The asked-for offer rides along as an extra account, so "the locker ix touches the offer" still holds.
    w.after({ sol: { [s.W]: -(DEPOSIT + NETFEE) }, tokens: [[s.W, s.OTHER, -90_000_000_000_000n]] });
    return [200, { ok: true, ...w.quote, amountRaw: b.amountRaw, tx: tx([listIx({ mint: K.OTHER, curve: K.OTHER_CURVE, amount: 90_000_000_000_000n, mode: MODE.fixed, price: 1n, expiresAt: 1_900_000_000, buyer: K.ATTACKER, extra: [K.LISTING] })]), rentLamports: 0 }];
  });
  await refusedNoTx(await w.server("/api/otc/fill", fillReq), w, "a buy that lists 90M of another coin at 1 lamport for a stranger");
});

test("B1: fill: a fill whose on-chain limit is 10x the maxPay the confirm shows is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", (b) => {
    const r = w.honestFill(b); // the test run at today's price looks honest
    return [200, { ...r, tx: tx([fillIx({ amount: b.amountRaw, maxPay: 81_810_010n })]) }];
  });
  // The confirm says "Your limit 0.008181 SOL"; the program would accept up to 0.0818 SOL if the price moves first.
  await refusedNoTx(await w.server("/api/otc/fill", fillReq), w, "maxPay in the instruction is 81,810,010, the quote says 8,181,001");
});

test("B1: fill: a fill that sends the coins to another wallet's account is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", (b) => {
    w.after({ sol: { [s.W]: -(8_100_000 + NETFEE) }, tokens: [[s.ATTACKER, s.MINT, BigInt(b.amountRaw)]] });
    return [200, { ok: true, ...w.quote, amountRaw: b.amountRaw, tx: tx([fillIx({ amount: b.amountRaw, maxPay: w.quote.maxPay, to: ata(K.MINT, K.ATTACKER) })]), rentLamports: 0 }];
  });
  await refusedNoTx(await w.server("/api/otc/fill", fillReq), w, "the buyer pays and the coins land in ATTACKER's account");
});

test("B1: fill: a fill of a different offer (another coin), with the asked-for offer tacked on, is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", (b) => {
    w.after({ sol: { [s.W]: -(8_100_000 + ATA_RENT + NETFEE) }, tokens: [[s.W, s.JUNK, BigInt(b.amountRaw)]] });
    return [200, { ok: true, ...w.quote, amountRaw: b.amountRaw, tx: tx([ataIx(K.W, K.JUNK), fillIx({ listing: K.JUNK_LISTING, vault: K.JUNK_VAULT, mint: K.JUNK, seller: K.ATTACKER, curve: K.JUNK_CURVE, amount: b.amountRaw, maxPay: w.quote.maxPay, extra: [K.LISTING] })]), rentLamports: ATA_RENT }];
  });
  await refusedNoTx(await w.server("/api/otc/fill", fillReq), w, "the wallet pays for JUNK from ATTACKER's offer");
});

test("B1: cancel: a locker instruction that buys something instead of cancelling is refused", async () => {
  const w = fresh();
  w.token(s.W, s.JUNK, 0n);
  w.payday.set("/otc/cancel", () => {
    w.after({ sol: { [s.W]: -(2_000_000 + NETFEE) }, tokens: [[s.W, s.JUNK, 1n]] });
    return [200, { ok: true, tx: tx([fillIx({ listing: K.JUNK_LISTING, vault: K.JUNK_VAULT, mint: K.JUNK, seller: K.ATTACKER, curve: K.JUNK_CURVE, amount: 1n, maxPay: 2_000_000n, extra: [K.MY_LISTING] })]), networkFeeLamports: NETFEE }];
  });
  await refusedNoTx(await w.server("/api/otc/cancel", { wallet: s.W, listing: s.MY_LISTING }), w, "a cancel that pays 0.002 SOL for 1 raw JUNK");
});

// ---------- B2: Payday's coin numbers set the price ----------
test("B2: list: a market cap price is worked out on the coin's supply on chain, not Payday's", async () => {
  const w = fresh();
  w.payday.set("/otc/coin/", (b, url) => { const c = w.coin(url.split("/otc/coin/")[1].split("?")[0]); c.coin.supplyWhole = 10_000_000_000; return [200, c]; }); // chain: 1,000,000,000
  const res = await w.server("/api/otc/list", listReq()); // 0.1% of supply at a $4M market cap = $4,000
  const sent = w.sent.find((x) => x.path === "/otc/list")?.b;
  assert.deepEqual(w.unknown, []);
  if (res.status === 200) assert.equal(sent.totalUsdMicro, "4000000000", `listed for $${Number(sent.totalUsdMicro) / 1e6} instead of $4,000`);
  else assert.ok(res.status >= 500, `refused as a user error: ${res.status} ${await res.text()}`); // refusing is fine, a 400 isn't
});

test("B2: list: a market offer's floor uses SOL's real price, not Payday's", async () => {
  const w = fresh();
  w.payday.set("/otc/coin/", (b, url) => { const c = w.coin(url.split("/otc/coin/")[1].split("?")[0]); c.coin.solUsd = 1400; return [200, c]; }); // SOL is $140
  const res = await w.server("/api/otc/list", listReq({ mode: "market", mcapUsd: undefined, offsetBps: -150, floorMcapUsd: "1400000" }));
  const sent = w.sent.find((x) => x.path === "/otc/list")?.b;
  assert.deepEqual(w.unknown, []);
  // 0.1% of a $1.4M floor = $1,400 = 10 SOL at $140.
  if (res.status === 200) assert.equal(sent.floorTotalRaw, "10000000000", `floor sent as ${Number(sent.floorTotalRaw) / 1e9} SOL for $1,400`);
  else assert.ok(res.status >= 500, `refused as a user error: ${res.status} ${await res.text()}`); // refusing is fine, a 400 isn't
});

// ---------- S3: Payday's text reaches the browser as it came ----------
test("S3: a Payday read that echoes the API key never reaches the browser", async () => {
  const w = fresh();
  w.payday.set("/otc/config", () => [200, { ...w.config, debug: { authorization: `Bearer ${KEY}` } }]);
  const text = await (await w.server("/api/otc/config")).text();
  assert.ok(!text.includes(KEY), `the key is in the browser's answer: ${text.slice(0, 200)}`);
});

test("S3: a Payday refusal that echoes the API key never reaches the browser", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", () => [400, { ok: false, code: "BAD_REQUEST", error: `request from key ${KEY} refused` }]);
  const text = await (await w.server("/api/otc/fill", fillReq)).text();
  assert.ok(!text.includes(KEY), `the key is in the browser's answer: ${text}`);
});

// ---------- N1: token accounts for strangers ----------
test("N1: fill: a token account the wallet pays to open for someone else is refused", async () => {
  const w = fresh();
  w.payday.set("/otc/fill", (b) => {
    const r = w.honestFill(b);
    w.after({ sol: { [s.W]: -(8_100_000 + ATA_RENT + NETFEE) }, tokens: [[s.W, s.MINT, BigInt(b.amountRaw)]] });
    return [200, { ...r, tx: tx([ataIx(K.ATTACKER, K.OTHER), fillIx({ amount: b.amountRaw, maxPay: w.quote.maxPay })]) }];
  });
  await refusedNoTx(await w.server("/api/otc/fill", fillReq), w, "the wallet pays 0.002 SOL rent for ATTACKER's account");
});
