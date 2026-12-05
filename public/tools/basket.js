// Basket: split one SOL amount across 2-10 coins and buy them all with one wallet approval.
// One Jupiter order (one tx) per coin; all signed in one wallet.signAll; executed in order. Maths in /lib/basket.js.
(() => {
  const { $, esc, icon, fmt } = B;
  const SLIPS = [100, 300, 1000], AMOUNTS = ["0.1", "0.25", "0.5", "1"];
  const GAP_MS = 2100; // keyless Jupiter /order allows 0.5 requests a second
  const MAX_AGE_MS = 50_000; // Jupiter orders expire; rebuild if approval took longer

  // index.html does not list /lib/basket.js, so load it once here.
  let libP;
  const lib = () => window.BasketLib ? Promise.resolve(window.BasketLib) : (libP ||= new Promise((ok, no) => {
    const s = document.createElement("script"); s.src = "/lib/basket.js";
    s.onload = () => ok(window.BasketLib); s.onerror = () => { libP = null; no(new Error("Couldn't load the basket. Reload the page.")); };
    document.head.append(s);
  }));

  // Layout only: colours, fonts and radii come from style.css.
  const CSS = `
.bk-hero{padding:22px}
.bk-stack{display:flex;align-items:center;gap:12px;min-height:44px;margin-bottom:18px}
.bk-avs{display:flex;min-width:0}
.bk-avs .av{width:40px;height:40px;border:2px solid var(--panel)}
.bk-avs .av+.av{margin-left:-12px}
.bk-avs .bk-ph{border:1px dashed var(--line2);background:none}
.bk-amt{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px}
.bk-amt-in{display:flex;align-items:center;gap:10px;flex:1 1 220px;min-width:0}
.bk-total{height:56px;font-size:30px}
.bk-bal{margin-left:auto}
.bk-bar{display:flex;gap:2px;height:8px;margin:22px 0 8px}
.bk-bar span{min-width:3px;background:var(--accent)}
.bk-bar .bk-gap{background:var(--line)}
.bk-cap{display:flex;justify-content:space-between;gap:10px;font-size:12px}
.bk-opts{display:flex;flex-wrap:wrap;gap:14px 28px;margin:20px 0 18px}
.bk-opts>div{display:flex;flex-direction:column;gap:6px}
.bk-msg{margin:0 0 12px}
.bk-actions{display:flex;gap:8px}
.bk-actions .btn{height:48px}
.bk-actions .bk-buy{flex:1}
.bk-fee{margin-top:10px}
.bk-item{cursor:default}
.bk-w{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
.bk-pct{display:flex;align-items:center;gap:4px}
.bk-pct .input{width:68px;height:32px;padding:0 8px;text-align:right}
.bk-sub{margin:16px 0 4px}
.bk-q{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:4px 16px;align-items:center;padding:8px 4px;font-size:13px}
.bk-q>:not(:first-child){text-align:right}
.bk-res{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:4px 14px;align-items:center;padding:8px 4px;font-size:13px}
.bk-res>:last-child{text-align:right}
.bk-res a{text-decoration:underline;text-underline-offset:2px}
.bk-coin{display:flex;align-items:center;gap:8px;min-width:0}
.bk-coin b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bk-out .notice{margin-top:10px}
.bk-foot{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-top:12px}
.bk-saved .row{cursor:default}
.bk-saved .bk-avs .av{width:22px;height:22px;border-width:1px}
.bk-saved .bk-avs .av+.av{margin-left:-7px}
@media (max-width:520px){.bk-q{grid-template-columns:minmax(0,1fr) auto auto}.bk-q .bk-hide{display:none}.bk-total{font-size:24px}.bk-hero{padding:16px}}`;

  B.tool({
    id: "basket", group: "Trade", title: "Basket", desc: "Split SOL across coins you pick, one approval", icon: "shopping-basket", order: 5,
    render(root, arg) {
      if (!document.getElementById("bk-css")) { const s = document.createElement("style"); s.id = "bk-css"; s.textContent = CSS; document.head.append(s); }
      root.innerHTML = `<h1 class="page-h">Basket</h1><p class="page-sub">Loading…</p>${B.skeleton(4)}`;
      lib().then((L) => B.alive(root) && mount(root, arg, L))
        .catch((e) => { if (B.alive(root)) root.innerHTML = `<div class="notice">${icon("circle-alert")}<div>${esc(e.message)}</div></div>`; });
    },
  });

  function mount(root, arg, L) {
    const sym = (c) => c.symbol || c.name || fmt.short(c.mint);
    const keep = (c) => ({ mint: c.mint, name: c.name || null, symbol: c.symbol || null, icon: c.icon || null, decimals: Number.isInteger(c.decimals) ? c.decimals : null, mcap: c.mcap ?? null });
    const prev = B.store.get("basket", {}) || {};
    const st = {
      coins: (Array.isArray(prev.coins) ? prev.coins : []).filter((c) => L.isMint(c?.mint)).slice(0, L.MAX_COINS),
      mode: prev.mode === "custom" ? "custom" : "equal",
      pct: prev.pct && typeof prev.pct === "object" ? prev.pct : {},
      total: typeof prev.total === "string" ? prev.total : "0.25",
      slip: SLIPS.includes(prev.slip) ? prev.slip : 300,
      balance: null, rent: null, quotes: null, results: null, running: false, loading: false,
      trending: null, found: null, seen: new Map(),
    };
    const save = () => B.store.set("basket", { coins: st.coins, mode: st.mode, pct: st.pct, total: st.total, slip: st.slip });

    root.innerHTML = `
      <h1 class="page-h">Basket</h1>
      <p class="page-sub">Pick 2 to 10 coins, set one SOL amount, and buy them all with one approval in your wallet.</p>
      <div class="grid2">
        <div>
          <section class="card bk-hero">
            <div class="bk-stack"><div class="bk-avs" id="bkAvs"></div><span class="muted" id="bkCount"></span></div>
            <div class="bk-amt">
              <div class="bk-amt-in"><input class="input num bk-total" id="bkTotal" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="Total SOL to spend" value="${esc(st.total)}"><span class="muted">SOL</span></div>
              <div class="chips" id="bkChips">${AMOUNTS.map((a) => `<button class="chip" data-amt="${a}">${a}</button>`).join("")}</div>
            </div>
            <div class="bk-bar" id="bkBar" aria-hidden="true"></div>
            <div class="bk-cap"><span class="muted" id="bkCap"></span><span class="muted num bk-bal" id="bkBal"></span></div>
            <div class="bk-opts">
              <div><span class="label">Split</span><div class="seg" id="bkMode"><button data-m="equal">Equal</button><button data-m="custom">Custom</button></div></div>
              <div><span class="label">Slippage</span><div class="chips" id="bkSlip">${SLIPS.map((s) => `<button class="chip" data-s="${s}">${s / 100}%</button>`).join("")}</div></div>
            </div>
            <div class="bk-msg" id="bkMsg"></div>
            <div id="bkActions"></div>
            <div id="bkFee"></div>
          </section>
          <section class="card bk-out" id="bkOut" hidden></section>
        </div>
        <div>
          <section class="card">
            <div class="card-h"><h3>Coins</h3><span class="muted num" id="bkN"></span></div>
            <div id="bkList"></div>
            <div class="note" id="bkRemain"></div>
            <div class="sep"></div>
            <input class="input" id="bkQ" placeholder="Search name, ticker or address" autocomplete="off" spellcheck="false" aria-label="Search coins to add">
            <div id="bkFound"></div>
            <div class="label bk-sub">Trending</div>
            <div id="bkTrend">${B.skeleton(4)}</div>
          </section>
          <section class="card bk-saved">
            <div class="card-h"><h3>Saved baskets</h3><button class="btn btn-ghost btn-sm" id="bkLink">${icon("link")}Copy link</button></div>
            <div class="input-row"><input class="input" id="bkName" maxlength="40" placeholder="Name this basket" autocomplete="off" aria-label="Basket name"><button class="btn btn-ghost" id="bkSave">Save</button></div>
            <div id="bkSaved"></div>
          </section>
        </div>
      </div>`;

    // ---------- plan ----------
    const bpsOf = () => st.coins.map((c) => L.pctToBps(st.pct[c.mint]));
    function plan() {
      const weights = st.mode === "equal" ? st.coins.map(() => 1) : bpsOf();
      try {
        if (st.coins.length < L.MIN_COINS) throw new Error(`Add ${L.MIN_COINS - st.coins.length === 2 ? "2 to 10 coins" : "at least one more coin"} to make a basket.`);
        L.checkCount(st.coins.length);
        if (st.mode === "custom") L.checkBps(weights);
        const total = B.toRaw(st.total, 9);
        if (!total) throw new Error("Enter how much SOL to spend.");
        const lam = L.split(total, weights);
        return { weights, total: BigInt(total), legs: st.coins.map((coin, i) => ({ coin, lamports: lam[i] })) };
      } catch (e) { return { weights, error: e.message }; }
    }
    function fundsError(p) {
      if (p.error || !window.wallet.address || st.balance == null || st.rent == null) return null;
      try { L.checkFunds(p.total, p.legs.length, st.rent, st.balance); return null; } catch (e) { return e.message; }
    }

    // ---------- paint ----------
    const $r = (s) => $(s, root);
    function paintTop() {
      const n = st.coins.length;
      $r("#bkAvs").innerHTML = st.coins.map((c) => B.avatar(c)).join("") + Array.from({ length: Math.max(0, 2 - n) }, () => `<span class="av bk-ph"></span>`).join("");
      $r("#bkCount").textContent = n ? `${n} coin${n === 1 ? "" : "s"}` : "No coins yet";
      $r("#bkN").textContent = `${n} of ${L.MAX_COINS}`;
      $r("#bkMode").querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.m === st.mode); b.setAttribute("aria-pressed", b.dataset.m === st.mode); });
      $r("#bkSlip").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.s === st.slip));
    }
    function paintBar(p) {
      const n = st.coins.length;
      const w = st.mode === "equal" ? st.coins.map(() => 10000 / Math.max(n, 1)) : p.weights.map((b) => b || 0);
      const used = w.reduce((a, b) => a + b, 0), scale = Math.max(used, 10000);
      $r("#bkBar").innerHTML = n ? w.map((b, i) => `<span style="flex:${b / scale};opacity:${i % 2 ? 0.55 : 1}" title="${esc(sym(st.coins[i]))}"></span>`).join("") + (used < 10000 ? `<span class="bk-gap" style="flex:${(10000 - used) / scale}"></span>` : "") : `<span class="bk-gap" style="flex:1"></span>`;
      $r("#bkCap").textContent = p.error ? (st.mode === "equal" ? "Equal split" : "Custom split") : st.mode === "equal" ? `${fmt.sol(p.legs[n - 1].lamports)} SOL each` : `Custom split across ${n} coins`;
      $r("#bkBal").textContent = window.wallet.address ? (st.balance == null ? "Balance –" : `Balance ${fmt.sol(st.balance)} SOL`) : "";
      $r("#bkChips").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.amt === st.total.trim()));
      root.querySelectorAll("[data-sol]").forEach((el) => { const l = p.legs?.find((x) => x.coin.mint === el.dataset.sol); el.textContent = l ? `${fmt.sol(l.lamports)} SOL` : ""; });
      if (st.mode === "custom") {
        const sum = p.weights.reduce((a, b) => a + (b || 0), 0);
        $r("#bkRemain").textContent = p.weights.some((b) => b == null) ? "Enter each share as a percent." : sum === 10000 ? "Shares add up to 100%." : sum < 10000 ? `${L.bpsToPct(10000 - sum)}% left to place.` : `${L.bpsToPct(sum - 10000)}% over 100%.`;
      } else $r("#bkRemain").textContent = "";
    }
    function paintActions(p) {
      const fe = fundsError(p), msg = p.error || fe;
      $r("#bkMsg").innerHTML = msg ? (fe ? `<div class="notice">${icon("circle-alert")}<div>${esc(fe)}</div></div>` : `<div class="note">${esc(msg)}</div>`) : "";
      $r("#bkFee").innerHTML = B.cfg.feeOn && B.cfg.feeBps ? `<div class="kv bk-fee"><span>Our fee</span><span class="num">${B.cfg.feeBps / 100}% of each buy, taken in the swap</span></div>` : "";
      if (st.running) return; // keep the busy button and its progress label
      if (B.cfg.blocked) { $r("#bkActions").innerHTML = B.blockedNotice(); return; }
      $r("#bkActions").innerHTML = `<div class="bk-actions"><button class="btn btn-ghost" id="bkQuote" ${p.error ? "disabled" : ""}>Get quotes</button><button class="btn bk-buy" id="bkBuy" ${p.error || fe ? "disabled" : ""}>${icon("shopping-basket")}Buy basket</button></div>`;
      $r("#bkQuote").onclick = (e) => getQuotes(e.currentTarget);
      $r("#bkBuy").onclick = (e) => buy(e.currentTarget);
    }
    function paintList() {
      if (st.loading) { $r("#bkList").innerHTML = B.skeleton(2); return; }
      $r("#bkList").innerHTML = st.coins.length ? `<div class="rows">${st.coins.map((c) => `
        <div class="row bk-item">${B.avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || sym(c))}</div><div class="row-sub">${esc(c.symbol || "")}${c.mcap != null ? ` · ${fmt.usd(c.mcap)}` : ""}</div></div>
          <div class="bk-w">${st.mode === "custom" ? `<label class="bk-pct"><input class="input num" data-pct="${esc(c.mint)}" inputmode="decimal" autocomplete="off" value="${esc(st.pct[c.mint] ?? "")}" aria-label="Share for ${esc(sym(c))} in percent"><span class="muted">%</span></label>` : `<span class="num">${L.bpsToPct(L.equalBps(st.coins.length)[st.coins.indexOf(c)])}%</span>`}<span class="num dim" data-sol="${esc(c.mint)}"></span></div>
          <button class="icon-btn" data-rm="${esc(c.mint)}" aria-label="Remove ${esc(sym(c))}">${icon("x")}</button></div>`).join("")}</div>`
        : `<div class="empty">Coins you add appear here. Search or tap one from Trending.</div>`;
    }
    const addRow = (c) => { st.seen.set(c.mint, c); const inB = st.coins.some((x) => x.mint === c.mint); return B.coinRow(c, { action: `<button class="icon-btn" data-add="${esc(c.mint)}" aria-label="${inB ? "In basket" : "Add"} ${esc(sym(c))}" ${inB ? "disabled" : ""}>${icon(inB ? "check" : "plus")}</button>` }); };
    function paintPickers() {
      $r("#bkTrend").innerHTML = st.trending == null ? B.skeleton(4) : st.trending === false ? `<div class="empty">Couldn't load trending coins. Search above instead.</div>` : st.trending.length ? `<div class="rows">${st.trending.map(addRow).join("")}</div>` : `<div class="empty">Trending pump.fun coins appear here to add in one tap.</div>`;
      const q = $r("#bkQ").value.trim();
      $r("#bkFound").innerHTML = q.length < 2 ? "" : st.found == null ? B.skeleton(2) : st.found.length ? `<div class="rows">${st.found.map(addRow).join("")}</div>` : `<div class="empty">No coins match "${esc(q)}".</div>`;
    }
    function paintSaved() {
      const list = savedList();
      $r("#bkSaved").innerHTML = list.length ? `<div class="rows">${list.map((b, i) => `
        <div class="row"><div class="bk-avs">${b.coins.slice(0, 5).map((c) => B.avatar(c)).join("")}</div><div class="row-main"><div class="row-name">${esc(b.name)}</div><div class="row-sub">${b.coins.length} coins${b.mode === "custom" ? " · custom split" : ""}</div></div>
          <button class="btn btn-ghost btn-sm" data-load="${i}">Load</button><button class="icon-btn" data-del="${i}" aria-label="Delete ${esc(b.name)}">${icon("trash-2")}</button></div>`).join("")}</div>`
        : `<div class="empty">Saved baskets appear here. Name this one and press Save.</div>`;
    }
    const LABEL = { wait: ["muted", "Waiting"], ready: ["muted", "Order ready"], send: ["muted", "Buying…"], skip: ["muted", "Not sent"] };
    function paintOut() {
      if (!B.alive(root)) return;
      const out = $r("#bkOut");
      if (st.quotes) {
        const warn = st.quotes.filter((l) => l.o && l.o.impact > 5);
        out.hidden = false;
        out.innerHTML = `<div class="card-h"><h3>Quotes</h3><span class="muted">${st.slip / 100}% slippage</span></div>
          <div class="bk-q muted"><span>Coin</span><span>SOL in</span><span>Est. tokens</span><span class="bk-hide">Impact</span></div>
          ${st.quotes.map((l) => `<div class="bk-q"><span class="bk-coin">${B.avatar(l.coin, "av-sm")}<b>${esc(sym(l.coin))}</b></span><span class="num">${fmt.sol(l.lamports)}</span>
            ${l.o ? `<span class="num">${est(l.o.outAmount, l.coin.decimals)}</span><span class="num bk-hide ${l.o.impact > 5 ? "down" : ""}">${l.o.impact.toFixed(2)}%</span>` : l.error ? `<span class="down" style="grid-column:span 2">${esc(l.error)}</span>` : `<span class="muted">…</span><span class="bk-hide"></span>`}</div>`).join("")}
          ${warn.map((l) => `<div class="notice">${icon("circle-alert")}<div>${esc(sym(l.coin))}: price impact ${l.o.impact.toFixed(2)}%. You get noticeably fewer tokens per SOL; a smaller amount helps.</div></div>`).join("")}
          <p class="note">Quotes move with the market. Buy builds fresh orders with your wallet.</p>`;
      } else if (st.results) {
        const r = st.results, ok = r.filter((l) => l.status === "ok").length, retry = r.filter((l) => l.status === "fail" || l.status === "skip");
        out.hidden = false;
        out.innerHTML = `<div class="card-h"><h3>Your buys</h3><span class="muted num">${ok} of ${r.length} bought</span></div>
          ${r.map((l) => `<div class="bk-res"><span class="bk-coin">${B.avatar(l.coin, "av-sm")}<b>${esc(sym(l.coin))}</b><span class="num muted">${fmt.sol(l.lamports)} SOL</span></span><span>${status(l)}</span></div>`).join("")}
          ${!st.running && retry.length && !B.cfg.blocked ? `<div class="bk-foot"><span class="note">${retry.length} not bought. Nothing is retried on its own.</span><button class="btn btn-ghost btn-sm" id="bkRetry">${icon("refresh-cw")}Retry failed legs</button></div>` : ""}`;
        const rb = $r("#bkRetry"); if (rb) rb.onclick = () => run(retry, $r("#bkBuy"));
      } else { out.hidden = true; out.innerHTML = ""; }
    }
    function status(l) {
      const link = l.sig ? ` <a href="${esc(B.solscan(l.sig))}" target="_blank" rel="noopener">Solscan</a>` : "";
      if (l.status === "ok") return `<span class="up">Bought</span> <span class="muted">est. ${est(l.o.outAmount, l.coin.decimals)}</span>${link}`;
      if (l.status === "fail") return `<span class="down">Failed:</span> <span class="muted">${esc(l.error)}</span>`;
      if (l.status === "unknown") return `<span class="down">Not confirmed.</span> <span class="muted">Check your wallet before buying this one again.</span>${link}`;
      const [c, t] = LABEL[l.status] || LABEL.wait; return `<span class="${c}">${t}</span>`;
    }
    // raw token units → "1,234.56" or "12.3M", truncated (never rounded up)
    function est(raw, dec) {
      if (!Number.isInteger(dec)) return "–";
      const whole = BigInt(raw) / 10n ** BigInt(dec);
      if (whole < 1000n) return fmt.units(raw, dec, 2);
      for (const [v, s] of [[10n ** 9n, "B"], [10n ** 6n, "M"], [10n ** 3n, "K"]]) if (whole >= v) { const t = (whole * 10n) / v; return `${t / 10n}${t % 10n ? "." + (t % 10n) : ""}${s}`; }
    }
    function refresh(full) {
      if (!B.alive(root)) return;
      save();
      const p = plan();
      paintTop();
      if (full) { paintList(); paintPickers(); }
      paintBar(p); paintActions(p);
    }
    function changed(full) { st.quotes = null; if (!st.running) st.results = null; paintOut(); refresh(full); }

    // ---------- coins ----------
    function add(c) {
      try { st.coins = L.addCoin(st.coins, keep(c)); } catch (e) { B.toast(e.message, "err"); return false; }
      if (st.mode === "custom") { const used = bpsOf().reduce((a, b) => a + (b || 0), 0); st.pct[c.mint] = used < 10000 ? L.bpsToPct(10000 - used) : ""; }
      changed(true);
      return true;
    }
    async function addMints(mints, replace) {
      st.loading = true; paintList();
      const have = new Map(st.coins.map((c) => [c.mint, c]));
      const need = mints.filter((m) => !have.has(m));
      const rows = need.length ? await B.api(`/api/tokens?ids=${need.join(",")}`).catch(() => []) : [];
      for (const r of rows) if (r?.mint) have.set(r.mint, r);
      await Promise.all(mints.filter((m) => !have.has(m)).map((m) => B.api(`/api/coin/${m}`).then((c) => c?.mint && have.set(m, c)).catch(() => {})));
      st.loading = false;
      if (!B.alive(root)) return;
      if (replace) { // a shared link with several coins replaces the basket
        st.coins = []; st.pct = {}; st.mode = "equal";
        for (const m of mints) st.coins = L.addCoin(st.coins, keep(have.get(m) || { mint: m })); // parseMints already de-duplicated, max 10
        B.toast(`Loaded ${st.coins.length} coins from the link.`, "ok");
      } else for (const m of mints) if (add(have.get(m) || { mint: m })) B.toast(`Added ${sym(st.coins[st.coins.length - 1])} to the basket.`, "ok");
      changed(true);
    }

    // ---------- money ----------
    async function loadFunds(strict) {
      const a = window.wallet.address;
      if (!a) { st.balance = null; return; }
      try {
        const [bal, rent] = await Promise.all([B.rpc("getBalance", [a, { commitment: "confirmed" }]), st.rent ?? B.rpc("getMinimumBalanceForRentExemption", [170])]);
        if (window.wallet.address !== a) return;
        st.balance = BigInt(bal.value); st.rent = BigInt(rent);
      } catch { st.balance = null; if (strict) throw new Error("Couldn't read your SOL balance. Try again in a moment."); }
      finally { refresh(); }
    }
    async function order(l, taker) {
      const q = new URLSearchParams({ inputMint: L.SOL_MINT, outputMint: l.coin.mint, amount: l.lamports.toString(), slippageBps: String(st.slip) });
      if (taker) q.set("taker", taker);
      try { return await B.api(`/api/swap/order?${q}`); }
      catch (e) { if (e.status !== 429) throw e; await B.wait(2500); return B.api(`/api/swap/order?${q}`); } // a quote moves no money: one retry is safe
    }
    async function getQuotes(btn) {
      const p = plan(); if (p.error || st.running) return;
      const q = (st.quotes = p.legs.map((l) => ({ ...l, status: "wait" })));
      st.results = null; st.running = true; paintOut();
      try {
        await B.busy(btn, async (step) => {
          for (const [i, l] of q.entries()) {
            if (i) await B.wait(GAP_MS);
            if (st.quotes !== q || !B.alive(root)) return;
            step(`Quoting ${i + 1} of ${q.length}`);
            try { l.o = await order(l); } catch (e) { l.error = e.message; }
            paintOut();
          }
        });
      } finally { st.running = false; refresh(); }
    }
    function buy(btn) {
      const p = plan(); if (p.error || st.running) return;
      st.quotes = null; st.results = p.legs.map((l) => ({ ...l, status: "wait" }));
      run(st.results, btn);
    }
    // Builds one order per leg (with taker), stops before signing if any leg has no transaction,
    // signs all in one prompt, then executes each in order. Never retries a sent leg.
    async function run(legs, btn) {
      if (B.cfg.blocked || st.running || !btn) return;
      if (!window.wallet.address) { await B.connect(); if (!window.wallet.address || !B.alive(root)) return; btn = $r("#bkBuy") || btn; } // connecting repaints the button
      const me = window.wallet.address;
      st.running = true;
      legs.forEach((l) => { l.status = "wait"; l.error = l.sig = l.o = null; });
      paintOut();
      try {
        await B.busy(btn, async (step) => {
          step("Checking balance…");
          await loadFunds(true);
          L.checkFunds(legs.reduce((a, l) => a + l.lamports, 0n), legs.length, st.rent, st.balance);
          let signed = null;
          for (let attempt = 0; attempt < 3 && !signed; attempt++) {
            let builtAt = null;
            for (const [i, l] of legs.entries()) {
              if (i) await B.wait(GAP_MS);
              step(`Building order ${i + 1} of ${legs.length}`);
              let o;
              try { o = await order(l, me); } catch (e) { l.status = "fail"; l.error = e.message; throw new Error(`${sym(l.coin)}: ${e.message} Nothing was signed.`); }
              if (!o.transaction) { l.status = "fail"; l.error = o.problem || "The order came back without a transaction."; throw new Error(`${sym(l.coin)}: ${l.error} Nothing was signed.`); }
              l.o = o; l.status = "ready"; builtAt ??= Date.now();
              paintOut();
            }
            // Show what these fresh orders give before signing them (R6): earlier quotes are not what gets signed.
            const go = await B.confirm({
              title: `Buy ${legs.length} coin${legs.length > 1 ? "s" : ""}?`, ok: "Buy",
              body: legs.map((l) => `<div class="kv"><span>${esc(sym(l.coin))} <span class="muted num">${fmt.sol(l.lamports)} SOL</span></span><span class="num">est. ${est(l.o.outAmount, l.coin.decimals)} · min ${est(l.o.otherAmountThreshold || "0", l.coin.decimals)}</span></div>`).join("")
                + `<div class="note" style="margin-top:8px">${st.slip / 100}% slippage. Approve within about ${Math.max(0, Math.floor((MAX_AGE_MS - (Date.now() - builtAt)) / 1000))} seconds or the orders are rebuilt.</div>`,
            });
            if (!go || !B.alive(root) || window.wallet.address !== me) return;
            step("Approve in your wallet…");
            const s = await window.wallet.signAll(legs.map((l) => l.o.transaction));
            if (Date.now() - builtAt <= MAX_AGE_MS) signed = s;
            else B.toast("The orders expired while waiting for approval. Building fresh ones: approve once more.", "info");
          }
          if (!signed) throw new Error("The orders expired before they were approved. Press Buy basket and approve as soon as your wallet asks.");
          if (window.wallet.address !== me) throw new Error("Your wallet account changed. Nothing was sent. Press Buy basket again.");
          step("Buying…");
          // Sent in order, a beat apart, without waiting for each to land, so later orders don't expire.
          await Promise.all(legs.map(async (l, i) => {
            await B.wait(i * 150);
            l.status = "send"; paintOut();
            try { const r = await B.post("/api/swap/execute", { signedTransaction: signed[i], requestId: l.o.requestId, wallet: me }); l.status = "ok"; l.sig = r.signature; }
            catch (e) { l.status = !e.status || e.status >= 500 ? "unknown" : "fail"; l.error = e.message; l.sig = e.signature || null; } // 5xx or no answer: it may have landed
            paintOut();
          }));
          const ok = legs.filter((l) => l.status === "ok").length;
          B.toast(ok === legs.length ? `Bought all ${ok} coins.` : `${ok} of ${legs.length} bought. The list shows what happened to the rest.`, ok === legs.length ? "ok" : "err");
        });
      } catch (e) { B.fail(e); }
      finally {
        legs.forEach((l) => { if (l.status === "wait" || l.status === "ready" || l.status === "send") l.status = l.status === "send" ? "unknown" : "skip"; });
        st.running = false; paintOut(); loadFunds();
      }
    }

    // ---------- saved ----------
    const savedList = () => (B.store.get("baskets", []) || []).filter((b) => b && typeof b.name === "string" && Array.isArray(b.coins));
    $r("#bkSave").onclick = () => {
      const name = $r("#bkName").value.trim();
      if (!name) return B.toast("Name the basket first.", "err");
      try { L.checkCount(st.coins.length); } catch (e) { return B.toast(e.message, "err"); }
      B.store.set("baskets", [{ name, coins: st.coins, mode: st.mode, pct: st.mode === "custom" ? { ...st.pct } : {} }, ...savedList().filter((b) => b.name !== name)].slice(0, 20));
      $r("#bkName").value = ""; paintSaved(); B.toast(`Saved "${name}".`, "ok");
    };
    $r("#bkSaved").onclick = (e) => {
      const ld = e.target.closest("[data-load]"), dl = e.target.closest("[data-del]"), list = savedList();
      if (ld) { const b = list[+ld.dataset.load]; if (!b) return; st.coins = b.coins.filter((c) => L.isMint(c?.mint)).slice(0, L.MAX_COINS); st.mode = b.mode === "custom" ? "custom" : "equal"; st.pct = { ...(b.pct || {}) }; changed(true); B.toast(`Loaded "${b.name}".`, "ok"); }
      if (dl) { const b = list[+dl.dataset.del]; list.splice(+dl.dataset.del, 1); B.store.set("baskets", list); paintSaved(); if (b) B.toast(`Deleted "${b.name}".`, "info"); }
    };
    $r("#bkLink").onclick = () => {
      if (!st.coins.length) return B.toast("Add coins first, then copy the link.", "err");
      const url = `${location.origin}${location.pathname}#/basket/${st.coins.map((c) => c.mint).join(",")}`;
      (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => B.toast("Link copied.", "ok"), () => B.toast("Couldn't copy. Your browser blocked the clipboard.", "err"));
    };

    // ---------- inputs ----------
    $r("#bkTotal").oninput = (e) => { st.total = e.target.value; changed(false); };
    $r("#bkChips").onclick = (e) => { const b = e.target.closest("[data-amt]"); if (!b) return; st.total = b.dataset.amt; $r("#bkTotal").value = st.total; changed(false); };
    $r("#bkSlip").onclick = (e) => { const b = e.target.closest("[data-s]"); if (!b) return; st.slip = +b.dataset.s; changed(false); };
    $r("#bkMode").onclick = (e) => {
      const b = e.target.closest("[data-m]"); if (!b || b.dataset.m === st.mode) return;
      st.mode = b.dataset.m;
      if (st.mode === "custom") { try { L.checkBps(bpsOf()); } catch { const eq = L.equalBps(st.coins.length); st.coins.forEach((c, i) => (st.pct[c.mint] = L.bpsToPct(eq[i]))); } }
      changed(true);
    };
    $r("#bkList").oninput = (e) => { const m = e.target.dataset.pct; if (!m) return; st.pct[m] = e.target.value; changed(false); };
    $r("#bkList").onclick = (e) => {
      const b = e.target.closest("[data-rm]"); if (!b) return;
      st.coins = st.coins.filter((c) => c.mint !== b.dataset.rm); delete st.pct[b.dataset.rm]; changed(true);
    };
    // Rows in the pickers add to the basket instead of opening the coin page.
    for (const id of ["#bkFound", "#bkTrend"]) $r(id).addEventListener("click", (e) => {
      const r = e.target.closest(".row[data-mint]"); if (!r) return;
      e.stopPropagation();
      if (!st.coins.some((c) => c.mint === r.dataset.mint)) add(st.seen.get(r.dataset.mint) || { mint: r.dataset.mint });
    });
    let qTimer;
    $r("#bkQ").oninput = (e) => {
      const q = e.target.value.trim(); st.found = null; paintPickers(); clearTimeout(qTimer);
      if (q.length >= 2) qTimer = setTimeout(async () => {
        const list = await B.api(`/api/search?q=${encodeURIComponent(q)}`).catch(() => []);
        if (B.alive(root) && $r("#bkQ").value.trim() === q) { st.found = (Array.isArray(list) ? list : []).filter((c) => L.isMint(c?.mint)).slice(0, 6); paintPickers(); }
      }, 250);
    };

    // ---------- start ----------
    const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); st.balance = null; refresh(); loadFunds(); };
    window.addEventListener("wallet", onWallet);
    refresh(true); paintSaved();
    B.config().then(() => refresh());
    loadFunds();
    B.api("/api/feed/trending").then((l) => (st.trending = (Array.isArray(l) ? l : []).filter((c) => L.isMint(c?.mint)).slice(0, 8))).catch(() => (st.trending = false)).finally(() => B.alive(root) && paintPickers());
    if (arg) {
      const mints = L.parseMints(arg);
      history.replaceState(null, "", "#/basket"); // so a reload doesn't add the coin again
      if (!mints.length) B.toast("That link has no coin addresses in it.", "err");
      else addMints(mints.slice(0, L.MAX_COINS), mints.length > 1);
    }
  }
})();
