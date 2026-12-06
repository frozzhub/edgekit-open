// Money review 5, T27 Rings (docs/review/MONEY-REVIEW-5-RINGS.md): the private-balance key. It is HKDF of the wallet's
// signature of one fixed text (web/rings.js PRIVATE_ACCOUNT_MESSAGE); whoever holds that signature holds the private
// balance and the private account's public funds, and spends them with no wallet prompt.
// Each B/S test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ShieldedKeypair, SigningKey } from "@heliuslabs/spr";
import { R, win, makeWallet, makeChain, connect, loadPage, settle, ORIGIN } from "./world.js";

new Function("window", "module", readFileSync(new URL("../../public/lib/utilities.js", import.meta.url), "utf8"))(win, undefined);
const accountOf = async (sig) => String(ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes((await R.privateAccountSeed(sig)).slice())).toSolanaSigner().address);

beforeEach(async () => { connect(makeChain()); R.lock(); await R.init("mainnet"); });

// ---------- control ----------
test("control: the same wallet opens the same private account every time", async () => {
  const w = await makeWallet(); win.wallet = w;
  const a = await R.unlock(); R.lock();
  assert.equal(await R.unlock(), a);
});

// ---------- B1: edgekit's own Sign message tool hands out the private-balance key ----------
// public/tools/dev.js "Sign / verify message" signs any text the user pastes, on edgekit's own origin, then shows the
// signature with "Copy signature" / "Copy all as JSON" to send to someone. A scammer's "verify your wallet: sign this
// on edgekit and send me the JSON" with PRIVATE_ACCOUNT_MESSAGE as the text (it even says "Only sign this on edgekit")
// gives them the private balance: HKDF of that signature is the private account. No transaction is ever shown.
test("B1: the Sign message tool refuses to sign the private-balance text", async () => {
  const w = await makeWallet(); win.wallet = w;
  const mine = await R.unlock();
  const p = loadPage("dev.js");
  p.open("sign-message", "sign"); await settle();
  p.$("#sm").value = R.PRIVATE_ACCOUNT_MESSAGE;
  await p.click("#sgo"); await settle();
  const shown = /data-copy="([1-9A-HJ-NP-Za-km-z]{80,90})"/.exec(p.$("#sout").innerHTML)?.[1];
  const stolen = shown ? await accountOf(window.BU.b58decode(shown)) : null;
  assert.equal(shown, undefined,
    `the tool signed it and offered the signature to copy; from that signature alone the private account is ${stolen} (the victim's is ${mine})`);
});

// ---------- S5: a wallet whose signatures aren't deterministic opens a new, empty private account each time ----------
// unlock() trusts that one wallet always signs the text the same way (true for Phantom/Ledger ed25519, not for
// threshold/MPC signers, which sign with a fresh nonce). Nothing checks it, so funds moved in under one unlock are
// unreachable after a reload. The signature isn't checked against the wallet's key either.
test("S5: unlock refuses a wallet that doesn't sign the private-balance text the same way twice", async () => {
  const w = await makeWallet({ random: true }); win.wallet = w;
  let first = null, second = null, refused = null;
  try { first = await R.unlock(); R.lock(); second = await R.unlock(); } catch (e) { refused = e; }
  assert.ok(refused || first === second,
    `first unlock opened ${first}, the next (after a reload) opened ${second}: what was moved in under the first is out of reach`);
});

// ---------- S6: the text isn't bound to the site in a form wallets check ----------
// Phantom checks Sign In With Solana messages against the requesting origin and warns on a mismatch. A plain text
// message has no such check, so any site can ask for exactly this text. The text can never change after the first
// real deposit (new text = new accounts), so this has to be settled before launch.
// Lead decision (BUILD-LOG 2026-12-05): the key must be the same on every edgekit domain, so the text names the wallet
// and warns, but not the host. A SIWS header with a fixed domain would make Phantom warn on every honest unlock.
// The Sign message tool refusing this text is B1's test.
test("S6: the wallet is asked to sign a fixed edgekit message naming this wallet, with a never-sign-elsewhere warning", async () => {
  const w = await makeWallet(); win.wallet = w;
  await R.unlock();
  const msg = w.messages.at(-1) || "";
  assert.ok(msg.startsWith(`edgekit private balance v1\nWallet: ${w.address}\n`), `the wallet was asked to sign: ${JSON.stringify(msg.slice(0, 80))}…`);
  assert.match(msg, /Never sign this anywhere else/);
  assert.ok(!msg.includes(new URL(ORIGIN).host), "the text must not depend on the site's host");
});
