// Launch tools: "create" (launch a coin on pump.fun, optional dev buy and creator-fee split) and "claim"
// (collect creator fees). The coin's mint key is made here with WebCrypto Ed25519 and never leaves the browser.
(() => {
  const B = window.B, { $, esc, icon, fmt } = B;
  const MAX_IMAGE = 2 * 1024 * 1024, TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

  let libP;
  const loadLib = () => (libP ||= new Promise((res, rej) => {
    if (window.LaunchLib) return res(window.LaunchLib);
    const s = document.createElement("script");
    s.src = "/lib/launch.js";
    s.onload = () => res(window.LaunchLib);
    s.onerror = () => { libP = null; rej(new Error("Couldn't load the launch helper. Reload the page.")); };
    document.head.append(s);
  }));

  // One look for the four launch tools (this file, launchlab.js, dbc.js, meteora.js): form, fold, review dialog, done
  // screen and claim page. The other three rely on this block; index.html loads this file first. Layout only:
  // colours come from the shared variables and classes in style.css.
  if (!document.getElementById("ln-css")) {
    const st = document.createElement("style");
    st.id = "ln-css";
    st.textContent = `
.ln-form [hidden],.ln-card [hidden],.ln-review [hidden]{display:none!important}
.ln-top{display:grid;grid-template-columns:112px minmax(0,1fr);gap:16px;margin-bottom:6px}
.ln-drop{position:relative;width:112px;height:112px;border-radius:var(--r);border:1px dashed var(--line2);background:var(--g1);display:grid;place-items:center;text-align:center;cursor:pointer;overflow:hidden;color:var(--soft);font-size:12.5px;padding:8px;transition:background .15s,border-color .15s}
.ln-drop:hover{background:var(--g2)}
.ln-drop:focus-within,.ln-drop.over{border-color:var(--text)}
.ln-drop input{position:absolute;inset:0;opacity:0;cursor:pointer}
.ln-drop img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ln-drop .i{display:block;margin:0 auto 6px}
.ln-names{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:0 10px}
.ln-names .field{margin-bottom:8px}
.ln-count{float:right}
.ln-links{margin-top:12px}
.ln-col{display:flex;flex-direction:column;gap:6px}
.ln-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px}
.ln-two>.wide{grid-column:1/-1}
.ln-form .field>.seg:not(.full){align-self:flex-start;max-width:100%}
.ln-wrap{flex-wrap:wrap}.ln-wrap button{flex:1 1 auto}
.ln-form .check{padding:6px 0;margin-bottom:6px}
.ln-form .input.mono::placeholder{font-family:var(--sans)}
.ln-pair-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ln-pair-top .input{flex:1;min-width:180px}
.ln-q{display:inline-flex;align-items:center;gap:6px;max-width:100%}
.ln-q .av{width:16px;height:16px;border-radius:4px;margin-left:-4px}
.ln-q b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ln-skel{height:28px;width:72px;border-radius:6px}
.ln-chips{margin-top:2px}
.ln-unit{position:relative;min-width:0}
.ln-unit .input{padding-right:var(--pad,48px)}
.ln-unit>span{position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--soft);font-size:13px;pointer-events:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ln-preview{padding:10px 12px;border-radius:8px;background:var(--g1);font-size:13px;color:var(--soft);margin:0 0 14px}
.ln-preview:empty{display:none}
.ln-preview .kv{padding:3px 0}
.ln-fold{display:flex;align-items:center;gap:8px;width:calc(100% + 20px);min-height:40px;margin:0 -10px;padding:0 10px;border-radius:8px;color:var(--text);font-size:13.5px;font-weight:500;text-align:left;cursor:pointer;list-style:none;transition:background .12s}
.ln-fold::-webkit-details-marker{display:none}
.ln-fold:hover{background:var(--g1)}
.ln-fold .i{color:var(--faint)}
.ln-fold>.i:last-child{transition:transform .15s}
details[open]>.ln-fold>.i:last-child,.ln-fold[aria-expanded="true"]>.i:last-child{transform:rotate(180deg)}
.ln-fold-sub{flex:1;min-width:0;color:var(--faint);font-weight:400;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ln-adv-body{padding:4px 0 2px}
.ln-h{margin:18px 0 10px;font-size:13px;font-weight:600;line-height:1.4;color:var(--text)}
.ln-adv-body>.ln-h:first-child{margin-top:8px}
.ln-adv-body .seg:not(.full){margin-bottom:10px}
.ln-after{margin:10px 0 0}
.ln-share{display:grid;grid-template-columns:minmax(0,1fr) 84px 32px;gap:8px;margin-bottom:8px;align-items:center}
.ln-pct{position:relative}.ln-pct .input{padding-right:26px}.ln-pct span{position:absolute;right:10px;top:50%;transform:translateY(-50%);color:var(--soft);font-size:13px;pointer-events:none}
.ln-share .btn-sm{padding:0;width:32px}
.ln-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;margin:4px 0 10px}
.ln-review{max-height:calc(88vh - 172px);max-height:calc(88dvh - 172px);overflow-y:auto;overscroll-behavior:contain;margin:0 -22px;padding:8px 22px 10px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);color:var(--text)}
.ln-cost{padding:4px 0 12px;margin-bottom:6px;border-bottom:1px solid var(--line)}
.ln-cost .label{display:block;margin-bottom:2px}
.ln-review .kv>span:first-child,.ln-card .kv>span:first-child,.ln-preview .kv>span:first-child{flex:none;max-width:50%}
.ln-review .kv>:last-child,.ln-card .kv>:last-child,.ln-preview .kv>:last-child{min-width:0;text-align:right;overflow-wrap:break-word}
.ln-review .note{margin:2px 0 8px}
.ln-review .notice{margin:10px 0 2px}
.ln-review .sep{margin:8px 0}
.ln-list{margin:0 0 4px;padding:0 0 0 12px;list-style:none;border-left:1px solid var(--line)}
.ln-list .kv{padding:3px 0}
.ln-kv-coin{display:inline-flex;align-items:center;gap:6px;min-width:0}
.ln-kv-coin .av{width:18px;height:18px;border-radius:5px}
.ln-done{display:flex;gap:14px;align-items:center;margin-bottom:10px}
.ln-done img{width:56px;height:56px;border-radius:var(--r-sm);object-fit:cover;flex:none}
.ln-done .row-main{min-width:0;flex:1}
.ln-card .notice{margin:8px 0}
.ln-retry{margin-top:10px}
.ln-claim .big{margin:2px 0}
.ln-claim .sep+.label{display:block;margin-bottom:2px}
.ln-pos{display:flex;gap:12px;align-items:center;padding:10px 0}
.ln-pos+.ln-pos{border-top:1px solid var(--line)}
.ln-pos .row-main{min-width:0;flex:1}
.ln-pos .row-name{display:flex;align-items:center;gap:6px}
.ln-fine{margin-top:6px;font-size:12.5px;color:var(--faint)}
.ln-fine>summary{display:inline-flex;align-items:center;gap:4px;min-height:32px;cursor:pointer;list-style:none}
.ln-fine>summary::-webkit-details-marker{display:none}
.ln-fine>summary:hover{color:var(--text)}
.ln-fine>summary .i{width:14px;height:14px;transition:transform .15s}
.ln-fine[open]>summary .i{transform:rotate(180deg)}
.ln-fine p{margin:0 0 4px;line-height:1.55}
@media (max-width:760px){.ln-review .kv>.addr,.ln-card .kv>.addr,.ln-preview .kv>.addr{margin:-6px 0}}
@media (max-width:520px){
.ln-top{grid-template-columns:96px minmax(0,1fr);gap:12px}
.ln-drop{width:96px;height:96px}
.ln-names,.ln-two{grid-template-columns:minmax(0,1fr)}
}`;
    document.head.append(st);
  }
  // Review-dialog parts, the same in all four launch tools: the test run's cost first, permanence last.
  const costBlock = (label, lamports) => `<div class="ln-cost"><span class="label">${label}</span><div class="big">${lamports ? `${fmt.sol(lamports, 6)} SOL` : "–"}</div></div>`;
  const perm = (what) => `<div class="notice warn">${icon("circle-alert")}<div><b>Launching is permanent.</b> ${what}</div></div>`;
  const fine = (text) => `<details class="ln-fine"><summary>About these fees${icon("chevron-down")}</summary><p>${text}</p></details>`;
  const why = (t) => esc(String(t ?? "").replace(/\.$/, "")); // an error message inside brackets loses its own full stop

  // Fetch without B.api's JSON content-type (uploads need multipart).
  async function upload(file) {
    const fd = new FormData(); fd.append("file", file);
    const res = await fetch("/api/launch/media", { method: "POST", body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "The image didn't upload. Try again.");
    return d.image;
  }
  const solToLamports = (t) => { const s = String(t ?? "").trim(); if (s === "" || /^0*\.?0*$/.test(s)) return "0"; return B.toRaw(s, 9); };
  const SOL = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", icon: null, decimals: 9, source: "sol" };
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const coinTag = (c) => `<span class="ln-kv-coin">${c.icon ? B.avatar(c) : ""}<span>${esc(c.symbol)}</span></span>`;
  // Raw balance of `mint` in the wallet (SOL: lamports), or null if it can't be read.
  async function balanceOf(wallet, q) {
    try {
      if (q.mint === SOL.mint) return String((await B.rpc("getBalance", [wallet, { commitment: "confirmed" }])).value);
      const r = await B.rpc("getTokenAccountsByOwner", [wallet, { mint: q.mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      return String(r.value.reduce((t, a) => t + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n));
    } catch { return null; }
  }
  // Token-2022 ScaledUiAmount (review 4, B1): wallets show raw x scale / 10^decimals. Raw stays raw everywhere the
  // server and chain see it; it's converted only here, at the page's edges, rounding down both ways.
  const ONE = 10n ** 12n, mult = (p) => BigInt(Math.round((p?.scale > 0 ? p.scale : 1) * 1e12));
  const toUi = (raw, p) => (BigInt(raw) * mult(p)) / ONE, fromUi = (ui, p) => (BigInt(ui) * ONE) / mult(p);
  const amt = (raw, p, dp = Math.min(p.decimals, 6)) => fmt.units(toUi(raw, p).toString(), p.decimals, dp);
  const PAIRS_KEY = "launchPairs"; // pair mints this browser launched with, so the claim page can find their fees (S1)
  const pctOf = (tokens, supply) => { try { const bps = (BigInt(tokens) * 10000n) / BigInt(supply); return (Number(bps) / 100).toFixed(2) + "%"; } catch { return ""; } };
  const tokenText = (raw) => fmt.num(Number(BigInt(raw) / 1000n) / 1000);

  // ---------------- create ----------------
  B.tool({
    id: "create", group: "Launch", title: "Launch on pump.fun", desc: "Launch a coin on pump.fun", icon: "rocket", order: 10,
    render(root) {
      const s = { file: null, image: null, imageFor: null, uri: null, uriFor: null, mint: null, shares: [{ a: "", p: "50" }, { a: "", p: "50" }], split: false, links: false };
      root.innerHTML = `
        <h1 class="page-h">Launch on pump.fun</h1>
        <p class="page-sub">Launch a coin on pump.fun from your own wallet. You sign everything.</p>
        <div class="tool-narrow">
          <div id="lnNo" hidden></div>
          <form class="card ln-form" id="lnForm" novalidate>
            <div class="ln-top">
              <label class="ln-drop" id="lnDrop"><input type="file" id="lnFile" accept="${TYPES.join(",")}" aria-label="Coin image"><div id="lnDropTxt">${icon("image-plus")}Add image</div></label>
              <div>
                <div class="ln-names">
                  <div class="field"><label for="lnName">Name</label><input class="input" id="lnName" maxlength="32" autocomplete="off" placeholder="Coin name"></div>
                  <div class="field"><label for="lnSym">Ticker</label><input class="input mono" id="lnSym" maxlength="10" autocomplete="off" placeholder="TICKER"></div>
                </div>
                <div class="note">PNG, JPG, WebP or GIF, up to 2 MB. Square works best.</div>
              </div>
            </div>
            <div class="field"><label for="lnDesc">Description (optional) <span class="ln-count dim num" id="lnCount"></span></label><textarea class="input" id="lnDesc" maxlength="500" placeholder="What's the coin about?"></textarea></div>
            <button type="button" class="btn btn-ghost btn-sm" id="lnLinksBtn">${icon("link")}Add links</button>
            <div id="lnLinks" hidden class="ln-links">
              <div class="field"><label for="lnX">X</label><input class="input" id="lnX" inputmode="url" placeholder="https://x.com/…" autocomplete="off"></div>
              <div class="field"><label for="lnTg">Telegram</label><input class="input" id="lnTg" inputmode="url" placeholder="https://t.me/…" autocomplete="off"></div>
              <div class="field"><label for="lnWeb">Website</label><input class="input" id="lnWeb" inputmode="url" placeholder="https://…" autocomplete="off"></div>
            </div>
            <div class="sep"></div>
            <div class="field">
              <label for="lnPairQ">Pair with</label>
              <div class="ln-pair-top">
                <div class="seg" id="lnPairSeg"><button type="button" data-v="coins" class="on">Coins</button><button type="button" data-v="stocks">Stocks</button></div>
                <input class="input" id="lnPairQ" placeholder="Search, or paste a token address" autocomplete="off" spellcheck="false" aria-label="Search pair tokens">
              </div>
              <div class="chips ln-chips" id="lnPairs" role="listbox" aria-label="Pair token">${'<div class="skel ln-skel"></div>'.repeat(6)}</div>
              <div class="note" id="lnPairNote">Your coin trades against SOL.</div>
            </div>
            <div class="field">
              <label for="lnBuy">Dev buy (optional) <span class="ln-count dim num" id="lnBal"></span></label>
              <div class="ln-unit"><input class="input num" id="lnBuy" inputmode="decimal" placeholder="0" autocomplete="off"><span id="lnUnit">SOL</span></div>
              <div class="chips ln-chips" id="lnChips"></div>
              <div class="note" id="lnQuote">Buy your own coin first, in the same transaction as the launch.</div>
            </div>
            <details id="lnAdv"><summary class="ln-fold">${icon("sliders-horizontal")}<span>Advanced</span><span class="ln-fold-sub">Creator fee split</span><span class="tag info" id="lnSplitOn" hidden>Split on</span>${icon("chevron-down")}</summary>
              <div class="ln-adv-body">
                <label class="check"><input type="checkbox" id="lnSplit"><span>Split creator fees with other wallets</span></label>
                <div id="lnSplitBox" hidden>
                  <div id="lnShares"></div>
                  <div class="ln-foot"><button type="button" class="btn btn-ghost btn-sm" id="lnAdd">${icon("plus")}Add wallet</button><span class="num" id="lnTotal"></span></div>
                  <div class="notice warn">${icon("circle-alert")}<div>Locked once set. You can't change it later.</div></div>
                </div>
              </div>
            </details>
            <div class="sep"></div>
            <div id="lnAct"></div>
            <p class="note ln-after">You'll see the exact cost from a test run before you sign. Launching is permanent.</p>
          </form>
        </div>`;
      const f = $("#lnForm", root);

      // Image
      const drop = $("#lnDrop", root), fileIn = $("#lnFile", root);
      function setFile(file) {
        if (!file) return;
        if (!TYPES.includes(file.type)) return B.toast("Use a PNG, JPG, WebP or GIF image.", "err");
        if (file.size > MAX_IMAGE) return B.toast("The image can be at most 2 MB.", "err");
        s.file = file;
        $("#lnDropTxt", root).innerHTML = `<img alt="Coin image preview" src="${URL.createObjectURL(file)}">`;
      }
      fileIn.onchange = () => setFile(fileIn.files[0]);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
      drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); setFile(e.dataTransfer.files[0]); };

      $("#lnDesc", root).oninput = (e) => ($("#lnCount", root).textContent = e.target.value.length ? `${e.target.value.length}/500` : "");
      $("#lnLinksBtn", root).onclick = () => { s.links = !s.links; $("#lnLinks", root).hidden = !s.links; $("#lnLinksBtn", root).innerHTML = s.links ? `${icon("minus")}Hide links` : `${icon("link")}Add links`; };

      // Pair with: SOL by default, any listed quote, or a pasted CA checked by the server.
      s.pair = SOL; s.quotes = null; s.tab = "coins"; s.found = null; s.bal = null;
      const pairQ = $("#lnPairQ", root), pairsEl = $("#lnPairs", root), pairNote = $("#lnPairNote", root);
      const isSol = () => s.pair.mint === SOL.mint;
      const plainNote = () => (isSol() ? "Your coin trades against SOL." : `Your coin trades against ${esc(s.pair.symbol)}${s.pair.source === "pumpCoin" ? ", a pump.fun coin" : ""}. Its trading fees are paid in ${esc(s.pair.symbol)} too.`);
      async function loadQuotes() {
        try { s.quotes = (await B.api("/api/launch/quotes")).quotes; SOL.icon ||= s.quotes.find((r) => r.mint === SOL.mint)?.icon || null; if (B.alive(root)) paintPairs(); }
        catch (e) { if (!B.alive(root)) return; s.quotes = []; pairsEl.innerHTML = ""; pairNote.innerHTML = `Couldn't load pump.fun's pair list (${why(e.message)}). SOL still works. <button type="button" class="btn btn-ghost btn-sm" id="lnPairRetry">${icon("refresh-cw")}Try again</button>`; $("#lnPairRetry", root).onclick = () => { pairsEl.innerHTML = '<div class="skel ln-skel"></div>'.repeat(6); loadQuotes(); }; }
      }
      let fSeq = 0, fTimer;
      async function paintPairs() {
        if (!s.quotes) return;
        const lib = await loadLib().catch(() => null);
        if (!lib || !B.alive(root)) return;
        const q = pairQ.value.trim(), list = [SOL, ...s.quotes.filter((r) => r.mint !== SOL.mint)];
        const { rows, more } = lib.filterQuotes(list, { tab: s.tab, q, selected: s.pair });
        const shown = s.found && !rows.some((r) => r.mint === s.found.mint) ? [s.found, ...rows] : rows;
        // A pasted coin can copy a listed ticker and icon: its chip also shows its short address (S3).
        pairsEl.innerHTML = shown.map((r) => `<button type="button" role="option" aria-selected="${r.mint === s.pair.mint}" class="chip ln-q ${r.mint === s.pair.mint ? "on" : ""}" data-m="${esc(r.mint)}" title="${esc(r.name || r.symbol)}">${r.icon ? B.avatar(r) : ""}<b>${esc(r.symbol)}</b>${r.source === "pumpCoin" ? `<span class="dim mono">${esc(fmt.short(r.mint))}</span>` : ""}</button>`).join("");
        if (q && ADDR.test(q) && !list.some((r) => r.mint === q) && s.found?.mint !== q) return checkCA(q); // once per address (S4)
        if (q && !shown.length) { pairNote.textContent = `Nothing in pump.fun's pair list matches "${q}". Paste the token's address to check it.`; return; }
        if (s.found && s.found.mint !== s.pair.mint && shown.includes(s.found)) { pairNote.textContent = `Found ${s.found.name || s.found.symbol}${s.found.source === "pumpCoin" ? ", a pump.fun coin" : ""}. Tap it to pair with it.`; return; }
        pairNote.innerHTML = plainNote() + (more ? ` <span class="dim">${more} more: search to find them.</span>` : "");
      }
      function checkCA(mint) {
        const seq = ++fSeq;
        clearTimeout(fTimer);
        pairNote.textContent = "Checking that token with pump.fun…";
        fTimer = setTimeout(async () => {
          try {
            const r = await B.api(`/api/launch/quote-mint?mint=${encodeURIComponent(mint)}`);
            if (!B.alive(root) || seq !== fSeq) return;
            if (!r.ok) { pairNote.textContent = r.reason; return; }
            s.found = r; paintPairs();
          } catch (e) { if (B.alive(root) && seq === fSeq) pairNote.textContent = e.message; }
        }, 250);
      }
      pairQ.oninput = () => { s.found = null; fSeq++; paintPairs(); };
      $("#lnPairSeg", root).onclick = (e) => {
        const b = e.target.closest("button"); if (!b) return;
        s.tab = b.dataset.v; root.querySelectorAll("#lnPairSeg button").forEach((x) => x.classList.toggle("on", x === b));
        paintPairs();
      };
      pairsEl.onclick = (e) => {
        const c = e.target.closest("[data-m]"); if (!c) return;
        const all = [SOL, ...(s.quotes || []), ...(s.found ? [s.found] : [])];
        const next = c.dataset.m === SOL.mint ? SOL : all.find((r) => r.mint === c.dataset.m);
        if (!next || next.mint === s.pair.mint) return;
        s.pair = next; buy.value = ""; paintUnit(); paintPairs(); paintBalance(); quote();
      };
      loadQuotes();

      // Dev buy + quote, in the pair's units
      const buy = $("#lnBuy", root);
      let qTimer, qSeq = 0, bSeq = 0;
      const toRawBuy = (t) => {
        if (isSol()) return solToLamports(t);
        const ui = window.LaunchLib ? window.LaunchLib.toUnits(t, s.pair.decimals) : null;
        if (ui == null || ui === "0") return ui;
        const raw = fromUi(ui, s.pair);
        return raw > 0n ? raw.toString() : null; // too small to be one raw unit
      };
      const maxText = () => fmt.units(toUi(s.bal, s.pair).toString(), s.pair.decimals, s.pair.decimals).replace(/,/g, "");
      function paintUnit() {
        const u = $("#lnUnit", root); u.textContent = s.pair.symbol;
        buy.style.paddingRight = `calc(${Math.min(s.pair.symbol.length, 12)}ch + 26px)`;
        const opts = isSol() ? ["0", "0.1", "0.5", "1"] : ["0", ...(s.bal && s.bal !== "0" ? ["max"] : [])];
        $("#lnChips", root).innerHTML = opts.map((v) => `<button type="button" class="chip" data-v="${v}">${v === "max" ? "Max" : `${v} ${esc(s.pair.symbol)}`}</button>`).join("");
        paintChips();
      }
      async function paintBalance() {
        const el = $("#lnBal", root), w = window.wallet.address, seq = ++bSeq, pair = s.pair;
        s.bal = null; el.textContent = "";
        if (!w) { paintUnit(); return; }
        const raw = await balanceOf(w, pair);
        if (!B.alive(root) || seq !== bSeq) return;
        s.bal = raw;
        el.textContent = raw == null ? "" : `You have ${amt(raw, pair)} ${pair.symbol}`;
        paintUnit();
      }
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paintBalance(); };
      window.addEventListener("wallet", onWallet);
      function paintChips() {
        const v = buy.value.trim() || "0", raw = toRawBuy(v);
        root.querySelectorAll("#lnChips .chip").forEach((c) => c.classList.toggle("on", c.dataset.v === "max" ? raw != null && s.bal != null && raw === toRawBuy(maxText()) : Number(c.dataset.v) === Number(v)));
      }
      function quote() {
        paintChips();
        clearTimeout(qTimer);
        const raw = toRawBuy(buy.value), q = $("#lnQuote", root), seq = ++qSeq;
        if (raw == null) { q.textContent = `Enter an amount like ${isSol() ? "0.5" : "10"}`; return; }
        if (raw === "0") { q.textContent = isSol() ? "Buy your own coin first, in the same transaction as the launch." : `Buy your own coin first with ${s.pair.symbol}, right after the launch.`; return; }
        q.textContent = "Working out tokens…";
        qTimer = setTimeout(async () => {
          try {
            const r = await B.api(isSol() ? `/api/launch/quote?lamports=${raw}` : `/api/launch/quote?quoteMint=${encodeURIComponent(s.pair.mint)}&amount=${raw}`);
            if (B.alive(root) && seq === qSeq) q.textContent = `About ${tokenText(r.tokens)} tokens, ${pctOf(r.tokens, r.supply)} of supply.`;
          } catch (e) { if (B.alive(root) && seq === qSeq) q.textContent = e.message; }
        }, 300);
      }
      buy.oninput = quote;
      $("#lnChips", root).onclick = (e) => {
        const c = e.target.closest(".chip"); if (!c) return;
        buy.value = c.dataset.v === "0" ? "" : c.dataset.v === "max" ? maxText() : c.dataset.v;
        quote();
      };
      paintUnit(); paintBalance();

      // Fee split
      function paintShares() {
        $("#lnShares", root).innerHTML = s.shares.map((r, i) => `
          <div class="ln-share">
            <input class="input mono" data-a="${i}" value="${esc(r.a)}" placeholder="Wallet address" autocomplete="off" spellcheck="false" aria-label="Wallet ${i + 1}">
            <div class="ln-pct"><input class="input num" data-p="${i}" value="${esc(r.p)}" inputmode="decimal" aria-label="Share ${i + 1} percent"><span>%</span></div>
            <button type="button" class="btn btn-ghost btn-sm" data-rm="${i}" aria-label="Remove wallet ${i + 1}" ${s.shares.length <= 2 ? "disabled" : ""}>${icon("x")}</button>
          </div>`).join("");
        $("#lnAdd", root).disabled = s.shares.length >= 10;
        paintTotal();
      }
      function paintTotal() {
        const lib = window.LaunchLib, bps = s.shares.reduce((t, r) => t + ((lib && lib.pctToBps(r.p)) || 0), 0);
        const el = $("#lnTotal", root);
        el.textContent = `Total ${bps / 100}%`;
        el.className = `num ${bps === 10000 ? "up" : "down"}`;
      }
      $("#lnShares", root).oninput = (e) => { const a = e.target.dataset.a, p = e.target.dataset.p; if (a != null) s.shares[a].a = e.target.value.trim(); if (p != null) { s.shares[p].p = e.target.value.trim(); paintTotal(); } };
      $("#lnShares", root).onclick = (e) => { const b = e.target.closest("[data-rm]"); if (b) { s.shares.splice(+b.dataset.rm, 1); paintShares(); } };
      $("#lnAdd", root).onclick = () => { if (s.shares.length < 10) { s.shares.push({ a: "", p: "" }); paintShares(); root.querySelector(`[data-a="${s.shares.length - 1}"]`)?.focus(); } };
      $("#lnSplit", root).onchange = (e) => {
        s.split = e.target.checked; $("#lnSplitBox", root).hidden = !s.split; $("#lnSplitOn", root).hidden = !s.split;
        if (s.split && !s.shares[0].a && window.wallet.address) s.shares[0].a = window.wallet.address;
        paintShares();
      };

      // Action area: blocked, no Ed25519, or the launch button.
      const act = $("#lnAct", root);
      act.innerHTML = `<button class="btn btn-wide" id="lnGo" type="submit">${icon("rocket")}Launch coin</button>`;
      B.config().then(() => { if (B.alive(root) && B.cfg.blocked) act.innerHTML = B.blockedNotice(); });
      loadLib().then((lib) => { paintTotal(); return lib.newMint(); }).then((m) => (s.mint = m)).catch((e) => {
        if (!B.alive(root)) return;
        const no = $("#lnNo", root);
        no.hidden = false;
        no.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${/helper/.test(e?.message) ? esc(e.message) : "This browser can't make the coin's address key (it needs Ed25519 in WebCrypto). Use a current Chrome, Edge, Firefox or Safari."}</div></div>`;
        f.hidden = true;
      });

      function read() {
        const name = $("#lnName", root).value.trim(), symbol = $("#lnSym", root).value.trim();
        if (!s.file) throw new Error("Add an image for the coin.");
        if (!name) throw new Error("Add a name.");
        if (!symbol) throw new Error("Add a ticker.");
        if (/\s/.test(symbol)) throw new Error("The ticker can't have spaces.");
        const pair = s.pair, devBuyRaw = toRawBuy(buy.value);
        if (devBuyRaw == null) throw new Error(`Enter the dev buy as a number of ${pair.symbol}, like ${pair.mint === SOL.mint ? "0.5" : "10"}.`);
        if (pair.mint !== SOL.mint && devBuyRaw !== "0" && s.bal != null && BigInt(devBuyRaw) > BigInt(s.bal)) throw new Error(`You have ${amt(s.bal, pair)} ${pair.symbol}. Lower the dev buy.`);
        let feeShares = null;
        if (s.split) {
          const lib = window.LaunchLib;
          feeShares = s.shares.map((r, i) => {
            if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.a)) throw new Error(`Wallet ${i + 1} isn't a valid address.`);
            const bps = lib.pctToBps(r.p);
            if (!bps) throw new Error(`Give wallet ${i + 1} a share above 0%, with up to 2 decimals.`);
            return { address: r.a, bps };
          });
          if (new Set(feeShares.map((x) => x.address)).size !== feeShares.length) throw new Error("Each wallet can appear only once in the split.");
          const total = feeShares.reduce((t, x) => t + x.bps, 0);
          if (total !== 10000) throw new Error(`The split must add up to 100% (it's ${total / 100}%).`);
        }
        const links = s.links ? { twitter: $("#lnX", root).value.trim(), telegram: $("#lnTg", root).value.trim(), website: $("#lnWeb", root).value.trim() } : {};
        return { name, symbol, description: $("#lnDesc", root).value.trim(), pair, devBuyRaw, feeShares, links };
      }

      f.onsubmit = (e) => {
        e.preventDefault();
        const btn = $("#lnGo", root);
        if (!btn) return;
        B.busy(btn, async (step) => {
          let v;
          try { v = read(); } catch (err) { return B.toast(err.message, "err"); }
          try {
            await B.config();
            if (B.cfg.blocked) return;
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            const wallet = window.wallet.address, lib = await loadLib();
            if (!s.mint) throw new Error("The coin address key isn't ready. Reload the page.");
            if (s.imageFor !== s.file) { step("Uploading image…"); s.image = await upload(s.file); s.imageFor = s.file; }
            const meta = { name: v.name, symbol: v.symbol, description: v.description, image: s.image, ...v.links };
            const key = JSON.stringify(meta);
            if (s.uriFor !== key) { step("Saving details…"); s.uri = (await B.post("/api/launch/metadata", meta)).uri; s.uriFor = key; }
            step("Checking…");
            const sol = v.pair.mint === SOL.mint;
            const r = await B.post("/api/launch/build", { wallet, mint: s.mint.pubkey, name: v.name, symbol: v.symbol, uri: s.uri, feeShares: v.feeShares, ...(sol ? { devBuyLamports: v.devBuyRaw } : { quoteMint: v.pair.mint, devBuyAmount: v.devBuyRaw }) });
            if (!B.alive(root)) return;
            if (r.problem) return B.toast(r.problem, "err");
            const sm = r.summary, pair = v.pair;
            // Dev buy in the pair's units: SOL summaries carry lamports, token ones raw amounts.
            const dev = sol ? sm.devBuyLamports : sm.devBuyAmount, cap = sol ? sm.devBuyCapLamports : sm.devBuyCapAmount;
            const ok = await B.confirm({
              title: `Launch ${sm.name}?`, ok: "Launch",
              body: `<div class="ln-review">
                ${costBlock(sol ? "Leaves your wallet (test run)" : "SOL for the launch (test run)", sm.costLamports)}
                <div class="kv"><span>Coin</span><span>${esc(sm.name)} <span class="mono">${esc(sm.symbol)}</span></span></div>
                <div class="kv"><span>Paired with</span>${coinTag(pair)}</div>
                ${sol ? "" : `<div class="kv"><span>Pair address</span>${B.copyBtn(pair.mint)}</div>
                <div class="note">${pair.source === "pumpCoin" ? "A pump.fun coin, not on pump.fun's pair list. Check this address is the one you meant: any coin can copy a name, ticker and icon." : "On pump.fun's pair list."}</div>`}
                ${pair.scaleNext ? `<div class="note">Wallets count ${esc(pair.symbol)} with a multiplier that changes to ${esc(String(pair.scaleNext.scale))} on ${esc(new Date(pair.scaleNext.at * 1000).toLocaleString())}. Amounts here use today's.</div>` : ""}
                <div class="kv"><span>Dev buy</span>${dev === "0" ? "<span>None</span>" : `<span class="num">up to ${amt(cap, pair)} ${esc(pair.symbol)}</span>`}</div>
                ${dev !== "0" ? `<div class="kv"><span>You get about</span><span class="num">${tokenText(sm.tokens)} tokens (${pctOf(sm.tokens, sm.supply)})</span></div>` : ""}
                ${r.buyTx ? `<div class="note">The dev buy is a second transaction, sent right after the launch (a ${esc(pair.symbol)} launch and buy don't fit in one). Someone could buy before it lands; if the price moves more than 1%, it fails and your ${esc(pair.symbol)} stays in your wallet.</div>` : ""}
                <div class="kv"><span>Creator fees</span><span>${sm.feeShares ? `Split ${sm.feeShares.length} ways` : "All to you"}${sol ? "" : `, in ${esc(pair.symbol)}`}</span></div>
                ${sm.feeShares ? `<ul class="ln-list">${sm.feeShares.map((x) => `<li class="kv"><span class="mono">${esc(fmt.short(x.address))}</span><span class="num">${x.bps / 100}%</span></li>`).join("")}</ul>
                <div class="note">The fee split is ${r.buyTx ? "another" : "a second"} transaction, sent right after the launch, plus a little rent.</div>` : ""}
                ${perm(`The name, ticker, image, pair${sm.feeShares ? " and fee split" : ""} can't be changed.`)}
              </div>`,
            });
            if (!ok || !B.alive(root)) return;
            step("Approve in your wallet…");
            // The mint signs first: wallets won't touch a tx another key already signed.
            const pre = await lib.signWith(window.wallet.fromB64(r.createTx), s.mint.pubkey, s.mint.privateKey);
            const rest = [...(r.buyTx ? [r.buyTx] : []), ...(r.feeShareTx ? [r.feeShareTx] : [])];
            const signed = await window.wallet.signAll([window.wallet.toB64(pre), ...rest]);
            // Re-sign over whatever the wallet returned, in case it changed the message.
            const createSigned = window.wallet.toB64(await lib.signWith(window.wallet.fromB64(signed[0]), s.mint.pubkey, s.mint.privateKey));
            const sig = await B.sendSigned(createSigned, (t) => step(t === "Sending…" ? "Launching…" : t));
            const mint = s.mint.pubkey;
            s.mint = null; // used: never reuse
            if (!sol) { const l = B.store.get(PAIRS_KEY, []); if (!l.includes(pair.mint)) B.store.set(PAIRS_KEY, [...l, pair.mint].slice(-20)); }
            // An error with .unknown has no answer yet and may still land: never shown as failed (S2).
            const errOf = (err) => ({ text: window.wallet.cancelled(err) ? "Cancelled." : err.message, unknown: !!err?.unknown, sig: err?.signature || null });
            let buyErr = null, splitErr = null, i = 1;
            if (r.buyTx) {
              const buySigned = signed[i++];
              step("Checking dev buy…");
              try {
                // Only now can the buy be test-run: the curve it buys from exists from the launch on.
                const c = await B.post("/api/launch/check", { wallet, transaction: buySigned });
                if (c.problem) buyErr = { text: c.problem, unknown: false, sig: null };
                else await B.sendSigned(buySigned, (t) => step(t === "Sending…" ? "Buying…" : t));
              } catch (err) { buyErr = errOf(err); }
            }
            if (r.feeShareTx) {
              step("Setting fee split…");
              try { await B.sendSigned(signed[i], step); } catch (err) { splitErr = errOf(err); }
            }
            if (B.alive(root)) done(root, { ...sm, pair, dev, cap, mint, sig, image: URL.createObjectURL(s.file), buyErr, splitErr });
            B.toast(`${sm.name} is live on pump.fun.`, "ok", { href: B.solscan(sig), text: "View" });
          } catch (err) { B.fail(err); }
        });
      };
    },
  });

  function done(root, c) {
    const pump = `https://pump.fun/coin/${encodeURIComponent(c.mint)}`;
    root.innerHTML = `
      <h1 class="page-h">Coin launched</h1>
      <p class="page-sub">It's live on pump.fun now.</p>
      <div class="tool-narrow">
        <div class="card ln-card">
          <div class="ln-done"><img src="${esc(c.image)}" alt=""><div class="row-main"><div class="row-name">${esc(c.name)}</div><div class="row-sub mono">${esc(c.symbol)}</div></div><span class="tag ok">Live</span></div>
          <div class="kv"><span>Coin address</span>${B.copyBtn(c.mint)}</div>
          <div class="kv"><span>Paired with</span>${coinTag(c.pair)}</div>
          ${c.dev !== "0" ? `<div class="kv"><span>Dev buy</span><span class="${!c.buyErr ? "num" : c.buyErr.unknown ? "" : "down"}" id="lnBuyRow">${!c.buyErr ? `up to ${amt(c.cap, c.pair)} ${esc(c.pair.symbol)}` : c.buyErr.unknown ? "Not confirmed yet" : "Didn't go through"}</span></div>` : ""}
          ${!c.buyErr ? "" : c.buyErr.unknown
            ? `<div class="notice warn" id="lnBuyNote">${icon("circle-alert")}<div>The dev buy was sent but isn't confirmed yet, and it may still land. Don't buy again until it shows in your wallet's activity.${c.buyErr.sig ? ` <a href="${esc(B.solscan(c.buyErr.sig))}" target="_blank" rel="noopener">View it</a>` : ""}</div></div>`
            : `<div class="notice err">${icon("circle-alert")}<div>The dev buy didn't go through (${why(c.buyErr.text)}). Your coin is live. Check your wallet's activity before buying again from the coin page.</div></div>`}
          <div class="kv"><span>Creator fees</span><span id="lnFeesRow">${c.feeShares ? (c.splitErr ? (c.splitErr.unknown ? "Split not confirmed yet" : "Split not set yet") : `Split ${c.feeShares.length} ways`) : "All to you"}</span></div>
          <div id="lnSplitErr"></div>
          <div class="sep"></div>
          <div class="links">
            <a class="btn btn-sm" href="${esc(pump)}" target="_blank" rel="noopener">${icon("external-link")}pump.fun</a>
            <a class="btn btn-ghost btn-sm" href="#/coin/${esc(c.mint)}">${icon("coins")}Coin page</a>
            <a class="btn btn-ghost btn-sm" href="${esc(B.solscan(c.sig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a>
            <a class="btn btn-ghost btn-sm" href="#/create" id="lnAgain">${icon("plus")}Launch another</a>
          </div>
        </div>
      </div>`;
    $("#lnAgain", root).onclick = (e) => { e.preventDefault(); B.render(); };
    if (c.splitErr) paintSplitRetry(root, c);
    // Keep watching an unanswered dev buy and update the row when it settles.
    if (c.buyErr?.unknown && c.buyErr.sig && B.watch) B.watch(c.buyErr.sig).then(() => {
      if (!B.alive(root)) return;
      $("#lnBuyRow", root).textContent = `up to ${amt(c.cap, c.pair)} ${c.pair.symbol}`; $("#lnBuyRow", root).className = "num";
      $("#lnBuyNote", root).hidden = true;
    }, (e) => {
      if (!B.alive(root) || e?.unknown) return;
      $("#lnBuyRow", root).textContent = "Didn't go through"; $("#lnBuyRow", root).classList.add("down");
      $("#lnBuyNote", root).className = "notice err";
      $("#lnBuyNote", root).innerHTML = `${icon("circle-alert")}<div>The dev buy didn't go through (${why(e.message)}). Your coin is live. You can buy from the coin page.</div>`;
    });
  }

  // The create landed but the split didn't: offer to set it (once) from here.
  function paintSplitRetry(root, c) {
    const box = $("#lnSplitErr", root);
    box.innerHTML = `<div class="notice warn">${icon("circle-alert")}<div>${c.splitErr.unknown ? "The fee split was sent but isn't confirmed yet, and it may still land. If it doesn't show in your wallet's activity, set it here (a second try is refused if the first one landed)." : `The fee split didn't go through (${why(c.splitErr.text)}). Your coin is live and all creator fees go to you until you set it.`}<div class="ln-retry"><button class="btn btn-sm" id="lnRetry">${icon("split")}Set fee split</button></div></div></div>`;
    $("#lnRetry", root).onclick = (e) => B.busy(e.currentTarget, async (step) => {
      try {
        await B.config();
        if (B.cfg.blocked) return B.toast("This isn't available in your region.", "err");
        const ok = await B.confirm({ title: "Set the fee split?", ok: "Set split", body: `<div class="ln-review"><ul class="ln-list">${c.feeShares.map((x) => `<li class="kv"><span class="mono">${esc(fmt.short(x.address))}</span><span class="num">${x.bps / 100}%</span></li>`).join("")}</ul><div class="notice warn">${icon("circle-alert")}<div><b>Locked once set.</b> You can't change it later.</div></div></div>` });
        if (!ok) return;
        step("Checking…");
        const r = await B.post("/api/launch/feeshare", { wallet: window.wallet.address, mint: c.mint, feeShares: c.feeShares });
        if (r.problem) return B.toast(r.problem, "err");
        step("Approve in your wallet…");
        const [signed] = await window.wallet.signAll([r.feeShareTx]);
        const sig = await B.sendSigned(signed, step);
        B.toast("Fee split set.", "ok", { href: B.solscan(sig), text: "View" });
        if (B.alive(root)) { box.innerHTML = `<div class="notice ok">${icon("check")}<div>Fee split set.</div></div>`; $("#lnFeesRow", root).textContent = `Split ${c.feeShares.length} ways`; }
      } catch (err) { B.fail(err); }
    });
  }

  // ---------------- claim ----------------
  B.tool({
    id: "claim", group: "Launch", title: "Claim creator fees", desc: "Claim your creator fees", icon: "hand-coins", order: 20,
    render(root) {
      root.innerHTML = `
        <h1 class="page-h">Claim creator fees</h1>
        <p class="page-sub">Collect the creator fees your pump.fun coins have earned, on the curve and on PumpSwap.</p>
        <div class="tool-narrow" id="clBody"></div>`;
      const body = $("#clBody", root);
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paint(); };
      window.addEventListener("wallet", onWallet);
      paint();

      async function paint() {
        const wallet = B.needWallet(body, "see your creator fees");
        if (!wallet) return;
        body.innerHTML = `<div class="card">${B.skeleton(2)}</div>`;
        let r;
        try { await B.config(); r = await B.post("/api/launch/claim", { wallet, quoteMints: B.store.get(PAIRS_KEY, []) }); }
        catch (e) { if (B.alive(root) && window.wallet.address === wallet) body.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(e.message)}<div class="ln-retry"><button class="btn btn-ghost btn-sm" id="clRetry">${icon("refresh-cw")}Try again</button></div></div></div>`; $("#clRetry", root) && ($("#clRetry", root).onclick = paint); return; }
        if (!B.alive(root) || window.wallet.address !== wallet) return;
        const tokens = r.tokens || [], sol = BigInt(r.totalLamports) > 0n, has = sol || tokens.length > 0;
        const amtText = (t) => `${amt(t.total, t)} ${t.symbol}`, amtHtml = (t) => esc(amtText(t));
        const curve = BigInt(r.pumpLamports) > 0n, swap = BigInt(r.ammLamports) > 0n;
        const kvSol = (k, v) => `<div class="kv"><span>${k}</span><span class="num">${fmt.sol(v, 6)} SOL</span></div>`;
        body.innerHTML = `
          <div class="card ln-card ln-claim">${has ? `
            <span class="label">Ready to claim</span>
            ${sol ? `<div class="big">${fmt.sol(r.totalLamports, 6)} SOL</div>
            ${curve && swap ? kvSol("From coins on the curve", r.pumpLamports) + kvSol("From coins on PumpSwap", r.ammLamports) : curve || swap ? `<div class="note">From coins on ${curve ? "the curve" : "PumpSwap"}</div>` : ""}` : ""}
            ${tokens.length ? `${sol ? `<div class="sep"></div><span class="label">From coins paired with other tokens</span>` : ""}${tokens.map((t) => `<div class="kv">${coinTag(t)}<span class="num">${amtHtml(t)}</span></div>`).join("")}` : ""}
            <div class="sep"></div>
            <div id="clAct">${B.cfg.blocked ? B.blockedNotice() : `<button class="btn btn-wide" id="clGo">${icon("hand-coins")}${tokens.length ? "Claim all" : `Claim ${fmt.sol(r.totalLamports, 6)} SOL`}</button>`}</div>` : `
            <div class="empty">No creator fees to claim yet. Fees from coins you created show up here as people trade them.</div>`}
          </div>
          ${fine("Coins with a fee split pay their wallets through pump.fun's split, not here. Fees still sitting on a curve from newer trades show up after someone sweeps them.")}`;
        const go = $("#clGo", root);
        if (go) go.onclick = () => B.busy(go, async (step) => {
          try {
            step("Checking…");
            const b = await B.post("/api/launch/claim", { wallet, build: true, quoteMints: B.store.get(PAIRS_KEY, []) });
            if (b.problem) return B.toast(b.problem, "err");
            step("Approve in your wallet…");
            const signed = await window.wallet.signAll(b.transactions);
            let sig;
            for (const [n, tx] of signed.entries()) sig = await B.sendSigned(tx, (t) => step(signed.length > 1 && t === "Sending…" ? `Claiming ${n + 1} of ${signed.length}…` : t));
            const what = [...(BigInt(b.totalLamports) > 0n ? [`${fmt.sol(b.totalLamports, 6)} SOL`] : []), ...(b.tokens || []).map(amtText)].join(", ");
            B.toast(`Claimed ${what}.`, "ok", { href: B.solscan(sig), text: "View" });
            if (B.alive(root)) paint();
          } catch (e) { B.fail(e); if (B.alive(root)) paint(); }
        });
      }
    },
  });
})();
