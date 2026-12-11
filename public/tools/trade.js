// Trade: Swap (also B.swapBox for the coin page) and Portfolio. Jupiter builds each swap through our
// /api/swap/order; the user's wallet signs; /api/swap/execute relays it. Amounts are raw integers (lib/trade.js).
(() => {
  const { $, esc, icon, fmt, api, post, toRaw, alive, avatar, coinRow, skeleton, toast, fail, busy } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SOL = "So11111111111111111111111111111111111111112";
  const SLIPS = [["1%", 100], ["3%", 300], ["10%", 1000], ["Auto", null]];

  // Relay a signed swap. An unknown outcome (5xx with a signature) is settled from that signature before the
  // caller lets the user swap again (MONEY-REVIEW-2 N4). Throws with .signature, and .unknown if still unsettled.
  async function execute(body, checking) {
    try { return await post("/api/swap/execute", body); }
    catch (e) {
      if (!(e.status >= 500 && e.signature)) throw e;
      checking();
      try { return { signature: await B.watch(e.signature) }; }
      catch (w) { throw w.unknown ? w : Object.assign(new Error("That swap didn't go through."), { signature: e.signature }); }
    }
  }

  // Pure maths lives in /lib/trade.js (tested in Node). Loaded here so index.html needs no change.
  let M = window.TradeMath;
  const ready = M ? Promise.resolve() : new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "/lib/trade.js"; s.onload = () => ok((M = window.TradeMath)); s.onerror = () => no(new Error("Couldn't load the trade tools. Reload the page."));
    document.head.append(s);
  });

  // Layout only: colours, fonts and radii come from style.css.
  document.head.insertAdjacentHTML("beforeend", `<style>
    .tr-box .seg{margin-bottom:14px}
    .tr-lh{display:flex;justify-content:space-between;gap:8px}
    .tr-box .field .chips{margin-top:8px}
    .tr-box .chip{min-width:32px}
    .tr-pick{width:100%;text-align:left}
    .tr-coin{margin:-8px -8px 10px}
    .tr-slip{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:0 0 16px}
    .tr-quote{margin:0 0 14px}
    .tr-quote:empty{display:none}
    .tr-quote .notice{margin-top:8px}
    .tr-get{padding:12px 0 8px;border-top:1px solid var(--line)}
    .tr-out{margin-top:2px;font:600 22px/1.3 var(--mono);letter-spacing:-.02em;overflow-wrap:anywhere}
    .tr-out .muted{font-size:15px;font-weight:500;letter-spacing:0}
    .tr-quote .skel{display:inline-block;vertical-align:middle;height:14px;width:88px}
    .tr-get .skel{height:24px;width:160px}
    .tr-amber{color:var(--amber)}
    .tr-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px}
    .tr-pad{width:16px;flex:none}
    .tr-res{margin-bottom:14px}
    .tr-unpriced{margin-top:6px}
    .pf-sum{--pf1:var(--brand);--pf2:color-mix(in srgb,var(--brand) 45%,var(--bg))}
    .pf-sum .card-h{margin-bottom:6px}
    .pf-acts{display:flex;gap:6px}
    .pf-rule{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;margin-top:6px;font-size:13px}
    .pf-tank{display:flex;gap:2px;height:10px;margin-top:18px;border-radius:3px;overflow:hidden}
    .pf-tank i{min-width:3px}
    .pf-key{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:10px;font-size:12px}
    .pf-key>span{display:inline-flex;align-items:center;gap:6px}
    .pf-key i{width:8px;height:8px;border-radius:2px;flex:none}
    .pf-red{display:inline-block;width:3.2em;height:.7em;border-radius:3px;background:var(--line2);vertical-align:middle}
    .big .pf-red{width:3.6em;height:.55em}
    .pf-more{margin-top:10px}
    .pf-more a{text-decoration:underline;text-underline-offset:2px}
    @media (max-width:480px){.pf-rl{display:none}}
    .tr-res .verdict{margin-bottom:8px}
    .tr-res .verdict>div{min-width:0;overflow-wrap:anywhere}
    .tr-res .verdict .icon-btn{margin:-6px -6px 0 auto;flex:none}
    .tr-res .kv>span:last-child{text-align:right;min-width:0;overflow-wrap:anywhere}
    .tr-res .tag{margin-right:4px}
    .tr-res a{text-decoration:underline;text-underline-offset:2px}
    /* a 32px hit area around the 16px box: on a phone a near miss would open the coin page instead */
    .check.tr-chk input{width:32px;height:32px;margin:-8px;border:8px solid transparent;border-radius:12px;background-clip:padding-box;box-shadow:inset 0 0 0 1px var(--line2)}
    .check.tr-chk input:checked{border-color:transparent;background:var(--accent) padding-box;box-shadow:none}
    .check.tr-chk input:focus-visible{outline:3px solid var(--ring);outline-offset:-7px}
  </style>`);

  const notice = (text, kind = "err") => `<div class="notice ${kind}">${icon("circle-alert")}<div>${esc(text)}</div></div>`;
  const kv = (l, r, cls = "num") => `<div class="kv"><span>${l}</span><span class="${cls}">${r}</span></div>`;

  // Keyless Jupiter /order allows 0.5 requests a second: run order calls one at a time, 2.1 s apart.
  // fn returns a promise, or null to skip (a quote that went stale while waiting).
  let gate = Promise.resolve(), lastOrder = 0;
  function paced(fn) {
    const run = gate.then(async () => { const w = lastOrder + 2100 - Date.now(); if (w > 0) await B.wait(w); const p = fn(); if (p) lastOrder = Date.now(); return p; });
    gate = run.catch(() => {});
    return run;
  }
  const order = (q) => api(`/api/swap/order?${new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== ""))}`);

  // SOL (lamports) and every token account of both token programs, decimals from the account data.
  async function balances(owner) {
    const opt = { encoding: "jsonParsed", commitment: "confirmed" };
    const [lamports, ...accts] = await Promise.all([
      B.rpc("getBalance", [owner, { commitment: "confirmed" }]),
      ...M.TOKEN_PROGRAMS.map((programId) => B.rpc("getTokenAccountsByOwner", [owner, { programId }, opt])),
    ]);
    if (!/^\d+$/.test(String(lamports?.value))) throw new Error("Couldn't read your balance.");
    return { sol: String(lamports.value), tokens: M.holdings(...accts) };
  }

  // ---------- swap box ----------
  async function swapBox(el, { mint = null, side = "buy", full = false } = {}) {
    el.innerHTML = `<div class="card">${skeleton(3)}</div>`;
    try { await ready; await B.config(); } catch (e) { el.innerHTML = notice(e.message); return; }
    if (!el.isConnected) return;
    const s = { side, mint, coin: null, bal: null, balErr: false, chipRaw: null, quote: null, qErr: null, seq: 0, t: 0, slip: B.store.get("slip", null) };
    el.innerHTML = `<div class="card tr-box">
      <div class="seg full"><button data-side="buy">Buy</button><button data-side="sell">Sell</button></div>
      ${full ? `<div data-coin></div>` : ""}
      <div data-body ${mint ? "" : "hidden"}>
        <div class="field"><label class="tr-lh" for="trAmt"><span data-unit></span><span class="num" data-bal></span></label>
          <input class="input num" id="trAmt" inputmode="decimal" autocomplete="off" placeholder="0.00">
          <div class="chips" data-chips></div></div>
        <div class="tr-slip"><span class="label">Slippage</span><div class="chips">${SLIPS.map(([l, v]) => `<button class="chip" data-slip="${v ?? ""}">${l}</button>`).join("")}</div></div>
        <div class="tr-quote" data-quote></div>
        <div data-act></div>
      </div></div>`;
    const amt = $("#trAmt", el), live = () => el.isConnected;
    const sym = () => s.coin?.symbol || fmt.short(s.mint);
    const held = () => s.bal?.tokens.get(s.mint) || null;
    const balanceRaw = () => (s.side === "buy" ? s.bal?.sol : held()?.raw) ?? null;
    const amountRaw = () => {
      if (s.chipRaw) return s.chipRaw;
      const d = s.side === "buy" ? 9 : held()?.decimals;
      return d == null ? null : toRaw(amt.value, d);
    };
    const over = (raw) => { const b = balanceRaw(); return !!(raw && b != null && M.tooMuch(raw, b)); };
    const key = () => [s.side, s.mint, amountRaw(), s.slip, wallet.address].join("|");
    const params = (raw) => ({
      inputMint: s.side === "buy" ? SOL : s.mint, outputMint: s.side === "buy" ? s.mint : SOL, amount: raw,
      taker: wallet.address && !B.cfg.blocked ? wallet.address : null, slippageBps: s.slip,
    });

    function paintSide() {
      el.querySelectorAll("[data-side]").forEach((b) => b.classList.toggle("on", b.dataset.side === s.side));
      el.querySelectorAll("[data-slip]").forEach((b) => b.classList.toggle("on", String(b.dataset.slip) === String(s.slip ?? "")));
      $("[data-chips]", el).innerHTML = s.side === "buy"
        ? ["0.1", "0.5", "1"].map((v) => `<button class="chip" data-sol="${v}">${v}</button>`).join("") + `<button class="chip" data-max>Max</button>`
        : [25, 50, 100].map((p) => `<button class="chip" data-pct="${p}">${p}%</button>`).join("");
      paintBal();
    }
    function paintBal() {
      $("[data-unit]", el).textContent = s.side === "buy" ? "Amount in SOL" : `Amount in ${sym()}`;
      const h = held();
      $("[data-bal]", el).textContent = !wallet.address ? "" : s.balErr ? "Balance unavailable" : !s.bal ? "Balance …"
        : s.side === "buy" ? `Balance ${fmt.sol(s.bal.sol)} SOL` : h ? `Balance ${M.units(h.raw, h.decimals)}` : "None held";
    }
    function paintQuote() {
      const q = $("[data-quote]", el), raw = amountRaw();
      if (!s.mint) return (q.innerHTML = "");
      if (!raw) {
        q.innerHTML = s.side === "sell" && !wallet.address ? `<p class="note">Connect a wallet to sell.</p>`
          : s.side === "sell" && s.bal && !held() ? `<p class="note">This wallet doesn't hold ${esc(sym())}.</p>`
          : amt.value.trim() ?`<p class="note">Enter an amount like 0.5.</p>` : "";
        return;
      }
      if (over(raw)) return (q.innerHTML = notice("That's more than your wallet holds."));
      if (s.qErr) return (q.innerHTML = notice(s.qErr));
      const o = s.quote;
      // The answer first, then the detail. While quoting, the same rows hold skeletons so nothing jumps.
      const get = (out, rows) => `<div class="tr-get"><span class="label">You get</span><div class="tr-out num">${out}</div></div>${rows}`;
      const sk = `<span class="skel"></span>`;
      if (!o) return (q.innerHTML = get(sk, kv("Minimum received", sk, "") + kv("Price impact", sk, "") + kv("Route", sk, "")));
      const outDec = s.side === "buy" ? (held()?.decimals ?? s.coin?.decimals) : 9, outSym = s.side === "buy" ? sym() : "SOL";
      q.innerHTML = get(`${M.units(o.outAmount, outDec, Math.min(outDec, 6))} <span class="muted">${esc(outSym)}</span>`,
        // Auto slippage without a wallet: Jupiter sets the floor only once it knows the taker, so the quote's minimum equals its output.
        kv("Minimum received", s.slip == null && !params(raw).taker ? `<span class="muted">Set when you swap</span>` : esc(M.minReceived(o.otherAmountThreshold, outDec, outSym)), s.slip == null && !params(raw).taker ? "" : "num")
        + kv("Price impact", `<span class="${o.impact > 5 ? "tr-amber" : ""}">${o.impact < 0.01 ? "&lt;0.01" : o.impact.toFixed(2)}%</span>`)
        + kv("Route", esc(o.route?.length ? o.route.join(", ") : o.router || "Jupiter"))
        + (B.cfg.feeOn && o.ourFeeBps > 0 ? kv("Fee", `${o.ourFeeBps / 100}%`) : ""))
        + (o.problem ? notice(o.problem) : "");
    }
    function paintAct() {
      const a = $("[data-act]", el);
      if (B.cfg.blocked) return (a.innerHTML = B.blockedNotice());
      if (!wallet.address) { a.innerHTML = `<button class="btn btn-wide">${icon("wallet")}Connect wallet</button>`; a.firstChild.onclick = B.connect; return; }
      if (a.querySelector("[data-busy]")) return;
      const raw = amountRaw();
      a.innerHTML = `<button class="btn btn-wide ${s.side === "buy" ? "btn-buy" : "btn-sell"}" ${raw && !over(raw) ? "" : "disabled"}>${s.side === "buy" ? "Buy" : "Sell"} ${esc(sym())}</button>`;
      a.firstChild.onclick = () => go(a.firstChild);
    }
    const paint = () => { if (live()) { paintBal(); paintQuote(); paintAct(); } };

    function requote() {
      clearTimeout(s.t); const my = ++s.seq; s.quote = null; s.qErr = null;
      const raw = amountRaw();
      paint();
      if (!s.mint || !raw || over(raw)) return;
      s.t = setTimeout(async () => {
        const k = key();
        try {
          const o = await paced(() => (my === s.seq && live() ? order(params(raw)) : null));
          if (!o || my !== s.seq) return;
          s.quote = { ...o, key: k, at: Date.now() };
        } catch (e) { if (my !== s.seq) return; s.qErr = e.message; }
        paint();
      }, 400);
    }
    async function loadBal() {
      s.bal = null; s.balErr = false; paint();
      const a = wallet.address; if (!a) return;
      try { const b = await balances(a); if (a === wallet.address) s.bal = b; } catch { s.balErr = true; }
      paint();
    }

    function go(btn) {
      busy(btn, async (step) => {
        const raw = amountRaw();
        if (!raw) throw new Error(s.side === "sell" && !held() ? `This wallet doesn't hold ${sym()}.` : "Enter an amount.");
        const bal = balanceRaw();
        if (bal == null) throw new Error("Couldn't read your balance. Reload and try again.");
        if (M.tooMuch(raw, bal)) throw new Error("That's more than your wallet holds.");
        let o = s.quote;
        // A quote older than 25 s, or for other inputs, is rebuilt: the transaction inside it expires.
        if (!o || o.key !== key() || Date.now() - o.at > 25_000 || !o.transaction) {
          const shown = o && o.key === key() ? o.otherAmountThreshold : null;
          step("Getting a quote…"); o = await paced(() => order(params(raw)));
          // Never sign a price worse than the one on screen. The finally below requotes, so the user sees the new one.
          if (o.transaction && !M.keepsShownMin(shown, o.otherAmountThreshold)) {
            throw new Error(shown ? "The price moved since your quote. Check the new one and press again." : "Check the quote, then press again.");
          }
        }
        if (!o.transaction) throw new Error(o.problem || "The swap couldn't be built right now. Try again.");
        step("Approve in your wallet…");
        const [signed] = await wallet.signAll([o.transaction]);
        step(s.side === "buy" ? "Buying…" : "Selling…");
        const r = await execute({ signedTransaction: signed, requestId: o.requestId, wallet: wallet.address }, () => step("Checking your last swap…"));
        toast(s.side === "buy" ? `Bought ${sym()}.` : `Sold ${sym()}.`, "ok", r.signature ? { href: B.solscan(r.signature), text: "View on Solscan" } : null);
        amt.value = ""; s.chipRaw = null;
      }).catch(fail).finally(() => { if (live()) { loadBal(); requote(); } });
    }

    // events
    el.querySelectorAll("[data-side]").forEach((b) => (b.onclick = () => { if (s.side === b.dataset.side) return; s.side = b.dataset.side; amt.value = ""; s.chipRaw = null; paintSide(); requote(); }));
    el.querySelectorAll("[data-slip]").forEach((b) => (b.onclick = () => { s.slip = b.dataset.slip ? Number(b.dataset.slip) : null; B.store.set("slip", s.slip); paintSide(); requote(); }));
    amt.addEventListener("input", () => { s.chipRaw = null; el.querySelectorAll("[data-chips] .chip").forEach((c) => c.classList.remove("on")); requote(); });
    $("[data-chips]", el).onclick = (e) => {
      const c = e.target.closest(".chip"); if (!c) return;
      let raw = null, dec = 9;
      if (c.dataset.sol) { amt.value = c.dataset.sol; s.chipRaw = null; }
      else if (!wallet.address) return toast("Connect a wallet first.", "info");
      else if (!s.bal) return toast("Your balance is still loading.", "info");
      else if (c.dataset.max != null) { raw = M.maxSol(s.bal.sol); if (!raw) return toast("Your wallet needs more than 0.01 SOL to buy. That much stays for network fees.", "err"); }
      else { const h = held(); if (!h) return toast(`This wallet doesn't hold ${sym()}.`, "err"); raw = M.pctOf(h.raw, c.dataset.pct); dec = h.decimals; if (raw === "0") return toast("That's less than the smallest unit of this coin.", "err"); }
      if (raw) { s.chipRaw = raw; amt.value = M.exact(raw, dec); }
      el.querySelectorAll("[data-chips] .chip").forEach((x) => x.classList.toggle("on", x === c));
      requote();
    };
    const onWallet = () => { if (!live()) return window.removeEventListener("wallet", onWallet); s.chipRaw = null; amt.value = ""; loadBal(); requote(); };
    window.addEventListener("wallet", onWallet);

    // coin: picker (full page, no mint), chosen coin row (full page), nothing extra on the coin page
    const coinEl = $("[data-coin]", el);
    if (full && !mint) {
      coinEl.innerHTML = `<div class="field"><label for="trQ">Coin</label><input class="input" id="trQ" placeholder="Name, ticker or address" autocomplete="off"></div><div data-res><div class="empty">Coins that match your search appear here.</div></div>`;
      const q = $("#trQ", el), res = $("[data-res]", el); let t;
      q.addEventListener("input", () => {
        clearTimeout(t); const v = q.value.trim();
        if (v.length < 2) return (res.innerHTML = `<div class="empty">Coins that match your search appear here.</div>`);
        res.innerHTML = skeleton(3);
        t = setTimeout(async () => {
          let list;
          try { list = ADDR.test(v) ? [await api(`/api/coin/${v}`)].map((c) => ({ mint: v, ...c })) : await api(`/api/search?q=${encodeURIComponent(v)}`); }
          catch (e) { list = e.status === 404 ? [] : null; }
          if (!live() || q.value.trim() !== v) return;
          res.innerHTML = list == null ? `<div class="empty">Search isn't answering. Try again in a moment.</div>`
            : !list.length ? `<div class="empty">${ADDR.test(v) ? "No coin at that address. If it's a wallet, paste the coin's address instead." : `No coins match "${esc(v)}".`}</div>`
            : `<div class="rows">${list.slice(0, 8).map((c) => `<button class="row tr-pick" data-pick="${esc(c.mint)}">${avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || c.symbol)}</div><div class="row-sub">${esc(c.symbol || "")}</div></div><div class="row-r"><span class="num">${fmt.usd(c.mcap)}</span></div></button>`).join("")}</div>`;
          res.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => (location.hash = `#/swap/${b.dataset.pick}${s.side === "sell" ? "/sell" : ""}`)));
        }, 250);
      });
      paintSide(); paintAct();
      return;
    }
    if (coinEl) coinEl.innerHTML = `<div class="tr-coin">${skeleton(1)}</div>`;
    paintSide(); paint(); loadBal();
    try { s.coin = await api(`/api/coin/${mint}`); } catch { s.coin = null; }
    if (!live()) return;
    if (coinEl) {
      const change = `<a class="btn btn-ghost btn-sm row-act" href="#/swap">Change</a>`;
      coinEl.innerHTML = `<div class="tr-coin rows">${s.coin ? coinRow({ mint, ...s.coin }, { action: change }) : `<div class="row">${avatar(null)}<div class="row-main"><div class="row-name mono">${esc(fmt.short(mint))}</div><div class="row-sub">No details for this coin</div></div>${change}</div>`}</div>`;
    }
    paint();
  }

  B.tool({
    id: "swap", group: "Trade", title: "Swap", desc: "Buy or sell any Solana token", icon: "repeat", order: 10,
    render(root, arg) {
      const [m, side] = String(arg || "").split("/");
      root.innerHTML = `<h1 class="page-h">Swap</h1><p class="page-sub">Buy or sell any Solana token. Jupiter finds the route and your wallet signs.</p><div class="tool-narrow" data-wrap></div>`;
      swapBox($("[data-wrap]", root), { mint: ADDR.test(m || "") ? m : null, side: side === "sell" ? "sell" : "buy", full: true });
    },
  });
  // Compact box for the coin page (#/coin/<mint>).
  B.swapBox = (el, { mint, side } = {}) => swapBox(el, { mint, side, full: false });

  // A wallet's SOL and coins → { prices, metas }. Jupiter allows about one price call a second without a key, so a wallet
  // of thousands of airdropped coins can't be priced 50 at a time: past 150 coins, Helius says which have a price first.
  const groupsOf = (ids, path) => M.inGroups(ids, 50, (g) => api(`${path}?ids=${g.join(",")}`));
  B.walletPrices = async (owner, all) => {
    await ready;
    const named = async (ids) => new Map((await groupsOf(ids, "/api/tokens")).flat().map((c) => [c.mint, c]));
    const priced = async (ids) => Object.assign({}, ...(await groupsOf(ids, "/api/prices")));
    if (all.length <= 150) { const [metas, prices] = await Promise.all([named(all), priced(all)]); return { metas, prices }; }
    const hint = await api(`/api/wallet/priced?address=${owner}`).catch(() => null);
    if (!hint) { const prices = await priced(all); return { prices, metas: await named(all.filter((m) => prices[m])) }; }
    const held = new Set(all), ids = [SOL, ...hint.coins.map((c) => c.mint).filter((m) => m !== SOL && held.has(m))];
    const [prices, sol] = await Promise.all([priced(ids), named([SOL])]);
    return { prices, metas: new Map([...hint.coins.map((c) => [c.mint, c]), ...sol]) };
  };

  // ---------- portfolio ----------
  const MAX_SELL = 10; // orders are quoted 2.1 s apart and expire in about a minute, so batches stay small

  B.tool({
    id: "portfolio", group: "Trade", title: "Portfolio", desc: "Your coins, values and one-click sells", icon: "wallet", order: 30,
    async render(root) {
      root.innerHTML = `<h1 class="page-h">Portfolio</h1><p class="page-sub">Every coin in your wallet and what it's worth. Sell one, or several in one approval.</p><div class="portfolio-wrap"><div data-res></div><div data-box></div></div>`;
      const box = $("[data-box]", root), resEl = $("[data-res]", root);
      const onWallet = () => { window.removeEventListener("wallet", onWallet); if (alive(root)) B.render(); };
      window.addEventListener("wallet", onWallet);
      const owner = B.needWallet(box, "see your coins");
      if (!owner) return;
      box.innerHTML = `<div class="card">${skeleton(6)}</div>`;
      try { await ready; await B.config(); } catch (e) { box.innerHTML = notice(e.message); return; }
      let rows = [], metas = new Map(), acts = null, tab = "bal", hide = B.store.get("pf-hide", false);
      const selected = new Set();
      // Hidden figures become a grey bar, as on Confidential's portfolio.
      const fig = (h) => (hide ? `<span class="pf-red" aria-label="Hidden"></span>` : h);
      const share = (n) => (n < 1 ? "<1%" : Math.round(n) + "%");

      async function load() {
        box.innerHTML = `<div class="card">${skeleton(6)}</div>`;
        let sol, prices;
        try {
          const b = await balances(owner);
          sol = b.sol;
          rows = [...b.tokens].filter(([, h]) => h.raw !== "0").map(([mint, h]) => ({ mint, ...h }));
          ({ metas, prices } = await B.walletPrices(owner, [SOL, ...rows.map((r) => r.mint).filter((m) => m !== SOL)]));
        } catch (e) {
          if (!alive(root)) return;
          box.innerHTML = `<div class="card"><div class="empty">${esc(e.message)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`;
          $("[data-retry]", box).onclick = load;
          return;
        }
        if (!alive(root)) return;
        last = { sol, prices };
        paint();
      }
      let last = null;
      function paint() {
        if (!last || !alive(root)) return;
        const { sol, prices } = last;
        // USD values are display only (floats are fine here; nothing below reaches a transaction).
        const usdOf = (raw, dec, mint) => { const p = prices[mint]?.usd; return p == null ? null : (Number(raw) / 10 ** dec) * p; };
        for (const r of rows) { r.meta = metas.get(r.mint); r.usd = usdOf(r.raw, r.decimals, r.mint); r.name = r.meta?.name || r.meta?.symbol || fmt.short(r.mint); r.sellable = !r.frozen && r.mint !== SOL; }
        rows.sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.name.localeCompare(b.name));
        const solUsd = usdOf(sol, 9, SOL);
        const total = rows.reduce((a, r) => a + (r.usd ?? 0), solUsd ?? 0);
        const unpriced = rows.filter((r) => r.usd == null).length;
        const blocked = B.cfg.blocked;
        for (const m of [...selected]) if (!rows.some((r) => r.mint === m && r.sellable)) selected.delete(m);

        const pctOf = (u) => (total > 0 && u > 0 ? (u / total) * 100 : 0);
        const row = (r) => `<div class="row" data-mint="${esc(r.mint)}">
          ${r.sellable && !blocked ? `<span class="check tr-chk"><input type="checkbox" data-sel="${esc(r.mint)}" aria-label="Select ${esc(r.name)}" ${selected.has(r.mint) ? "checked" : ""}></span>` : `<span class="tr-pad"></span>`}
          ${avatar(r.meta)}<div class="row-main"><div class="row-name">${esc(r.name)}</div><div class="row-sub num">${fig(`${M.units(r.raw, r.decimals)} ${esc(r.meta?.symbol || "")}`)}</div></div>
          <div class="row-r"><span class="num">${r.usd == null ? "–" : fig(fmt.usd(r.usd))}</span>${pctOf(r.usd) >= 1 ? `<span class="row-sub num">${share(pctOf(r.usd))}</span>` : ""}</div>
          ${r.frozen ? `<span class="row-act tag warn" title="The coin's issuer froze this account, so it can't be sold">Frozen</span>` : r.sellable && !blocked ? `<a class="btn btn-ghost btn-sm row-act" href="#/swap/${esc(r.mint)}/sell">Sell</a>` : ""}</div>`;
        // The bar: SOL and up to six coins of 1% or more as layers, two purples in turn, the rest as Other.
        const parts = [{ name: "SOL", usd: solUsd }, ...rows].filter((x) => x.usd > 0).sort((x, y) => y.usd - x.usd);
        const big = parts.filter((x) => pctOf(x.usd) >= 1).slice(0, 6), rest = total - big.reduce((n, x) => n + x.usd, 0);
        const layers = [...big.map((x, i) => ({ name: x.name, usd: x.usd, tint: i % 2 ? "var(--pf2)" : "var(--pf1)" })), ...(pctOf(rest) >= 1 ? [{ name: "Other", usd: rest, tint: "var(--line2)" }] : [])];
        const solPx = prices[SOL]?.usd;
        box.innerHTML = `
          <div class="card pf-sum"><div class="card-h"><h2>Total value</h2><div class="pf-acts">
              <button class="btn btn-ghost btn-sm" data-hide aria-pressed="${hide}">${icon(hide ? "eye" : "eye-off")}${hide ? "Show figures" : "Hide figures"}</button>
              <button class="btn btn-ghost btn-sm" data-reload aria-label="Refresh">${icon("refresh-cw")}<span class="pf-rl">Refresh</span></button></div></div>
            <div class="big">${fig(total > 0 ? fmt.usd(total) : "$0")}</div>
            <div class="pf-rule muted">${solPx && total > 0 ? `${fig(`≈ ${(total / solPx).toFixed(2)} SOL`)} · ` : ""}${rows.length + 1} ${rows.length ? "coins" : "coin"} · ${B.copyBtn(owner)}</div>
            ${layers.length && !hide ? `<div class="pf-tank" aria-hidden="true">${layers.map((l) => `<i style="flex:${pctOf(l.usd).toFixed(3)} 1 0;background:${l.tint}"></i>`).join("")}</div>
              <div class="pf-key">${layers.map((l) => `<span><i style="background:${l.tint}"></i>${esc(l.name)} <span class="num muted">${share(pctOf(l.usd))}</span></span>`).join("")}</div>` : ""}
            ${unpriced ? `<p class="note tr-unpriced">${unpriced} ${unpriced === 1 ? "coin has" : "coins have"} no price yet and ${unpriced === 1 ? "isn't" : "aren't"} counted.</p>` : ""}</div>
          <div class="card">
            <div class="tr-bar"><div class="seg" role="tablist" aria-label="Portfolio"><button role="tab" data-tab="bal" aria-selected="${tab === "bal"}" class="${tab === "bal" ? "on" : ""}">Balances</button><button role="tab" data-tab="act" aria-selected="${tab === "act"}" class="${tab === "act" ? "on" : ""}">Activity</button></div>
              ${tab === "bal" && rows.length && !blocked ? `<button class="btn btn-sm" data-sellsel disabled>Sell selected</button>` : ""}</div>
            <div data-pane></div>
          </div>`;
        $("[data-reload]", box).onclick = () => { acts = null; load(); };
        $("[data-hide]", box).onclick = () => { hide = !hide; B.store.set("pf-hide", hide); paint(); };
        box.querySelectorAll("[data-tab]").forEach((t) => (t.onclick = () => { tab = t.dataset.tab; paint(); }));
        const pane = $("[data-pane]", box);
        if (tab === "act") return paintActs(pane);
        pane.innerHTML = `${blocked ? B.blockedNotice() : ""}
            <div class="rows">
              <div class="row"><span class="tr-pad"></span>${avatar(metas.get(SOL))}<div class="row-main"><div class="row-name">SOL</div><div class="row-sub num">${fig(`${fmt.sol(sol)} SOL`)}</div></div><div class="row-r"><span class="num">${solUsd == null ? "–" : fig(fmt.usd(solUsd))}</span>${pctOf(solUsd) >= 1 ? `<span class="row-sub num">${share(pctOf(solUsd))}</span>` : ""}</div></div>
              ${rows.map(row).join("")}
            </div>
            ${rows.length ? "" : `<div class="empty">No coins in this wallet yet. Coins you buy show up here with their value.</div>`}`;
        const sellBtn = $("[data-sellsel]", box);
        const paintSel = () => { if (!sellBtn) return; sellBtn.disabled = !selected.size; sellBtn.textContent = selected.size ? `Sell selected (${selected.size})` : "Sell selected"; };
        box.querySelectorAll("[data-sel]").forEach((c) => (c.onchange = () => { c.checked ? selected.add(c.dataset.sel) : selected.delete(c.dataset.sel); paintSel(); }));
        if (sellBtn) sellBtn.onclick = () => sellSelected(sellBtn);
        paintSel();
      }

      // Activity: the wallet's last 10 swaps (Helius, one call), newest first.
      async function paintActs(pane) {
        if (!acts) {
          pane.innerHTML = skeleton(5);
          try {
            const d = await api(`/api/wallet/swaps?address=${owner}&n=10`);
            const need = [...new Set(d.swaps.map((x) => x.mint))].filter((m) => !metas.has(m));
            if (need.length) (await api(`/api/tokens?ids=${need.slice(0, 50).join(",")}`).catch(() => [])).forEach((c) => metas.set(c.mint, c));
            acts = d.swaps;
          } catch (e) { acts = { error: e.message }; }
          if (!alive(root) || tab !== "act" || !pane.isConnected) return;
        }
        if (acts.error) {
          pane.innerHTML = `<div class="empty">${esc(acts.error)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div>`;
          $("[data-retry]", pane).onclick = () => { acts = null; paintActs(pane); };
          return;
        }
        pane.innerHTML = acts.length ? `<div class="rows">${acts.map((x) => {
            const c = metas.get(x.mint), buy = x.side === "buy", name = c?.name || c?.symbol || fmt.short(x.mint);
            return `<div class="row" data-mint="${esc(x.mint)}">${avatar(c)}<div class="row-main"><div class="row-name">${esc(name)}</div><div class="row-sub"><span class="${buy ? "up" : "down"}">${buy ? "Bought" : "Sold"}</span>${x.time ? ` · ${fmt.ago(new Date(x.time * 1000).toISOString())} ago` : ""}</div></div>
              <div class="row-r"><span class="num">${fig(`${buy ? "−" : "+"}${fmt.sol(x.lamports)} SOL`)}</span></div>
              <a class="icon-btn row-act" href="${esc(B.solscan(x.sig))}" target="_blank" rel="noopener" aria-label="View on Solscan" title="View on Solscan">${icon("external-link")}</a></div>`;
          }).join("")}</div><p class="note pf-more">Your last swaps for SOL. Profit per coin is in <a href="#/pnl-card">PnL card</a>.</p>`
          : `<div class="empty">No swaps for SOL in this wallet yet.</div>`;
      }

      function sellSelected(btn) {
        const picked = rows.filter((r) => selected.has(r.mint) && r.sellable);
        if (!picked.length) return;
        if (picked.length > MAX_SELL) return toast(`Select up to ${MAX_SELL} coins at a time.`, "err");
        busy(btn, async (step) => {
          const ok = [], failed = [];
          for (const [i, r] of picked.entries()) {
            step(`Quoting ${i + 1} of ${picked.length}`);
            try {
              const o = await paced(() => order({ inputMint: r.mint, outputMint: SOL, amount: r.raw, taker: owner }));
              if (!o.transaction) throw new Error(o.problem || "Couldn't build this sale.");
              ok.push({ r, o });
            } catch (e) { failed.push({ r, error: e.message }); }
            if (!alive(root)) return;
          }
          if (!ok.length) return showResults([], failed);
          const expected = M.sum(ok.map((x) => x.o.outAmount));
          const floor = ok.every((x) => /^\d+$/.test(x.o.otherAmountThreshold)) ? `${fmt.sol(M.sum(ok.map((x) => x.o.otherAmountThreshold)))} SOL` : "–";
          const n = ok.length, plural = n === 1 ? "" : "s";
          const body = ok.map((x) => kv(esc(x.r.name), `${fmt.sol(x.o.outAmount)} SOL`)).join("")
            + `<div class="sep"></div>${kv("You get about", `${fmt.sol(expected)} SOL`)}${kv("At least", floor)}`
            + (B.cfg.feeOn && ok[0].o.ourFeeBps > 0 ? kv("Fee", `${ok[0].o.ourFeeBps / 100}%`) : "")
            + (failed.length ? `<p class="note">Left out, can't be sold right now: ${failed.map((f) => esc(f.r.name)).join(", ")}.</p>` : "")
            + `<p class="note">Each coin is sold in full. Your wallet asks once for ${n} transaction${plural}.</p>`;
          if (!(await B.confirm({ title: `Sell ${n} coin${plural}?`, body, ok: `Sell ${n}` }))) return;
          step("Approve in your wallet…");
          const signed = await wallet.signAll(ok.map((x) => x.o.transaction));
          const done = [];
          for (const [i, x] of ok.entries()) {
            step(`Selling ${i + 1} of ${n}`);
            try { const r = await execute({ signedTransaction: signed[i], requestId: x.o.requestId, wallet: owner }, () => step(`Checking sale ${i + 1} of ${n}…`)); done.push({ r: x.r, sig: r.signature }); }
            catch (e) { done.push({ r: x.r, error: e.message, sig: e.signature || null, unknown: !!e.unknown }); }
          }
          const sold = done.filter((d) => d.sig && !d.error).length;
          toast(`Sold ${sold} of ${n}.`, sold === n ? "ok" : "info");
          for (const d of done) if (d.sig && !d.error) selected.delete(d.r.mint);
          showResults(done, failed);
        }).catch(fail).finally(() => { if (alive(root)) load(); });
      }

      function showResults(done, failed) {
        if (!alive(root)) return;
        // The answer first (what sold, what needs a look), then one line per coin.
        const all = [...done, ...failed], sold = done.filter((d) => d.sig && !d.error).length, unsure = done.filter((d) => d.unknown).length;
        const v = sold === all.length ? ["ok", "check", sold === 1 ? `Sold ${all[0].r.name}` : `Sold all ${sold} coins`, ""]
          : unsure ? ["warn", "circle-alert", `${unsure} not confirmed yet`, "They may still land. Check your wallet before selling them again."]
          : sold ? ["warn", "circle-alert", `Sold ${sold} of ${all.length}`, ""]
          : ["err", "circle-alert", "Nothing was sold", ""];
        const view = (d) => (d.sig ? ` <a href="${esc(B.solscan(d.sig))}" target="_blank" rel="noopener">Solscan</a>` : "");
        const line = (d) => kv(esc(d.r.name), d.sig && !d.error ? `<span class="tag ok">Sold</span>${view(d)}`
          : d.unknown ? `<span class="tag warn">Not confirmed</span>${view(d)}`
          : `<span class="tag err">Failed</span><span class="muted">${esc(d.error)}</span>${view(d)}`, "");
        resEl.innerHTML = `<div class="card tr-res"><div class="verdict ${v[0]}">${icon(v[1])}<div><h3>${esc(v[2])}</h3>${v[3] ? `<p>${v[3]}</p>` : ""}</div><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>${all.map(line).join("")}</div>`;
        $("[data-close]", resEl).onclick = () => (resEl.innerHTML = "");
      }

      load();
    },
  });
})();
