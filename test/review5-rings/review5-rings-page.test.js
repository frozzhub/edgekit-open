// Money review 5, T27 Rings (docs/review/MONEY-REVIEW-5-RINGS.md): the real Private send page (public/tools/rings.js,
// unchanged) in a stub DOM. Pure helpers, unlock and lock are the real web/rings.js; send / withdraw are recorders
// that keep the real guard (assertSameWallet == isUnlocked()). Reads go through the real Worker to a fake chain.
// Each B/S test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { R, win, makeWallet, makeChain, connect, loadPage, pageRings, settle } from "./world.js";

const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", B2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const USDC = R.USDC.mainnet, SOL1 = 1_000_000_000n;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

let chain, wA;
beforeEach(async () => {
  chain = makeChain(); connect(chain);
  chain.mints.set(USDC, { program: TOKEN, decimals: 6 });
  wA = await makeWallet(); win.wallet = wA;
  R.lock();
  await R.init("mainnet");
  await R.unlock();
});

// The page with a private balance of `held` ([{ mint, amount }]); sends land unless `hold` keeps them in flight.
function sendPage(held, { hold = null } = {}) {
  const sends = [];
  const record = (kind) => async (...a) => {
    if (!R.isUnlocked()) throw new Error("WALLET_CHANGED"); // web/rings.js assertSameWallet(), as send/withdraw run it
    const [to, mint, raw] = kind === "send" ? a : [a[2], a[0], a[1]];
    sends.push({ kind, to, mint, raw, from: R.funderAddress() });
    if (hold) await hold(sends.length);
    return `SIG${sends.length}`;
  };
  const Rings = pageRings({
    isSetUp: async () => true,
    privateBalances: async () => held,
    isRegistered: async () => true,
    send: record("send"),
    withdraw: record("withdraw"),
  });
  const p = loadPage("rings.js", { Rings, api: async (u) => (u.startsWith("/api/rings/config") ? { cluster: "mainnet" } : []) });
  return { p, sends };
}

// ---------- controls ----------
test("control: a 2 USDC pay link, paid from a balance holding USDC, sends 2 USDC to the link's address once", async () => {
  const { p, sends } = sendPage([{ mint: R.SOL, amount: 5n * SOL1 }, { mint: USDC, amount: 10_000_000n }]);
  p.open("private-send", `${A}?amount=2&asset=USDC`); await settle();
  p.$("#as").value = /value="(\d+)" selected/.exec(p.$("#rg").innerHTML)?.[1] ?? "0"; // the browser's selected option
  await p.click("#go"); await settle();
  assert.deepEqual(sends.map((s) => [s.to, s.mint, s.raw]), [[A, USDC, 2_000_000n]]);
});

test("control: two typed rows go out once each, in order", async () => {
  const { p, sends } = sendPage([{ mint: R.SOL, amount: 5n * SOL1 }]);
  p.open("private-send"); await settle();
  p.click("#add"); p.type(0, A, "1"); p.type(1, B2, "0.5");
  await p.click("#go"); await settle();
  assert.deepEqual(sends.map((s) => [s.to, s.raw]), [[A, SOL1], [B2, SOL1 / 2n]]);
});

// ---------- B2: a pay link's asset isn't enforced: the amount is sent in another asset ----------
// public/tools/rings.js body(): start = Math.max(0, findIndex(want)) falls back to the first private asset when the
// link's asset isn't held, and a link with no asset (= SOL, payLink() drops it) never sets `want`. The link's amount
// stays filled in. The only hint is a notice; Send goes ahead.
test("B2: a 100 USDC pay link never sends 100 SOL, and a 0.5 SOL link never sends 0.5 of a token", async () => {
  const one = sendPage([{ mint: R.SOL, amount: 500n * SOL1 }]); // no USDC in the private balance
  one.p.open("private-send", `${A}?amount=100&asset=USDC`); await settle();
  await one.p.click("#go"); await settle();
  const two = sendPage([{ mint: USDC, amount: 1_000_000_000n }]); // no SOL in the private balance
  two.p.open("private-send", `${A}?amount=0.5`); await settle();
  await two.p.click("#go"); await settle();
  const wrong = [...one.sends.filter((s) => s.mint !== USDC), ...two.sends.filter((s) => s.mint !== R.SOL)];
  assert.deepEqual(wrong, [],
    `asked for 100 USDC, sent ${one.sends.map((s) => `${Number(s.raw) / 1e9} SOL`).join("")}; asked for 0.5 SOL, sent ${two.sends.map((s) => `${Number(s.raw) / 1e6} USDC`).join("")}. Confirm read: "${one.p.ui.confirms[0]?.body.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")}"`);
});

