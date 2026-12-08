// AGENT-REVIEW-1 H2. "unknown" from transaction_status means "not seen yet" OR "expired"; the agent is never told how
// to tell them apart (no lastValidBlockHeight in any build reply, no block height or time rule anywhere). multisend_build
// says "build a new call with only the rows that did not land" and swap_execute says "check transaction_status before
// building another swap". An agent that checks right after a timeout sees "unknown", rebuilds, and the first
// transaction lands too: those recipients are paid twice, or the swap buys twice. The browser waits ~67 s of
// confirmations (app.js sendSigned, after Jupiter's own 40 s) and then only tells a human to check before retrying.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS } from "../../src/agent/index.js";

const RULE = /expir|lastValidBlockHeight|block ?height/i;
const text = (n) => { const d = TOOLS.get(n); return `${d.description} ${d.next || ""}`; };

test("H2 transaction_status says when 'unknown' becomes final (a time or block-height rule)", () => {
  assert.match(TOOLS.get("transaction_status").description, /\d+ (seconds|minutes)|lastValidBlockHeight|block ?height/i);
});
test("H2 send_transaction: don't rebuild while the status is unknown and the blockhash hasn't expired", () => {
  assert.match(text("send_transaction"), RULE);
});
test("H2 multisend_build: 'did not land' needs failed, or unknown after the blockhash expired", () => {
  assert.match(text("multisend_build"), RULE);
});
test("H2 swap_execute: an unknown swap is only safe to rebuild after its blockhash expired", () => {
  assert.match(text("swap_execute"), RULE);
});
test("H2 otc_fill_build: a second fill after an unknown first one can buy twice", () => {
  assert.match(text("otc_fill_build"), RULE);
});
