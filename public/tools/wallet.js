// Wallets group: PnL card, Wallet watchlist, Price alerts, Wallet lookup. Read-only: nothing here builds a transaction.
// Swaps and PnL come from /api/wallet/swaps (Helius enhanced transactions, worked out on the server in raw integers).
(() => {
  const { $, esc, icon, fmt, api, alive, avatar, skeleton, toast, busy, store } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SOL = "So11111111111111111111111111111111111111112";
  const POLL = 30_000;

  document.head.insertAdjacentHTML("beforeend", `<style>
    .wl-form{display:flex;gap:8px;flex-wrap:wrap}
    .wl-form .input{flex:1 1 200px;min-width:0}
    .wl-card canvas{display:block;width:100%;height:auto;border-radius:8px}
    .wl-acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}
    .wl-item{padding:10px 8px}.wl-item+.wl-item{border-top:1px solid var(--line)}
    .wl-top{display:flex;align-items:center;gap:10px;min-width:0}
    .wl-swaps{margin-top:6px;font-size:12.5px;display:flex;flex-direction:column;gap:2px}
    .wl-swaps div{display:flex;justify-content:space-between;gap:10px}
    .wl-swaps div span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .wl-x{flex:none}
    .wl-sec{margin-top:14px}.wl-sec:empty{display:none}
    .wl-sec .row-sub{white-space:normal;overflow:visible}
  </style>`);

  const failed = (out, msg, retry) => { out.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(msg)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`; $("[data-retry]", out).onclick = retry; };
  const kv = (l, r, cls = "num") => `<div class="kv"><span>${l}</span><span class="${cls}">${r}</span></div>`;
  const signed = (lamports) => { const s = fmt.sol(lamports); return s === "–" ? s : (BigInt(lamports) > 0n ? "+" : "") + s; };
  // Same rounding as fmt.pct, so the PNG matches the page.
  const pctTxt = (p) => (p == null || !isFinite(p) ? "–" : `${p >= 0 ? "+" : ""}${Math.abs(p) >= 100 ? Math.round(p) : p.toFixed(1)}%`);
  const tone = (lamports) => (BigInt(lamports) > 0n ? "up" : BigInt(lamports) < 0n ? "down" : "");
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
  const period = (d) => (d.from ? (day(d.from) === day(d.to) ? day(d.to) : `${day(d.from)} – ${day(d.to)}`) : "");
  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div data-body></div></div>`; return $("[data-body]", root); };
  const swaps = (a, n = 100) => api(`/api/wallet/swaps?address=${a}&n=${n}`);
  // Names and icons for mints, up to 50 per /api/tokens call.
  async function metas(mints) {
    const ids = [...new Set(mints)], out = new Map();
    for (let i = 0; i < ids.length; i += 50) for (const c of await api(`/api/tokens?ids=${ids.slice(i, i + 50).join(",")}`).catch(() => [])) out.set(c.mint, c);
    return out;
  }
  const nameOf = (m, mint) => m.get(mint)?.symbol || m.get(mint)?.name || fmt.short(mint);
  // Runs fn every 30 s while this page is shown and the tab is visible; stops itself when the page goes.
  function poll(root, fn) {
    const t = setInterval(() => { if (!alive(root)) return clearInterval(t); if (!document.hidden) fn(); }, POLL);
  }
  // Address field with the connected wallet as default; Enter submits.
  function addrForm(el, { value = "", button, icon: ic, onGo }) {
    el.innerHTML = `<div class="card"><div class="input-row"><input class="input mono" data-a placeholder="Wallet address" aria-label="Wallet address" autocomplete="off" spellcheck="false" value="${esc(value)}"><button class="btn" data-go>${icon(ic)}${esc(button)}</button></div></div>`;
    const inp = $("[data-a]", el), go = $("[data-go]", el);
    const run = () => { const a = inp.value.trim(); if (!ADDR.test(a)) return toast("That isn't a valid wallet address.", "err"); onGo(a, go); };
    go.onclick = run; inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    return inp;
  }

  // ---------- PnL card ----------
  function drawCard(cv, d, m) {
    const W = 1200, H = 675, x = cv.getContext("2d");
    cv.width = W; cv.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#111"); g.addColorStop(1, "#050505");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = "#2a2a2a"; x.lineWidth = 2; x.strokeRect(1, 1, W - 2, H - 2);
    const F = (w, s, f = "Geist, system-ui, sans-serif") => (x.font = `${w} ${s}px ${f}`);
    const t = d.totals, up = BigInt(t.realised) >= 0n;
    x.textBaseline = "alphabetic";
    x.fillStyle = "#a1a1a1"; F(500, 28, "Geist Mono, ui-monospace, monospace"); x.fillText(fmt.short(d.address), 72, 104);
    x.textAlign = "right"; x.fillText(period(d), W - 72, 104); x.textAlign = "left";
    x.fillStyle = "#808080"; F(500, 26); x.fillText("Realised PnL", 72, 210);
    x.fillStyle = up ? "#62c073" : "#ff6166"; F(700, 112); x.fillText(`${signed(t.realised)} SOL`, 66, 330);
    x.fillStyle = "#ededed"; F(600, 40);
    const stats = [[pctTxt(t.pct), "Return"], [t.winRate == null ? "–" : `${t.winRate}%`, "Win rate"], [String(t.closed), "Coins closed"]];
    stats.forEach(([v, l], i) => { x.fillStyle = "#ededed"; F(600, 40); x.fillText(v, 72 + i * 250, 420); x.fillStyle = "#808080"; F(500, 22); x.fillText(l, 72 + i * 250, 454); });
    const top = d.coins.filter((c) => c.realised != null).slice(0, 3);
    x.fillStyle = "#808080"; F(500, 22); x.fillText(top.length ? "Top coins" : "", 72, 530);
    top.forEach((c, i) => {
      const cx = 72 + i * 360;
      x.fillStyle = "#ededed"; F(600, 30); x.fillText(nameOf(m, c.mint).slice(0, 12), cx, 574);
      x.fillStyle = BigInt(c.realised) >= 0n ? "#62c073" : "#ff6166"; F(500, 24, "Geist Mono, ui-monospace, monospace"); x.fillText(`${signed(c.realised)} SOL`, cx, 610);
    });
    x.fillStyle = "#595959"; F(500, 20); x.textAlign = "right"; x.fillText(`SOL swaps in the last ${d.scanned} swap transactions`, W - 72, 640); x.textAlign = "left";
  }
  // One coin's card: a ticket with a torn-off stub. Notches are real cut-outs, so the PNG has transparent bites.
  const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = no; i.src = src; });
  async function loadIcon(url) {
    if (!/^https:\/\//.test(url || "")) return null;
    for (const u of [url, `/api/img?url=${encodeURIComponent(url)}`]) { try { return await loadImg(u); } catch {} }
    return null;
  }
  function drawCoinCard(cv, d, c, meta, img) {
    const W = 1200, H = 675, STUB = 850, x = cv.getContext("2d");
    cv.width = W; cv.height = H;
    const up = BigInt(c.realised) >= 0n, hue = up ? "#62c073" : "#ff6166";
    const F = (w, s, mono) => (x.font = `${w} ${s}px ${mono ? "Geist Mono, ui-monospace, monospace" : "Geist, system-ui, sans-serif"}`);
    x.fillStyle = "#0c0c0c"; x.beginPath(); x.roundRect(0, 0, W, H, 28); x.fill();
    x.fillStyle = "#141414"; x.beginPath(); x.roundRect(STUB, 0, W - STUB, H, [0, 28, 28, 0]); x.fill();
    // Coin: icon, name, mint.
    const name = meta?.symbol || meta?.name || fmt.short(c.mint);
    x.save(); x.beginPath(); x.arc(112, 112, 40, 0, Math.PI * 2); x.fillStyle = "#222"; x.fill(); x.clip();
    if (img) x.drawImage(img, 72, 72, 80, 80);
    x.restore();
    x.textBaseline = "alphabetic"; x.fillStyle = "#ededed"; F(700, 44); x.fillText(name.slice(0, 18), 176, 110);
    if (name !== fmt.short(c.mint)) { x.fillStyle = "#6e6e6e"; F(500, 22, true); x.fillText(fmt.short(c.mint), 176, 144); }
    // Headline: return %, then SOL.
    x.fillStyle = hue; F(700, c.pct == null ? 120 : 168);
    x.fillText(c.pct == null ? `${signed(c.realised)} SOL` : pctTxt(c.pct), 64, 400);
    if (c.pct != null) { x.fillStyle = "#ededed"; F(600, 46, true); x.fillText(`${signed(c.realised)} SOL`, 72, 480); }
    x.fillStyle = "#595959"; F(600, 26); x.fillText("edgekit", 72, 606);
    F(500, 22, true); x.fillText(fmt.short(d.address), 190, 606);
    // Stub: cost and return of the matched part only, so return - cost = the PnL on the card (same maths as pnl()).
    const bought = BigInt(c.bought), sold = BigInt(c.sold), matched = bought < sold ? bought : sold;
    const cost = bought > 0n ? (BigInt(c.solIn) * matched) / bought : 0n, back = sold > 0n ? (BigInt(c.solOut) * matched) / sold : 0n;
    [["Cost", `${fmt.sol(cost)} SOL`], ["Got back", `${fmt.sol(back)} SOL`], ["Buys / sells", `${c.buys} / ${c.sells}`]].forEach(([l, v], i) => {
      x.fillStyle = "#6e6e6e"; F(500, 22); x.fillText(l, STUB + 56, 180 + i * 130);
      x.fillStyle = "#ededed"; F(600, 34, true); x.fillText(v, STUB + 56, 222 + i * 130);
    });
    x.fillStyle = hue; x.fillRect(STUB + 56, 560, 64, 6);
    x.fillStyle = "#595959"; F(500, 20); x.fillText(period(d), STUB + 56, 606);
    // Perforation and notches.
    x.strokeStyle = "#333"; x.lineWidth = 3; x.setLineDash([2, 14]); x.lineCap = "round";
    x.beginPath(); x.moveTo(STUB, 48); x.lineTo(STUB, H - 48); x.stroke(); x.setLineDash([]);
    x.globalCompositeOperation = "destination-out";
    for (const y of [0, H]) { x.beginPath(); x.arc(STUB, y, 30, 0, Math.PI * 2); x.fill(); }
    x.globalCompositeOperation = "source-over";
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
    id: "pnl-card", group: "Wallets", title: "PnL card", desc: "Every coin's profit from a wallet, with a card for each", icon: "receipt", order: 10,
    render(root, arg) {
      const el = page(root, "PnL card", "Enter a wallet to see the profit on every coin it traded recently. Make a card for the whole wallet or for any coin.");
      el.innerHTML = `<div data-f></div><div data-out class="wl-sec"></div>`;
      const out = $("[data-out]", el);
      const start = ADDR.test(arg || "") ? arg : window.wallet.address || "";
      addrForm($("[data-f]", el), { value: start, button: "Show PnL", icon: "receipt", onGo: (a, btn) => load(a, btn) });
      if (ADDR.test(arg || "")) load(arg, $("[data-go]", el));

      function load(a, btn) {
        if (btn.dataset.busy) return;
        out.innerHTML = `<div class="card">${skeleton(5)}<p class="note" style="margin-top:8px">Reading up to 100 swaps. This can take up to half a minute.</p></div>`;
        busy(btn, async (step) => {
          step("Reading swaps…");
          let d, m;
          try { d = await swaps(a); m = await metas(d.coins.map((c) => c.mint)); }
          catch (e) { if (alive(root)) failed(out, e.message, () => load(a, btn)); return; }
          if (alive(root)) paint(d, m);
        });
      }
      function paint(d, m) {
        const t = d.totals, scope = `Covers SOL ↔ coin swaps seen in this wallet's last ${d.scanned} swap transactions only. Coin-to-coin and stablecoin swaps, transfers and coins bought before that window are left out. Network fees are counted.`;
        const covers = `<details class="ut-more" style="margin-top:10px"><summary>${icon("chevron-right")}What this covers</summary><p class="note">${esc(scope)}</p></details>`;
        if (!d.coins.length) { out.innerHTML = `<div class="card"><div class="empty">No SOL swaps found in this wallet's last ${d.scanned} swap transactions. Wallets that trade with SOL show their coins here.</div>${covers}</div>`; return; }
        const row = (c) => `<div class="row" data-mint="${esc(c.mint)}">${avatar(m.get(c.mint))}<div class="row-main"><div class="row-name">${esc(nameOf(m, c.mint))}</div>
            <div class="row-sub num">${c.buys} buy${c.buys === 1 ? "" : "s"} · ${c.sells} sell${c.sells === 1 ? "" : "s"} · in ${fmt.sol(c.solIn)} · out ${fmt.sol(c.solOut)}${c.held ? " · still held" : ""}${c.unmatched && c.realised != null ? " · some bought earlier, not counted" : ""}</div></div>
            <div class="row-r">${c.realised == null ? `<span class="muted">${c.unmatched ? "Bought earlier" : "Not sold yet"}</span>` : `<span class="num ${tone(c.realised)}">${signed(c.realised)} SOL</span>${fmt.pct(c.pct)}`}</div>${c.realised == null ? "" : `<button class="btn btn-ghost btn-sm wl-x" data-card="${esc(c.mint)}" aria-label="Create PnL card for ${esc(nameOf(m, c.mint))}">${icon("receipt")}<span class="row-hide-sm">Card</span></button>`}</div>`;
        // Coins with a realised PnL first; the rest (not sold, or bought before the window) fold away under them.
        const sold = d.coins.filter((c) => c.realised != null), open = d.coins.filter((c) => c.realised == null);
        const rows = (cs) => `<div class="rows">${cs.map(row).join("")}</div>`;
        out.innerHTML = `
          <div class="card"><div class="card-h"><h2>Realised PnL</h2><span class="muted num">${esc(period(d))}</span></div>
            ${t.closed ? `<div class="big ${tone(t.realised)}">${signed(t.realised)} SOL</div>
            <div class="stats" style="margin:14px 0 0"><div><span class="label">Return</span><span class="num">${t.pct == null ? "–" : fmt.pct(t.pct)}</span></div><div><span class="label">Win rate</span><span class="num">${t.winRate == null ? "–" : t.winRate + "%"}</span></div><div><span class="label">Coins closed</span><span class="num">${t.closed}</span></div><div><span class="label">Cost of sold coins</span><span class="num">${fmt.sol(t.cost)} SOL</span></div></div>`
            : `<p class="muted">No coin here was both bought and sold with SOL in this window, so there's no realised PnL yet.</p>`}
            ${covers}</div>
          <div class="card wl-card wl-sec"${t.closed ? "" : " hidden"}><div class="card-h"><h2>Share card</h2></div><canvas data-cv aria-label="PnL share card"></canvas>
            <div class="wl-acts"><button class="btn" data-dl>${icon("download")}Download PNG</button>${B.copyBtn(d.address)}</div></div>
          <div class="card wl-card wl-sec" data-coinbox hidden><div class="card-h"><h2 data-coinh>Coin card</h2></div><canvas data-ccv aria-label="Coin PnL card"></canvas>
            <div class="wl-acts"><button class="btn" data-cdl>${icon("download")}Download PNG</button></div></div>
          <div class="card wl-sec"><div class="card-h"><h2>Coins</h2><span class="muted num">${d.coins.length}</span></div>${sold.length ? rows(sold) : ""}
            ${open.length ? (sold.length ? `<details class="ut-more" style="margin-top:6px"><summary>${icon("chevron-right")}${open.length} more with no realised PnL</summary>${rows(open)}</details>` : rows(open)) : ""}</div>`;
        const cv = $("[data-cv]", out);
        // Draw once fonts are ready so the card uses Geist, not a fallback.
        (document.fonts?.ready || Promise.resolve()).then(() => { if (alive(root)) drawCard(cv, d, m); });
        $("[data-dl]", out).onclick = () => download(cv, `pnl-${d.address.slice(0, 6)}.png`);
        const box = $("[data-coinbox]", out), ccv = $("[data-ccv]", out);
        let shown = null;
        out.querySelectorAll("[data-card]").forEach((b) => (b.onclick = async () => {
          const c = d.coins.find((k) => k.mint === b.dataset.card), meta = m.get(c.mint);
          shown = c; box.hidden = false; $("[data-coinh]", out).textContent = `${nameOf(m, c.mint)} card`;
          drawCoinCard(ccv, d, c, meta, null);
          box.scrollIntoView({ behavior: "smooth", block: "start" });
          const img = await loadIcon(meta?.icon);
          if (img && alive(root) && shown === c) drawCoinCard(ccv, d, c, meta, img);
        }));
        $("[data-cdl]", out).onclick = () => shown && download(ccv, `pnl-${nameOf(m, shown.mint).replace(/[^\w-]/g, "").slice(0, 16) || "coin"}.png`);
      }
    },
  });

  // ---------- watchlist ----------
  const WL = "watchlist", MAX_WATCH = 10;
  B.tool({
    id: "watchlist", group: "Wallets", title: "Wallet watchlist", desc: "Follow up to 10 wallets and their latest swaps", icon: "eye", order: 20,
    render(root) {
      const el = page(root, "Wallet watchlist", "Save up to 10 wallets with a label. Balances and latest swaps refresh every 30 seconds while this page is open.");
      el.innerHTML = `<div class="card"><div class="wl-form"><input class="input mono" data-a placeholder="Wallet address" aria-label="Wallet address" autocomplete="off" spellcheck="false"><input class="input" data-l placeholder="Label (optional)" aria-label="Label" maxlength="32" autocomplete="off"><button class="btn" data-add>${icon("plus")}Add wallet</button></div><p class="note" style="margin-top:8px">Saved in this browser only.</p></div><div data-list class="wl-sec"></div>`;
      const list = $("[data-list]", el), seen = new Map();
      const add = () => {
        const a = $("[data-a]", el).value.trim(), label = $("[data-l]", el).value.trim().slice(0, 32), w = store.get(WL, []);
        if (!ADDR.test(a)) return toast("That isn't a valid wallet address.", "err");
        if (w.some((x) => x.address === a)) return toast("That wallet is already on your list.", "info");
        if (w.length >= MAX_WATCH) return toast(`You can watch up to ${MAX_WATCH} wallets. Remove one first.`, "err");
        store.set(WL, [...w, { address: a, label }]); $("[data-a]", el).value = $("[data-l]", el).value = ""; refresh();
      };
      $("[data-add]", el).onclick = add; $("[data-a]", el).onkeydown = $("[data-l]", el).onkeydown = (e) => { if (e.key === "Enter") add(); };

      function paint(bal = new Map()) {
        const w = store.get(WL, []);
        if (!w.length) { list.innerHTML = ""; return; }
        list.innerHTML = `<div class="card" style="padding:6px 8px">${w.map((x) => {
          const s = seen.get(x.address);
          const lines = !s ? `<div class="dim">Loading swaps…</div>` : s.error ? `<div class="dim">${esc(s.error)}</div>` : !s.d.swaps.length ? `<div class="dim">No SOL swaps in its last 10 swap transactions.</div>`
            : s.d.swaps.slice(0, 3).map((sw) => `<div><span><span class="${sw.side === "buy" ? "up" : "down"}">${sw.side === "buy" ? "Bought" : "Sold"}</span> ${esc(nameOf(s.m, sw.mint))}</span><span class="num">${fmt.sol(sw.lamports)} SOL${sw.time ? ` · ${fmt.ago(new Date(sw.time * 1000).toISOString())} ago` : ""}</span></div>`).join("");
          return `<div class="wl-item"><div class="wl-top"><div class="row-main"><div class="row-name">${esc(x.label || fmt.short(x.address))}</div><div class="row-sub">${B.copyBtn(x.address)} · <a class="muted" href="#/pnl-card/${esc(x.address)}">PnL</a> · <a class="muted" href="#/wallet-lookup/${esc(x.address)}">Coins</a></div></div>
            <span class="num" style="flex:none">${bal.has(x.address) ? fmt.sol(bal.get(x.address)) + " SOL" : "–"}</span><button class="icon-btn wl-x" data-rm="${esc(x.address)}" aria-label="Remove ${esc(x.label || x.address)}">${icon("x")}</button></div>
            <div class="wl-swaps muted">${lines}</div></div>`;
        }).join("")}</div>`;
        list.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { store.set(WL, store.get(WL, []).filter((x) => x.address !== b.dataset.rm)); seen.delete(b.dataset.rm); refresh(); }));
      }
      let last = new Map(), running = false;
      async function refresh() {
        if (running) return paint(last); // a slow round is still going; it repaints as it goes
        running = true;
        try { await round(); } finally { running = false; }
      }
      async function round() {
        const w = store.get(WL, []);
        paint(last);
        if (!w.length) return;
        const r = await B.rpc("getMultipleAccounts", [w.map((x) => x.address), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]).catch(() => null);
        if (r?.value) last = new Map(w.map((x, i) => [x.address, String(r.value[i]?.lamports ?? 0)]));
        if (!alive(root)) return;
        paint(last);
        // One at a time: each is a Helius call, and the server caches each for 30 s.
        for (const x of w) {
          try { const d = await swaps(x.address, 10); seen.set(x.address, { d, m: await metas(d.swaps.slice(0, 3).map((s) => s.mint)) }); }
          catch (e) { seen.set(x.address, { error: e.message }); }
          if (!alive(root)) return;
          paint(last);
        }
      }
      refresh(); poll(root, refresh);
    },
  });

  // ---------- price alerts ----------
  // Checked every 30 s on any page while the tab is open and visible, so an alert set here still fires elsewhere in the app.
  const AL = "priceAlerts", MAX_ALERTS = 20;
  let alertsPage = null;
  async function checkAlerts() {
    const list = store.get(AL, []), live = list.filter((a) => !a.hit);
    if (!live.length || document.hidden) return;
    const p = await api(`/api/prices?ids=${[...new Set(live.map((a) => a.mint))].slice(0, 50).join(",")}`).catch(() => null);
    if (!p) return;
    let changed = false;
    for (const a of list) {
      const usd = p[a.mint]?.usd;
      if (a.hit || usd == null) continue;
      a.now = usd;
      if (a.dir === "above" ? usd >= a.target : usd <= a.target) {
        a.hit = Date.now(); changed = true;
        const text = `${a.symbol || fmt.short(a.mint)} is ${a.dir} ${fmt.price(a.target)}: now ${fmt.price(usd)}.`;
        toast(text, "info", { href: `#/coin/${a.mint}`, text: "Open" });
        try { if ("Notification" in window && Notification.permission === "granted") new Notification("Price alert", { body: text, icon: "/icon.svg" }); } catch {}
      }
    }
    store.set(AL, list);
    if (alertsPage && alive(alertsPage)) alertsPage.paint(changed);
  }
  setInterval(checkAlerts, POLL);

  B.tool({
    id: "price-alerts", group: "Wallets", title: "Price alerts", desc: "Get told when a coin crosses a price", icon: "target", order: 30,
    render(root, arg) {
      const el = page(root, "Price alerts", "Set a price above or below for any coin. Alerts only run while this site is open in a tab, checked every 30 seconds.");
      const s = { dir: "above", coin: null };
      el.innerHTML = `<div class="card">
          <div class="field"><label for="alMint">Coin address</label><input class="input mono" id="alMint" placeholder="Paste a coin address" autocomplete="off" spellcheck="false" value="${esc(ADDR.test(arg || "") ? arg : "")}"></div>
          <div data-coin class="note" style="margin:-4px 0 12px"></div>
          <div class="field"><label>Alert when the price goes</label><div class="seg full" data-dir><button data-d="above" class="on">Above</button><button data-d="below">Below</button></div></div>
          <div class="field"><label for="alUsd">Price in USD</label><input class="input num" id="alUsd" inputmode="decimal" placeholder="0.00" autocomplete="off"></div>
          <button class="btn btn-wide" data-add>${icon("target")}Add alert</button>
          <div data-perm style="margin-top:12px"></div></div>
        <div data-list class="wl-sec"></div>`;
      const coinEl = $("[data-coin]", el), list = $("[data-list]", el);
      el.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => { s.dir = b.dataset.d; el.querySelectorAll("[data-d]").forEach((x) => x.classList.toggle("on", x === b)); }));
      let seq = 0;
      const lookCoin = async () => {
        const m = $("#alMint", el).value.trim(), my = ++seq; s.coin = null; $("[data-add]", el).disabled = true;
        if (!m) return (coinEl.textContent = "");
        if (!ADDR.test(m)) return (coinEl.textContent = "That isn't a valid coin address.");
        coinEl.textContent = "Looking up…";
        try { const c = await api(`/api/coin/${m}`); if (my !== seq || !alive(root)) return; s.coin = c; $("[data-add]", el).disabled = false; coinEl.innerHTML = `${esc(c.name || "")} ${esc(c.symbol || "")} · now ${c.price != null ? fmt.price(c.price) : "no price yet"}`; }
        catch (e) { if (my === seq && alive(root)) coinEl.textContent = e.message; }
      };
      $("#alMint", el).oninput = lookCoin; lookCoin();
      $("[data-add]", el).onclick = () => {
        const target = Number($("#alUsd", el).value.trim().replace(/,/g, ""));
        if (!s.coin) return toast("Paste a coin address first and wait for its name to show.", "err");
        if (!(target > 0) || !isFinite(target)) return toast("Enter a price above zero.", "err");
        const all = store.get(AL, []);
        if (all.filter((a) => !a.hit).length >= MAX_ALERTS) return toast(`You can have up to ${MAX_ALERTS} alerts. Remove one first.`, "err");
        store.set(AL, [...all, { id: Date.now().toString(36), mint: s.coin.mint, symbol: s.coin.symbol || s.coin.name || "", dir: s.dir, target, now: s.coin.price ?? null, hit: 0 }]);
        $("#alUsd", el).value = ""; toast("Alert added.", "ok"); paint(); checkAlerts();
      };
      function perm() {
        const p = $("[data-perm]", el);
        if (!("Notification" in window)) return (p.innerHTML = `<p class="note">This browser can't show notifications. Alerts show inside the site.</p>`);
        if (Notification.permission === "granted") return (p.innerHTML = `<p class="note">Browser notifications are on.</p>`);
        if (Notification.permission === "denied") return (p.innerHTML = `<p class="note">Notifications are blocked for this site in your browser settings. Alerts still show inside the site.</p>`);
        p.innerHTML = `<button class="btn btn-ghost btn-sm" data-ask>${icon("target")}Also notify me outside the page</button>`;
        $("[data-ask]", p).onclick = () => Notification.requestPermission().then(perm);
      }
      function paint() {
        const all = store.get(AL, []);
        if (!all.length) { list.innerHTML = `<div class="card"><div class="empty">Alerts you add appear here with the latest price.</div></div>`; return; }
        list.innerHTML = `<div class="card" style="padding:6px 8px"><div class="rows">${all.map((a) => `<div class="row ut-row-x"><div class="row-main"><div class="row-name">${esc(a.symbol || fmt.short(a.mint))} ${esc(a.dir)} ${fmt.price(a.target)}</div><div class="row-sub">${a.hit ? `<span class="up">Hit ${fmt.ago(new Date(a.hit).toISOString())} ago</span>` : "Waiting"}</div></div>
          <div class="row-r">${a.now != null ? `<span class="num">${fmt.price(a.now)}</span><span class="row-sub">now</span>` : ""}</div><button class="icon-btn wl-x" data-rm="${esc(a.id)}" aria-label="Remove alert">${icon("x")}</button></div>`).join("")}</div></div>`;
        list.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { store.set(AL, store.get(AL, []).filter((a) => a.id !== b.dataset.rm)); paint(); }));
      }
      alertsPage = Object.assign(root, { paint });
      perm(); paint(); checkAlerts();
    },
  });

  // ---------- wallet lookup ----------
  let TM = window.TradeMath;
  const tm = () => TM ? Promise.resolve(TM) : new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "/lib/trade.js"; s.onload = () => ok((TM = window.TradeMath)); s.onerror = () => no(new Error("Couldn't load the wallet tools. Reload the page."));
    document.head.append(s);
  });

  B.tool({
    id: "wallet-lookup", group: "Wallets", title: "Wallet lookup", desc: "Any wallet's SOL and coins with their value", icon: "user-search", order: 40,
    render(root, arg) {
      const el = page(root, "Wallet lookup", "See what any wallet holds and what it's worth. Read-only.");
      el.innerHTML = `<div data-f></div><div data-out class="wl-sec"></div>`;
      const out = $("[data-out]", el);
      const inp = addrForm($("[data-f]", el), { value: ADDR.test(arg || "") ? arg : "", button: "Look up", icon: "user-search", onGo: (a) => (location.hash === `#/wallet-lookup/${a}` ? B.render() : (location.hash = `#/wallet-lookup/${a}`)) });
      if (!ADDR.test(arg || "")) {
        if (window.wallet.address && !inp.value) inp.value = window.wallet.address;
        return;
      }
      load(arg);
      async function load(a) {
        out.innerHTML = `<div class="card">${skeleton(6)}</div>`;
        let sol, rows, m, p;
        try {
          const M = await tm(), opt = { encoding: "jsonParsed", commitment: "confirmed" };
          const [lam, ...accts] = await Promise.all([B.rpc("getBalance", [a, { commitment: "confirmed" }]), ...M.TOKEN_PROGRAMS.map((programId) => B.rpc("getTokenAccountsByOwner", [a, { programId }, opt]))]);
          if (!/^\d+$/.test(String(lam?.value))) throw new Error("Couldn't read this wallet's balance.");
          sol = String(lam.value);
          rows = [...M.holdings(...accts)].filter(([, h]) => h.raw !== "0").map(([mint, h]) => ({ mint, ...h }));
          const ids = [SOL, ...rows.map((r) => r.mint).filter((x) => x !== SOL)];
          ({ metas: m, prices: p } = await B.walletPrices(a, ids));
        } catch (e) {
          if (!alive(root)) return;
          failed(out, e.message, () => load(a));
          return;
        }
        if (!alive(root)) return;
        // USD values are display only.
        const usd = (raw, dec, mint) => (p[mint]?.usd == null ? null : (Number(raw) / 10 ** dec) * p[mint].usd);
        for (const r of rows) { r.usd = usd(r.raw, r.decimals, r.mint); r.name = m.get(r.mint)?.name || m.get(r.mint)?.symbol || fmt.short(r.mint); }
        rows.sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1) || x.name.localeCompare(y.name));
        const solUsd = usd(sol, 9, SOL), total = rows.reduce((t, r) => t + (r.usd ?? 0), solUsd ?? 0), unpriced = rows.filter((r) => r.usd == null).length;
        const row = (r) => `<div class="row" data-mint="${esc(r.mint)}">${avatar(m.get(r.mint))}<div class="row-main"><div class="row-name">${esc(r.name)}</div><div class="row-sub num">${TM.units(r.raw, r.decimals)} ${esc(m.get(r.mint)?.symbol || "")}${r.frozen ? " · frozen" : ""}</div></div><div class="row-r"><span class="num">${r.usd == null ? "–" : fmt.usd(r.usd)}</span></div></div>`;
        out.innerHTML = `
          <div class="card"><div class="card-h"><h2>Total value</h2>${B.copyBtn(a)}</div><div class="big">${solUsd == null ? "–" : total > 0 ? fmt.usd(total) : "$0"}</div>
            ${solUsd == null ? `<p class="note">Prices couldn't be read right now. Refresh to try again.</p>` : unpriced ? `<p class="note">${unpriced} ${unpriced === 1 ? "coin has" : "coins have"} no price yet and ${unpriced === 1 ? "isn't" : "aren't"} counted.</p>` : ""}
            <div class="wl-acts"><a class="btn btn-ghost btn-sm" href="#/pnl-card/${esc(a)}">${icon("receipt")}PnL card</a><button class="btn btn-ghost btn-sm" data-reload>${icon("refresh-cw")}Refresh</button></div></div>
          <div class="card wl-sec"><div class="card-h"><h2>Coins</h2><span class="muted num">${rows.length}</span></div><div class="rows">
            <div class="row ut-row-x">${avatar(m.get(SOL))}<div class="row-main"><div class="row-name">SOL</div><div class="row-sub num">${fmt.sol(sol)} SOL</div></div><div class="row-r"><span class="num">${solUsd == null ? "–" : fmt.usd(solUsd)}</span></div></div>
            ${rows.map(row).join("")}</div>
            ${rows.length ? "" : `<div class="empty">This wallet holds no coins, only SOL.</div>`}</div>`;
        $("[data-reload]", out).onclick = () => load(a);
      }
    },
  });
})();
