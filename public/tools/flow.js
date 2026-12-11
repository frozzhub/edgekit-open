// Token flow (T23): "Can I sell?" (Token) from live Jupiter sell quotes, and "Who's buying?" (Data) from a coin's
// recent trades on its top pool. Read-only: nothing here builds a transaction.
(() => {
  const { $, esc, icon, fmt, api, alive, skeleton, copyBtn, avatar, toast } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  if (!document.getElementById("fl-css")) document.head.insertAdjacentHTML("beforeend", `<style id="fl-css">
    .fl-form [hidden]{display:none!important}
    .fl-coin{display:flex;align-items:center;gap:10px;min-width:0}
    .fl-coin b{display:block;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fl-bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:var(--g1);margin:2px 0 6px}
    .fl-bar span:first-child{background:var(--green)} .fl-bar span:last-child{background:var(--red)}
    .fl-w{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 0;font-size:13px}
    .fl-w .num{flex:none}
    .fl-two{display:grid;grid-template-columns:1fr 1fr;gap:14px}.fl-two>.card{margin:0}
    @media (max-width:560px){.fl-two{grid-template-columns:1fr}}
  </style>`);

  const kv = (k, v, cls = "") => `<div class="kv"><span>${esc(k)}</span><span class="num ${cls}">${v}</span></div>`;
  const usd = (n) => (n == null || !isFinite(n) ? "Unknown" : n < 1000 ? "$" + n.toFixed(2) : fmt.usd(n));
  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const hours = (ms) => { const h = ms / 3.6e6; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${h.toFixed(h < 10 ? 1 : 0)} h`; };
  const meta = (mint) => api(`/api/tokens?ids=${mint}`).then((l) => l.find((c) => c.mint === mint) || null).catch(() => null);
  const coinHead = (c, mint) => `<div class="fl-coin">${avatar(c)}<div style="min-width:0"><b>${esc(c?.name || c?.symbol || "Unknown coin")}</b><div class="row-sub">${esc(c?.symbol || "")} ${copyBtn(mint)}</div></div></div>`;
  const verdict = (cls, ic, h, p) => `<div class="verdict ${cls}">${icon(ic)}<div><h3>${h}</h3>${p ? `<p>${p}</p>` : ""}</div></div>`;
  // extra = more fields: then the button goes under them, full width. Without, it sits beside the address.
  const page = (root, title, sub, arg, button, extra = "") => {
    const input = `<input class="input mono" id="fm" placeholder="Mint address" autocomplete="off" spellcheck="false" value="${esc(arg || "")}">`;
    const btn = `<button class="btn${extra ? " btn-wide" : ""}" id="go">${icon("search")}${esc(button)}</button>`;
    root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p>
      <div class="card fl-form">${extra ? `<div class="field"><label for="fm">Coin address</label>${input}</div>${extra}${btn}` : `<div class="field" style="margin:0"><label for="fm">Coin address</label><div class="input-row">${input}${btn}</div></div>`}</div>
      <div id="res" style="margin-top:14px"></div></div>`;
    return { m: $("#fm", root), res: $("#res", root), go: $("#go", root) };
  };
  // A 4xx (not a rate limit) is about what was typed: retrying the same thing won't help, so no Try again.
  const failed = (res, e, retry) => { const typed = e.status >= 400 && e.status < 500 && e.status !== 429; res.innerHTML = `<div class="notice ${typed ? "warn" : "err"}">${icon("circle-alert")}<div>${esc(e.message)}${typed ? "" : ` <button class="btn btn-ghost btn-sm" data-retry>Try again</button>`}</div></div>`; if (!typed) $("[data-retry]", res).onclick = retry; };

  // ---------- Can I sell? ----------
  const range = ({ atLeast, under }) => atLeast == null ? (under == null ? "Unknown" : `Under ${fmt.usd(under)}`) : under == null ? `Over ${fmt.usd(atLeast)}` : `${fmt.usd(atLeast)} to ${fmt.usd(under)}`;

  B.tool({
    id: "can-sell", group: "Token", title: "Can I sell?", desc: "What you'd really get for a coin, and how much it can take", icon: "arrow-down-up", order: 20,
    render(root, arg) {
      const w = window.wallet?.address || "";
      const { m, res, go } = page(root, "Can I sell?", "A live sell quote into SOL: what you'd get after fees, the price impact, and the biggest sale the coin's liquidity can take.", arg, "Get sell quote",
        `<div class="seg full" style="margin-bottom:14px"><button type="button" data-mode="amount" class="on">An amount</button><button type="button" data-mode="wallet">A wallet's whole bag</button></div>
        <div class="field" id="fa"><label for="amt">Amount of the coin</label><input class="input num" id="amt" inputmode="decimal" autocomplete="off" placeholder="1000000"></div>
        <div class="field" id="fw" hidden><label for="wal">Wallet address</label><input class="input mono" id="wal" autocomplete="off" spellcheck="false" placeholder="Wallet address" value="${esc(w)}"></div>`);
      let mode = "amount";
      root.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => {
        mode = b.dataset.mode; root.querySelectorAll("[data-mode]").forEach((x) => x.classList.toggle("on", x === b));
        $("#fa", root).hidden = mode !== "amount"; $("#fw", root).hidden = mode !== "wallet";
      }));
      const run = async () => {
        const mint = m.value.trim(), amt = $("#amt", root).value.trim(), wal = $("#wal", root).value.trim();
        if (!ADDR.test(mint)) return toast("That isn't a valid coin address.", "err");
        if (mode === "amount" && !amt) return $("#amt", root).focus();
        if (mode === "wallet" && !ADDR.test(wal)) return toast("That isn't a valid wallet address.", "err");
        res.innerHTML = `<div class="card">${skeleton(5)}<p class="note" style="margin-top:8px">Asking Jupiter for quotes at a few sizes. This takes a few seconds.</p></div>`;
        const q = mode === "wallet" ? `wallet=${wal}` : `amount=${encodeURIComponent(amt)}`;
        let r, c;
        try { [r, c] = await Promise.all([api(`/api/flow/sell?mint=${mint}&${q}`), meta(mint)]); }
        catch (e) { if (alive(root)) failed(res, e, () => B.busy(go, run)); return; }
        if (!alive(root)) return;
        const amount = fmt.units(r.amount, r.decimals), value = r.usdPrice != null ? r.usdPrice * Number(amount.replace(/,/g, "")) : null;
        const getUsd = r.quote && r.solUsd ? (Number(r.quote.outLamports) / 1e9) * r.solUsd : null;
        const lose = value && getUsd != null ? ((getUsd - value) / value) * 100 : null;
        const selling = kv("Selling", `${esc(amount)} ${esc(c?.symbol || "")}${r.wallet ? " (the whole bag)" : ""}`);
        // Colour by price impact, at the ladder's own steps: under 5% fine, 5-10% check, 10% and over a real loss.
        const impact = r.quote?.impact;
        const sold = r.quote ? `<div class="card">${coinHead(c, mint)}<div style="margin-top:12px">${verdict(impact >= 10 ? "err" : impact >= 5 ? "warn" : "ok", impact >= 5 ? "circle-alert" : "check",
              `You'd get ${fmt.sol(r.quote.outLamports)} SOL`, `${usd(getUsd)} after swap fees, at ${impact.toFixed(2)}% price impact.`)}</div>
            <div style="margin-top:8px">${selling}
            ${kv("Value at the market price", usd(value))}
            ${lose != null ? kv("Difference", fmt.pct(lose)) : ""}
            ${r.quote.route.length ? kv("Route", esc(r.quote.route.join(" → "))) : ""}</div>
          </div>` : `<div class="card">${coinHead(c, mint)}<div style="margin-top:12px">${verdict("err", "x", "Can't be sold right now", `Jupiter found no route to sell ${esc(amount)} of this coin into SOL. It may have no liquidity, be frozen, or be too new to route.`)}</div></div>`;
        const lad = r.ladder ? `<div class="card"><div class="card-h"><h3>Biggest sale it can take</h3></div>
            ${Object.entries(r.ladder.limits).map(([l, v]) => kv(`Under ${l}% impact`, range(v))).join("")}
            <p class="note" style="margin:8px 0 0">From ${r.ladder.steps.length} quotes at ${r.ladder.steps.map((s) => fmt.usd(s.usd)).join(", ")}. A range means the limit sits between those two sizes.</p></div>`
          : `<div class="card"><div class="card-h"><h3>Biggest sale it can take</h3></div><p class="note" style="margin:0">Unknown: Jupiter has no USD price for this coin.</p></div>`;
        res.innerHTML = `<div class="ut-col">${sold}${lad}<p class="note">Live Jupiter quotes, checked ${esc(time(Date.now()))}. A quote, not a promise: the price moves and your own swap may route differently.</p></div>`;
      };
      go.onclick = () => B.busy(go, run); // one quote at a time
      root.querySelectorAll("input").forEach((i) => (i.onkeydown = (e) => { if (e.key === "Enter") B.busy(go, run); }));
      if (arg) $("#amt", root).focus(); else m.focus();
    },
  });

  // ---------- Who's buying? ----------
  const VERDICT = { buying: ["ok", "trending-up", "More buying"], selling: ["err", "activity", "More selling"], even: ["", "activity", "Even"] };
  const wallets = (list, sign) => list.length ? list.map((w) => `<div class="fl-w">${copyBtn(w.wallet)}<span class="num ${sign > 0 ? "up" : "down"}">${sign > 0 ? "+" : "−"}${usd(Math.abs(w.net))}</span></div>`).join("") : `<p class="note" style="margin:0">None in these trades.</p>`;

  B.tool({
    id: "whos-buying", group: "Data", title: "Who's buying?", desc: "Buyers vs sellers on a coin's recent trades", icon: "activity", order: 60,
    render(root, arg) {
      const { m, res, go } = page(root, "Who's buying?", "A coin's recent trades on its biggest pool: buyers against sellers, buy and sell volume, and the wallets moving the most.", arg, "Show trades");
      const run = async () => {
        const mint = m.value.trim();
        if (!ADDR.test(mint)) return toast("That isn't a valid coin address.", "err");
        if (location.hash !== `#/whos-buying/${mint}`) history.replaceState(null, "", `#/whos-buying/${mint}`);
        res.innerHTML = `<div class="card">${skeleton(6)}</div>`;
        let r, c;
        try { [r, c] = await Promise.all([api(`/api/flow/trades?mint=${mint}`), meta(mint)]); }
        catch (e) { if (alive(root)) failed(res, e, () => B.busy(go, run)); return; }
        if (!alive(root)) return;
        const total = r.buyUsd + r.sellUsd, h = r.pool.h24;
        const [cls, ic, word] = VERDICT[r.verdict] || ["", "activity", "Unknown"];
        const span = r.from != null ? ` over the last ${hours(r.to - r.from)} (${time(r.from)} to ${time(r.to)})` : "";
        res.innerHTML = !r.trades ? `<div class="card">${coinHead(c, mint)}<div class="notice info" style="margin-top:12px">${icon("info")}<div>No trades on this coin's top pool recently.</div></div></div>` : `<div class="ut-col">
          <div class="card">${coinHead(c, mint)}
            <div style="margin-top:12px">${verdict(cls, ic, word, `From the last ${r.trades} trades${esc(span)}.`)}</div>
            <div class="fl-bar" role="img" aria-label="Buy share ${Math.round((r.buyUsd / total) * 100)}%" style="margin-top:14px"><span style="width:${(r.buyUsd / total) * 100}%"></span><span style="width:${(r.sellUsd / total) * 100}%"></span></div>
            ${kv("Buy volume", usd(r.buyUsd), "up")}${kv("Sell volume", usd(r.sellUsd), "down")}
            ${kv("Buys / sells", `${r.buys} / ${r.sells}`)}${kv("Buyers / sellers", `${r.buyers} / ${r.sellers}`)}
          </div>
          <div class="fl-two"><div class="card"><div class="card-h"><h3>Biggest in</h3></div>${wallets(r.topIn, 1)}</div><div class="card"><div class="card-h"><h3>Biggest out</h3></div>${wallets(r.topOut, -1)}</div></div>
          ${h ? `<div class="card"><div class="card-h"><h3>Whole pool, last 24 h</h3></div>${kv("Buys / sells", `${h.buys ?? "Unknown"} / ${h.sells ?? "Unknown"}`)}${kv("Buyers / sellers", `${h.buyers ?? "Unknown"} / ${h.sellers ?? "Unknown"}`)}${kv("Volume", usd(r.pool.volume24h))}</div>` : ""}
          <p class="note">${r.source === "Helius" ? "Swaps from Helius that touch this coin; pools are mixed." : `Trades from GeckoTerminal on ${esc(r.pool.name || "the top pool")} (${usd(r.pool.reserve)} liquidity). Other pools aren't counted.`} Wallets are net in or out across these trades. Even means within 5% either way.</p>
        </div>`;
      };
      const once = () => B.busy(go, run);
      go.onclick = once;
      m.onkeydown = (e) => { if (e.key === "Enter") once(); };
      if (arg && ADDR.test(arg)) once(); else m.focus();
    },
  });
})();