// ---------- S2: a wallet switch mid-batch pays the rest of the list from the other wallet's private balance ----------
// A 2-row batch is running for wallet A. The user switches to wallet B in the extension; the page locks and redraws
// with an Unlock button (unlock() is not one of the serialized money steps), and the user unlocks B. The batch loop
// is still running with the list A confirmed; send() only checks that the page's wallet matches the unlocked one.
test("S2: rows of a batch confirmed for wallet A are never paid from wallet B's private balance", async () => {
  let release;
  const first = new Promise((r) => (release = r));
  const { p, sends } = sendPage([{ mint: R.SOL, amount: 5n * SOL1 }], { hold: (n) => (n === 1 ? first : null) });
  p.open("private-send"); await settle();
  p.click("#add"); p.type(0, A, "1"); p.type(1, B2, "1");
  const batch = p.click("#go"); await settle();
  assert.equal(sends.length, 1, "precondition: row 1 is in flight");
  const wB = await makeWallet(); win.wallet = wB; win.fire("wallet"); await settle(); // switch accounts in the extension
  await p.click("[data-unlock]"); await settle(); // the page asks to unlock; the user does, for B
  release(); await batch; await settle();
  assert.deepEqual(sends.map((s) => s.from === wA.address ? "A" : s.from === wB.address ? "B" : "?"), ["A"],
    `row 2 of A's confirmed list was paid from ${sends[1]?.from === wB.address ? "wallet B's private balance" : "?"}`);
});

// ---------- S3: the same pay link pays again after a reload / re-render, with nothing said ----------
// The per-row "sent" / "Sent, not confirmed yet" state lives only in this render. A reload, opening the link again,
// or any "wallet" event (an account change, a late wallet registration) draws a fresh form filled from the link.
test("S3: re-opening a pay link after 'Sent, not confirmed yet' doesn't pay it again without saying so", async () => {
  let n = 0;
  const { p, sends } = sendPage([{ mint: R.SOL, amount: 5n * SOL1 }], {
    hold: () => { if (++n === 1) throw Object.assign(new Error("Sent, but not confirmed yet. Check your balance before trying again."), { api: true, sent: true, signature: "SIG1" }); },
  });
  const link = `${A}?amount=1`;
  p.open("private-send", link); await settle();
  await p.click("#go"); await settle();
  const said = p.ui.toasts.at(-1)?.[0];
  p.open("private-send", link); await settle(); // the user reloads to check, or taps the link in the chat again
  await p.click("#go"); await settle();
  const second = p.ui.confirms[1]?.body || "";
  assert.ok(sends.length === 1 || /already|before|SIG1|earlier/i.test(second),
    `after "${said}", the re-opened link paid ${A} again (${sends.length} sends) and its confirm said nothing about the first`);
});

// ---------- S8: a public payout goes to a token mint (or any non-wallet account) without a word ----------
// checkRows() checks the address shape only. In "Any wallet (payout)" mode a mint, a token account or a program
// address is paid like a wallet: SOL sent to a mint account can't be taken out by anyone.
test("S8: a public payout to the USDC mint address is refused before anything is sent", async () => {
  const { p, sends } = sendPage([{ mint: R.SOL, amount: 5n * SOL1 }]);
  p.open("private-send"); await settle();
  p.type(0, USDC, "1");
  const [, pub] = p.modeButtons(); pub.onclick(); // "Any wallet (payout)"
  await p.click("#go"); await settle();
  assert.deepEqual(sends.filter((s) => s.to === USDC), [], `paid ${sends.map((s) => `${Number(s.raw) / 1e9} SOL`).join("")} to the USDC mint ${USDC}`);
});
