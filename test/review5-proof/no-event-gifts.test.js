// No-event swaps: a gift from an unrelated wallet riding in a swap tx must never count as trade income (MONEY-REVIEW-5-PROOF B2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSwap } from "../../src/wallet.js";
const A = "AAAA1111111111111111111111111111111111111111", B = "BBBB1111111111111111111111111111111111111111", P = "PooL1111111111111111111111111111111111111111", X = "XXXX1111111111111111111111111111111111111111", SOL = "So11111111111111111111111111111111111111112";
const tbc = (m, v) => ({ userAccount: A, tokenAccount: "ataA-" + m.slice(0, 4), mint: m, rawTokenAmount: { tokenAmount: String(v), decimals: 6 } });
const base = (sol, toks, nat, tok) => ({ signature: "s", timestamp: 1, feePayer: A, fee: 5000, accountData: [{ account: A, nativeBalanceChange: sol, tokenBalanceChanges: toks }], nativeTransfers: nat, tokenTransfers: tok, events: {} });
const cases = {
  "honest sell (native)": [base(9_900_000 - 5000, [tbc(X, -1000)], [{ fromUserAccount: P, toUserAccount: A, amount: 9_900_000 }], [{ fromUserAccount: A, toUserAccount: P, fromTokenAccount: "ataA-XXXX", toTokenAccount: "pX", mint: X, tokenAmount: 1 }]), true],
  "B2a no event: +100 SOL from B": [base(9_900_000 + 100e9 - 5000, [tbc(X, -1000)], [{ fromUserAccount: P, toUserAccount: A, amount: 9_900_000 }, { fromUserAccount: B, toUserAccount: A, amount: 100e9 }], [{ fromUserAccount: A, toUserAccount: P, fromTokenAccount: "ataA-XXXX", toTokenAccount: "pX", mint: X, tokenAmount: 1 }]), false],
  "B2a via own wSOL acct: B -> wsolA, close to A": [base(9_900_000 + 100e9 - 5000, [tbc(X, -1000)], [{ fromUserAccount: P, toUserAccount: A, amount: 9_900_000 }, { fromUserAccount: B, toUserAccount: "wsolA", amount: 100e9 }, { fromUserAccount: "wsolA", toUserAccount: A, amount: 100e9 }], [{ fromUserAccount: A, toUserAccount: P, fromTokenAccount: "ataA-XXXX", toTokenAccount: "pX", mint: X, tokenAmount: 1 }, { fromUserAccount: P, toUserAccount: A, fromTokenAccount: "pS", toTokenAccount: "wsolA", mint: SOL, tokenAmount: 0.0000001 }]), false],
  "B2b no event: coin gift from B on dust buy": [base(-(1_000_000 + 5000), [tbc(X, 1_000_000 + 1e12)], [{ fromUserAccount: A, toUserAccount: P, amount: 1_000_000 }], [{ fromUserAccount: P, toUserAccount: A, mint: X, tokenAmount: 1 }, { fromUserAccount: B, toUserAccount: A, mint: X, tokenAmount: 1e6 }]), false],
  "B2a, B also gets 1 lamport-ish from pool route? (B unrelated)": [base(9_900_000 + 100e9 - 5000, [tbc(X, -1000)], [{ fromUserAccount: P, toUserAccount: A, amount: 9_900_000 }, { fromUserAccount: B, toUserAccount: A, amount: 100e9 }, { fromUserAccount: A, toUserAccount: B, amount: 1 }], [{ fromUserAccount: A, toUserAccount: P, mint: X, tokenAmount: 1 }]), false],
};
let bad = 0;
for (const [k, [tx, ok]] of Object.entries(cases)) { const r = !!parseSwap(tx, A); console.log(r === ok ? "ok  " : "FAIL", k, "accepted=" + r); if (r !== ok) bad++; }
for (const [k, [tx, ok]] of Object.entries(cases)) test(k, () => assert.equal(!!parseSwap(tx, A), ok));
