// App core: tool registry, router, sidebar, Ctrl+K palette, pins and recents, toasts, dialogs, formatting.
// Each tool file calls B.tool({...}); see the contract at B.tool below.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (n, cls = "") => `<span class="i ${cls}">${(window.ICONS || {})[n] ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>` : ""}</span>`;
  const paintIcons = (root = document) => root.querySelectorAll("[data-i]").forEach((el) => { el.outerHTML = icon(el.dataset.i, el.className.split(" ").filter((c) => c && c !== "i").join(" ")); });

  // ---------- formatting ----------
  const compact = (n, d = 1) => { if (n == null || !isFinite(n)) return "–"; const a = Math.abs(n); for (const [v, s] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]]) if (a >= v) return (n / v).toFixed(d).replace(/\.0+$/, "") + s; return n < 10 && n % 1 ? n.toFixed(2) : String(Math.round(n)); };
  const fmt = {
    usd: (n) => (n == null || !isFinite(n) ? "–" : "$" + compact(n)),
    // $0.0₅123 style for tiny prices (z = zeros after the point).
    price: (n) => { if (n == null || !isFinite(n) || n <= 0) return "–"; if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); const z = -Math.floor(Math.log10(n)) - 1; return z >= 4 ? "$0.0" + String(z).split("").map((d) => "₀₁₂₃₄₅₆₇₈₉"[d]).join("") + String(Math.floor(n * 10 ** (z + 3))) : "$" + n.toPrecision(3); },
    pct: (n) => (n == null || !isFinite(n) ? "" : Math.abs(n) < 0.05 ? `<span class="num muted">0%</span>` : `<span class="num ${n >= 0 ? "up" : "down"}">${n >= 0 ? "+" : ""}${Math.abs(n) >= 100 ? Math.round(n) : n.toFixed(1)}%</span>`),
    num: compact,
    // lamports (string|bigint|number) → "1.2345" SOL text; never rounds up.
    sol: (lamports, dp = 4) => units(lamports, 9, dp),
    units: (raw, decimals, dp = 4) => units(raw, decimals, dp),
    short: (a) => (a ? a.slice(0, 4) + "…" + a.slice(-4) : ""),
    ago: (iso) => { if (!iso) return ""; const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return Math.max(1, Math.floor(s)) + "s"; if (s < 3600) return Math.floor(s / 60) + "m"; if (s < 86400) return Math.floor(s / 3600) + "h"; return Math.floor(s / 86400) + "d"; },
  };
  function units(raw, decimals, dp) {
    let v; try { v = BigInt(String(raw).split(".")[0]); } catch { return "–"; }
    const neg = v < 0n; if (neg) v = -v;
    const base = 10n ** BigInt(decimals), whole = v / base;
    let frac = (v % base).toString().padStart(decimals, "0").slice(0, dp).replace(/0+$/, "");
    return (neg ? "-" : "") + whole.toLocaleString("en-US") + (frac ? "." + frac : "");
  }
  // "1.5" + decimals → raw integer string, truncating extra digits (never rounds up). null if invalid.
  function toRaw(text, decimals) {
    const t = String(text ?? "").trim().replace(/,/g, "");
    if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
    const [w, f = ""] = t.split(".");
    const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
    return raw > 0n ? raw.toString() : null;
  }

  // ---------- network ----------
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || "Something went wrong. Try again."); e.status = res.status; if (data.signature) e.signature = data.signature; throw e; }
    return data;
  }
  const post = (path, b) => api(path, { method: "POST", body: JSON.stringify(b || {}) });
  const rpc = async (method, params = []) => (await post("/api/rpc", { method, params })).result;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Send a wallet-signed transaction through our RPC proxy and wait for "confirmed". Returns the signature.
  // The signature is read from the signed bytes first, so an unanswered send can still be tracked on chain.
  // b64 = null only watches `known` (B.watch). Every throw carries .signature; .unknown = still no answer after
  // about 70 s (never show that as a failure to retry); without it the tx was refused or landed and reverted.
  async function sendSigned(b64, onStep = () => {}, known = null) {
    let sig = known;
    if (b64) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).subarray(1, 65); // byte 0 = signature count
      let n = 0n; sig = ""; for (const b of bytes) n = n * 256n + BigInt(b);
      while (n > 0n) { sig = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[Number(n % 58n)] + sig; n /= 58n; }
      for (const b of bytes) { if (b) break; sig = "1" + sig; }
      onStep("Sending…");
      try { await rpc("sendTransaction", [b64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }]); }
      // A 4xx is Solana's preflight (or our limiter) refusing it before broadcast: definite, unless it says the tx
      // already landed (MONEY-REVIEW-2 N1). Anything else may have landed.
      catch (e) { if (e.status >= 400 && e.status < 500 && !/already been processed/i.test(e.message)) throw Object.assign(e, { signature: sig }); }
    }
    onStep("Confirming…");
    for (let i = 0; i < 45; i++) {
      await wait(1500);
      const st = (await rpc("getSignatureStatuses", [[sig]]).catch(() => null))?.value?.[0];
      // An error is final only at confirmed or finalized; one seen at processed can still change.
      if (!st || (st.confirmationStatus !== "confirmed" && st.confirmationStatus !== "finalized")) continue;
      if (st.err) throw Object.assign(new Error("Solana refused the transaction."), { signature: sig });
      return sig;
    }
    throw Object.assign(new Error("Not confirmed yet. Check your wallet's activity before trying again."), { signature: sig, unknown: true });
  }
  const watch = (sig, onStep) => sendSigned(null, onStep, sig);
  const solscan = (sig) => `https://solscan.io/tx/${sig}`;

  // ---------- toasts and dialogs ----------
  function toast(text, kind = "info", link) {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.innerHTML = icon(kind === "ok" ? "check" : kind === "err" ? "circle-alert" : "info") + `<div>${esc(text)}${link ? ` <a href="${esc(link.href)}" target="_blank" rel="noopener">${esc(link.text)}</a>` : ""}</div>`;
    $("#toasts").append(el);
    setTimeout(() => el.remove(), kind === "err" ? 7000 : 4500);
  }
  function confirmDialog({ title, body, ok = "Confirm", cancel = "Cancel", typed = null, danger = false, quiet = false }) {
    return new Promise((resolve) => {
      const d = $("#dialog");
      d.innerHTML = `<div class="dialog-box" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><p>${body}</p>${typed ? `<div class="field"><label>Type <b>${esc(typed)}</b> to confirm</label><input class="input" id="dlgType" autocomplete="off"></div>` : ""}<div class="dialog-actions">${cancel ? `<button class="btn btn-ghost" data-x>${esc(cancel)}</button>` : ""}<button class="btn${danger ? " btn-danger" : ""}${quiet ? " btn-ghost" : ""}" data-ok ${typed ? "disabled" : ""}>${esc(ok)}</button></div></div>`;
      d.hidden = false;
      const okBtn = $("[data-ok]", d), done = (v) => { d.hidden = true; d.innerHTML = ""; document.removeEventListener("keydown", onKey); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") done(false); };
      document.addEventListener("keydown", onKey);
      if (typed) $("#dlgType", d).addEventListener("input", (e) => (okBtn.disabled = e.target.value.trim() !== typed));
      okBtn.onclick = () => done(true); const x = $("[data-x]", d); if (x) x.onclick = () => done(false);
      d.onclick = (e) => { if (e.target === d) done(false); };
      (typed ? $("#dlgType", d) : okBtn).focus();
    });
  }
  // Button progress: disables, shows a step label, restores. Prevents double presses.
  async function busy(btn, fn) {
    if (btn.dataset.busy) return;
    btn.dataset.busy = "1"; const label = btn.innerHTML; btn.disabled = true;
    const step = (t) => (btn.innerHTML = icon("loader", "spin") + esc(t));
    try { return await fn(step); } finally { delete btn.dataset.busy; btn.disabled = false; btn.innerHTML = label; }
  }
  function fail(e) {
    if (window.wallet.cancelled(e)) return toast("Cancelled in your wallet.", "info");
    toast(e?.message || "Something went wrong.", "err", e?.signature ? { href: solscan(e.signature), text: "View" } : null);
  }

  // ---------- pins and recents ----------
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
  const pins = () => store.get("pins", ["basket", "swap", "create"]);
  function togglePin(id) { const p = pins(); store.set("pins", p.includes(id) ? p.filter((x) => x !== id) : [...p, id]); renderNav(); if (route().id === "home") render(); }
  function pushRecent(id) { if (id === "home") return; store.set("recent", [id, ...store.get("recent", []).filter((x) => x !== id)].slice(0, 6)); }

  // ---------- tools ----------
  // B.tool({ id, group: "Discover"|"Trade"|"Launch"|"Tools", title, desc, icon, order, hidden, needsWallet,
  //          render(root, arg) }) — render fills root; arg is the part of the hash after the id (#/coin/<arg>).
  const GROUPS = ["Discover", "Tools", "Trade", "Launch", "Token", "Privacy", "Create", "Write", "Images", "Data", "Wallets", "Dev", "Calculators"];
  const OPEN_BY_DEFAULT = ["Discover", "Trade", "Launch", "Tools"];
  const isOpen = (g) => store.get("navOpen", OPEN_BY_DEFAULT).includes(g) || list_has_active(g) || (g === "Tools" && Object.keys(SUBS).some(list_has_active));
  const list_has_active = (g) => byGroup(g).some((t) => t.id === route().id);
  function toggleGroup(g) { const o = store.get("navOpen", OPEN_BY_DEFAULT); store.set("navOpen", o.includes(g) ? o.filter((x) => x !== g) : [...o, g]); renderNav(); }
  const tools = new Map();
  const tool = (t) => tools.set(t.id, { order: 50, ...t });
  const visible = () => [...tools.values()].filter((t) => !t.hidden);
  const byGroup = (g) => visible().filter((t) => t.group === g).sort((a, b) => a.order - b.order);

  // Groups after Tools (Trade, Launch, Token...) sit inside it as icon rows that open their own list.
  const SUBS = { Trade: "repeat", Launch: "rocket", Token: "coins", Privacy: "eye-off", Create: "wand-sparkles", Write: "pen-line", Images: "image", Data: "database", Wallets: "wallet", Dev: "code", Calculators: "calculator" };
  function renderNav() {
    const r = route().id;
    const link = (t, cls = "") => `<a href="#/${t.id}" class="${cls} ${r === t.id ? "on" : ""}">${icon(t.icon)}<span>${esc(t.title)}</span><button class="icon-btn pin ${pins().includes(t.id) ? "pinned" : ""}" data-pin="${t.id}" aria-label="${pins().includes(t.id) ? "Unpin" : "Pin"} ${esc(t.title)}">${icon("star")}</button></a>`;
    const subs = Object.keys(SUBS).filter((g) => byGroup(g).length);
    $("#nav").innerHTML = GROUPS.filter((g) => !SUBS[g]).map((g) => {
      const list = byGroup(g); if (!list.length && !(g === "Tools" && subs.length)) return "";
      const open = isOpen(g), count = list.length + (g === "Tools" ? subs.reduce((n, x) => n + byGroup(x).length, 0) : 0);
      const inner = g !== "Tools" ? "" : subs.map((x) => {
        const o = isOpen(x), items = byGroup(x);
        return `<button class="nav-sub" data-group="${x}" aria-expanded="${o}">${icon(SUBS[x])}<span>${x}</span><span class="num">${items.length}${icon(o ? "chevron-down" : "chevron-right")}</span></button>${o ? `<div class="nav-in">${items.map((t) => link(t)).join("")}</div>` : ""}`;
      }).join("");
      return `<div><button class="nav-group-h" data-group="${g}" aria-expanded="${open}"><span>${g}</span><span class="num">${count}${icon(open ? "chevron-down" : "chevron-right")}</span></button>${!open ? "" : list.map((t) => link(t)).join("") + inner}</div>`;
    }).join("");
    $("#nav").querySelectorAll("[data-group]").forEach((b) => (b.onclick = () => toggleGroup(b.dataset.group)));
    $("#nav").querySelectorAll("[data-pin]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); togglePin(b.dataset.pin); }));
  }

  function route() {
    const h = location.hash.replace(/^#\/?/, "");
    const [id, ...rest] = h.split("/");
    return { id: id || "home", arg: decodeURIComponent(rest.join("/")) };
  }
  let renderToken = 0;
  function render() {
    const { id, arg } = route();
    const t = id === "home" ? HOME : tools.get(id);
    const view = $("#view");
    document.getElementById("app").classList.remove("menu");
    if (!t) { view.innerHTML = `<h1 class="page-h">Not here</h1><p class="page-sub">That page doesn't exist.</p><a class="btn btn-ghost" href="#/">Back home</a>`; return; }
    pushRecent(id); renderNav();
    $("#topTitle").innerHTML = id === "home" ? `<span>Home</span>` : `<a href="#/">Home</a><i>/</i>${t.group && !t.hidden ? `<span class="muted">${esc(t.group)}</span><i>/</i>` : ""}<span>${esc(t.title)}</span>`;
    document.title = id === "home" ? "edgekit · every Solana tool" : `${t.title} · edgekit`;
    view.innerHTML = "";
    const root = document.createElement("div");
    view.append(root);
    root.dataset.token = ++renderToken;
    try { t.render(root, arg); } catch (e) { console.error(e); root.innerHTML = `<div class="notice">${icon("circle-alert")}This tool hit an error. Reload and try again.</div>`; }
    document.querySelector(".main").scrollTop = 0;
  }
  // A tool's async work checks this before writing, so a stale load never paints over a newer page.
  const alive = (root) => root.isConnected && root.dataset.token == renderToken;

  // ---------- shared pieces ----------
  // Some icon hosts refuse cross-site loads; fall back once to our same-origin copy, then hide.
  const avatar = (c, cls = "") => c?.icon ? `<img class="av ${cls}" src="${esc(c.icon)}" alt="" loading="lazy" onerror="if(!this.dataset.p&&/^https:/.test(this.src)){this.dataset.p=1;this.src='/api/img?url='+encodeURIComponent(this.src)}else this.style.visibility='hidden'">` : `<span class="av ${cls}"></span>`;
  function coinRow(c, { right = "mcap", action = "" } = {}) {
    const r = right === "mcap" ? `${c.mcap > 0 ? `<span class="num">${fmt.usd(c.mcap)}</span>` : ""}${fmt.pct(c.change1h ?? c.change24h)}` : right;
    return `<div class="row" data-mint="${esc(c.mint)}">${avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || c.symbol)}</div><div class="row-sub">${esc(c.symbol || "")}${c.created ? ` · ${fmt.ago(c.created)}` : ""}${c.graduated === false ? " · on the curve" : ""}</div></div><div class="row-r">${r}</div>${action}</div>`;
  }
  // 24h volume with the 24h move under it: the row's headline for volume lists.
  const volRight = (c) => `<span class="num">${fmt.usd(c.vol24h)}</span><span class="row-sub">${fmt.pct(c.change24h)}</span>`;
  const skeleton = (n = 6) => `<div class="rows">${Array.from({ length: n }, () => `<div class="skel skel-row"></div>`).join("")}</div>`;
  function copyBtn(text, label) { return `<button class="addr" data-copy="${esc(text)}">${esc(label ?? fmt.short(text))}${icon("copy")}</button>`; }
  document.addEventListener("click", (e) => {
    const c = e.target.closest("[data-copy]"); if (c) { navigator.clipboard?.writeText(c.dataset.copy).then(() => toast("Copied.", "ok")); return; }
    const row = e.target.closest(".row[data-mint]"); if (row && !e.target.closest("button,a,input")) location.hash = `#/coin/${row.dataset.mint}`;
  });

  let cfg = { blocked: false, feeOn: false, feeBps: 0 };
  // A tool whose server side isn't set up here (no key) leaves the menu, home and search instead of dead-ending.
  const config = api("/api/config").then((c) => {
    cfg = c;
    if (c.otc === false && tools.get("otc")) { tools.get("otc").hidden = true; renderNav(); if (route().id === "home") render(); }
    return c;
  }).catch(() => cfg);
  const blockedNotice = () => `<div class="notice">${icon("globe")}<div>Trading, launching and the wallet tools aren't available in your region. You can still browse coins.</div></div>`;

  // Wallet button + guard for tools that need one.
  function paintWallet() {
    const b = $("#walletBtn"), a = window.wallet.address;
    b.innerHTML = a ? `<span class="mono">${fmt.short(a)}</span>` : "Connect wallet";
    b.classList.toggle("btn-ghost", true);
  }
  async function connect() {
    // Phone browsers have no wallet extensions: offer to reopen this page inside a wallet app's own browser.
    if (!window.wallet.state().available.length && !window.solana && matchMedia("(pointer:coarse)").matches) {
      const u = encodeURIComponent(location.href), ref = encodeURIComponent(location.origin);
      await confirmDialog({ title: "Open in your wallet app", body: `Phone browsers can't reach a wallet. Open edgekit inside your wallet app instead.</p><p class="dlg-links"><a class="btn" href="https://phantom.app/ul/browse/${u}?ref=${ref}">Open in Phantom</a><a class="btn btn-ghost" href="https://solflare.com/ul/v1/browse/${u}?ref=${ref}">Open in Solflare</a>`, ok: "Close", cancel: null, quiet: true });
      return;
    }
    try { await window.wallet.connect(); toast("Wallet connected.", "ok"); } catch (e) { fail(e); }
  }
  $("#walletBtn").onclick = async () => {
    if (!window.wallet.address) return connect();
    if (await confirmDialog({ title: "Disconnect wallet?", body: `Connected: <span class="mono">${esc(fmt.short(window.wallet.address))}</span>`, ok: "Disconnect" })) window.wallet.disconnect();
  };
  window.wallet.on(() => { paintWallet(); window.dispatchEvent(new CustomEvent("wallet")); });
  // Renders a "connect" prompt into el and resolves once a wallet is connected (or returns the address at once).
  function needWallet(el, what = "use this tool") {
    if (window.wallet.address) return window.wallet.address;
    el.innerHTML = `<div class="card" style="text-align:center;padding:28px"><p class="muted" style="margin:0 0 14px">Connect a wallet to ${esc(what)}.</p><button class="btn" data-connect>${icon("wallet")}Connect wallet</button></div>`;
    $("[data-connect]", el).onclick = connect;
    return null;
  }

  // ---------- palette ----------
  let palIdx = 0, palItems = [], palTimer;
  function openPalette() { const p = $("#palette"); p.hidden = false; const i = $("#paletteInput"); i.value = ""; paintPalette(""); i.focus(); }
  function closePalette() { $("#palette").hidden = true; }
  function paintPalette(q, coins = null) {
    const ql = q.toLowerCase().trim();
    const ts = visible().filter((t) => !ql || (t.title + " " + (t.desc || "") + " " + t.group).toLowerCase().includes(ql)).slice(0, 8);
    palItems = [...ts.map((t) => ({ href: `#/${t.id}`, html: `${icon(t.icon)}<span class="t">${esc(t.title)}</span><span class="r dim">${esc(t.group)}</span>` })),
      ...(coins || []).map((c) => ({ href: `#/coin/${c.mint}`, html: `${avatar(c, "av-sm")}<span class="t">${esc(c.name)}</span><span class="dim">${esc(c.symbol)}</span><span class="r num muted">${fmt.usd(c.mcap)}</span>` }))];
    palIdx = 0;
    const tHtml = ts.length ? `<div class="pal-h">Tools</div>` + palItems.slice(0, ts.length).map((it, i) => `<div class="pal-item" data-i="${i}">${it.html}</div>`).join("") : "";
    const cHtml = coins == null ? (ql.length >= 2 ? `<div class="pal-h">Coins</div>${skeleton(2)}` : "") : coins.length ? `<div class="pal-h">Coins</div>` + palItems.slice(ts.length).map((it, i) => `<div class="pal-item" data-i="${i + ts.length}">${it.html}</div>`).join("") : ql.length >= 2 ? `<div class="empty">No coins match "${esc(q)}".</div>` : "";
    $("#paletteList").innerHTML = tHtml + cHtml || `<div class="empty">Nothing matches.</div>`;
    $("#paletteList").querySelectorAll(".pal-item").forEach((el) => { el.onclick = () => go(+el.dataset.i); el.onmousemove = () => sel(+el.dataset.i); });
    sel(0);
  }
  function sel(i) { palIdx = Math.max(0, Math.min(palItems.length - 1, i)); $("#paletteList").querySelectorAll(".pal-item").forEach((el) => el.classList.toggle("sel", +el.dataset.i === palIdx)); $(`.pal-item[data-i="${palIdx}"]`)?.scrollIntoView({ block: "nearest" }); }
  function go(i) { const it = palItems[i]; if (it) { closePalette(); location.hash = it.href; } }
  $("#paletteInput").addEventListener("input", (e) => {
    const q = e.target.value; paintPalette(q);
    clearTimeout(palTimer);
    if (q.trim().length >= 2) palTimer = setTimeout(async () => { const coins = await api(`/api/search?q=${encodeURIComponent(q.trim())}`).catch(() => []); if ($("#paletteInput").value === q) paintPalette(q, coins.slice(0, 8)); }, 220);
  });
  $("#paletteInput").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel(palIdx + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel(palIdx - 1); }
    else if (e.key === "Enter") { e.preventDefault(); go(palIdx); }
  });
  $("#palette").addEventListener("click", (e) => { if (e.target.id === "palette") closePalette(); });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#palette").hidden ? openPalette() : closePalette(); }
    else if (e.key === "Escape" && !$("#palette").hidden) closePalette();
    else if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName) && $("#palette").hidden) { e.preventDefault(); openPalette(); }
  });

  // ---------- home ----------
  const HOME = {
    id: "home", title: "Home",
    render(root) {
      const pinned = pins().map((id) => tools.get(id)).filter(Boolean);
      const recent = store.get("recent", []).map((id) => tools.get(id)).filter((t) => t && !pins().includes(t.id)).slice(0, 4);
      const tile = (t) => `<a class="tile" href="#/${t.id}">${icon(t.icon)}<div><b>${esc(t.title)}</b><span>${esc(t.desc || "")}</span></div></a>`;
      root.innerHTML = `
        <section class="hero"><h1>Every Solana tool. One place.</h1>
          <p>Trade, launch, check a coin and clean up your wallet. You sign everything; we never hold your coins.</p>
          <div class="hero-cta"><button class="btn" id="heroSearch">${icon("search")}Find a tool or coin <kbd>Ctrl K</kbd></button></div></section>
        ${pinned.length ? `<div class="sec-h"><h2>Pinned</h2></div><div class="tiles">${pinned.map(tile).join("")}</div>` : ""}
        ${recent.length ? `<div class="sec-h"><h2>Recent</h2></div><div class="tiles">${recent.map(tile).join("")}</div>` : ""}
        <div class="sec-h"><h2>Top volume on Solana, 24h</h2><a href="#/trending">See all</a></div>
        <div class="card" style="padding:6px" id="homeFeed">${skeleton(5)}</div>
        ${GROUPS.map((g) => byGroup(g).length ? `<div class="sec-h"><h2>${g}</h2><span class="muted num">${byGroup(g).length}</span></div><div class="tiles">${byGroup(g).map(tile).join("")}</div>` : "").join("")}`;
      $("#heroSearch", root).onclick = openPalette;
      api("/api/feed/volume").then((list) => { if (alive(root)) $("#homeFeed", root).innerHTML = list.length ? `<div class="rows">${list.slice(0, 8).map((c) => coinRow(c, { right: volRight(c) })).join("")}</div>` : `<div class="empty">The coins with the most trading in the last 24 hours appear here.</div>`; })
        .catch(() => { if (alive(root)) $("#homeFeed", root).innerHTML = `<div class="empty">Couldn't load top volume. <a href="#/trending" class="muted">Try again</a></div>`; });
    },
  };

  // ---------- shell wiring ----------
  $("#menuBtn").innerHTML = icon("menu"); $("#sideClose").innerHTML = icon("x"); $("#searchTop").innerHTML = icon("search");
  $("#menuBtn").onclick = () => document.getElementById("app").classList.add("menu");
  $("#sideClose").onclick = $("#scrim").onclick = () => document.getElementById("app").classList.remove("menu");
  function paintTheme() { const light = document.documentElement.dataset.theme === "light"; $("#themeBtn").innerHTML = icon(light ? "moon" : "sun") + `<span>${light ? "Dark mode" : "Light mode"}</span>`; }
  $("#themeBtn").onclick = () => { const light = document.documentElement.dataset.theme !== "light"; if (light) document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme; store.set("theme", light ? "light" : "dark"); paintTheme(); };
  paintTheme();
  $("#openPalette").onclick = openPalette; $("#searchTop").onclick = openPalette;

  window.B = {
    tool, tools, render, route, alive, start() { paintIcons(); renderNav(); paintWallet(); window.wallet.restore(); window.addEventListener("hashchange", render); render(); },
    $, esc, icon, fmt, toRaw, api, post, rpc, wait, sendSigned, watch, solscan, toast, confirm: confirmDialog, busy, fail,
    avatar, coinRow, volRight, skeleton, copyBtn, needWallet, connect, config: () => config, get cfg() { return cfg; }, blockedNotice, openPalette, store,
  };
})();
