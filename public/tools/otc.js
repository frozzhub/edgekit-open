// OTC (T19): sell any pump.fun coin at your price, or buy someone's offer, through Payday's on-chain locker.
// Our Worker asks Payday's API to build each transaction, checks it, and test-runs it; the wallet signs; we send.
// Links: #/otc/<offer address> opens an offer (private deals too).
(() => {
  const B = window.B, { $, esc, icon, fmt } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const EXPIRY = [["10 min", 600], ["1 hour", 3600], ["1 day", 86400], ["7 days", 604800], ["30 days", 2592000], ["90 days", 7776000]];

  document.head.insertAdjacentHTML("beforeend", `<style>
    .otc-tabs{margin-bottom:14px}
    .otc-tabs button,.otc-card .seg button{padding:0 6px;white-space:nowrap}
    .otc-in{position:relative}.otc-in .input{padding-right:52px}
    .otc-in span{position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:13px;pointer-events:none}
    .otc-pre{left:12px;right:auto!important}.otc-in.pre .input{padding-left:24px;padding-right:12px}
    .otc-card .kv>span:last-child{text-align:right;min-width:0;overflow-wrap:anywhere}
    .otc-card .coin-head{margin-bottom:12px}
    .otc-card .coin-head>div{min-width:0}
    .otc-card .coin-head h1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .otc-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    .otc-back{margin-bottom:12px}
    .otc-back .i{transform:scaleX(-1)}
    .otc-msg .notice,.otc-paused{margin-bottom:14px}
    .otc-row-acts{display:flex;gap:6px;flex-wrap:wrap;padding:0 8px 8px 60px}
    @media (max-width:520px){.otc-row-acts{padding-left:8px}}
    .otc-list{padding:6px}
    .otc-foot{margin-top:10px}
    .otc-sym{font-weight:500}
    .otc-vs{display:block;font-size:12.5px;color:var(--faint)}
    .otc-vs.over{color:var(--amber)}
    .otc-price{padding:2px 0 10px}
    .otc-big{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:2px}
    .otc-notes{display:grid;gap:8px;margin-top:8px}
    .otc-hint{margin-top:10px}
    .otc-card .verdict{margin-bottom:12px}
    .otc-card .seg button:disabled,.otc-card .seg button:disabled:hover{opacity:.4;cursor:default;color:var(--soft)}
  </style>`);

  // Like B.api, but keeps Payday's refusal code (a fill whose price moved is built again).
  async function call(path, b) {
    const res = await fetch(path, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : {});
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(d.error || "Something went wrong. Try again."), { status: res.status, code: d.code });
    return d;
  }
  // kind: err (refused or failed), warn (check this), info (neutral)
  const notice = (t, kind = "err", extra = "") => `<div class="notice ${kind}">${icon(kind === "info" ? "info" : "circle-alert")}<div>${esc(t)}${extra}</div></div>`;
  const kv = (l, r, cls = "num") => `<div class="kv"><span>${l}</span><span class="${cls}">${r}</span></div>`;
  const coinOf = (c) => ({ ...c, icon: /^https:\/\//.test(c?.image || "") ? c.image : null });
  const tok = (raw, d) => fmt.units(raw, d, Math.min(d, 2));
  const sol = (l) => `${fmt.sol(l, 6)} SOL`;
  const pct = (bps) => `${bps > 0 ? "+" : ""}${bps / 100}%`;
  const left = (iso) => { const s = (new Date(iso) - Date.now()) / 1000; if (!(s > 0)) return "Ended"; for (const [v, u] of [[86400, "d"], [3600, "h"], [60, "m"]]) if (s >= v) return `${Math.floor(s / v)}${u} left`; return "Under 1m left"; };
  const kind = (l) => (l.mode === "market" ? `Market price ${pct(l.offsetBps || 0)}` : l.mode === "usd" ? "Market cap" : "Fixed SOL");
  const STATUS = { open: "Open", partly: "Partly sold", sold: "Sold", cancelled: "Cancelled", expired: "Ended" };
  const ended = (l) => l.status === "expired" || ((l.status === "open" || l.status === "partly") && new Date(l.expiresAt) <= Date.now());
  const live = (l) => (l.status === "open" || l.status === "partly") && !ended(l);
  const shareLink = (id) => `${location.origin}/#/otc/${id}`;
  const PROBLEM = { not_pump: "Only pump.fun coins can be listed.", not_token: "That address isn't a token.", mint_authority: "This coin can still be minted, so the locker won't take it.", freeze_authority: "This coin can be frozen, so the locker won't take it.", extension: "This coin has Token-2022 features pump.fun coins don't have, so the locker won't take it." };

  // The ask against the market. Under is the point of OTC (plain); over is a warning (amber); never green.
  const vs = (v, tag) => {
    if (v == null || !isFinite(v)) return "";
    const p = (Math.abs(v) * 100).toFixed(1), over = v > 0 && p !== "0.0";
    const t = p === "0.0" ? "At market" : `${p}% ${v > 0 ? "over" : "under"}${tag ? " market" : ""}`;
    return tag ? `<span class="tag${over ? " warn" : ""}">${t}</span>` : `<span class="otc-vs${over ? " over" : ""}">${t}</span>`;
  };
  // Sends with no answer yet, by offer (or "list:<mint>"): no second one until the first lands or fails.
  const pending = new Map();
  const WAIT = "Your last one may still land. We'll update this when it does.";

  // Sign, send through our RPC, then let Payday's offer list catch up. Unknown outcomes are never failures.
  async function signSend(tx, step, msg, onLanded, key) {
    step("Approve in your wallet…");
    const [signed] = await window.wallet.signAll([tx]);
    try {
      const sig = await B.sendSigned(signed, step);
      call(`/api/otc/confirm/${sig}`).catch(() => {});
      return sig;
    } catch (e) {
      if (!e?.unknown) throw e;
      msg.innerHTML = notice("Sent, but not confirmed yet. It may still land: check your wallet's activity before trying again.", "warn", e.signature ? ` <a href="${esc(B.solscan(e.signature))}" target="_blank" rel="noopener">View it</a>` : "");
      if (key) pending.set(key, e.signature || true);
      if (e.signature) B.watch(e.signature).then((sig) => { pending.delete(key); msg.innerHTML = ""; call(`/api/otc/confirm/${sig}`).catch(() => {}); B.toast("It landed.", "ok", { href: B.solscan(sig), text: "View" }); onLanded?.(); }, (w) => { if (!w?.unknown) { pending.delete(key); msg.innerHTML = notice("That one didn't go through. Nothing moved."); } });
      return null;
    }
  }

  B.tool({
    id: "otc", group: "Trade", title: "OTC", desc: "Buy and sell pump.fun coins at a set price", icon: "lock", order: 40,
    async render(root, arg) {
      root.innerHTML = `<h1 class="page-h">OTC</h1>
        <p class="page-sub">Sell a pump.fun coin at your price, or buy someone's offer. Coins wait in Payday's on-chain locker; nobody holds them for you.</p>
        <div class="tool-narrow"><div class="otc-msg" id="otcMsg"></div><div id="otcTop"><div class="card">${B.skeleton(3)}</div></div></div>`;
      const top = $("#otcTop", root), msg = $("#otcMsg", root);
      let cfg;
      try { [cfg] = await Promise.all([call("/api/otc/config"), B.config()]); }
      catch (e) {
        if (!B.alive(root)) return;
        top.innerHTML = e.status === 503 && /set up/.test(e.message) ? `<div class="card"><div class="empty">${icon("lock")}<p>OTC isn't set up here yet.</p></div></div>` : notice(e.message);
        return;
      }
      if (!B.alive(root)) return;
      top.innerHTML = `${cfg.paused ? `<div class="otc-paused">${notice("New offers and buys are paused for now. Cancel and return still work.", "warn")}</div>` : ""}
        <div class="seg full otc-tabs" id="otcTabs"><button data-t="buy">Buy</button><button data-t="sell">Sell</button><button data-t="mine">My offers</button><button data-t="history">History</button></div>
        <div id="otcBody"></div>`;
      const body = $("#otcBody", root);
      let tab = "buy";
      const go = (t, id) => { tab = t; msg.innerHTML = ""; root.querySelectorAll("#otcTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); ({ buy: () => (id ? offer(id) : buyList()), sell: sellPick, mine, history: hist })[t](); };
      $("#otcTabs", root).onclick = (e) => { const b = e.target.closest("button"); if (b) go(b.dataset.t); };
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); if (tab !== "buy") go(tab); };
      window.addEventListener("wallet", onWallet);
      go("buy", ADDR.test(arg || "") ? arg : null);

      const fresh = (t) => B.alive(root) && tab === t;
      const blocked = () => B.cfg.blocked;

      // ---------- buy ----------
      // sub and right replace the second line and the line under the price (My offers shows status there).
      function offerRow(l, sub, right) {
        const c = coinOf(l.coin);
        return `<div class="row" data-l="${esc(l.id)}">${B.avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || c.symbol || fmt.short(l.mint))}</div>
          <div class="row-sub">${sub ?? `${esc(fmt.num(l.remaining))} for sale · ${esc(left(l.expiresAt))}${l.private ? " · Private" : ""}`}</div></div>
          <div class="row-r"><span class="num">${fmt.usd(l.askMcapUsd)}</span>${right ?? vs(l.vsMarket)}</div></div>`;
      }
      async function buyList(prefill = "") {
        body.innerHTML = `<div class="field"><input class="input mono" id="otcQ" placeholder="Filter by coin address" autocomplete="off" spellcheck="false" aria-label="Filter by coin address"></div><div class="card otc-list"><div id="otcList">${B.skeleton(5)}</div></div>
          <p class="note otc-foot">Prices are market caps on the full supply. You pay in SOL; 5% of each buy goes to Payday's PAYDAY buy and burn.</p>`;
        const list = $("#otcList", root), q = $("#otcQ", root);
        q.value = prefill;
        let seq = 0;
        const load = async () => {
          const mint = q.value.trim(), n = ++seq;
          if (mint && !ADDR.test(mint)) { list.innerHTML = `<div class="empty">Paste a full coin address.</div>`; return; }
          list.innerHTML = B.skeleton(5);
          try {
            const r = await call(`/api/otc/listings${mint ? `?mint=${encodeURIComponent(mint)}` : ""}`);
            if (!fresh("buy") || n !== seq) return;
            const ls = (r.listings || []).filter(live);
            list.innerHTML = ls.length ? `<div class="rows">${ls.map((l) => offerRow(l)).join("")}</div>` : `<div class="empty">No open offers${mint ? " for this coin" : ""} right now.</div>`;
          } catch (e) { if (fresh("buy") && n === seq) list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
        };
        q.oninput = load;
        list.onclick = (e) => { const r = e.target.closest("[data-l]"); if (r) offer(r.dataset.l); };
        load();
      }

      async function offer(id) {
        body.innerHTML = `<button class="btn btn-ghost btn-sm otc-back" id="otcBack">${icon("arrow-right")}All offers</button><div class="card otc-card" id="otcOffer">${B.skeleton(4)}</div>`;
        $("#otcBack", root).onclick = () => { history.replaceState(null, "", "#/otc"); buyList(); };
        const box = $("#otcOffer", root);
        let r;
        // #/otc/<coin address> (the coin page link) is no offer: show that coin's offers instead.
        try { r = await call(`/api/otc/listing/${encodeURIComponent(id)}`); } catch (e) { if (fresh("buy") && e.status === 404) return buyList(id); if (fresh("buy")) box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
        if (!fresh("buy")) return;
        const l = r.listing, c = coinOf(l.coin), dec = l.coin?.decimals ?? 6, me = window.wallet.address;
        const mine = me && me === l.seller, notMine = l.private && l.buyer && me && me !== l.buyer && !mine;
        const canBuy = live(l) && !mine && !notMine && l.vaultOk !== false && !cfg.paused && !blocked();
        const notes = (l.vaultOk === false ? notice("Payday's last check found this offer's vault doesn't hold what's left. Buying is off until that's fixed.") : "")
          + (notMine ? notice("This is a private offer for another wallet.", "info") : "")
          + (l.floorAboveMarket ? notice("The market is under the seller's floor, so this offer can't fill right now.", "warn") : "")
          + (blocked() ? B.blockedNotice() : "");
        try { box.innerHTML = `
          <div class="coin-head">${B.avatar(c)}<div><h1 title="${esc(c.name || "")}">${esc(c.name || "Coin")} <span class="muted otc-sym">${esc(c.symbol || "")}</span></h1>${B.copyBtn(l.mint)}</div></div>
          <div class="otc-price"><span class="label">Price (market cap)</span><div class="otc-big"><span class="big">${fmt.usd(l.askMcapUsd)}</span>${vs(l.vsMarket, true)}</div></div>
          ${kv("Market cap now", fmt.usd(l.market?.mcapUsd))}
          ${kv("Priced as", esc(kind(l)), "")}
          ${l.mode === "market" && l.floorMcapUsd ? kv("Never sells under", fmt.usd(l.floorMcapUsd)) : ""}
          ${kv("Available", `${tok(l.remainingRaw, dec)} of ${tok(l.amountRaw, dec)}`)}
          ${BigInt(l.minFillRaw || "0") > 0n ? kv("Smallest buy", tok(l.minFillRaw, dec)) : ""}
          ${kv("Status", `${esc(STATUS[l.status] || l.status)}${live(l) ? ` · ${esc(left(l.expiresAt))}` : ""}`, "")}
          <div class="kv"><span>Seller</span>${B.copyBtn(l.seller)}</div>
          ${l.private ? `<div class="kv"><span>Private for</span>${l.buyer ? B.copyBtn(l.buyer) : "<span>One wallet</span>"}</div>` : ""}
          ${notes ? `<div class="otc-notes">${notes}</div>` : ""}
          <div class="sep"></div>
          ${canBuy ? `<div class="field"><label for="otcAmt">Amount to buy</label><div class="input-row"><input class="input num" id="otcAmt" inputmode="decimal" autocomplete="off" placeholder="0"><button class="btn btn-ghost btn-sm" id="otcAll">All</button></div></div>
            <button class="btn btn-wide" id="otcBuy">${icon("lock")}Buy${c.symbol ? ` ${esc(c.symbol)}` : ""}</button><p class="note otc-hint">You'll see the exact SOL from a test run before you sign.</p>` : ""}
          <div class="otc-acts">${B.copyBtn(shareLink(l.id), "Copy offer link")}${mine && live(l) ? `<button class="btn btn-ghost btn-sm" id="otcCancel">${icon("x")}Cancel offer</button>` : ""}</div>`; }
        catch { box.innerHTML = `<div class="empty">Payday sent this offer in a form we couldn't read. Try again later.</div>`; return; }
        const reload = () => { if (fresh("buy")) offer(id); };
        if (mine && live(l)) $("#otcCancel", root).onclick = (e) => closeOffer(e.currentTarget, "cancel", l, reload);
        if (!canBuy) return;
        const amt = $("#otcAmt", root);
        if (pending.has(l.id)) msg.innerHTML = notice(WAIT, "warn");
        $("#otcAll", root).onclick = () => (amt.value = fmt.units(l.remainingRaw, dec, dec).replace(/,/g, ""));
        $("#otcBuy", root).onclick = (e) => B.busy(e.currentTarget, async (step) => {
          if (pending.has(l.id)) return B.toast(WAIT, "err");
          const raw = B.toRaw(amt.value, dec);
          if (!raw) return B.toast("Enter how many to buy.", "err");
          if (BigInt(raw) > BigInt(l.remainingRaw)) return B.toast(`Only ${tok(l.remainingRaw, dec)} left.`, "err");
          try {
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            step("Checking…");
            const q = await call("/api/otc/fill", { wallet: window.wallet.address, listing: l.id, amountRaw: raw });
            if (q.problem) return B.toast(q.problem, "err");
            if (!B.alive(root)) return;
            const qd = q.decimals; // the coin's decimals and address as our server read them on chain
            const ok = await B.confirm({
              title: `Buy ${c.symbol || "this coin"}?`, ok: "Buy",
              body: `<div class="kv"><span>Coin</span>${B.copyBtn(q.mint)}</div>
                ${kv("Market cap now", fmt.usd(l.market?.mcapUsd))}
                ${kv("You get", `${tok(q.amountRaw, qd)} ${esc(c.symbol || "")}`)}
                ${kv("You pay", sol(q.pay))}
                ${kv("Of which Payday's 5% fee", sol(q.fee))}
                ${kv("Seller gets", sol(q.toSeller))}
                ${kv("Your limit", sol(q.maxPay))}
                ${q.rentLamports ? kv("Token account deposit", sol(q.rentLamports)) : ""}
                ${kv("Leaves your wallet (test run)", q.costLamports ? sol(q.costLamports) : "–")}
                ${q.floored ? `<div class="note">The market fell more than 3% under this offer's reference, so it's priced at the reference less 3% for now.</div>` : ""}
                <div class="note" style="margin-top:8px">If the price moves past your limit before it lands, nothing moves.</div>`,
            });
            if (!ok || !B.alive(root)) return;
            const sig = await signSend(q.tx, (t) => step(t === "Sending…" ? "Buying…" : t), msg, reload, l.id);
            if (sig) { B.toast(`Bought ${tok(q.amountRaw, qd)} ${c.symbol || ""}.`, "ok", { href: B.solscan(sig), text: "View" }); reload(); }
          } catch (err) { B.fail(err); }
        });
      }

      async function closeOffer(btn, what, l, after) {
        return B.busy(btn, async (step) => {
          try {
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            step("Checking…");
            const r = await call(`/api/otc/${what}`, { wallet: window.wallet.address, listing: l.id });
            if (r.problem) return B.toast(r.problem, "err");
            const ok = await B.confirm({ title: what === "cancel" ? "Cancel this offer?" : "Return this offer?", ok: what === "cancel" ? "Cancel offer" : "Return coins", cancel: "Keep it",
              body: `${kv("Coins back to the seller", `${tok(l.remainingRaw, l.coin?.decimals ?? 6)} ${esc(l.coin?.symbol || "")}`)}${kv("Leaves your wallet (test run)", r.costLamports ? sol(r.costLamports) : "–")}<div class="note">No fee. The deposit goes back to the seller too.</div>` });
            if (!ok || !B.alive(root)) return;
            const sig = await signSend(r.tx, step, msg, after);
            if (sig) { B.toast(what === "cancel" ? "Offer cancelled." : "Coins returned.", "ok", { href: B.solscan(sig), text: "View" }); after(); }
          } catch (err) { B.fail(err); }
        });
      }

      // ---------- sell ----------
      async function sellPick() {
        const wallet = B.needWallet(body, "sell coins OTC");
        if (!wallet) return;
        if (blocked()) { body.innerHTML = B.blockedNotice(); return; }
        body.innerHTML = `<div class="field"><input class="input mono" id="otcMint" placeholder="Paste a coin address, or pick one below" autocomplete="off" spellcheck="false" aria-label="Coin address"></div><div class="card otc-list"><div id="otcHeld">${B.skeleton(4)}</div></div>`;
        $("#otcMint", root).oninput = (e) => { const v = e.target.value.trim(); if (ADDR.test(v)) sellForm(v); };
        try {
          const r = await call(`/api/otc/holdings/${wallet}`);
          if (!fresh("sell")) return;
          const coins = (r.coins || []).filter((x) => BigInt(x.amount || "0") > 0n);
          $("#otcHeld", root).innerHTML = coins.length ? `<div class="rows">${coins.map((x) => { const c = coinOf(x); return `<div class="row" data-m="${esc(x.mint)}">${B.avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || fmt.short(x.mint))}</div><div class="row-sub">${esc(c.symbol || "")}</div></div><div class="row-r">${icon("chevron-right")}</div></div>`; }).join("")}</div>` : `<div class="empty">No pump.fun coins in this wallet.</div>`;
          $("#otcHeld", root).onclick = (e) => { const row = e.target.closest("[data-m]"); if (row) sellForm(row.dataset.m); };
        } catch (e) { if (fresh("sell")) $("#otcHeld", root).innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      }

      async function sellForm(mint) {
        const wallet = window.wallet.address;
        body.innerHTML = `<button class="btn btn-ghost btn-sm otc-back" id="otcBack">${icon("arrow-right")}Pick another coin</button><form class="card otc-card" id="otcSell" novalidate>${B.skeleton(4)}</form>`;
        $("#otcBack", root).onclick = sellPick;
        const f = $("#otcSell", root);
        let r;
        try { r = await call(`/api/otc/coin/${mint}?wallet=${wallet}`); } catch (e) { if (fresh("sell")) f.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
        if (!fresh("sell")) return;
        const coin = r.coin || {}, c = coinOf(coin), dec = coin.decimals ?? 6, held = r.held || "0";
        if (coin.problem || r.blocked) { f.innerHTML = notice(PROBLEM[coin.problem] || r.problemText || "The locker doesn't take this coin."); return; }
        // Market-price offers stay off until their locker fields can be checked (the server refuses them too).
        const marketOk = false, usdOk = cfg.usd !== false;
        const s = { mode: usdOk ? "usd" : "fixed", exp: (cfg.presets || []).find((p) => p.def)?.secs || 604800, adv: false };
        f.innerHTML = `
          <div class="coin-head">${B.avatar(c)}<div><h1 title="${esc(c.name || "")}">${esc(c.name || "Coin")} <span class="muted otc-sym">${esc(c.symbol || "")}</span></h1><span class="note">You hold ${tok(held, dec)} · market cap ${fmt.usd(coin.mcapUsd)}</span></div></div>
          <div class="field"><label for="otcAmt">Amount to sell</label><input class="input num" id="otcAmt" inputmode="decimal" autocomplete="off" placeholder="0">
            <div class="chips" id="otcPcts">${[25, 50, 100].map((p) => `<button type="button" class="chip" data-p="${p}">${p === 100 ? "All" : p + "%"}</button>`).join("")}</div></div>
          <div class="field"><label>Price</label><div class="seg full" id="otcMode">
            <button type="button" data-m="usd" ${usdOk ? "" : "disabled"}>Market cap</button><button type="button" data-m="fixed">Fixed SOL</button><button type="button" data-m="market" ${marketOk ? "" : `disabled title="Not available yet"`}>Market</button></div></div>
          <div id="otcPrice"></div>
          <div class="field"><label>Ends after</label><div class="chips" id="otcExp">${EXPIRY.map(([t, v]) => `<button type="button" class="chip" data-v="${v}">${t}</button>`).join("")}</div></div>
          <button type="button" class="btn btn-ghost btn-sm" id="otcAdvBtn">${icon("settings-2")}Private buyer</button>
          <div id="otcAdv" hidden style="margin-top:12px">
            <div class="field"><label for="otcBuyer">Only this wallet can buy (optional)</label><input class="input mono" id="otcBuyer" placeholder="Wallet address" autocomplete="off" spellcheck="false"></div>
          </div>
          <div class="sep"></div>
          ${kv("You get", "95% of each sale, in SOL", "")}
          ${kv("Payday's fee", "5%, to its PAYDAY buy and burn", "")}
          ${kv("Deposit", "About 0.0033 SOL, back when the offer closes", "")}
          ${kv("Cancel", "Any time, free", "")}
          <button class="btn btn-wide otc-hint" id="otcList" type="submit" ${cfg.paused ? "disabled" : ""}>${icon("lock")}List coins</button>`;
        const amt = $("#otcAmt", root), price = $("#otcPrice", root);
        const amountRaw = () => B.toRaw(amt.value, dec);
        const share = () => { const a = amountRaw(); return a && coin.supplyWhole ? Number(a) / 10 ** dec / coin.supplyWhole : null; };
        function paintPrice() {
          root.querySelectorAll("#otcMode button").forEach((b) => b.classList.toggle("on", b.dataset.m === s.mode));
          price.innerHTML = s.mode === "usd"
            ? `<div class="field"><label for="otcCap">Market cap you sell at</label><div class="otc-in pre"><span class="otc-pre">$</span><input class="input num" id="otcCap" inputmode="decimal" autocomplete="off" value="${coin.mcapUsd ? Math.round(coin.mcapUsd) : ""}"></div><div class="note" id="otcEst"></div></div>`
            : s.mode === "fixed"
            ? `<div class="field"><label for="otcSol">Total SOL for these coins</label><div class="otc-in"><input class="input num" id="otcSol" inputmode="decimal" autocomplete="off" placeholder="0"><span>SOL</span></div><div class="note" id="otcEst"></div></div>`
            : `<div class="field"><label for="otcOff">Price against the market</label><div class="otc-in"><input class="input num" id="otcOff" inputmode="decimal" autocomplete="off" value="0"><span>%</span></div>
                <div class="chips">${[-5, -2, 0, 2, 5].map((p) => `<button type="button" class="chip" data-o="${p}">${p > 0 ? "+" : ""}${p}%</button>`).join("")}</div><div class="note">From -5% to +5%. Follows the coin's price on pump.fun when someone buys. A buyer who moves the price just before can fill about 3% under the market, so large amounts are safer as a market cap offer.</div></div>
              <div class="field"><label for="otcFloor">Never sell under this market cap (optional)</label><div class="otc-in pre"><span class="otc-pre">$</span><input class="input num" id="otcFloor" inputmode="decimal" autocomplete="off" placeholder="Default: today's price less 5%"></div></div>`;
          price.querySelectorAll("[data-o]").forEach((b) => (b.onclick = () => ($("#otcOff", root).value = b.dataset.o)));
          price.oninput = est; est();
        }
        function est() {
          const el = $("#otcEst", root), sh = share();
          if (!el) return;
          if (s.mode === "usd") { const cap = Number($("#otcCap", root).value); el.textContent = `Market now ${fmt.usd(coin.mcapUsd)}.${sh && cap > 0 ? ` For this amount: about ${fmt.usd(cap * sh)}, paid in SOL at the price when it sells.` : ""}`; }
          else { const t = Number($("#otcSol", root).value); el.textContent = sh && t > 0 && coin.solUsd ? `As a market cap: ${fmt.usd((t * coin.solUsd) / sh)} (market now ${fmt.usd(coin.mcapUsd)}).` : `Market now ${fmt.usd(coin.mcapUsd)}.`; }
        }
        const paintExp = () => root.querySelectorAll("#otcExp .chip").forEach((b) => b.classList.toggle("on", +b.dataset.v === s.exp));
        $("#otcMode", root).onclick = (e) => { const b = e.target.closest("button"); if (b && !b.disabled) { s.mode = b.dataset.m; paintPrice(); } };
        $("#otcExp", root).onclick = (e) => { const b = e.target.closest(".chip"); if (b) { s.exp = +b.dataset.v; paintExp(); } };
        $("#otcPcts", root).onclick = (e) => { const b = e.target.closest(".chip"); if (b) { amt.value = fmt.units((BigInt(held) * BigInt(b.dataset.p)) / 100n, dec, dec).replace(/,/g, ""); est(); } };
        amt.oninput = est;
        $("#otcAdvBtn", root).onclick = () => { s.adv = !s.adv; $("#otcAdv", root).hidden = !s.adv; };
        paintPrice(); paintExp();

        function read() {
          const a = amountRaw();
          if (!a) throw new Error("Enter how many to sell.");
          if (BigInt(a) > BigInt(held)) throw new Error(`You hold ${tok(held, dec)}.`);
          const b = { wallet, mint, amountRaw: a, mode: s.mode, expiresIn: s.exp };
          if (s.mode === "usd") b.mcapUsd = $("#otcCap", root).value.trim().replace(/,/g, "");
          if (s.mode === "fixed") { b.totalLamports = B.toRaw($("#otcSol", root).value, 9); if (!b.totalLamports) throw new Error("Enter the total SOL for these coins."); }
          if (s.mode === "market") {
            const o = Number($("#otcOff", root).value);
            if (!isFinite(o) || Math.abs(o) > 5) throw new Error("Set the price between -5% and +5%.");
            b.offsetBps = Math.round(o * 100); b.floorMcapUsd = $("#otcFloor", root).value.trim().replace(/,/g, "") || null;
          }
          if (s.adv) {
            const buyer = $("#otcBuyer", root).value.trim();
            if (buyer) { if (!ADDR.test(buyer)) throw new Error("The private buyer isn't a valid wallet address."); b.buyer = buyer; }
          }
          return b;
        }
        f.onsubmit = (e) => {
          e.preventDefault();
          B.busy($("#otcList", root), async (step) => {
            if (pending.has(`list:${mint}`)) return B.toast(WAIT, "err");
            let b; try { b = read(); } catch (err) { return B.toast(err.message, "err"); }
            try {
              step("Checking…");
              const q = await call("/api/otc/list", b);
              if (q.problem) return B.toast(q.problem, "err");
              if (!B.alive(root)) return;
              const sm = q.summary, sh = Number(sm.amountRaw) / 10 ** dec / (coin.supplyWhole || NaN);
              const priceRow = sm.mode === "usd" ? kv("Price", `${fmt.usd(Number(b.mcapUsd))} market cap`) + kv("For this amount", `$${(Number(sm.totalUsdMicro) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} in SOL when it sells`, "")
                : sm.mode === "fixed" ? kv("Price", sol(sm.totalPriceRaw)) + (coin.solUsd && sh ? kv("As a market cap", fmt.usd((Number(sm.totalPriceRaw) / 1e9 * coin.solUsd) / sh)) : "")
                : kv("Price", `Market ${pct(sm.offsetBps)}`) + kv("Never under", sm.floorTotalRaw ? `${sol(sm.floorTotalRaw)} for all` : "Today's price less 5%");
              const ok = await B.confirm({
                title: `List ${c.symbol || "coins"}?`, ok: "List",
                body: `${kv("Amount", `${tok(sm.amountRaw, dec)} ${esc(c.symbol || "")}`)}${priceRow}
                  ${kv("You get", "95% of each sale, in SOL", "")}
                  ${kv("Ends", esc(new Date(sm.expiresAt * 1000).toLocaleString()), "")}
                  ${sm.buyer ? `<div class="kv"><span>Only this wallet can buy</span>${B.copyBtn(sm.buyer)}</div>` : ""}
                  ${sm.minFillRaw ? kv("Smallest buy", tok(sm.minFillRaw, dec)) : ""}
                  ${kv("Leaves your wallet (test run)", q.costLamports ? sol(q.costLamports) : "–")}
                  <div class="note" style="margin-top:8px">That includes a deposit of about 0.0033 SOL that comes back when the offer closes. Your coins move into the locker's vault until they sell, you cancel, or the offer ends. Coins in the locker don't earn Payday payouts.</div>`,
              });
              if (!ok || !B.alive(root)) return;
              const sig = await signSend(q.tx, (t) => step(t === "Sending…" ? "Listing…" : t), msg, null, `list:${mint}`);
              if (!sig || !B.alive(root)) return;
              B.toast("Offer listed.", "ok", { href: B.solscan(sig), text: "View" });
              body.innerHTML = `<div class="card otc-card"><div class="verdict ok">${icon("check")}<div><h3>Offer listed</h3><p>${tok(sm.amountRaw, dec)} ${esc(c.symbol || "")} wait in the locker until they sell, you cancel, or the offer ends.</p></div></div>
                <div class="kv"><span>Offer link</span>${B.copyBtn(shareLink(q.listing), "Copy link")}</div>${sm.buyer ? `<div class="note">Send this link to the buyer. Only their wallet can fill it.</div>` : ""}
                <div class="otc-acts"><a class="btn btn-sm" href="#/otc/${esc(q.listing)}">${icon("eye")}View offer</a><a class="btn btn-ghost btn-sm" href="${esc(B.solscan(sig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a></div></div>`;
            } catch (err) { B.fail(err); }
          });
        };
      }

      // ---------- my offers ----------
      async function mine() {
        const wallet = B.needWallet(body, "see your offers");
        if (!wallet) return;
        body.innerHTML = `<div class="card otc-list"><div id="otcMine">${B.skeleton(4)}</div></div>`;
        const el = $("#otcMine", root);
        try {
          const r = await call(`/api/otc/listings?wallet=${wallet}&mine=1`);
          if (!fresh("mine")) return;
          const ls = r.listings || [];
          el.innerHTML = ls.length ? ls.map((l) => {
            const own = l.seller === wallet, back = BigInt(l.remainingRaw || "0") > 0n && !l.closeSig;
            const acts = !own ? (live(l) ? `<a class="btn btn-ghost btn-sm" href="#/otc/${esc(l.id)}">${icon("eye")}Open</a>` : "")
              : live(l) ? `<button class="btn btn-ghost btn-sm" data-x="cancel" data-id="${esc(l.id)}">${icon("x")}Cancel</button>${B.copyBtn(shareLink(l.id), "Copy link")}`
              : ended(l) && back && !blocked() ? `<button class="btn btn-ghost btn-sm" data-x="return" data-id="${esc(l.id)}">${icon("rotate-cw")}Return coins</button>` : "";
            // Status as a chip: green once sold, amber when coins wait to be returned, plain otherwise.
            const st = ended(l) && l.status !== "expired" ? "expired" : l.status;
            const tag = st === "sold" ? "ok" : st === "expired" && back ? "warn" : "";
            const sub = `${own ? "" : "For you · "}${back ? `${esc(fmt.num(l.remaining))} of ${esc(fmt.num(l.amount))} left` : `${esc(fmt.num(l.amount))} listed`}`;
            return `${offerRow(l, sub, `<span class="tag ${tag}">${esc(STATUS[st] || st)}</span>`)}${acts ? `<div class="otc-row-acts">${acts}</div>` : ""}`;
          }).join("") : `<div class="empty">No offers yet. List coins from the Sell tab.</div>`;
          el.onclick = (e) => {
            const b = e.target.closest("[data-x]");
            if (b) return closeOffer(b, b.dataset.x, ls.find((x) => x.id === b.dataset.id), () => fresh("mine") && mine());
            const row = e.target.closest("[data-l]");
            if (row && !e.target.closest("button,a")) { location.hash = `#/otc/${row.dataset.l}`; }
          };
        } catch (e) { if (fresh("mine")) el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      }

      // ---------- history ----------
      async function hist() {
        const wallet = B.needWallet(body, "see your OTC history");
        if (!wallet) return;
        body.innerHTML = `<div class="card" style="padding:6px"><div id="otcHist">${B.skeleton(4)}</div></div>`;
        const el = $("#otcHist", root);
        try {
          const r = await call(`/api/otc/history/${wallet}`);
          if (!fresh("history")) return;
          const items = r.items || [];
          el.innerHTML = items.length ? `<div class="rows">${items.map((x) => { const c = coinOf(x.coin); return `<a class="row" href="${esc(B.solscan(x.sig))}" target="_blank" rel="noopener">${B.avatar(c)}<div class="row-main"><div class="row-name">${x.side === "buy" ? "Bought" : "Sold"} ${esc(fmt.num(x.amount))} ${esc(c.symbol || "")}</div><div class="row-sub">${x.mcapUsd != null ? `at ${fmt.usd(x.mcapUsd)} · ` : ""}${esc(fmt.ago(x.at))} ago</div></div><div class="row-r"><span class="num">${x.side === "buy" ? "-" : "+"}${Number((x.side === "buy" ? x.pay : x.received) || 0).toFixed(4)} SOL</span><span class="row-sub">fee ${Number(x.fee || 0).toFixed(4)}</span></div></a>`; }).join("")}</div>` : `<div class="empty">Your OTC buys and sales show up here.</div>`;
        } catch (e) { if (fresh("history")) el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      }
    },
  });
})();
