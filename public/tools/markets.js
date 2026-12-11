// Markets and calculators (T22): currency converter, "if I had bought", impermanent loss (Calculators),
// staking yields and tokenized stocks (Data). Pure maths sits in MK at the top so test/markets.test.js can load it.
(() => {
  const MK = {
    // 50/50 constant-product pool. Price changes in %, fee APR in %, days held. Fees are simple interest on the deposit.
    il({ deposit, changeA, changeB, apr = 0, days = 0 }) {
      if (!(deposit > 0) || !(changeA > -100) || !(changeB > -100) || !(apr >= 0) || !(days >= 0)) return null;
      const a = 1 + changeA / 100, b = 1 + changeB / 100;
      const held = (deposit / 2) * (a + b), pool = deposit * Math.sqrt(a * b), fees = deposit * (apr / 100) * (days / 365);
      return { held, pool, fees, poolFees: pool + fees, loss: pool - held, lossPct: (pool / held - 1) * 100, netPct: ((pool + fees) / held - 1) * 100 };
    },
    // What an amount (USD or SOL) put in on a past day is worth now.
    worth({ amount, unit, priceThen, priceNow, solThen, solNow }) {
      if (!(amount > 0) || !(priceThen > 0) || !(priceNow > 0)) return null;
      const usdIn = unit === "SOL" ? (solThen > 0 ? amount * solThen : NaN) : amount;
      if (!(usdIn > 0)) return null;
      const coins = usdIn / priceThen, usdNow = coins * priceNow;
      return { usdIn, coins, usdNow, solNow: solNow > 0 ? usdNow / solNow : null, multiple: usdNow / usdIn, pct: (usdNow / usdIn - 1) * 100 };
    },
    // Coin amount ↔ fiat amount. rate = units of the currency per 1 USD.
    toFiat: (coins, usd, rate) => (coins >= 0 && usd > 0 && rate > 0 ? coins * usd * rate : null),
    toCoins: (fiat, usd, rate) => (fiat >= 0 && usd > 0 && rate > 0 ? fiat / rate / usd : null),
  };
  if (typeof module !== "undefined") module.exports = MK;
  if (typeof window === "undefined" || !window.B) return;

  const { $, esc, icon, fmt, api, alive, avatar, skeleton } = B;
  const SOL = "So11111111111111111111111111111111111111112", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  if (!document.getElementById("mk-css")) document.head.insertAdjacentHTML("beforeend", `<style id="mk-css">
    .mk-two{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
    .mk-segrow{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
    .mk-coin{display:flex;align-items:center;gap:8px;margin:-6px 0 14px;font-size:12.5px;color:var(--faint);min-width:0}
    .mk-coin .av{width:18px;height:18px}
    .mk-coin span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .mk-stack{display:flex;flex-direction:column;gap:14px}
    .mk-head{margin-bottom:8px}
    .mk-stack>.mk-head{margin:0}
    .mk-head .big{margin-top:2px;overflow-wrap:anywhere}
    .mk-sub{margin-top:4px;font-size:13px;color:var(--soft)}
    .mk-amber{color:var(--amber)}
    .mk-out .kv .num{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .mk-list .card-h{margin:0;padding:8px 8px 4px} .mk-list .row-sub{white-space:normal}
    .mk-src{margin-top:12px}
    .mk-stack .mk-src{margin:0}
    .mk-more summary{width:fit-content;cursor:pointer;font-size:12.5px;color:var(--faint)}
    .mk-more summary:hover{color:var(--text)}
    .mk-more .note{margin-top:6px}
    @media (max-width:520px){.mk-two{grid-template-columns:1fr}}
  </style>`);

  // ---------- shared bits ----------
  const num = (t) => { const v = parseFloat(String(t ?? "").replace(/[,\s$%]/g, "")); return isFinite(v) ? v : null; };
  const n = (x, dp = 2) => (x == null || !isFinite(x) ? "Unknown" : x.toLocaleString("en-US", { maximumFractionDigits: dp }));
  const usd = (x) => (x == null || !isFinite(x) ? "Unknown" : (x < 0 ? "-$" : "$") + (Math.abs(x) >= 1 ? Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n(Math.abs(x), 6)));
  const pct = (x) => (x == null || !isFinite(x) ? "Unknown" : fmt.pct(x));
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${v}</span></div>`;
  const field = (id, label, { ph = "", val = "", mode = "decimal", type = "text" } = {}) => `<div class="field"><label for="${id}">${esc(label)}</label><input class="input ${type === "text" ? "num" : ""}" id="${id}" type="${type}" inputmode="${mode}" autocomplete="off" spellcheck="false" placeholder="${esc(ph)}" value="${esc(val)}"></div>`;
  const seg = (name, opts, on) => `<div class="seg" data-seg="${name}">${opts.map(([v, t]) => `<button type="button" data-v="${esc(v)}" class="${v === on ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  const wireSegs = (el, fn) => el.querySelectorAll("[data-seg]").forEach((s) => s.querySelectorAll("button").forEach((b) => (b.onclick = () => { s.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); fn(s.dataset.seg, b.dataset.v); })));
  const hint = (t) => `<div class="empty">${esc(t)}</div>`;
  // warn = check this (amber); failed = a read that didn't work (red), with a retry button.
  const box = (kind, t, retry) => `<div class="notice ${kind}">${icon("circle-alert")}<div>${esc(t)}${retry ? ` <button class="btn btn-ghost btn-sm" data-retry>Try again</button>` : ""}</div></div>`;
  const warn = (t) => box("warn", t);
  const failed = (t) => box("err", t, true);
  // The one answer of a tool, big. value and sub are HTML; cls colours it (up = profit, down = loss).
  const head = (label, value, cls = "", sub = "") => `<div class="mk-head"><span class="label">${esc(label)}</span><div class="big ${cls}">${value}</div>${sub ? `<div class="mk-sub">${sub}</div>` : ""}</div>`;
  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="mk"></div></div>`; return $("#mk", root); };
  const debounce = (fn, ms = 350) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // "SOL", "USDC", a mint or a name → { mint, name, symbol, icon, price }. Throws a plain message.
  async function findCoin(q) {
    q = q.trim();
    const mint = /^sol$/i.test(q) ? SOL : /^usdc$/i.test(q) ? USDC : ADDR.test(q) ? q : null;
    let c;
    if (mint) c = (await api(`/api/tokens?ids=${mint}`).catch(() => [])).find((t) => t.mint === mint) || { mint };
    else c = (await api(`/api/search?q=${encodeURIComponent(q)}`))[0];
    if (!c) throw new Error(`No coin matches "${q}".`);
    if (c.price == null) c.price = (await api(`/api/prices?ids=${c.mint}`).catch(() => ({})))[c.mint]?.usd ?? null;
    return c;
  }
  const coinLine = (c) => `<div class="mk-coin">${avatar(c, "av-sm")}<span>${esc(c.mint === SOL ? "Solana" : c.name || fmt.short(c.mint))}${c.symbol ? ` · ${esc(c.symbol)}` : ""} · ${c.price ? fmt.price(c.price) : "price unknown"}</span></div>`;

  // ---------- Currency converter ----------
  const FIRST = ["USD", "EUR", "GBP", "JPY", "CNY", "KRW", "INR", "THB", "AUD", "CAD", "CHF", "SGD", "HKD", "BRL", "TRY", "NGN", "PHP", "VND", "IDR", "MXN"];
  B.tool({
    id: "mk-fx", group: "Calculators", title: "Currency converter", desc: "Any coin to 150+ currencies and back", icon: "circle-dollar-sign", order: 70,
    render(root) {
      const el = page(root, "Currency converter", "Turn a coin amount into money in your currency, or money into coins. Rates update once a day; coin prices are live from Jupiter.");
      let dir = "to";
      el.innerHTML = `<div class="card">
        <div class="mk-segrow">${seg("dir", [["to", "Coin → money"], ["from", "Money → coin"]], dir)}</div>
        ${field("cq", "Coin", { ph: "SOL, USDC, a name or an address", val: "SOL", mode: "text" })}<div id="cc"></div>
        <div class="mk-two">${field("amt", "Coin amount", { val: "1" })}<div class="field"><label for="cur">Currency</label><select class="input" id="cur"></select></div></div>
        <div class="sep"></div><div id="out" class="mk-out">${skeleton(3)}</div></div>`;
      let fx = null, coin = null;
      const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "currency" }); } catch { return null; } })();
      const label = (c) => `${c}${names ? " · " + (names.of(c) || "") : ""}`;
      const calc = () => {
        const out = $("#out", el);
        if (!fx) return;
        if (!coin) { out.innerHTML = hint("Pick a coin to convert."); return; }
        if (!coin.price) { out.innerHTML = warn("We don't have a live price for this coin, so we can't convert it. Try SOL, USDC or another coin."); return; }
        const cur = $("#cur", el).value, rate = fx.rates[cur], a = num($("#amt", el).value), sym = coin.symbol || "coins";
        if (a == null || a < 0) { out.innerHTML = hint(dir === "to" ? "Enter how many coins." : "Enter an amount of money."); return; }
        const main = dir === "to" ? MK.toFiat(a, coin.price, rate) : MK.toCoins(a, coin.price, rate);
        const others = FIRST.filter((c) => c !== cur && fx.rates[c]).slice(0, 6);
        out.innerHTML = `${head(dir === "to" ? `${n(a, 6)} ${sym} is` : `${n(a, 2)} ${cur} buys`, dir === "to" ? `${esc(n(main, 2))} ${esc(cur)}` : `${esc(n(main, main < 1 ? 8 : 4))} ${esc(sym)}`)}
          ${dir === "to" && a === 1 ? "" : kv(`1 ${sym}`, `${esc(n(coin.price * rate, coin.price * rate < 1 ? 8 : 2))} ${esc(cur)}`)}
          ${dir === "to" ? others.map((c) => kv(label(c), esc(n(MK.toFiat(a, coin.price, fx.rates[c]), 2)))).join("") : ""}
          <p class="note mk-src">Exchange rates from open.er-api.com${fx.updated ? `, updated ${esc(new Date(fx.updated).toLocaleString())}` : ""}. Coin price from Jupiter.</p>`;
      };
      const pick = debounce(async () => {
        const q = $("#cq", el).value;
        if (!q.trim()) { coin = null; $("#cc", el).innerHTML = ""; return calc(); }
        try { const c = await findCoin(q); if (!alive(root) || $("#cq", el).value !== q) return; coin = c; $("#cc", el).innerHTML = coinLine(c); }
        catch (e) { if (!alive(root)) return; coin = null; $("#cc", el).innerHTML = `<div class="mk-coin"><span>${esc(e.message)}</span></div>`; }
        calc();
      });
      wireSegs(el, (k, v) => { dir = v; $("label[for=amt]", el).textContent = v === "to" ? "Coin amount" : "Money amount"; calc(); });
      $("#cq", el).oninput = pick; $("#amt", el).oninput = calc; $("#cur", el).onchange = () => { B.store.set("mk-cur", $("#cur", el).value); calc(); };
      const load = async () => {
        try { fx = await api("/api/markets/fx"); }
        catch (e) { if (alive(root)) { $("#out", el).innerHTML = failed(e.message); $("[data-retry]", el).onclick = load; } return; }
        if (!alive(root)) return;
        const all = Object.keys(fx.rates).sort(), list = [...FIRST.filter((c) => fx.rates[c]), ...all.filter((c) => !FIRST.includes(c))], saved = B.store.get("mk-cur", "USD");
        $("#cur", el).innerHTML = list.map((c) => `<option value="${c}"${c === saved ? " selected" : ""}>${esc(label(c))}</option>`).join("");
        calc();
      };
      load(); pick();
    },
  });

  // ---------- If I had bought ----------
  B.tool({
    id: "mk-bought", group: "Calculators", title: "If I had bought", desc: "What a past buy of a coin is worth today", icon: "history", order: 80,
    render(root, arg) {
      const el = page(root, "If I had bought", "Pick a coin, an amount and a day. We take the coin's price at the end of that day and today's price. Fees and slippage aren't counted.");
      let unit = "USD";
      const last = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
      el.innerHTML = `<div class="card">
        ${field("cq", "Coin", { ph: "A name or an address", val: arg || "", mode: "text" })}
        <div class="mk-segrow">${seg("unit", [["USD", "USD"], ["SOL", "SOL"]], unit)}</div>
        <div class="mk-two">${field("amt", "Amount (USD)", { val: "100" })}<div class="field"><label for="dt">Bought on</label><input class="input" id="dt" type="date" max="${last}" value="${new Date(Date.now() - 365 * 86400e3).toISOString().slice(0, 10)}"></div></div>
        <button class="btn" id="go">${icon("search")}See today's value</button>
        </div><div id="out" style="margin-top:14px"></div>`;
      let data = null;
      const paint = () => {
        const out = $("#out", el);
        if (!data) return;
        const d = data, name = d.symbol || d.name || fmt.short(d.mint), when = new Date(d.date).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
        if (d.priceThen == null) {
          const first = d.first ? new Date(d.first).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : null;
          out.innerHTML = warn(d.first && d.date + 86400e3 <= d.first ? `${when} is before ${name} first traded. Its first price is from ${first}.` : `We couldn't find a price for ${name} on ${when}.${first ? ` Its first price is from ${first}.` : ""}`);
          return;
        }
        const a = num($("#amt", el).value);
        const r = MK.worth({ amount: a, unit, priceThen: d.priceThen, priceNow: d.priceNow, solThen: d.solThen, solNow: d.solNow });
        if (!r) { out.innerHTML = a > 0 ? warn(d.priceNow == null ? "We couldn't get today's price for this coin. Try again in a minute." : "We don't have SOL's price for that day. Try USD.") : hint("Enter an amount."); return; }
        const gapNote = d.priceDay && d.priceDay < d.date ? `<p class="note">No trades on ${esc(when)}: we used the price from ${esc(new Date(d.priceDay).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }))}.</p>` : "";
        out.innerHTML = `<div class="card mk-out">
          ${head(`${unit === "SOL" ? n(a, 4) + " SOL" : usd(a)} of ${name} on ${when} is now worth`, esc(usd(r.usdNow)), r.pct > 0 ? "up" : r.pct < 0 ? "down" : "", `${pct(r.pct)} · ${esc(n(r.multiple, 2))}x`)}
          ${r.solNow != null ? kv("In SOL today", esc(n(r.solNow, 4)) + " SOL") : ""}
          ${kv("Coins bought", esc(n(r.coins, r.coins < 1 ? 6 : 2)))}
          ${kv("Price then", esc(fmt.price(d.priceThen)))}${kv("Price now", esc(fmt.price(d.priceNow)))}
          ${unit === "SOL" ? kv("SOL then", esc(usd(d.solThen))) : ""}
          ${gapNote}<p class="note mk-src">Price on the day from ${esc(d.source === "GeckoTerminal" ? "GeckoTerminal (the coin's biggest pool, daily close)" : "DefiLlama (the last price that day, UTC)")}${unit === "SOL" ? ", SOL's from DefiLlama" : ""}. Today's price from Jupiter. Past results don't predict anything.</p></div>`;
      };
      const run = async () => {
        const q = $("#cq", el).value.trim(), dt = $("#dt", el).value, out = $("#out", el);
        if (!q) { $("#cq", el).focus(); return; }
        if (!dt) { out.innerHTML = hint("Pick a date."); return; }
        out.innerHTML = `<div class="card">${skeleton(4)}</div>`;
        try {
          const mint = ADDR.test(q) ? q : (await findCoin(q)).mint;
          const d = await api(`/api/markets/history?mint=${mint}&date=${dt}`);
          if (!alive(root)) return;
          data = d; paint();
        } catch (e) { if (alive(root)) { out.innerHTML = failed(e.message); $("[data-retry]", out).onclick = run; } }
      };
      wireSegs(el, (k, v) => { unit = v; $("label[for=amt]", el).textContent = `Amount (${v})`; paint(); });
      $("#go", el).onclick = run; $("#amt", el).oninput = paint;
      $("#cq", el).onkeydown = (e) => { if (e.key === "Enter") run(); };
      if (arg) run();
    },
  });

  // ---------- Impermanent loss ----------
  B.tool({
    id: "mk-il", group: "Calculators", title: "Impermanent loss", desc: "Holding two coins vs putting them in a pool", icon: "droplets", order: 90,
    render(root) {
      const el = page(root, "Impermanent loss", "For a 50/50 pool like Raydium or Meteora standard pools. Put in how much each side's price moved, and the pool's fee APR if you know it.");
      el.innerHTML = `<div class="card">
        ${field("dep", "Amount put in (USD)", { val: "1000" })}
        <div class="mk-two">${field("ca", "Coin A price change (%)", { val: "100", ph: "-50 or 200" })}${field("cb", "Coin B price change (%)", { val: "0", ph: "0 for USDC" })}</div>
        <details class="mk-more"><summary>Add the pool's fees (optional)</summary>
          <div class="mk-two" style="margin-top:12px">${field("apr", "Pool fee APR (%)", { val: "", ph: "0" })}${field("days", "Days held", { val: "30" })}</div>
          <p class="note" style="margin:-6px 0 0">Fees are counted as simple interest on what you put in. Real fee income moves with volume.</p></details>
        <div class="sep"></div><div id="out" class="mk-out"></div></div>`;
      const calc = () => {
        const r = MK.il({ deposit: num($("#dep", el).value), changeA: num($("#ca", el).value) ?? 0, changeB: num($("#cb", el).value) ?? 0, apr: num($("#apr", el).value) ?? 0, days: num($("#days", el).value) ?? 0 });
        const hasFees = (num($("#apr", el).value) ?? 0) > 0;
        $("#out", el).innerHTML = !r ? hint("Enter an amount above 0. A price change can't be -100% or lower.") : `
          ${head("Impermanent loss", esc(usd(r.loss)), r.loss < 0 ? "down" : "", `${esc(n(r.lossPct, 2))}% against holding`)}
          ${kv("If you held", esc(usd(r.held)))}${kv("In the pool", esc(usd(r.pool)))}
          ${hasFees ? kv("Fees earned", esc(usd(r.fees))) + kv("Pool with fees", esc(usd(r.poolFees))) + kv("Pool with fees vs holding", pct(r.netPct)) : ""}`;
      };
      el.oninput = calc; calc();
    },
  });

  // ---------- Staking yields ----------
  B.tool({
    id: "mk-staking", group: "Data", title: "Staking yields", desc: "Liquid staking tokens side by side", icon: "percent", order: 70,
    render(root) {
      const el = page(root, "Staking yields", "Liquid staking tokens compared: yearly yield, SOL value of one token and SOL staked.");
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(8)}</div>`;
        let r;
        try { r = await api("/api/markets/staking"); }
        catch (e) { if (alive(root)) { el.innerHTML = failed(e.message); $("[data-retry]", el).onclick = load; } return; }
        const meta = new Map((await api(`/api/tokens?ids=${r.lsts.map((l) => l.mint).join(",")}`).catch(() => [])).map((t) => [t.mint, t]));
        if (!alive(root)) return;
        const list = [...r.lsts].sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1)), top = list.find((l) => l.apy != null);
        // Most rows share one source: it is said once under the list, and on a row only when that row differs.
        const seen = {}; list.forEach((l) => (seen[l.source] = (seen[l.source] || 0) + 1));
        const common = Object.keys(seen).sort((a, b) => seen[b] - seen[a])[0];
        el.innerHTML = `<div class="mk-stack">${top ? head("Highest yield", esc(n(top.apy * 100, 2)) + "%", "", esc(top.symbol)) : ""}
          <div class="card mk-list" style="padding:6px"><div class="card-h"><h3>${list.length} liquid staking tokens</h3><h3>APY</h3></div><div class="rows">${list.map((l) => {
            const m = meta.get(l.mint) || {};
            const sub = [l.value ? n(l.value, 4) + " SOL each" : "", l.tvl ? fmt.num(l.tvl) + " SOL staked" : ""].filter(Boolean).join(" · ");
            return `<div class="row" data-mint="${esc(l.mint)}" title="${esc(l.source)}">${avatar(m)}<div class="row-main"><div class="row-name">${esc(l.symbol)}</div>${sub ? `<div class="row-sub">${esc(sub)}</div>` : ""}${l.source !== common ? `<div class="row-sub">${esc(l.source)}</div>` : ""}</div><div class="row-r">${l.apy == null ? `<span class="num muted">Unknown</span>` : `<span class="num">${esc(n(l.apy * 100, 2))}%</span>`}</div></div>`;
          }).join("")}</div></div>
          <p class="note mk-src">Source: ${esc(common || "Unknown")}, unless a row says otherwise. Read ${esc(new Date(r.at).toLocaleTimeString())}.</p>
          <details class="mk-more"><summary>How yields are worked out</summary><p class="note">Stake pool yields compare SOL per token now with one epoch ago${r.epochHours ? ` (an epoch is about ${esc(n(r.epochHours, 0))} hours)` : ""}, compounded over a year. MEV and fee changes make each epoch differ.</p></details></div>`;
      };
      load();
    },
  });

  // ---------- Tokenized stocks ----------
  B.tool({
    id: "mk-stocks", group: "Data", title: "Tokenized stocks", desc: "xStocks on Solana vs the real share price", icon: "trending-up", order: 80,
    render(root) {
      const el = page(root, "Tokenized stocks", "Stocks you can hold on Solana (xStocks), their on-chain price next to the real share price, and the gap.");
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(8)}</div>`;
        let r;
        try { r = await api("/api/markets/stocks"); }
        catch (e) { if (alive(root)) { el.innerHTML = failed(e.message); $("[data-retry]", el).onclick = load; } return; }
        if (!alive(root)) return;
        const t = r.stocks.map((s) => s.realTime).filter(Boolean);
        // A gap of 1% or more is worth a look (amber): a premium or discount isn't profit or loss.
        const gapText = (g) => { const r = Math.round(g * 100) / 100; return r === 0 ? "0%" : `${r > 0 ? "+" : ""}${n(r, 2)}%`; }, far = (g) => Math.abs(g) >= 1;
        const wide = r.stocks.reduce((w, s) => (s.gap != null && (!w || Math.abs(s.gap) > Math.abs(w.gap)) ? s : w), null);
        const noChain = !r.stocks.some((s) => s.onchain);
        el.innerHTML = `<div class="mk-stack">${noChain ? failed("On-chain prices didn't load, so there are no gaps to show. Try again in a minute.") : r.realSource ? "" : warn("The real share price is unavailable right now. On-chain prices still show.")}
          ${wide ? head("Widest gap", esc(gapText(wide.gap)), far(wide.gap) ? "mk-amber" : "", `${esc(wide.name || wide.symbol)}: on chain ${esc(usd(wide.onchain))}, share ${esc(usd(wide.real))}`) : ""}
          <div class="card mk-list" style="padding:6px"><div class="card-h"><h3>${r.stocks.length} xStocks</h3><h3>Gap</h3></div><div class="rows">${r.stocks.map((s) => `<div class="row" data-mint="${esc(s.mint)}">${avatar(s)}<div class="row-main"><div class="row-name">${esc(s.name || s.symbol)}</div><div class="row-sub">${esc([s.onchain ? "On chain " + usd(s.onchain) : "", s.real ? "Share " + usd(s.real) : ""].filter(Boolean).join(" · "))}</div></div><div class="row-r">${s.gap == null ? `<span class="num muted">Unknown</span>` : `<span class="num ${far(s.gap) ? "mk-amber" : ""}">${esc(gapText(s.gap))}</span>`}</div></div>`).join("")}</div></div>
          <p class="note mk-src">On-chain price from Jupiter.${r.realSource ? ` Share price from ${esc(r.realSource)}: the last trade${t.length ? `, as of ${esc(new Date(Math.max(...t)).toLocaleString())}` : ""}. When the market is shut, the gap compares with the last close.` : ""} A gap can come from fees, thin liquidity or a stale quote. Not a recommendation.</p></div>`;
        if (noChain) $("[data-retry]", el).onclick = load;
      };
      load();
    },
  });
})();
