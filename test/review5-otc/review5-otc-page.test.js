// Money review 5, OTC (docs/review/MONEY-REVIEW-5-OTC.md): the real OTC page (public/tools/otc.js, unchanged) in a
// stub DOM, talking to the real /api/otc routes (src/otc.js) in the fake world of world.js. Nothing touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fresh, s } from "./world.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const appSrc = read("../../public/app.js");
const { fmt, toRaw } = new Function(`${appSrc.slice(appSrc.indexOf("// ---------- formatting ----------"), appSrc.indexOf("// ---------- network ----------"))}; return { fmt, toRaw };`)();
const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// One page at a time: elements by selector, a wallet that records what it signs, and B as public/app.js makes it.
function openPage(world, arg) {
  const els = new Map();
  const el = (sel) => ({ sel, innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, dataset: {}, style: {}, classList: { toggle() {} }, querySelector: () => ({ style: {} }), querySelectorAll: () => [], focus() {} });
  const $ = (sel) => { if (!els.has(sel)) els.set(sel, el(sel)); return els.get(sel); };
  const root = el("root");
  const ui = { confirms: [], toasts: [], fails: [], signed: [], sends: [] };
  // The real B.busy (public/app.js): a button is disabled while its work runs, then enabled again.
  async function busy(btn, fn) { if (btn.dataset.busy) return; btn.dataset.busy = "1"; btn.disabled = true; try { return await fn(() => {}); } finally { delete btn.dataset.busy; btn.disabled = false; } }
  let page;
  const B = {
    $, esc, icon: () => "", fmt, toRaw, tool: (d) => (page = d), config: async () => ({}), cfg: { blocked: false }, alive: (r) => r === root,
    skeleton: () => "", avatar: () => "", copyBtn: (t, label) => `<button class="addr" data-copy="${esc(t)}">${esc(label ?? fmt.short(t))}</button>`,
    blockedNotice: () => "", needWallet: () => s.W, connect: async () => {},
    toast: (t, k) => ui.toasts.push([t, k]), fail: (e) => ui.fails.push(e), confirm: async (o) => { ui.confirms.push(o); return true; }, busy,
    sendSigned: async (b64) => { const next = ui.sends.shift(); if (!next) throw new Error("unexpected send"); return next(b64); },
    watch: () => new Promise(() => {}), // still no answer: the first buy may land at any moment
    solscan: (x) => `https://solscan.io/tx/${x}`,
  };
  const wallet = { address: s.W, signAll: async (txs) => { ui.signed.push(...txs); return txs; }, cancelled: () => false };
  const window = { B, wallet, addEventListener() {}, removeEventListener() {} };
  const document = { head: { insertAdjacentHTML() {} } };
  new Function("window", "document", "location", "history", "fetch", read("../../public/tools/otc.js"))(window, document, { origin: "https://edge.test" }, { replaceState() {} }, (u, i) => world.fetch(u, i));
  page.render(root, arg);
  const click = (sel) => { const b = $(sel); if (b.disabled || b.hidden || !b.onclick) return null; return b.onclick({ currentTarget: b, target: b }); };
  return { $, ui, click, root };
}

// ---------- S2: a second buy while the first may still land ----------
test("S2: after a buy with no answer yet, the page doesn't take a second signature for the same offer", async () => {
  const w = fresh();
  const p = openPage(w, s.LISTING);
  await settle(50);
  p.$("#otcAmt").value = "250000"; // 250,000 coins of 1,000,000 left
  p.ui.sends.push(() => { throw Object.assign(new Error("Not confirmed yet. Check your wallet's activity before trying again."), { signature: "5sig1", unknown: true }); });
  await p.click("#otcBuy");
  assert.equal(p.ui.signed.length, 1, `first buy: ${JSON.stringify(p.ui.toasts)} ${p.ui.fails.map((e) => e.message)}`);
  assert.match(p.$("#otcMsg").innerHTML, /may still land/);
  // The user, unsure, presses Buy again. The first one lands a few seconds later (our status polls had failed).
  p.ui.sends.push(() => "5sig2");
  await p.click("#otcBuy");
  assert.equal(p.ui.signed.length, 1, "a second buy of the same offer was built, confirmed and signed while the first could still land: both fill, the buyer pays twice");
});

// ---------- S4: the confirm names the coin only by its ticker ----------
test("S4: the buy confirm names the coin's address, not only its ticker", async () => {
  const w = fresh();
  const p = openPage(w, s.LISTING);
  await settle(50);
  p.$("#otcAmt").value = "1000";
  p.ui.sends.push(() => "5sig1");
  await p.click("#otcBuy");
  const c = p.ui.confirms[0];
  assert.ok(c, `no confirm: ${JSON.stringify(p.ui.toasts)} ${p.ui.fails.map((e) => e.message)}`);
  assert.ok(c.body.includes(s.MINT) || c.body.includes(fmt.short(s.MINT)), `the confirm says only "${c.title}" and the ticker: a copycat pump coin with the same name, ticker and picture reads the same`);
});

// ---------- B2: Payday's decimals turn the typed amount into raw units ----------
test("B2: sell page: a typed amount uses the coin's decimals on chain, not Payday's", async () => {
  const w = fresh();
  // Payday says 9 decimals; the mint on chain has 6. Everything else is true: 1B supply, $4.37M market cap, the
  // wallet holds 5,000,000 coins (5e12 raw).
  w.payday.set("/otc/coin/", (b, url) => { const c = w.coin(url.split("/otc/coin/")[1].split("?")[0]); c.coin.decimals = 9; return [200, c]; });
  const p = openPage(w);
  await settle(50);
  p.$("#otcTabs").onclick({ target: { closest: () => ({ dataset: { t: "sell" } }) } });
  await settle(50);
  p.$("#otcMint").oninput({ target: { value: s.MINT } });
  await settle(50);
  p.$("#otcAmt").value = "1000"; // the user means 1,000 coins
  p.$("#otcCap").value = "4000000";
  p.ui.sends.push(() => "5sig1");
  p.$("#otcSell").onsubmit({ preventDefault() {} });
  await settle(100);
  const list = w.browserCalls.find((c) => c.path === "/api/otc/list");
  const signed = p.ui.signed.length;
  const sent = w.sent.find((x) => x.path === "/otc/list")?.b;
  assert.ok(!list || BigInt(list.b.amountRaw) <= 1000n * 10n ** 6n, `typed 1,000 coins; the page asked to list ${list && Number(list.b.amountRaw) / 1e6} coins for $${sent && Number(sent.totalUsdMicro) / 1e6} (${signed} tx signed). The confirm read "${p.ui.confirms[0]?.body.match(/Amount<\/span><span class="num">([^<]*)/)?.[1]}"`);
});
