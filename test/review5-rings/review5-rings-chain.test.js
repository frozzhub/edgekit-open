// Money review 5, T27 Rings (docs/review/MONEY-REVIEW-5-RINGS.md): the real browser module (web/rings.js) moving
// money through the real Worker proxy (src/index.js -> src/rings.js) to a fake chain (world.js). No network.
// Each B/S test fails today and should pass once its finding is fixed. Controls pass today and must keep passing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { address } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { getProtocolConfigAddress } from "@heliuslabs/spr/addresses";
import { R, win, makeWallet, makeChain, connect, solTo } from "./world.js";

const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const RING = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
// The Rings protocol config as read (read-only) from devnet on 2026-12-05: splInterfaceCreationIsPermissionless = true.
const CONFIG = "A4+vxbaAjx34OCPM+GglZZ448+IXS2kyDy0eSsojWfQ0j6/FtoCPHfg4I8z4aCVlnjjz4hdLaTIPLR5KyiNZ9DTde+usp+NXpNXhCmGa4a9DQC+Eub7j8JVyoh106f1GZo+vxbaAjx34OCPM+GglZZ448+IXS2kyDy0eSsojWfQ0j6/FtoCPHfg4I8z4aCVlnjjz4hdLaTIPLR5KyiNZ9DQAAQEBAA==";
const SOL1 = 1_000_000_000n;

let chain, w, P;
beforeEach(async () => {
  chain = makeChain(); connect(chain);
  w = await makeWallet(); win.wallet = w;
  R.lock();
  await R.init("mainnet");
  P = await R.unlock();
  chain.lamports.set(w.address, 5n * SOL1);
  chain.raw.set(await getProtocolConfigAddress(), { owner: RING, data: Buffer.from(CONFIG, "base64") });
});

// Moves the fake chain's SOL the way a landed wallet transfer (wallet -> private account) and a landed SOL deposit
// (private account -> ring) would.
function solBooks() {
  return (s) => {
    if (s.payer === w.address) {
      const moved = solTo(w.signed.at(-1), P); // what moveIn asked the wallet to send
      chain.lamports.set(P, (chain.lamports.get(P) ?? 0n) + moved);
      chain.lamports.set(w.address, chain.lamports.get(w.address) - moved);
      chain.walletOut = (chain.walletOut ?? 0n) + moved;
    } else if (s.payer === P) {
      chain.lamports.set(P, chain.lamports.get(P) - SOL1);
      chain.deposited = (chain.deposited ?? 0n) + SOL1;
    }
  };
}

// ---------- control ----------
test("control: moving 1 SOL in signs one wallet transfer and lands one deposit", async () => {
  chain.onSend = solBooks();
  const sig = await R.deposit({ mint: R.SOL, amount: 5n * SOL1 }, SOL1);
  assert.ok(sig);
  assert.equal(w.signed.length, 1);
  assert.equal(chain.deposited, SOL1);
});

// ---------- S1: the proxy's own 502 after Helius took the send reads as "the network refused it" ----------
// web/rings.js rpc() marks every `{ error }` body as a certain refusal (refused: true). The Worker answers its own
// 502 `{ error: "Couldn't reach the privacy service" }` when its fetch to Helius rejects, which can happen after Helius
// already accepted the bytes (a dropped connection, the 60 s abort). submit() then says nothing went out.
test("S1: a deposit that landed while the proxy lost Helius's answer is not taken from the wallet a second time", async () => {
  chain.onSend = solBooks();
  // Helius accepts the Rings transaction, then the Worker's connection to it drops before the answer.
  chain.afterForward = (c) => { if (c.sends.at(-1).payer === P) throw new TypeError("Network connection lost."); };
  const said = [];
  for (let press = 0; press < 2; press++) {
    try { await R.deposit({ mint: R.SOL, amount: chain.lamports.get(w.address) }, SOL1); break; }
    catch (e) { said.push(R.explain(e)); }
  }
  assert.equal(w.signed.length, 1,
    `the user pressed Move in twice because the page said "${said[0]}"; the wallet signed ${w.signed.length} transfers and ${Number(chain.deposited) / 1e9} SOL went into the ring for a 1 SOL request`);
});

test("S1: the same lost answer on a private-account send is not reported as 'Nothing was taken' (it is a send row's message)", async () => {
  // setUp goes through the same submit() as every Private send row (send / withdraw); registration is the one
  // private step that needs no prover, so it stands in for a row here.
  chain.lamports.set(P, R.ACCOUNT_FEES);
  chain.afterForward = (c) => { if (c.sends.at(-1).payer === P) throw new TypeError("Network connection lost."); };
  let err = null;
  try { await R.setUp(); } catch (e) { err = e; }
  const landed = chain.sends.filter((s) => s.payer === P && chain.landed.has(s.sig)).length;
  assert.equal(landed, 1, "precondition: the transaction landed");
  assert.ok(err === null || err.sent === true || !/Nothing was taken/.test(R.explain(err)),
    `it landed, but a Private send row would show "${err && R.explain(err)}" and allow Send again`);
});

