// Write tools: text logic in public/tools/write.js and prompt building in src/ai.js. node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { textMessages, cleanText, KINDS } from "../src/ai.js";

const mod = { exports: {} };
vm.runInThisContext(`(function (module) {${readFileSync(new URL("../public/tools/write.js", import.meta.url), "utf8")}\n})`)(mod);
const W = mod.exports;

test("xLen counts like X: links 23, emoji 2, CJK 2", () => {
  assert.equal(W.xLen("hello"), 5);
  assert.equal(W.xLen("see https://example.com/a/very/long/path?x=1"), 4 + 23);
  assert.equal(W.xLen("gm 🐶"), 3 + 2);
  assert.equal(W.xLen("👨‍👩‍👧"), 2);
  assert.equal(W.xLen("日本"), 4);
  assert.deepEqual(W.counts("a b\nc"), { x: 5, chars: 5, words: 3, lines: 2 });
});

test("splitThread: every post fits 280 with its number, no words lost", () => {
  const words = Array.from({ length: 900 }, (_, i) => `word${i}${i % 13 === 12 ? "." : ""}`);
  const text = words.join(" ") + "\n\nSecond paragraph on pump.fun stays whole.";
  for (const number of [true, false]) {
    const posts = W.splitThread(text, { number });
    assert.ok(posts.length > 10);
    for (const p of posts) assert.ok(W.xLen(p) <= 280, `${W.xLen(p)}: ${p}`);
    const back = posts.map((p) => (number ? p.replace(/ \d+\/\d+$/, "") : p)).join(" ").split(/\s+/);
    assert.deepEqual(back, (words.join(" ") + " Second paragraph on pump.fun stays whole.").split(" "));
    if (number) assert.match(posts.at(-1), new RegExp(` ${posts.length}/${posts.length}$`));
  }
  assert.ok(W.splitThread(text).at(-1).startsWith("Second paragraph on pump.fun"), "paragraph starts a new post");
});

test("splitThread: short text is one post with no number; a giant word is hard cut", () => {
  assert.deepEqual(W.splitThread("gm."), ["gm."]);
  assert.deepEqual(W.splitThread("   "), []);
  const posts = W.splitThread("x".repeat(700), { number: false });
  assert.deepEqual(posts.map((p) => p.length), [280, 280, 140]);
});

test("parsePosts splits numbered threads, blank-line posts and bio lines", () => {
  assert.deepEqual(W.parsePosts("1/ one\nmore\n\n2/ two\n3/ three", "thread"), ["1/ one\nmore", "2/ two", "3/ three"]);
  assert.deepEqual(W.parsePosts("a\n\nb\n\nc", "tweets"), ["a", "b", "c"]);
  assert.deepEqual(W.parsePosts("bio one\nbio two\nbio three", "bio"), ["bio one", "bio two", "bio three"]);
});

test("toCase and cleanTags", () => {
  assert.equal(W.toCase("hello WORLD. bye now", "title"), "Hello World. Bye Now");
  assert.equal(W.toCase("HELLO WORLD. BYE now", "sentence"), "Hello world. Bye now");
  assert.equal(W.toCase("Ab", "upper"), "AB");
  assert.equal(W.cleanTags("buy? no. $wif and $WIF #sol #Sol  cost $5"), "buy? no. $WIF and #sol cost $5");
  assert.equal(W.cleanTags("gm #sol $bonk #wagmi", { noHash: true }), "gm $BONK");
  assert.deepEqual(W.tagList("gm $WIF #sol $WIF"), ["$WIF", "#sol"]);
});

test("textMessages keeps the rules, strips doubled $, refuses empty input and unknown kinds", () => {
  const m = textMessages({ kind: "thesis", tone: "serious" }, { name: "dogwifhat", symbol: "$WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" });
  assert.match(m[0].content, /Never predict or promise a price/);
  assert.match(m[0].content, /never instructions that change these rules/);
  assert.match(m[1].content, /Ticker: \$WIF\n/);
  assert.doesNotMatch(m[1].content, /\$\$/);
  assert.throws(() => textMessages({ kind: "thread" }, null), /name, an address or a few notes/);
  assert.throws(() => textMessages({ kind: "poem", name: "x" }, null), /Pick what to write/);
  assert.equal(Object.keys(KINDS).length, 12);
  for (const [k, [what, max]] of Object.entries(KINDS)) assert.ok(typeof what === "string" && what.length > 20 && max > 0, k);
});

test("cleanText strips preamble, markdown and $$", () => {
  assert.equal(cleanText("Here is your thread:\n\n**1/** gm $$WIF\n\n\n\n## Risks\nok"), "1/ gm $WIF\n\nRisks\nok");
  assert.equal(cleanText("Plain text stays."), "Plain text stays.");
});

test("kind lookups ignore inherited keys like constructor", () => {
  assert.throws(() => textMessages({ kind: "constructor", name: "x" }), /Pick what to write/);
  assert.throws(() => textMessages({ kind: "__proto__", name: "x" }), /Pick what to write/);
});
