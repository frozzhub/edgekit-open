// Wallets group: Solana Wrapped. A wallet's last 12 months from /api/wrapped/year (Helius enhanced transactions,
// worked out on the server in raw integers), with a share card drawn on a canvas. Read-only.
(() => {
  const { $, esc, icon, fmt, api, alive, avatar, skeleton, toast, busy } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  document.head.insertAdjacentHTML("beforeend", `<style>
    .wr-unit{font:500 15px var(--sans);letter-spacing:0;color:var(--soft)}
    .wr-sec{margin-top:14px}.wr-sec:empty{display:none}
    .wr-card canvas{display:block;width:100%;height:auto;border-radius:8px}
    .wr-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    .wr-bars{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;align-items:end;height:96px;margin-top:6px}
    .wr-bars div{background:var(--line);border-radius:3px 3px 0 0;min-height:2px}
    .wr-bars div.on{background:var(--accent)}
    .wr-mo{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;margin-top:6px;font-size:11px;color:var(--faint);text-align:center}
  </style>`);

  const month = (k, y = false) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", ...(y ? { year: "numeric" } : {}), timeZone: "UTC" });
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
  const signed = (l) => { const s = fmt.sol(l); return s === "–" ? s : (BigInt(l) > 0n ? "+" : "") + s; };
  const tone = (l) => (BigInt(l) > 0n ? "up" : BigInt(l) < 0n ? "down" : "");
  const n = (v) => Number(v).toLocaleString("en-US");
  async function metas(mints) {
    const ids = [...new Set(mints)], out = new Map();
    if (ids.length) for (const c of await api(`/api/tokens?ids=${ids.slice(0, 50).join(",")}`).catch(() => [])) out.set(c.mint, c);
    return out;
  }
  const nameOf = (m, mint) => m.get(mint)?.symbol || m.get(mint)?.name || fmt.short(mint);
  // What the numbers cover, said the same way on the page and the card.
  const scope = (d) => d.capped ? `Latest ${n(d.read)} transactions, from ${day(d.from)}` : "Last 12 months";

  function drawCard(cv, d, m) {
    const W = 1200, H = 675, x = cv.getContext("2d");
    cv.width = W; cv.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#111"); g.addColorStop(1, "#050505");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = "#2a2a2a"; x.lineWidth = 2; x.strokeRect(1, 1, W - 2, H - 2);
    const F = (w, s, f = "Geist, system-ui, sans-serif") => (x.font = `${w} ${s}px ${f}`);
    const MONO = "Geist Mono, ui-monospace, monospace";
    x.textBaseline = "alphabetic";
    x.fillStyle = "#ededed"; F(600, 30); x.fillText("Solana Wrapped", 72, 100);
    x.fillStyle = "#a1a1a1"; F(500, 26, MONO); x.textAlign = "right"; x.fillText(fmt.short(d.address), W - 72, 100); x.textAlign = "left";
    x.fillStyle = "#808080"; F(500, 24); x.fillText(scope(d), 72, 140);
    x.fillStyle = "#ededed"; F(700, 104); x.fillText(n(d.txs), 66, 262);
    x.fillStyle = "#808080"; F(500, 26); x.fillText("transactions", 72, 302);
    const stats = [[n(d.activeDays), "Active days"], [n(d.swaps), "Swaps"], [`${fmt.sol(d.fees)} SOL`, "Fees paid"]];
    stats.forEach(([v, l], i) => { x.fillStyle = "#ededed"; F(600, 38); x.fillText(v, 72 + i * 210, 390); x.fillStyle = "#808080"; F(500, 22); x.fillText(l, 72 + i * 210, 424); });
    // 12 month bars on the right.
    const bx = 740, bw = 30, gap = 6, base = 420, top = 180, max = Math.max(1, ...d.months.map((mo) => mo.txs));
    d.months.forEach((mo, i) => {
      const h = Math.max(3, Math.round(((base - top) * mo.txs) / max));
      x.fillStyle = d.busiest && mo.month === d.busiest.month ? "#ededed" : "#333"; x.fillRect(bx + i * (bw + gap), base - h, bw, h);
      x.fillStyle = "#595959"; F(500, 15); x.textAlign = "center"; x.fillText(month(mo.month).slice(0, 1), bx + i * (bw + gap) + bw / 2, base + 24); x.textAlign = "left";
    });
    if (d.busiest) { x.fillStyle = "#808080"; F(500, 22); x.fillText(`Busiest: ${month(d.busiest.month, true)}`, bx, top - 22); }
    const foot = [];
    if (d.top[0]) foot.push(["Most traded", nameOf(m, d.top[0].mint).slice(0, 14), "#ededed"]);
    if (d.best) foot.push(["Best trade", `${signed(d.best.realised)} SOL`, BigInt(d.best.realised) >= 0n ? "#62c073" : "#ff6166"]);
    if (d.spam.coins) foot.push(["Spam ignored", `${n(d.spam.coins)} coins`, "#ededed"]);
    foot.forEach(([l, v, c], i) => { const cx = 72 + i * 360; x.fillStyle = "#808080"; F(500, 22); x.fillText(l, cx, 530); x.fillStyle = c; F(600, 32, i === 1 ? MONO : undefined); x.fillText(v, cx, 572); });
    x.fillStyle = "#595959"; F(500, 20); x.textAlign = "right"; x.fillText("edgekit", W - 72, 636); x.textAlign = "left";
  }
  function download(cv, name) {
    cv.toBlob((b) => {
      if (!b) return toast("Couldn't make the image. Try again.", "err");
      const u = URL.createObjectURL(b), a = document.createElement("a");
      a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    }, "image/png");
  }

  B.tool({
    id: "wrapped", group: "Wallets", title: "Solana Wrapped", desc: "A wallet's last 12 months on Solana, with a share card", icon: "gift", order: 15,
    render(root, arg) {
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Solana Wrapped</h1><p class="page-sub">Any wallet's last 12 months: activity, swaps, best and worst trade, fees and spam. Reads up to the latest 1,000 transactions.</p>
        <div class="card"><div class="input-row"><input class="input mono" data-a placeholder="Wallet address" aria-label="Wallet address" autocomplete="off" spellcheck="false"><button class="btn" data-go>${icon("gift")}Wrap it</button></div></div>
        <div data-out class="wr-sec"></div></div>`;
      const out = $("[data-out]", root), inp = $("[data-a]", root), go = $("[data-go]", root);
      inp.value = ADDR.test(arg || "") ? arg : window.wallet.address || "";
      const run = () => { const a = inp.value.trim(); if (!ADDR.test(a)) return toast("That isn't a valid wallet address.", "err"); load(a); };
      go.onclick = run; inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
      if (ADDR.test(arg || "")) load(arg);

      function load(a) {
        if (go.dataset.busy) return;
        out.innerHTML = `<div class="card">${skeleton(6)}<p class="note" style="margin-top:8px">Reading up to 1,000 transactions. This can take up to a minute.</p></div>`;
        busy(go, async (step) => {
          step("Reading…");
          let d, m;
          try { d = await api(`/api/wrapped/year?address=${a}`); m = await metas([...d.top.map((c) => c.mint), d.best?.mint, d.worst?.mint].filter(Boolean)); }
          catch (e) { if (alive(root)) { out.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(e.message)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`; $("[data-retry]", out).onclick = () => load(a); } return; }
          if (alive(root)) paint(d, m);
        });
      }

      function paint(d, m) {
        const note = `${scope(d)}. ${d.capped ? "This wallet has more; older ones aren't counted. " : ""}Best and worst trade count SOL ↔ coin swaps where the buy and the sell both fall in this window. Fees are the network fees on transactions this wallet paid for.`;
        if (!d.txs) { out.innerHTML = `<div class="card"><div class="empty">No transactions found for this wallet in the last 12 months.</div></div>`; return; }
        const max = Math.max(1, ...d.months.map((x) => x.txs));
        const trade = (label, c) => `<div class="kv"><span>${label}</span><span>${c ? `${esc(nameOf(m, c.mint))} <span class="num ${tone(c.realised)}">${signed(c.realised)} SOL</span> ${fmt.pct(c.pct)}` : `<span class="muted">Unknown</span>`}</span></div>`;
        const coin = (c) => `<div class="row" data-mint="${esc(c.mint)}">${avatar(m.get(c.mint))}<div class="row-main"><div class="row-name">${esc(nameOf(m, c.mint))}</div><div class="row-sub num">${c.buys} buy${c.buys === 1 ? "" : "s"} · ${c.sells} sell${c.sells === 1 ? "" : "s"} · in ${fmt.sol(c.solIn)} · out ${fmt.sol(c.solOut)} SOL</div></div><div class="row-r"><span class="num">${c.trades}</span></div></div>`;
        out.innerHTML = `
          <div class="card"><div class="card-h"><h2>The year</h2><span class="muted num">${esc(day(d.from))} – ${esc(day(d.to))}</span></div>
            <div class="big">${n(d.txs)} <span class="wr-unit">transactions</span></div>
            <div class="stats" style="margin:14px 0 0"><div><span class="label">Active days</span><span class="num">${n(d.activeDays)}</span></div><div><span class="label">Busiest month</span><span class="num">${d.busiest ? esc(month(d.busiest.month, true)) : "Unknown"}</span></div><div><span class="label">Swaps</span><span class="num">${n(d.swaps)}</span></div><div><span class="label">Fees paid</span><span class="num">${fmt.sol(d.fees)} SOL</span></div></div>
            <div class="wr-bars" aria-label="Transactions per month">${d.months.map((x) => `<div class="${d.busiest?.month === x.month ? "on" : ""}" style="height:${Math.round((100 * x.txs) / max)}%" title="${esc(month(x.month, true))}: ${x.txs}"></div>`).join("")}</div>
            <div class="wr-mo">${d.months.map((x) => `<span>${esc(month(x.month).slice(0, 1))}</span>`).join("")}</div>
            <details class="ut-more" style="margin-top:10px"><summary>${icon("chevron-right")}What this covers</summary><p class="note">${esc(note)}</p></details></div>
          <div class="card wr-sec"><div class="card-h"><h2>Trades</h2><span class="muted num">${d.solSwaps} SOL swaps</span></div>
            ${d.totals.closed ? `${trade("Best trade", d.best)}${trade("Worst trade", d.worst)}
            <div class="kv"><span>Realised PnL</span><span class="num ${tone(d.totals.realised)}">${signed(d.totals.realised)} SOL</span></div>
            <div class="kv"><span>Win rate</span><span class="num">${d.totals.winRate == null ? "Unknown" : d.totals.winRate + "%"}</span></div>`
              : `<p class="note" style="margin:0">No coin bought and sold for SOL inside this window, so there's no best trade or PnL to show.</p>`}</div>
          ${d.top.length ? `<div class="card wr-sec"><div class="card-h"><h2>Most traded</h2><span class="muted num">${d.coinsTraded} coins</span></div><div class="rows">${d.top.map(coin).join("")}</div></div>` : ""}
          ${d.spam.coins ? `<div class="card wr-sec"><div class="card-h"><h2>Spam you never touched</h2><span class="muted num">${n(d.spam.coins)}</span></div>
            <p class="note">${n(d.spam.transfers)} transfers of ${n(d.spam.coins)} coins sent by others that this wallet never moved. Don't open links in their names.</p><div class="rows">${d.spam.list.map((s) => `<div class="row ut-row-x"><div class="row-main"><div class="row-name">${B.copyBtn(s.mint)}</div></div><div class="row-r"><span class="num muted">${s.n}×</span></div></div>`).join("")}</div></div>` : ""}
          <div class="card wr-card wr-sec"><div class="card-h"><h2>Share card</h2></div><canvas data-cv aria-label="Solana Wrapped share card"></canvas>
            <div class="wr-acts"><button class="btn btn-ghost" data-dl>${icon("download")}Download PNG</button>${B.copyBtn(d.address)}</div></div>`;
        const cv = $("[data-cv]", out);
        (document.fonts?.ready || Promise.resolve()).then(() => { if (alive(root)) drawCard(cv, d, m); });
        $("[data-dl]", out).onclick = () => download(cv, `wrapped-${d.address.slice(0, 6)}.png`);
      }
    },
  });
})();