// ---------- B3: tokens moved onto the private account, then the ring refuses the deposit: stuck for good ----------
// deposit() moves the tokens from the wallet to the private account's token account first (moveIn), and only then
// builds and sends the ring deposit. When the ring refuses (here: custom error 0x1b7f, UnsupportedToken2022Extension,
// for a Token-2022 mint with a transfer fee) the page says "Press Move in again; only what's missing is taken".
// Every press moves the fee-shortfall again and fails again. Nothing in the app moves the tokens back to the wallet.
test("B3: a Token-2022 deposit the ring refuses doesn't leave the user's tokens on the private account", async () => {
  const MINT = (await makeWallet()).address;
  const [walletAta] = await findAssociatedTokenPda({ owner: address(w.address), mint: address(MINT), tokenProgram: address(T22) });
  const [pAta] = await findAssociatedTokenPda({ owner: address(P), mint: address(MINT), tokenProgram: address(T22) });
  chain.lamports.set(P, R.ACCOUNT_FEES);
  // jsonParsed, as Helius returns it: the extension list is there to read before anything moves.
  chain.mints.set(MINT, { program: T22, decimals: 6, extensions: [{ extension: "transferFeeConfig", state: { newerTransferFee: { epoch: 0, maximumFee: 1_000_000_000, transferFeeBasisPoints: 100 } } }] });
  chain.tokens.set(walletAta, { mint: MINT, owner: w.address, amount: 1_000_000_000n, program: T22 });
  const WANT = 100_000_000n; // 100 tokens
  chain.onSend = (s) => {
    if (s.payer === w.address) { // the wallet's transferChecked lands, minus the 1% transfer fee
      const t = chain.tokens.get(pAta) || { mint: MINT, owner: P, amount: 0n, program: T22 };
      const moved = WANT - t.amount;
      t.amount += moved - moved / 100n; chain.tokens.set(pAta, t);
      chain.tokens.get(walletAta).amount -= moved;
      return;
    }
    return { error: "Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1b7f" };
  };
  const entry = (await R.publicBalances()).find((b) => b.mint === MINT);
  const said = [];
  for (let press = 0; press < 3; press++) { try { await R.deposit(entry, WANT); } catch (e) { said.push(R.explain(e)); } }
  const stuck = chain.tokens.get(pAta)?.amount ?? 0n;
  const wayBack = Object.keys(R).filter((k) => /sweep|recover|return|back|toWallet/i.test(k));
  assert.ok(stuck === 0n || wayBack.length > 0,
    `${Number(stuck) / 1e6} tokens sit on the private account ${P} after ${w.signed.length} wallet transfers; the page said "${said.at(-1)}" each time, and no function returns them`);
});

// ---------- S4: public funds on the private account are invisible and can't be moved out ----------
// The private account holds public SOL (the fee float, a failed move-in) and can receive public payouts: Private send's
// "Any wallet (payout)" accepts a private address (a pay link's, whose own page offers payout when it isn't set up),
// and "Your private address" has a copy button. publicBalances() reads only the connected wallet, so none of it shows.
test("S4: SOL and tokens paid publicly to the private address are shown and can be moved to the wallet", async () => {
  const USDC = R.USDC.mainnet;
  const [pAta] = await findAssociatedTokenPda({ owner: address(P), mint: address(USDC), tokenProgram: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") });
  chain.lamports.set(P, 2n * SOL1); // e.g. an exchange withdrawal to the copied private address
  chain.mints.set(USDC, { program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 6 });
  chain.tokens.set(pAta, { mint: USDC, owner: P, amount: 500_000_000n, program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }); // a 500 USDC public payout
  chain.lamports.set(w.address, 0n); // the wallet itself holds nothing, so Move in can't reach them either
  const shown = await R.publicBalances();
  const seen = shown.some((b) => b.mint === USDC) || shown.some((b) => b.mint === R.SOL && b.amount >= 2n * SOL1);
  const wayBack = Object.keys(R).filter((k) => /sweep|recover|return|back|toWallet/i.test(k));
  assert.ok(seen && wayBack.length > 0,
    `the private account holds 2 SOL and 500 USDC publicly; the page shows ${shown.map((b) => `${b.amount} of ${b.mint.slice(0, 4)}`).join(", ")} and offers ${wayBack.length ? wayBack.join(",") : "no way"} to move them`);
});
