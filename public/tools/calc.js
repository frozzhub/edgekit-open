// Calculators (trader maths, pump.fun launch cost) and Dev converters (conv-*). Everything runs in the browser;
// the maths lives in /lib/calc.js (window.BC) so test/calc.test.js can check it.
(() => {
  const { $, esc, icon, fmt, api, alive, copyBtn } = B;
  const C = window.BC;

  if (!document.getElementById("cl-css")) document.head.insertAdjacentHTML("beforeend", `<style id="cl-css">
    .cl-two{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
    .cl-segrow{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
    .cl-head{margin-bottom:8px}
    .cl-head .big{margin-top:2px;overflow-wrap:anywhere}
    .cl-head .big.cl-long{font-size:20px;line-height:1.35}
    .cl-sub{margin-top:4px;font-size:13px;color:var(--soft)}
    .cl-amber{color:var(--amber)}
    .cl-out .kv .num{min-width:0;text-align:right;overflow-wrap:anywhere}
    .cl-out>.notice{margin-top:10px}
    .cl-more{margin-top:12px}
    .cl-more summary{width:fit-content;cursor:pointer;font-size:12.5px;color:var(--faint)}
    .cl-more summary:hover{color:var(--text)}
    .cl-more .note{margin-top:6px}
    .cl-tr{display:grid;grid-template-columns:1fr 1fr 64px;gap:10px;padding:7px 2px;font-size:13px;border-bottom:1px solid var(--line)}
    .cl-tr:last-child{border-bottom:0} .cl-tr>span:not(:first-child){text-align:right} .cl-th{color:var(--faint);font-size:12px}
    .cl-line{display:grid;grid-template-columns:minmax(0,1fr) 92px 32px;gap:8px;align-items:center;margin-bottom:8px}
    .cl-line .cl-amt{grid-column:1/-1;margin:-4px 0 4px 2px;font-size:12px;color:var(--faint)}
    .cl-line .cl-amt.cl-amber{color:var(--amber)}
    .cl-fmt{padding:10px 0;border-bottom:1px solid var(--line)} .cl-fmt:last-child{border-bottom:0}
    .cl-fmt-h{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;font-size:12.5px;color:var(--faint)}
    .cl-val{font:12.5px/1.5 var(--mono);word-break:break-all;margin:0;white-space:pre-wrap}
    .cl-pre{max-height:420px;overflow:auto;background:var(--g1);border-radius:8px;padding:12px}
    .cl-qr{display:flex;justify-content:center;padding:8px 0 14px}
    .cl-qr canvas{width:100%;max-width:280px;height:auto;image-rendering:pixelated;border-radius:8px}
    @media (max-width:520px){.cl-two{grid-template-columns:1fr}}
  </style>`);

  // ---------- shared bits ----------
  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="cl"></div></div>`; return $("#cl", root); };
  const field = (id, label, { ph = "", val = "", mode = "decimal" } = {}) => `<div class="field"><label for="${id}">${esc(label)}</label><input class="input num" id="${id}" inputmode="${mode}" autocomplete="off" placeholder="${esc(ph)}" value="${esc(val)}"></div>`;
  const seg = (name, opts, on) => `<div class="seg" data-seg="${name}">${opts.map(([v, t]) => `<button type="button" data-v="${esc(v)}" class="${v === on ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  // Wires every .seg in el: clicking sets .on and calls fn(name, value).
  const wireSegs = (el, fn) => el.querySelectorAll("[data-seg]").forEach((s) => s.querySelectorAll("button").forEach((b) => (b.onclick = () => { s.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); fn(s.dataset.seg, b.dataset.v); })));
  const kv = (k, v, cls = "") => `<div class="kv"><span>${esc(k)}</span><span class="num ${cls}">${v}</span></div>`;
  // The one answer of a tool, big. value and sub are HTML; cls colours it (up = profit, down = loss).
  const head = (label, value, cls = "", sub = "") => `<div class="cl-head"><span class="label">${esc(label)}</span><div class="big ${cls}">${value}</div>${sub ? `<div class="cl-sub">${sub}</div>` : ""}</div>`;
  const val = (el, id) => $("#" + id, el)?.value ?? "";
  const n = (x, dp = 2) => (isFinite(x) ? x.toLocaleString("en-US", { maximumFractionDigits: dp }) : "–");
  // Price-like number: keeps 4 significant digits for tiny values.
  const sig = (x) => (!isFinite(x) ? "–" : Math.abs(x) >= 1 ? n(x, 4) : x === 0 ? "0" : x.toPrecision(4));
  const money = (x, unit) => (!isFinite(x) ? "–" : (x < 0 ? "-" : "") + (unit === "USD" ? "$" + n(Math.abs(x), 2) : n(Math.abs(x), 4) + " SOL"));
  const hint = (t) => `<div class="empty">${esc(t)}</div>`;
  const warn = (t) => `<div class="notice warn">${icon("circle-alert")}<div>${esc(t)}</div></div>`;
  // One request shared by every caller; a failed one is dropped so the next call tries again.
  let solP = null;
  const solPrice = () => (solP ||= api("/api/sol-price").then((r) => r.usd).catch(() => (solP = null)));

  // ---------- Position / profit ----------
  B.tool({
    id: "calc-pnl", group: "Calculators", title: "Position / profit", desc: "Profit, multiple and break-even for a trade", icon: "calculator", order: 10,
    render(root) {
      const el = page(root, "Position / profit", "Put in where you buy and where you sell, as a market cap or a price. Fees and slippage are taken on both the buy and the sell.");
      let unit = "SOL", basis = "mcap";
      el.innerHTML = `<div class="card">
        <div class="cl-segrow">${seg("basis", [["mcap", "Market cap"], ["price", "Price"]], basis)}${seg("unit", [["SOL", "SOL"], ["USD", "USD"]], unit)}</div>
        <div class="cl-two">${field("en", "Entry", { ph: "100k" })}${field("ex", "Exit or target", { ph: "1m" })}</div>
        ${field("sz", "Size", { ph: "1" })}
        <details class="cl-more" id="fees"><summary></summary>
          <div class="cl-two" style="margin-top:12px">${field("fe", "Fee per side (%)", { val: "1.25" })}${field("sl", "Slippage per side (%)", { val: "1" })}</div>
          <p class="note" style="margin:-6px 0 0">1.25% is the pump.fun curve fee (0.95% protocol + 0.30% creator). Add your bot or app fee if you use one.</p></details>
        <div class="sep"></div><div id="out" class="cl-out"></div></div>`;
      const calc = () => {
        const w = basis === "mcap" ? "market cap" : "price";
        $("label[for=en]", el).textContent = `Entry ${w}`; $("label[for=ex]", el).textContent = `Exit or target ${w}`; $("label[for=sz]", el).textContent = `Size (${unit})`;
        // Folded, so the summary carries the values the answer uses.
        $("#fees summary", el).textContent = `Fee ${val(el, "fe").trim() || "0"}% and slippage ${val(el, "sl").trim() || "0"}% per side`;
        const [en, ex, sz, fe, sl] = ["en", "ex", "sz", "fe", "sl"].map((id) => C.num(val(el, id)));
        // A typed value that isn't a number gets named, instead of being read as blank (or as 0 for the exit).
        const typo = [["en", "entry"], ["ex", "exit"], ["sz", "size"], ["fe", "fee"], ["sl", "slippage"]].find(([id]) => val(el, id).trim() && C.num(val(el, id)) == null);
        const r = ex == null ? null : C.position({ entry: en, exit: ex, size: sz, fee: fe ?? 0, slip: sl ?? 0 });
        $("#out", el).innerHTML = typo ? warn(`The ${typo[1]} isn't a number. Use digits, like 100k, 1.5m or 0.25.`)
          : !r && (fe ?? 0) + (sl ?? 0) >= 100 ? warn("Fee and slippage together must be under 100%.")
          : !r ? hint(`Enter an entry ${w}, an exit ${w} and a size to see your profit.`) : `
          ${head(r.pnl < 0 ? "Loss" : "Profit", (r.pnl > 0 ? "+" : "") + money(r.pnl, unit), r.pnl > 0 ? "up" : r.pnl < 0 ? "down" : "", `${fmt.pct(r.pct)} · ${n(r.multiple, 2)}x`)}
          ${kv("Value at exit", money(r.value, unit))}${kv(`Break-even ${w}`, basis === "price" ? sig(r.breakEven) : fmt.num(r.breakEven, 2))}`;
      };
      wireSegs(el, (k, v) => { if (k === "unit") unit = v; else basis = v; calc(); });
      el.oninput = calc; calc();
    },
  });

  // ---------- Market cap ↔ price ----------
  B.tool({
    id: "calc-mcap", group: "Calculators", title: "Market cap ↔ price", desc: "Turn a price into a market cap and back", icon: "scale", order: 20,
    render(root) {
      const el = page(root, "Market cap ↔ price", "Market cap is price times supply. Most pump.fun coins have 1 billion tokens.");
      let know = "mcap";
      el.innerHTML = `<div class="card">
        ${field("su", "Total supply (tokens)", { val: "1,000,000,000" })}
        <div class="field"><label>I know the</label>${seg("know", [["mcap", "Market cap"], ["price", "Price"]], know)}</div>
        ${field("v", "Market cap (USD)", { ph: "250k" })}
        <div class="sep"></div><div id="out" class="cl-out"></div></div>
        <div class="card"><div class="card-h"><h3>What if</h3></div><div id="tbl"></div></div>`;
      const calc = () => {
        $("label[for=v]", el).textContent = know === "mcap" ? "Market cap (USD)" : "Price per token (USD)";
        const su = C.num(val(el, "su")), v = C.num(val(el, "v"));
        const mcap = su && v ? (know === "mcap" ? v : v * su) : null;
        $("#out", el).innerHTML = !su ? hint("Enter the total supply.") : !mcap ? hint(`Enter a ${know === "mcap" ? "market cap" : "price"} to convert it.`)
          : `${know === "mcap" ? head("Price per token", "$" + sig(mcap / su)) : head("Market cap", "$" + n(mcap, 0))}${kv("Tokens per $1", n(su / mcap, 2))}`;
        $("#tbl", el).innerHTML = !su ? hint("Prices at common market caps appear here.") : `<div class="cl-tr cl-th"><span>Market cap</span><span>Price</span><span>${mcap ? "Multiple" : ""}</span></div>` +
          [1e5, 5e5, 1e6, 5e6, 1e7, 5e7, 1e8, 1e9].map((m) => `<div class="cl-tr num"><span>${fmt.usd(m)}</span><span>$${sig(m / su)}</span><span>${mcap ? n(m / mcap, m / mcap < 10 ? 2 : 0) + "x" : ""}</span></div>`).join("");
      };
      wireSegs(el, (k, v) => { know = v; $("#v", el).value = ""; calc(); });
      el.oninput = calc; calc();
    },
  });

  // ---------- Launch cost ----------
  B.tool({
    id: "calc-launch", group: "Calculators", title: "Launch cost", desc: "What a pump.fun dev buy gets you", icon: "rocket", order: 30,
    render(root) {
      const el = page(root, "Launch cost", "Creating a coin on pump.fun is free apart from network fees. This shows what your first buy (the dev buy) gets you and the market cap after it.");
      el.innerHTML = `<div class="card">
        <div class="field"><label for="db">Dev buy (SOL)</label><input class="input num" id="db" inputmode="decimal" autocomplete="off" placeholder="1">
          <div class="chips" style="margin-top:8px">${["0.1", "0.5", "1", "2", "5", "10"].map((s) => `<button class="chip" data-s="${s}">${s}</button>`).join("")}</div></div>
        <div class="sep"></div><div id="out" class="cl-out"></div>
        <p class="note" style="margin:12px 0 0">Network fees and account rent are extra; your wallet shows them before you sign.</p>
        <details class="cl-more"><summary>How this is worked out</summary><p class="note">Uses pump.fun's curve and fees as read from chain on 3 Dec 2026 (1.25% on the buy). The Launch page quotes the same way.</p></details>
        <a class="btn btn-ghost btn-wide" href="#/create" style="margin-top:14px">${icon("rocket")}Launch a coin</a></div>`;
      const calc = async () => {
        const raw = C.toRaw(val(el, "db"), 9), out = $("#out", el);
        if (!raw) { out.innerHTML = val(el, "db").trim() && raw == null ? warn("Enter the dev buy in SOL, up to 9 decimals.") : hint("Enter a dev buy above 0 to see the tokens you get."); return; }
        const r = C.launch(raw), usd = await solPrice();
        if (!alive(root) || C.toRaw(val(el, "db"), 9) !== raw) return;
        const sol = (l) => `${fmt.sol(l, 4)} SOL${usd ? ` <span class="muted">(${fmt.usd((Number(l) / 1e9) * usd)})</span>` : ""}`;
        out.innerHTML = `${head("Tokens you get", fmt.units(r.tokens, C.PUMP.decimals, 2), "", `${(r.shareBp / 100).toFixed(2)}% of supply`)}
          ${kv(r.full ? "Buying the whole curve costs" : "You spend at most", fmt.sol(r.spend, 9) + " SOL")}${kv("Trading fee, about", fmt.sol(r.fee, 6) + " SOL")}
          ${kv("Market cap at start", sol(r.startMcapLamports))}${kv("After your buy", sol(r.mcapLamports))}
          ${r.full ? warn("That buys every token on the curve. The coin would graduate at once; the most the curve sells is 79.31% of supply.") : ""}`;
      };
      el.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { $("#db", el).value = b.dataset.s; calc(); }));
      el.oninput = calc; calc();
    },
  });

  // ---------- Supply split ----------
  B.tool({
    id: "calc-split", group: "Calculators", title: "Supply split planner", desc: "Percent splits to token amounts", icon: "pie-chart", order: 40,
    render(root) {
      const el = page(root, "Supply split planner", "Split a supply into parts by percent. Amounts round down, so nothing is promised twice.");
      let rows = [{ label: "Team", pct: "5" }, { label: "Airdrop", pct: "10" }, { label: "Liquidity", pct: "85" }];
      el.innerHTML = `<div class="card"><div class="cl-two">${field("su", "Total supply (tokens)", { val: "1,000,000,000" })}${field("dp", "Decimals", { val: "6", mode: "numeric" })}</div>
        <div id="lines"></div><button class="btn btn-ghost btn-sm" id="add">${icon("plus")}Add a part</button>
        <div class="sep"></div><div id="out" class="cl-out"></div></div>`;
      const paint = () => {
        $("#lines", el).innerHTML = rows.map((r, i) => `<div class="cl-line"><input class="input" data-l="${i}" placeholder="Name" value="${esc(r.label)}" aria-label="Part name"><input class="input num" data-p="${i}" inputmode="decimal" placeholder="%" value="${esc(r.pct)}" aria-label="Percent"><button class="btn btn-ghost btn-sm" data-x="${i}" aria-label="Remove">${icon("x")}</button><div class="cl-amt num" data-a="${i}"></div></div>`).join("");
        el.querySelectorAll("[data-x]").forEach((b) => (b.onclick = () => { rows.splice(+b.dataset.x, 1); paint(); }));
        calc();
      };
      const calc = () => {
        el.querySelectorAll("[data-l]").forEach((x) => (rows[x.dataset.l].label = x.value));
        el.querySelectorAll("[data-p]").forEach((x) => (rows[x.dataset.p].pct = x.value));
        const dp = Number(val(el, "dp")), okDp = /^\d+$/.test(val(el, "dp").trim()) && dp <= 12, total = okDp ? C.toRaw(val(el, "su"), dp) : null;
        if (!okDp || !total) { $("#out", el).innerHTML = warn(!okDp ? "Decimals must be a whole number from 0 to 12." : "Enter the total supply as a number."); el.querySelectorAll("[data-a]").forEach((a) => (a.textContent = "")); return; }
        const s = C.split(total, rows);
        s.rows.forEach((r, i) => { const a = $(`[data-a="${i}"]`, el), bad = !!r.bad && !!r.pct.trim(); a.textContent = r.bad ? (bad ? "Use a percent from 0 to 100, up to 2 decimals." : "") : `${fmt.units(r.raw, dp, dp)} tokens`; a.classList.toggle("cl-amber", bad); });
        const off = 10000 - s.sum;
        $("#out", el).innerHTML = !rows.length ? hint("Add a part to start splitting.") : `${head("Total", (s.sum / 100).toFixed(2) + "%", s.full ? "up" : off < 0 ? "down" : "cl-amber")}${s.left > 0n ? kv("Tokens left over", fmt.units(s.left, dp, dp)) : ""}
          ${s.full ? "" : warn(s.rows.some((r) => r.bad) ? "Fix the parts marked above." : off > 0 ? `${(off / 100).toFixed(2)}% isn't given out yet.` : `That's ${(-off / 100).toFixed(2)}% more than the whole supply.`)}`;
      };
      $("#add", el).onclick = () => { rows.push({ label: "", pct: "" }); paint(); $(`[data-l="${rows.length - 1}"]`, el).focus(); };
      el.oninput = calc; paint();
    },
  });

  // ---------- Slippage and price impact ----------
  B.tool({
    id: "calc-impact", group: "Calculators", title: "Slippage & price impact", desc: "How much a trade moves the price", icon: "activity", order: 50,
    render(root) {
      const el = page(root, "Slippage & price impact", "Price impact is how far your own trade moves the price in a pool. Slippage tolerance is the extra move you'll accept from other trades before yours lands; past it, the swap fails instead.");
      let tol = "1";
      el.innerHTML = `<div class="card">
        <div class="cl-two">${field("lq", "Pool liquidity (USD, both sides)", { ph: "50k" })}${field("tr", "Your trade (USD)", { ph: "1000" })}</div>
        <div class="field"><label>Slippage tolerance</label><div class="chips" data-seg="tol">${["0.5", "1", "3", "5", "10", "20"].map((t) => `<button type="button" class="chip ${t === tol ? "on" : ""}" data-v="${t}">${t}%</button>`).join("")}</div></div>
        <div class="sep"></div><div id="out" class="cl-out"></div>
        <p class="note" style="margin:12px 0 0">Assumes a plain x·y=k pool with half the liquidity on each side, before fees. Pools with concentrated liquidity move less near the price.</p></div>`;
      const calc = () => {
        const lq = C.num(val(el, "lq")), r = C.impact({ pool: lq / 2, trade: C.num(val(el, "tr")), tol: Number(tol) });
        $("#out", el).innerHTML = !r ? hint("Enter the pool's liquidity and your trade size.") : `${head("Price impact", n(r.impact, 2) + "%", r.impact > 5 ? "down" : r.impact > Number(tol) ? "cl-amber" : "", `You get about $${n(r.got, 2)} worth`)}
          ${kv("Lost to impact", "$" + n(r.lost, 2))}${kv(`Least you accept at ${tol}%`, "$" + n(r.min, 2))}
          ${r.impact > Number(tol) ? warn(`Your trade alone moves the price more than your ${tol}% tolerance. You lose about ${n(r.impact, 2)}% to it; trade smaller or in parts to lose less.`) : ""}`;
      };
      wireSegs(el, (k, v) => { tol = v; calc(); });
      el.oninput = calc; calc();
    },
  });

  // ---------- DCA average entry ----------
  B.tool({
    id: "calc-dca", group: "Calculators", title: "DCA average entry", desc: "Average entry across several buys", icon: "layers", order: 60,
    render(root) {
      const el = page(root, "DCA average entry", "Add each buy: what you spent and the price or market cap you bought at. Use the same one for every row.");
      const rows = [{ s: "", p: "" }, { s: "", p: "" }];
      el.innerHTML = `<div class="card"><div class="cl-line cl-th" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr) 32px;margin-bottom:4px"><span>Spent</span><span>Price or mcap</span><span></span></div><div id="lines"></div>
        <button class="btn btn-ghost btn-sm" id="add">${icon("plus")}Add a buy</button>
        <div class="sep"></div>${field("cur", "Now (optional, same unit)", { ph: "500k" })}<div id="out" class="cl-out"></div></div>`;
      const paint = () => {
        $("#lines", el).innerHTML = rows.map((r, i) => `<div class="cl-line" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr) 32px"><input class="input num" data-s="${i}" inputmode="decimal" placeholder="1" value="${esc(r.s)}" aria-label="Spent"><input class="input num" data-p="${i}" inputmode="decimal" placeholder="100k" value="${esc(r.p)}" aria-label="Price or market cap"><button class="btn btn-ghost btn-sm" data-x="${i}" aria-label="Remove">${icon("x")}</button></div>`).join("");
        el.querySelectorAll("[data-x]").forEach((b) => (b.onclick = () => { rows.splice(+b.dataset.x, 1); paint(); }));
        calc();
      };
      const calc = () => {
        el.querySelectorAll("[data-s]").forEach((x) => (rows[x.dataset.s].s = x.value));
        el.querySelectorAll("[data-p]").forEach((x) => (rows[x.dataset.p].p = x.value));
        const r = C.dca(rows.map((x) => ({ spent: C.num(x.s), price: C.num(x.p) }))), cur = C.num(val(el, "cur"));
        $("#out", el).innerHTML = !r ? hint("Your average entry appears here once a buy has both numbers.") : `${head("Average entry", sig(r.avg), "", `${n(r.spent, 4)} spent over ${r.n} buy${r.n === 1 ? "" : "s"}`)}
          ${cur ? kv("Change from average", fmt.pct((cur / r.avg - 1) * 100)) + kv("Worth now", n(r.spent * (cur / r.avg), 4)) : ""}`;
      };
      $("#add", el).onclick = () => { rows.push({ s: "", p: "" }); paint(); $(`[data-s="${rows.length - 1}"]`, el).focus(); };
      el.oninput = calc; paint();
    },
  });

  // ---------- Converters (Dev) ----------
  // Two linked inputs: typing in one rewrites the other. a↔b by decimals d().
  function linked(el, d, aId, bId) {
    const msg = $("#msg", el);
    $("#" + aId, el).oninput = (e) => { const r = C.toRaw(e.target.value, d()); $("#" + bId, el).value = r == null ? "" : r.toString(); msg.innerHTML = r == null && e.target.value.trim() ? warn(`Not a number with up to ${d()} decimals.`) : ""; };
    $("#" + bId, el).oninput = (e) => { const t = e.target.value.trim().replace(/,/g, ""), ok = /^\d+$/.test(t); $("#" + aId, el).value = ok ? C.fromRaw(t, d()) : ""; msg.innerHTML = !ok && t ? warn("Raw amounts are whole numbers.") : ""; };
  }

  B.tool({
    id: "conv-sol", group: "Dev", title: "SOL ↔ lamports", desc: "1 SOL = 1,000,000,000 lamports", icon: "repeat", order: 60,
    render(root) {
      const el = page(root, "SOL ↔ lamports", "1 SOL is 1,000,000,000 lamports. Type in either box. Exact, no rounding.");
      el.innerHTML = `<div class="card">${field("a", "SOL", { ph: "1.5" })}${field("b", "Lamports", { ph: "1500000000", mode: "numeric" })}<div id="msg"></div></div>`;
      linked(el, () => 9, "a", "b");
    },
  });

  B.tool({
    id: "conv-units", group: "Dev", title: "Token amount ↔ raw", desc: "UI amount to raw units by decimals", icon: "binary", order: 61,
    render(root) {
      const el = page(root, "Token amount ↔ raw", "On chain, token amounts are whole numbers. Decimals say where the point goes. pump.fun coins use 6, SOL uses 9.");
      let dec = 6;
      el.innerHTML = `<div class="card"><div class="field"><label>Decimals</label><div class="input-row">${seg("d", [["6", "6"], ["9", "9"], ["0", "0"]], "6")}<input class="input num" id="dc" inputmode="numeric" placeholder="Other" style="max-width:96px" aria-label="Other decimals"></div></div>
        ${field("a", "Amount", { ph: "1000.5" })}${field("b", "Raw amount", { ph: "1000500000", mode: "numeric" })}<div id="msg"></div></div>`;
      linked(el, () => dec, "a", "b");
      const redo = () => $("#a", el).dispatchEvent(new Event("input"));
      wireSegs(el, (k, v) => { dec = +v; $("#dc", el).value = ""; redo(); });
      $("#dc", el).oninput = (e) => {
        const t = e.target.value.trim();
        if (/^\d+$/.test(t) && +t <= 18) { dec = +t; el.querySelectorAll("[data-seg] button").forEach((b) => b.classList.toggle("on", b.dataset.v === t)); redo(); }
        else if (t) { $("#b", el).value = ""; $("#msg", el).innerHTML = warn("Decimals must be a whole number from 0 to 18."); }
      };
    },
  });

  B.tool({
    id: "conv-time", group: "Dev", title: "Unix time ↔ date", desc: "Timestamps to dates and back", icon: "clock", order: 62,
    render(root) {
      const el = page(root, "Unix time ↔ date", "Paste a Unix timestamp (seconds or milliseconds) or a date like 2026-12-03 14:00.");
      el.innerHTML = `<div class="card"><div class="field"><label for="t">Timestamp or date</label><div class="input-row"><input class="input num" id="t" autocomplete="off" placeholder="1733200000"><button class="btn btn-ghost" id="now">Now</button></div></div><div id="out" class="cl-out"></div></div>`;
      const ago = (ms) => { const s = Math.round((ms - Date.now()) / 1000), a = Math.abs(s); const [v, u] = a < 60 ? [a, "second"] : a < 3600 ? [a / 60, "minute"] : a < 86400 ? [a / 3600, "hour"] : a < 2592000 ? [a / 86400, "day"] : a < 31536000 ? [a / 2592000, "month"] : [a / 31536000, "year"]; const k = Math.floor(v); return a < 1 ? "now" : `${s < 0 ? "" : "in "}${k} ${u}${k === 1 ? "" : "s"}${s < 0 ? " ago" : ""}`; };
      const row = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${copyBtn(v, v)}</span></div>`;
      const calc = () => {
        const t = val(el, "t"), ms = C.parseTime(t), d = ms == null ? null : new Date(ms);
        if (!t.trim()) { $("#out", el).innerHTML = hint("The date in UTC and your time zone appears here."); return; }
        if (!d || isNaN(d)) { $("#out", el).innerHTML = warn("That isn't a timestamp or a date this browser can read. Try 1733200000 or 2026-12-03T14:00:00Z."); return; }
        // A typed timestamp's answer is the date; a typed date's answer is the timestamp.
        const secs = String(Math.floor(ms / 1000)), local = d.toLocaleString(), when = esc(ago(ms));
        $("#out", el).innerHTML = /^-?\d+$/.test(t.trim())
          ? `${head("Your time", esc(local), "cl-long", `${when} · ${copyBtn(local, "Copy")}`)}${row("UTC", d.toISOString())}${row("Unix seconds", secs)}${row("Milliseconds", String(ms))}`
          : `${head("Unix seconds", secs, "", `${when} · ${copyBtn(secs, "Copy")}`)}${row("Milliseconds", String(ms))}${row("UTC", d.toISOString())}${row("Your time", local)}`;
      };
      $("#now", el).onclick = () => { $("#t", el).value = String(Math.floor(Date.now() / 1000)); calc(); };
      el.oninput = calc; calc();
    },
  });

  B.tool({
    id: "conv-bytes", group: "Dev", title: "Base58 / hex / base64", desc: "Convert bytes between formats", icon: "hash", order: 63,
    render(root) {
      const el = page(root, "Base58 / hex / base64", "Convert addresses, signatures and data between base58, hex, base64 and a byte array. For public data only: it refuses anything the size of a private key. Runs in your browser; nothing is uploaded.");
      let from = "base58";
      el.innerHTML = `<div class="card"><div class="field"><label>From</label>${seg("f", [["base58", "Base58"], ["hex", "Hex"], ["base64", "Base64"], ["array", "Array"]], from)}</div>
        <div class="field"><label for="in">Input</label><textarea class="input mono" id="in" spellcheck="false" placeholder="So11111111111111111111111111111111111111112"></textarea></div><div id="out"></div></div>`;
      const calc = () => {
        const t = val(el, "in"), out = $("#out", el);
        if (!t.trim()) { out.innerHTML = hint("The same bytes in every format appear here."); return; }
        const r = C.parseBytes(t, from);
        if (!r.error && !r.bytes.length) { out.innerHTML = warn("That's 0 bytes. Paste something to convert."); return; }
        if (r.error) { out.innerHTML = r.secret ? `${warn(r.error)}<a class="btn btn-ghost btn-sm" href="#/wallets" style="margin-top:10px">${icon("key-round")}Open Wallet maker</a>` : warn(r.error); return; }
        const f = C.allFormats(r.bytes);
        out.innerHTML = `<p class="note" style="margin:0 0 4px">${r.bytes.length} byte${r.bytes.length === 1 ? "" : "s"}${r.bytes.length === 32 ? ", the size of a Solana address" : ""}.</p>` +
          [["base58", "Base58"], ["hex", "Hex"], ["base64", "Base64"], ["array", "Byte array"]].map(([k, l]) => `<div class="cl-fmt"><div class="cl-fmt-h"><span>${l}</span>${copyBtn(f[k], "Copy")}</div><p class="cl-val">${esc(f[k])}</p></div>`).join("");
      };
      wireSegs(el, (k, v) => { from = v; calc(); });
      el.oninput = calc; calc();
    },
  });

  B.tool({
    id: "conv-json", group: "Dev", title: "JSON formatter", desc: "Format, minify and check JSON", icon: "braces", order: 64,
    render(root) {
      const el = page(root, "JSON formatter", "Paste JSON to check it and format it, or squash it onto one line. Runs in your browser; nothing is uploaded.");
      let mode = "2";
      el.innerHTML = `<div class="card"><div class="field"><label for="in">JSON</label><textarea class="input mono" id="in" spellcheck="false" style="min-height:160px" placeholder='{"mint":"…","amount":1}'></textarea></div>
        <div class="cl-segrow">${seg("m", [["2", "Format"], ["0", "Minify"]], mode)}</div><div id="out"></div></div>`;
      const calc = () => {
        const t = val(el, "in"), out = $("#out", el);
        if (!t.trim()) { out.innerHTML = hint("The checked JSON appears here."); return; }
        const r = C.json(t, +mode);
        // JSON.parse turns integers past 2^53 (u64 lamports, raw amounts) into rounded floats.
        const big = !r.error && (t.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/-?\d{16,}(?![.\deE])/g) || []).some((x) => BigInt(x) !== BigInt(Number(x)));
        out.innerHTML = r.error ? warn(`Not valid JSON${r.line ? ` at line ${r.line}, column ${r.col}` : ""}: ${r.error}`) : `<div class="cl-fmt-h"><span class="tag ok">${icon("check")}Valid JSON</span>${copyBtn(r.out, "Copy")}</div><pre class="cl-val cl-pre">${esc(r.out)}</pre>${big ? warn("Some numbers are too big for JSON in a browser and lost their last digits above. Keep big amounts as strings.") : ""}`;
      };
      wireSegs(el, (k, v) => { mode = v; calc(); });
      el.oninput = calc; calc();
    },
  });

  B.tool({
    id: "conv-qr", group: "Dev", title: "QR code", desc: "QR code for a contract address or any text", icon: "qr-code", order: 65,
    render(root) {
      const el = page(root, "QR code", "Make a QR code for a contract address, a link or any text, up to 213 bytes. Runs in your browser; nothing is uploaded.");
      el.innerHTML = `<div class="card"><div class="field"><label for="in">Text</label><textarea class="input mono" id="in" spellcheck="false" placeholder="Paste a contract address or link"></textarea></div><div id="out"></div></div>`;
      let q = null;
      const draw = (scale) => {
        const c = document.createElement("canvas"), px = (q.size + 8) * scale; c.width = c.height = px;
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, px, px); g.fillStyle = "#000";
        q.modules.forEach((r, y) => r.forEach((d, x) => d && g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
        return c;
      };
      const calc = () => {
        const t = val(el, "in"), out = $("#out", el);
        if (!t) { q = null; out.innerHTML = hint("Your QR code appears here."); return; }
        q = C.qr(t);
        if (!q) { out.innerHTML = warn(`That's ${new TextEncoder().encode(t).length} bytes. Keep it to 213 bytes or fewer.`); return; }
        out.innerHTML = `<div class="cl-qr"></div><button class="btn btn-wide" id="dl">${icon("download")}Download PNG</button>`;
        $(".cl-qr", out).append(draw(8));
        $("#dl", out).onclick = () => draw(Math.max(8, Math.floor(1024 / (q.size + 8)))).toBlob((b) => {
          if (!b) return B.toast("Couldn't make the image. Try again.", "err");
          const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "qr-code.png"; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }, "image/png");
      };
      el.oninput = calc; calc();
    },
  });
})();
