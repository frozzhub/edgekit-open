// Discover: feeds and the coin page.
(() => {
  const { $, esc, icon, fmt, api, coinRow, skeleton, alive, avatar, copyBtn } = B;

  function feedPage({ id, title, desc, icon: ic, order, kinds }) {
    B.tool({
      id, group: "Discover", title, desc, icon: ic, order,
      render(root) {
        let kind = kinds[0][0];
        root.innerHTML = `<h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(desc)}</p>
          ${kinds.length > 1 ? `<div class="seg" style="margin-bottom:14px">${kinds.map(([k, l]) => `<button data-k="${k}">${esc(l)}</button>`).join("")}</div>` : ""}
          <div class="card" style="padding:6px"><div id="list">${skeleton(10)}</div></div>`;
        const load = async () => {
          root.querySelectorAll("[data-k]").forEach((b) => b.classList.toggle("on", b.dataset.k === kind));
          $("#list", root).innerHTML = skeleton(10);
          try {
            const list = await api(`/api/feed/${kind}`);
            if (!alive(root)) return;
            $("#list", root).innerHTML = list.length ? `<div class="rows">${list.map((c) => coinRow(c, kind === "live" ? { right: `<span class="num">${fmt.usd(c.mcap)}</span><span class="row-sub">${c.viewers != null ? fmt.num(c.viewers) + " watching" : ""}</span>` }
              // Price in the list; market cap is on the coin page a click away. Rows without a price keep market cap.
              : id === "trending" && c.price != null ? { right: `<span class="num">${fmt.price(c.price)}</span>${fmt.pct(c.change1h ?? c.change24h)}` } : {})).join("")}</div>` : `<div class="empty">Nothing here right now. Tokens show up here as they start trading.</div>`;
          } catch (e) { if (alive(root)) $("#list", root).innerHTML = `<div class="empty">${esc(e.message)} <button class="btn btn-ghost btn-sm" id="retry">Try again</button></div>`; $("#retry", root)?.addEventListener("click", load); }
        };
        root.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => { kind = b.dataset.k; load(); }));
        load();
      },
    });
  }
  feedPage({ id: "trending", title: "Trending", desc: "Solana tokens moving in the last hour.", icon: "flame", order: 10, kinds: [["trending", "Trending"], ["traded", "Most traded"]] });
  feedPage({ id: "new", title: "New coins", desc: "The newest Solana tokens with a pool.", icon: "sparkles", order: 20, kinds: [["new", "New"]] });
  feedPage({ id: "live", title: "Live on pump.fun", desc: "Coins streaming on pump.fun right now.", icon: "radio", order: 30, kinds: [["live", "Live"]] });

  // Coin page: #/coin/<mint>. Trade box comes from trade.js (B.swapBox) when present.
  B.tool({
    id: "coin", group: "Discover", title: "Coin", icon: "coins", hidden: true,
    async render(root, mint) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || "")) { root.innerHTML = `<h1 class="page-h">Find a coin</h1><p class="page-sub">Search by name, ticker or address.</p><button class="btn" id="s">${icon("search")}Search</button>`; $("#s", root).onclick = B.openPalette; return; }
      root.innerHTML = `<div class="grid2"><div id="info"><div class="skel" style="height:52px;width:60%;margin-bottom:18px"></div>${skeleton(3)}</div><div id="trade"></div></div>`;
      if (B.swapBox) B.swapBox($("#trade", root), { mint });
      let c;
      try { c = await api(`/api/coin/${mint}`); } catch (e) { if (alive(root)) $("#info", root).innerHTML = `<div class="notice">${icon("circle-alert")}${esc(e.message)}</div>`; return; }
      if (!alive(root)) return;
      document.title = `${c.symbol || c.name} · edgekit`;
      const stat = (l, v) => `<div><span class="label">${l}</span><span class="num">${v}</span></div>`;
      const link = (href, label) => href && /^https?:\/\//.test(href) ? `<a class="btn btn-ghost btn-sm" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}${icon("external-link")}</a>` : "";
      $("#info", root).innerHTML = `
        <div class="coin-head">${avatar(c)}<div><h1>${esc(c.name)} <span class="muted" style="font-weight:500">${esc(c.symbol || "")}</span></h1>${copyBtn(mint)}</div></div>
        <div class="stats">${stat("Market cap", fmt.usd(c.mcap))}${stat("Price", fmt.price(c.price))}${stat("Liquidity", fmt.usd(c.liquidity))}${stat("Holders", c.holders != null ? fmt.num(c.holders) : "–")}
          ${stat("1h", c.change1h != null ? fmt.pct(c.change1h) : "–")}${stat("24h", c.change24h != null ? fmt.pct(c.change24h) : "–")}${stat("24h volume", fmt.usd(c.vol24h))}${stat("Status", c.graduated ? "Graduated" : c.graduated === false ? "On the curve" : "–")}</div>
        ${c.description ? `<p class="muted" style="margin:0 0 14px">${esc(c.description).slice(0, 400)}</p>` : ""}
        <div class="links">${c.pump ? link(`https://pump.fun/coin/${mint}`, "pump.fun") : ""}${link(`https://dexscreener.com/solana/${mint}`, "Dexscreener")}${link(c.twitter, "X")}${link(c.website, "Website")}${link(c.telegram, "Telegram")}
          <a class="btn btn-ghost btn-sm" href="#/check/${mint}">${icon("shield-check")}Check</a><a class="btn btn-ghost btn-sm" href="#/basket/${mint}">${icon("shopping-basket")}Add to basket</a><a class="btn btn-ghost btn-sm" href="#/otc/${mint}">${icon("lock")}OTC</a></div>`;
    },
  });
})();
