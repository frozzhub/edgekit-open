import { test } from "node:test";
import assert from "node:assert/strict";
import { poison, lookAlike, nftOf, groupNfts, walletscan, DUST } from "../src/walletscan.js";

const W = "4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9";
const REAL = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const FAKE = "7xKXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaagAsU";
const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const PAYER = "CgJbuxohymviWRP7NMyvwcdLXwT2BqM4YCvWLAwdMT6a";
const PFAKE = "CgJbzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz6T6a";
const nat = (from, to, amount) => ({ fromUserAccount: from, toUserAccount: to, amount });
const tok = (from, to, tokenAmount) => ({ fromUserAccount: from, toUserAccount: to, tokenAmount, mint: "M" });
const tx = (t, native = [], token = [], extra = {}) => ({ signature: "s" + t, timestamp: t, type: "TRANSFER", nativeTransfers: native, tokenTransfers: token, ...extra });

test("lookAlike: same first 4 and last 4, different address", () => {
  assert.equal(lookAlike(REAL, FAKE), true);
  assert.equal(lookAlike(REAL, REAL), false);
  assert.equal(lookAlike(REAL, OTHER), false);
});

test("poison: finds a dust sender that looks like a real destination", () => {
  const r = poison([tx(10, [nat(W, REAL, 5_000_000_000)]), tx(20, [nat(FAKE, W, 1)]), tx(30, [nat(W, OTHER, 1000)])], W);
  assert.deepEqual(r.sent.map((s) => s.address), [OTHER, REAL]);
  assert.equal(r.lookalikes.length, 1);
  assert.deepEqual(r.lookalikes[0], { real: REAL, fake: FAKE, count: 1, zero: 0, dust: 1, last: 20, alsoSent: false });
});

test("poison: a zero-value 'send' from the wallet is not a real destination but is a look-alike", () => {
  const r = poison([tx(10, [nat(W, REAL, 1e9)]), tx(20, [], [tok(W, FAKE, 0)])], W);
  assert.deepEqual(r.sent.map((s) => s.address), [REAL]);
  assert.equal(r.lookalikes[0].zero, 1);
  assert.equal(r.lookalikes[0].fake, FAKE);
});

test("poison: flags when the wallet sent value to both look-alikes", () => {
  const r = poison([tx(10, [nat(W, REAL, 1e9)]), tx(20, [nat(W, FAKE, 2e9)])], W);
  assert.equal(r.lookalikes.length, 2);
  assert.ok(r.lookalikes.every((p) => p.alsoSent));
});

test("poison: skips failed transactions, self-transfers and junk; dust edge", () => {
  const r = poison([null, tx(1, [nat(W, REAL, 1e9)]), tx(2, [nat(FAKE, W, 1e9)], [], { transactionError: { x: 1 } }), tx(3, [nat(W, W, 5), { amount: 5 }]), tx(4, [nat(FAKE, W, DUST + 1)])], W);
  assert.equal(r.sent.length, 1);
  assert.equal(r.lookalikes.length, 1);
  assert.equal(r.lookalikes[0].dust, 0); // above dust: still a look-alike, not counted as dust
});

test("poison: a 4+3 look-alike of an address that paid the wallet is found once", () => {
  assert.equal(lookAlike(PAYER, PFAKE), true);
  const r = poison([tx(1, [nat(PAYER, W, 2e9)]), tx(2, [nat(PAYER, W, 3e9)]), tx(3, [nat(PFAKE, W, 2e9)]), tx(4, [nat(OTHER, W, 1)])], W);
  assert.deepEqual(r.sent, []);
  assert.equal(r.lookalikes.length, 1);
  assert.equal(r.lookalikes[0].real, PAYER); assert.equal(r.lookalikes[0].fake, PFAKE); assert.equal(r.lookalikes[0].paidYou, true);
});
const asset = (o = {}) => ({ id: o.id || "A", interface: o.interface || "V1_NFT", content: { metadata: { name: o.name ?? "Cool #1", description: o.desc || "" } },
  grouping: o.col === undefined ? [{ group_key: "collection", group_value: "C1", collection_metadata: { name: "Cool" } }] : o.col, compression: { compressed: !!o.cnft } });

test("nftOf: flags links, words, unverified and compressed spam", () => {
  assert.deepEqual(nftOf(asset()).flags, []);
  assert.equal(nftOf(asset()).scam, false);
  assert.equal(nftOf(asset({ interface: "FungibleToken" })), null);
  assert.ok(nftOf(asset({ name: "Visit jup-drop.xyz" })).flags.includes("link"));
  assert.ok(nftOf(asset({ desc: "Go to https://x.co now" })).flags.includes("link"));
  assert.ok(nftOf(asset({ name: "1000 USDC Reward" })).flags.includes("words"));
  assert.equal(nftOf(asset({ name: "Claimed" })).flags.includes("words"), false);
  const u = nftOf(asset({ col: [] }));
  assert.deepEqual(u.flags, ["unverified"]); assert.equal(u.scam, false);
  const s = nftOf(asset({ col: [{ group_key: "collection", group_value: "X", verified: false }], cnft: true }));
  assert.deepEqual(s.flags, ["unverified", "compressed"]); assert.equal(s.scam, true);
});

test("groupNfts: groups by verified collection, scams first", () => {
  const r = groupNfts([asset({ id: "1" }), asset({ id: "2" }), asset({ id: "3", col: [], cnft: true, name: "Claim now" }), asset({ id: "4", interface: "FungibleAsset" })]);
  assert.equal(r.total, 3); assert.equal(r.scams, 1);
  assert.equal(r.groups[0].verified, false); assert.equal(r.groups[0].scams, 1);
  assert.equal(r.groups[1].name, "Cool"); assert.equal(r.groups[1].count, 2);
});

test("router: unknown path 404, bad address 400", async () => {
  const ctx = { limited: async () => {}, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }) };
  await assert.rejects(walletscan(new Request("http://x/api/walletscan/nope"), {}, new URL("http://x/api/walletscan/nope"), ctx), (e) => e.status === 404);
  await assert.rejects(walletscan(new Request("http://x/api/walletscan/poison?address=bad"), {}, new URL("http://x/api/walletscan/poison?address=bad"), ctx), (e) => e.status === 400);
});

test("poison: swap legs aren't real destinations, but look-alikes in any tx type still count", () => {
  const r = poison([tx(1, [nat(W, REAL, 1e9)]), tx(2, [], [tok(W, OTHER, 5)], { type: "SWAP" }), tx(3, [nat(FAKE, W, 1)], [], { type: "UNKNOWN" })], W);
  assert.deepEqual(r.sent.map((s) => s.address), [REAL]);
  assert.equal(r.lookalikes.length, 1);
});
