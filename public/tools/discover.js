// Discover: feeds and the coin page.
(() => {
  const { $, esc, icon, fmt, api, coinRow, skeleton, alive, avatar, copyBtn } = B;

  // Layout only: colours, fonts and radii come from style.css.
  document.head.insertAdjacentHTML("beforeend", `<style>
    .dc-seg{margin-bottom:14px}
    .dc-list{padding:6px}
    .dc-grid>*,.dc-grid .coin-head>div{min-width:0}
    .dc-grid .coin-head h1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dc-sym{font-weight:500}
    .dc-desc{margin:0 0 14px;overflow-wrap:break-word}
    .dc-ext{display:flex;flex-wrap:wrap;gap:0 16px;margin-top:8px}
    .dc-ext a{display:inline-flex;align-items:center;gap:5px;min-height:32px;min-width:32px;color:var(--muted);font-size:13px;transition:color .15s}
    .dc-ext a:hover{color:var(--text)}
    .dc-ext .i{width:12px;height:12px}
  </style>`);

  function feedPage({ id, title, desc, icon: ic, order, kinds }) {
    B.tool({
      id, group: "Discover", title, desc, icon: ic, order,
      render(root) {
        let kind = kinds[0][0];
        root.innerHTML = `<h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(desc)}</p>
          ${kinds.length > 1 ? `<div class="seg dc-seg">${kinds.map(([k, l]) => `<button data-k="${k}">${esc(l)}</button>`).join("")}</div>` : ""}
          <div class="card dc-list"><div id="list">${skeleton(10)}</div></div>`;
        const load = async () => {
          root.querySelectorAll("[data-k]").forEach((b) => b.classList.toggle("on", b.dataset.k === kind));
          $("#list", root).innerHTML = skeleton(10);
          try {
            const list = await api(`/api/feed/${kind}`);
            if (!alive(root)) return;
            $("#list", root).innerHTML = list.length ? `<div class="rows">${list.map((c) => coinRow(c, kind === "live" ? { right: `<span class="num">${fmt.usd(c.mcap)}</span><span class="row-sub">${c.viewers > 0 ? fmt.num(c.viewers) + " watching" : ""}</span>` }
              // Price in the list; market cap is on the coin page a click away. Rows without a price keep market cap.
              : kind === "volume" ? { right: B.volRight(c) }
              : id === "trending" && c.price != null ? { right: `<span class="num">${fmt.price(c.price)}</span>${fmt.pct(c.change1h ?? c.change24h)}` } : {})).join("")}</div>` : `<div class="empty">Nothing here right now. Tokens show up here as they start trading.</div>`;
          } catch (e) { if (alive(root)) $("#list", root).innerHTML = `<div class="empty">${esc(e.message)} <button class="btn btn-ghost btn-sm" id="retry">Try again</button></div>`; $("#retry", root)?.addEventListener("click", load); }
        };
        root.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => { kind = b.dataset.k; load(); }));
        load();
      },
    });
  }
  feedPage({ id: "trending", title: "Trending", desc: "Solana coins with the most trading volume in the last 24 hours, and what's moving in the last hour.", icon: "flame", order: 10, kinds: [["volume", "24h volume"], ["trending", "Moving now"], ["traded", "Most traded, 1h"]] });
  feedPage({ id: "new", title: "New coins", desc: "The newest Solana tokens with a pool.", icon: "sparkles", order: 20, kinds: [["new", "New"]] });
  feedPage({ id: "live", title: "Live on pump.fun", desc: "Coins streaming on pump.fun right now.", icon: "radio", order: 30, kinds: [["live", "Live"]] });

  // Coin page: #/coin/<mint>. Trade box comes from trade.js (B.swapBox) when present.
  B.tool({
    id: "coin", group: "Discover", title: "Coin", icon: "coins", hidden: true,
    async render(root, mint) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || "")) { root.innerHTML = `<h1 class="page-h">Find a coin</h1><p class="page-sub">Search by name, ticker or address.</p><button class="btn" id="s">${icon("search")}Search</button>`; $("#s", root).onclick = B.openPalette; return; }
      root.innerHTML = `<div class="grid2 dc-grid"><div id="info"><div class="skel" style="height:52px;width:60%;margin-bottom:18px"></div>${skeleton(3)}</div><div id="trade"></div></div>`;
      if (B.swapBox) B.swapBox($("#trade", root), { mint });
      let c;
      try { c = await api(`/api/coin/${mint}`); } catch (e) { if (alive(root)) $("#info", root).innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(e.message)}</div></div>`; return; }
      if (!alive(root)) return;
      document.title = `${c.symbol || c.name} · edgekit`;
      const stat = (l, v) => `<div><span class="label">${l}</span><span class="num">${v}</span></div>`;
      // Only stats we have: no dashes, no $0 or 0 holders. Price moves can be zero and still say something.
      const stats = [["Market cap", c.mcap, fmt.usd], ["Price", c.price, fmt.price], ["Liquidity", c.liquidity, fmt.usd], ["Holders", c.holders, fmt.num], ["1h", c.change1h, fmt.pct, 1], ["24h", c.change24h, fmt.pct, 1], ["24h volume", c.vol24h, fmt.usd]]
        .filter(([, v, , move]) => v != null && (move || v > 0)).map(([l, v, f]) => stat(l, f(v)))
        .concat(c.graduated != null ? stat("Status", c.graduated ? "Graduated" : "On the curve") : []).join("");
      const desc = c.description ? String(c.description) : "";
      // Other sites stay quiet text links; the buttons are things to do here.
      const ext = (href, label) => href && /^https?:\/\//.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}${icon("external-link")}</a>` : "";
      $("#info", root).innerHTML = `
        <div class="coin-head">${avatar(c)}<div><h1 title="${esc(c.name || "")}">${esc(c.name)} <span class="muted dc-sym">${esc(c.symbol || "")}</span></h1>${copyBtn(mint)}</div></div>
        ${stats ? `<div class="stats">${stats}</div>` : ""}
        ${desc ? `<p class="muted dc-desc">${esc(desc.slice(0, 400))}${desc.length > 400 ? "…" : ""}</p>` : ""}
        <div class="links"><a class="btn btn-ghost btn-sm" href="#/check/${mint}">${icon("shield-check")}Check token</a><a class="btn btn-ghost btn-sm" href="#/basket/${mint}">${icon("shopping-basket")}Add to basket</a>${B.cfg.otc === false ? "" : `<a class="btn btn-ghost btn-sm" href="#/otc/${mint}">${icon("lock")}OTC offers</a>`}</div>
        <div class="dc-ext">${c.pump ? ext(`https://pump.fun/coin/${mint}`, "pump.fun") : ""}${ext(`https://dexscreener.com/solana/${mint}`, "Dexscreener")}${ext(c.twitter, "X")}${ext(c.website, "Website")}${ext(c.telegram, "Telegram")}</div>`;
    },
  });
})();
