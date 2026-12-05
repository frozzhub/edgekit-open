// T7 create: pure layout helpers in public/tools/create.js (canvas parts are browser-only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const file = process.env.CREATE_JS || new URL("../public/tools/create.js", import.meta.url);
const mod = { exports: {} };
vm.runInNewContext(readFileSync(file, "utf8"), { module: mod });
const raw = mod.exports, J = (f) => (...a) => JSON.parse(JSON.stringify(f(...a)));
const C = { ...raw, coverRect: J(raw.coverRect), wrapLines: J(raw.wrapLines) }; // results come from another vm realm
const m = (t) => t.length * 10; // 10 px per character

test("coverRect fills the box and keeps the ratio", () => {
  assert.deepEqual(C.coverRect(1024, 1024, 1500, 500), [0, -500, 1500, 1500]);
  assert.deepEqual(C.coverRect(200, 100, 100, 100), [-50, 0, 200, 100]);
});
test("wrapLines wraps at words and never exceeds the width", () => {
  assert.deepEqual(C.wrapLines("one two three four", 90, m), ["one two", "three", "four"]);
  assert.deepEqual(C.wrapLines("", 90, m), []);
  assert.deepEqual(C.wrapLines("a\nb", 90, m), ["a", "b"]);
  const ca = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
  const lines = C.wrapLines(ca, 200, m);
  assert.equal(lines.join(""), ca);
  assert.ok(lines.every((l) => m(l) <= 200));
});
test("fitSize shrinks to fit, stops at min", () => {
  assert.equal(C.fitSize(100, 50, 10, (s) => s * 4), 25);
  assert.equal(C.fitSize(10, 50, 20, (s) => s * 4), 20);
  assert.equal(C.fitSize(1000, 50, 10, (s) => s), 50);
});
test("withStyles appends known styles only", () => {
  assert.equal(C.withStyles(" a frog ", ["pixel", "nope"]), "a frog, pixel art");
  assert.equal(C.withStyles("", []), "");
});
test("ticker and isMint", () => {
  assert.equal(C.ticker("$wif"), "$WIF");
  assert.equal(C.ticker(" b o n k "), "$BONK");
  assert.equal(C.ticker(""), "");
  assert.ok(C.isMint("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"));
  assert.ok(!C.isMint("0OIl" + "1".repeat(40)));
  assert.ok(!C.isMint("abc"));
});
