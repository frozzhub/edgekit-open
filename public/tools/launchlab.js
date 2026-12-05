// LaunchLab tools: "launchlab" (launch a coin on Raydium LaunchLab, through the Raydium or LetsBonk platform, with
// every curve option and an optional dev buy in the same transaction) and "launchlab-claim" (creator fees from curve
// trades). The coin's mint key is made here with WebCrypto Ed25519 and never leaves the browser.
(() => {
  const B = window.B, { $, esc, icon, fmt } = B;
  const MAX_IMAGE = 2 * 1024 * 1024, TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const SOL_MINT = "So11111111111111111111111111111111111111112", ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const PAIRS_KEY = "launchlabPairs"; // pair mints this browser launched with, so the claim page finds their fees
  const D = 6, TEN6 = 10n ** 6n; // LaunchLab coins always have 6 decimals

  let libP;
  const loadLib = () => (libP ||= new Promise((res, rej) => {
    if (window.LaunchLib) return res(window.LaunchLib);
    const s = document.createElement("script");
    s.src = "/lib/launch.js";
    s.onload = () => res(window.LaunchLib);
    s.onerror = () => { libP = null; rej(new Error("Couldn't load the launch helper. Reload the page.")); };
    document.head.append(s);
  }));

  // Layout only (the shared ln-* classes come from tools/launch.js); colours come from the shared variables.
  if (!document.getElementById("ll-css")) {
    const st = document.createElement("style");
    st.id = "ll-css";
    st.textContent = `
.ll-adv{margin-top:4px}
.ll-adv>summary{cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--soft);padding:6px 0}
.ll-adv>summary::-webkit-details-marker{display:none}
.ll-adv>summary .i{transition:transform .15s}
.ll-adv[open]>summary .i{transform:rotate(180deg)}
.ll-adv-body{padding-top:10px}
.ll-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.ll-unit{position:relative;min-width:0}
.ll-unit .input{padding-right:var(--pr,48px)}
.ll-unit span{position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:13px;pointer-events:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ll-seg{display:flex;flex-wrap:wrap}
.ll-seg button{flex:1}
.ll-h{font-size:12.5px;color:var(--faint);margin:14px 0 8px}
@media (max-width:520px){.ll-two{grid-template-columns:1fr}}`;
    document.head.append(st);
  }

  async function upload(file) {
    const fd = new FormData(); fd.append("file", file);
    const res = await fetch("/api/launch/media", { method: "POST", body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "The image didn't upload. Try again.");
    return d.image;
  }
  // Token-2022 ScaledUiAmount pairs (review 4, B1): wallets show raw x scale / 10^decimals; raw stays raw on the server.
  const ONE = 10n ** 12n, mult = (p) => BigInt(Math.round((p?.scale > 0 ? p.scale : 1) * 1e12));
  const toUi = (raw, p) => (BigInt(raw) * mult(p)) / ONE, fromUi = (ui, p) => (BigInt(ui) * ONE) / mult(p);
  const amt = (raw, p, dp = Math.min(p.decimals, 6)) => fmt.units(toUi(raw, p).toString(), p.decimals, dp);
  const tokenText = (raw) => fmt.num(Number(BigInt(raw) / 1000n) / 1000);
  const pctOf = (part, whole) => { try { return (Number((BigInt(part) * 10000n) / BigInt(whole)) / 100).toFixed(2).replace(/\.?0+$/, "") + "%"; } catch { return ""; } };
  const rate = (r) => `${(Number(r) / 10_000).toFixed(4).replace(/\.?0+$/, "")}%`; // fee rates are per 1,000,000
  const days = (sec) => { const d = Number(sec) / 86400; return `${+d.toFixed(2)} day${d === 1 ? "" : "s"}`; };
  const coinTag = (c) => `<span class="ln-kv-coin">${B.avatar(c)}<span>${esc(c.symbol)}</span></span>`;
  async function balanceOf(wallet, q) {
    try {
      if (q.mint === SOL_MINT) return String((await B.rpc("getBalance", [wallet, { commitment: "confirmed" }])).value);
      const r = await B.rpc("getTokenAccountsByOwner", [wallet, { mint: q.mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      return String(r.value.reduce((t, a) => t + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n));
    } catch { return null; }
  }

  // ---------------- launch ----------------
  B.tool({
    id: "launchlab", group: "Launch", title: "Launch on LaunchLab", desc: "Launch a coin on Raydium LaunchLab or LetsBonk", icon: "rocket", order: 15,
    render(root) {
      const s = { file: null, image: null, imageFor: null, uri: null, uriFor: null, mint: null, links: false, opts: null, platform: null, pair: null, found: null, bal: null, feeOn: 0 };
      root.innerHTML = `
        <h1 class="page-h">Launch on LaunchLab</h1>
        <p class="page-sub">Launch a coin on Raydium's LaunchLab bonding curve from your own wallet. You sign everything.</p>
        <div class="tool-narrow">
          <div id="llNo" hidden></div>
          <form class="card" id="llForm" novalidate>
            <div class="ln-top">
              <label class="ln-drop" id="llDrop"><input type="file" id="llFile" accept="${TYPES.join(",")}" aria-label="Coin image"><div id="llDropTxt">${icon("image-plus")}Drop an image or choose one</div></label>
              <div>
                <div class="ln-names">
                  <div class="field"><label for="llName">Name</label><input class="input" id="llName" maxlength="32" autocomplete="off" placeholder="Coin name"></div>
                  <div class="field"><label for="llSym">Ticker</label><input class="input mono" id="llSym" maxlength="10" autocomplete="off" placeholder="TICKER"></div>
                </div>
                <p class="note" style="margin:0">PNG, JPG, WebP or GIF, up to 2 MB. Square works best.</p>
              </div>
            </div>
            <div class="field"><label for="llDesc">Description <span class="ln-count dim num" id="llCount">0/500</span></label><textarea class="input" id="llDesc" maxlength="500" placeholder="What's the coin about? (optional)"></textarea></div>
            <button type="button" class="btn btn-ghost btn-sm" id="llLinksBtn">${icon("link")}Add links</button>
            <div id="llLinks" hidden class="ln-sec">
              <div class="field"><label for="llX">X</label><input class="input" id="llX" inputmode="url" placeholder="https://x.com/…" autocomplete="off"></div>
              <div class="field"><label for="llTg">Telegram</label><input class="input" id="llTg" inputmode="url" placeholder="https://t.me/…" autocomplete="off"></div>
              <div class="field"><label for="llWeb">Website</label><input class="input" id="llWeb" inputmode="url" placeholder="https://…" autocomplete="off"></div>
            </div>
            <div class="sep"></div>
            <div class="field">
              <label>Launch through</label>
              <div class="seg full ll-seg" id="llPlat" role="radiogroup" aria-label="Platform"><button type="button" disabled>Loading…</button></div>
              <div class="note" id="llPlatNote"></div>
            </div>
            <div class="field">
              <label for="llPairQ">Pair with</label>
              <div class="ln-pair-top"><div class="chips ln-pairs" id="llPairs" role="listbox" aria-label="Pair token">${'<div class="skel ln-skel"></div>'.repeat(2)}</div>
                <input class="input" id="llPairQ" placeholder="Or paste a token address" autocomplete="off" spellcheck="false" aria-label="Pair token address"></div>
              <div class="note" id="llPairNote"></div>
            </div>
            <div class="field">
              <label for="llBuy">Dev buy (optional) <span class="ln-count dim num" id="llBal"></span></label>
              <div class="ll-unit"><input class="input num" id="llBuy" inputmode="decimal" placeholder="0" autocomplete="off"><span id="llUnit">SOL</span></div>
              <div class="chips" id="llChips" style="margin-top:8px"></div>
              <div class="note" id="llQuote">Buy your own coin in the same transaction as the launch, before anyone else can.</div>
            </div>
            <details class="ll-adv" id="llAdv"><summary>${icon("sliders-horizontal")}Advanced: curve, lock, token, slippage ${icon("chevron-down")}</summary>
              <div class="ll-adv-body">
                <div class="ll-h">Curve</div>
                <div class="ll-two">
                  <div class="field"><label for="llSupply">Total supply</label><div class="ll-unit"><input class="input num" id="llSupply" inputmode="numeric" value="1,000,000,000" autocomplete="off"><span>tokens</span></div></div>
                  <div class="field"><label for="llSell">Sold on the curve</label><div class="ll-unit"><input class="input num" id="llSell" inputmode="decimal" value="79.31" autocomplete="off"><span>%</span></div></div>
                </div>
                <div class="field"><label for="llRaise">Raise target <span class="ln-count dim" id="llRaiseMin"></span></label><div class="ll-unit"><input class="input num" id="llRaise" inputmode="decimal" autocomplete="off"><span id="llRaiseUnit">SOL</span></div>
                  <div class="note">When buyers have paid this much in, the curve is full and the coin moves to a Raydium CPMM pool with the rest of the supply.</div></div>
                <div class="field"><div id="llFeeBox"><label>Creator fees from the CPMM pool, paid in</label>
                  <div class="seg full" id="llFeeOn"><button type="button" data-v="0" class="on">Pair token only</button><button type="button" data-v="1">Both tokens</button></div></div>
                  <div class="note" id="llCpmmNote"></div></div>
                <div class="ll-h">Lock (vesting)</div>
                <div class="field"><label for="llLock">Locked for you</label><div class="ll-unit"><input class="input num" id="llLock" inputmode="decimal" placeholder="0" autocomplete="off"><span>% of supply</span></div></div>
                <div class="ll-two" id="llLockBox" hidden>
                  <div class="field"><label for="llCliff">Cliff</label><div class="ll-unit"><input class="input num" id="llCliff" inputmode="decimal" placeholder="0" autocomplete="off"><span>days</span></div></div>
                  <div class="field"><label for="llUnlock">Then unlocks over</label><div class="ll-unit"><input class="input num" id="llUnlock" inputmode="decimal" placeholder="30" autocomplete="off"><span>days</span></div></div>
                </div>
                <div class="note" id="llLockNote">Locked tokens aren't sold on the curve. They start unlocking after the coin moves to its pool, and you claim them on Raydium.</div>
                <div class="ll-h">Token</div>
                <label class="check"><input type="checkbox" id="llT22"><span>Token-2022 coin, with an optional transfer fee</span></label>
                <div class="note" id="llT22Note"></div>
                <div class="ll-two ln-sec" id="llT22Box" hidden style="margin-top:12px">
                  <div class="field"><label for="llTfee">Transfer fee (up to 5%)</label><div class="ll-unit"><input class="input num" id="llTfee" inputmode="decimal" placeholder="0" autocomplete="off"><span>%</span></div></div>
                  <div class="field"><label for="llTmax">Fee cap per transfer</label><div class="ll-unit"><input class="input num" id="llTmax" inputmode="decimal" placeholder="1,000,000" autocomplete="off"><span>tokens</span></div></div>
                </div>
                <div class="ll-h">Dev buy</div>
                <div class="field"><label for="llSlip">Slippage</label><div class="ll-unit"><input class="input num" id="llSlip" inputmode="decimal" value="1" autocomplete="off"><span>%</span></div>
                  <div class="note">The dev buy runs in the launch transaction, so nobody can buy before it. Slippage only guards against our maths being off.</div></div>
                <div class="note" id="llLimits"></div>
              </div>
            </details>
            <div class="sep"></div>
            <div id="llAct"></div>
            <p class="note" style="margin:10px 0 0">You'll see the exact cost from a test run before you sign. Launching is permanent.</p>
          </form>
        </div>`;
      const f = $("#llForm", root), buy = $("#llBuy", root);

      // Image + text
      const drop = $("#llDrop", root), fileIn = $("#llFile", root);
      function setFile(file) {
        if (!file) return;
        if (!TYPES.includes(file.type)) return B.toast("Use a PNG, JPG, WebP or GIF image.", "err");
        if (file.size > MAX_IMAGE) return B.toast("The image can be at most 2 MB.", "err");
        s.file = file;
        $("#llDropTxt", root).innerHTML = `<img alt="Coin image preview" src="${URL.createObjectURL(file)}">`;
      }
      fileIn.onchange = () => setFile(fileIn.files[0]);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
      drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); setFile(e.dataTransfer.files[0]); };
      $("#llDesc", root).oninput = (e) => ($("#llCount", root).textContent = `${e.target.value.length}/500`);
      $("#llLinksBtn", root).onclick = () => { s.links = !s.links; $("#llLinks", root).hidden = !s.links; $("#llLinksBtn", root).innerHTML = s.links ? `${icon("minus")}Hide links` : `${icon("link")}Add links`; };

      // Options from chain: platforms (fees), listed pairs (config limits)
      const isSol = () => s.pair?.mint === SOL_MINT;
      async function loadOptions() {
        try {
          s.opts = await B.api("/api/launchlab/options");
          if (!B.alive(root)) return;
          s.platform = s.opts.platforms[0]; s.pair = s.opts.quotes[0];
          paintPlatforms(); paintPairs(); pairChanged();
        } catch (e) {
          if (!B.alive(root)) return;
          $("#llPlat", root).innerHTML = "";
          $("#llPlatNote", root).innerHTML = `Couldn't read LaunchLab's settings (${esc(e.message)}). <button type="button" class="btn btn-ghost btn-sm" id="llRetry">${icon("refresh-cw")}Try again</button>`;
          $("#llRetry", root).onclick = loadOptions;
        }
      }
      function paintPlatforms() {
        $("#llPlat", root).innerHTML = s.opts.platforms.map((p) => `<button type="button" role="radio" aria-checked="${p.id === s.platform.id}" class="${p.id === s.platform.id ? "on" : ""}" data-id="${esc(p.id)}" ${p.restricted ? "disabled" : ""}>${esc(p.label)}</button>`).join("");
        const p = s.platform, total = BigInt(p.feeRate) + BigInt(p.creatorFeeRate) + BigInt(s.pair?.config.tradeFeeRate || 0);
        $("#llPlatNote", root).textContent = `Trading fee on the curve ${rate(total)}${BigInt(p.creatorFeeRate) > 0n ? `, of which ${rate(p.creatorFeeRate)} goes to you as creator` : ", none of it to the creator"}. Read from ${p.label}'s settings on Solana.`;
        // Review 5, B1: a platform with its own CPMM creator (LetsBonk) takes the pool's creator fee after the move.
        $("#llFeeBox", root).hidden = !!p.cpCreator;
        $("#llCpmmNote", root).textContent = p.cpmmCreatorFeeRate == null ? "" : p.cpCreator
          ? `After the move, the pool's ${rate(p.cpmmCreatorFeeRate)} creator fee goes to ${p.label}, not to you. ${p.label} can change this setting.`
          : `After the move, ${p.label}'s pool pays the creator ${rate(p.cpmmCreatorFeeRate)} of trading volume. You claim it on Raydium. ${p.label} can change this setting.`;
        // Review 5, B2: LaunchLab holds the fee authorities, then hands them to the platform's key (1111…1111 today).
        $("#llT22Note", root).textContent = `Nobody can collect a transfer fee here, not even you. Holders lose it on every transfer, including your dev buy.${p.transferFeeAuth ? ` After the move it can be collected by ${p.label}.` : ` ${p.label} could choose to collect it later.`}`;
      }
      $("#llPlat", root).onclick = (e) => {
        const b = e.target.closest("[data-id]"); if (!b || !s.opts) return;
        s.platform = s.opts.platforms.find((p) => p.id === b.dataset.id); paintPlatforms(); quote();
      };

      // Pair with: SOL, USD1, or a pasted token LaunchLab has a curve for
      const pairsEl = $("#llPairs", root), pairQ = $("#llPairQ", root), pairNote = $("#llPairNote", root);
      function paintPairs() {
        const list = [...s.opts.quotes, ...(s.found && !s.opts.quotes.some((q) => q.mint === s.found.mint) ? [s.found] : [])];
        pairsEl.innerHTML = list.map((r) => `<button type="button" role="option" aria-selected="${r.mint === s.pair.mint}" class="chip ln-q ${r.mint === s.pair.mint ? "on" : ""}" data-m="${esc(r.mint)}" title="${esc(r.name || r.symbol)}">${B.avatar(r)}<b>${esc(r.symbol)}</b>${r.listed ? "" : `<span class="dim mono">${esc(fmt.short(r.mint))}</span>`}</button>`).join("");
      }
      let fSeq = 0, fTimer;
      pairQ.oninput = () => {
        const q = pairQ.value.trim(), seq = ++fSeq; clearTimeout(fTimer);
        if (!q) { pairNote.textContent = pairText(); return; }
        if (!ADDR.test(q)) { pairNote.textContent = "Paste the token's address."; return; }
        pairNote.textContent = "Checking that token with LaunchLab…";
        fTimer = setTimeout(async () => {
          try {
            const r = await B.api(`/api/launchlab/quote-mint?mint=${encodeURIComponent(q)}`);
            if (!B.alive(root) || seq !== fSeq) return;
            if (!r.ok) { pairNote.textContent = r.reason; return; }
            s.found = r; paintPairs(); pairNote.textContent = `Found ${r.name || r.symbol}. Tap it to pair with it. Any coin can copy a name: check the address.`;
          } catch (e) { if (B.alive(root) && seq === fSeq) pairNote.textContent = e.message; }
        }, 250);
      };
      pairsEl.onclick = (e) => {
        const c = e.target.closest("[data-m]"); if (!c || !s.opts) return;
        const next = [...s.opts.quotes, ...(s.found ? [s.found] : [])].find((r) => r.mint === c.dataset.m);
        if (!next || next.mint === s.pair.mint) return;
        s.pair = next; pairChanged();
      };
      const pairText = () => `Your coin trades against ${s.pair.symbol}. Buyers pay in ${s.pair.symbol} and fees are paid in it too.`;
      function pairChanged() {
        paintPairs(); paintPlatforms(); pairNote.textContent = pairText();
        const p = s.pair, c = p.config, unit = p.symbol;
        $("#llRaiseUnit", root).textContent = unit; $("#llUnit", root).textContent = unit;
        for (const id of ["#llRaise", "#llBuy"]) $(id, root).parentElement.style.setProperty("--pr", `calc(${Math.min(unit.length, 12)}ch + 26px)`);
        $("#llRaise", root).value = p.defaultRaise ? fmt.units(toUi(p.defaultRaise, p).toString(), p.decimals, p.decimals).replace(/,/g, "") : "";
        $("#llRaiseMin", root).textContent = `min ${amt(c.minFundRaisingB, p)} ${unit}`;
        const pc = (r) => `${Number(r) / 10_000}%`;
        $("#llLimits", root).textContent = `${unit} pair limits read from chain: at least ${pc(c.minSellRateA)} sold on the curve, at most ${pc(c.maxLockRate)} locked, at least ${pc(c.minMigrateRateA)} left for the pool, supply at least ${fmt.num(Number(c.minSupplyA))} tokens.`;
        buy.value = ""; paintChips(); paintBalance(); quote();
      }

      // Advanced controls
      $("#llFeeOn", root).onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; s.feeOn = +b.dataset.v; root.querySelectorAll("#llFeeOn button").forEach((x) => x.classList.toggle("on", x === b)); };
      $("#llLock", root).oninput = () => { $("#llLockBox", root).hidden = !(Number($("#llLock", root).value) > 0); quote(); };
      $("#llT22", root).onchange = (e) => { $("#llT22Box", root).hidden = !e.target.checked; quote(); };
      for (const id of ["#llSupply", "#llSell", "#llRaise", "#llTfee", "#llSlip"]) $(id, root).addEventListener("input", () => quote());

      // Dev buy amount, balance and quote
      const toRawPair = (t) => { const lib = window.LaunchLib; if (!lib || !s.pair) return null; const ui = lib.toUnits(t, s.pair.decimals); if (ui == null || ui === "0") return ui; const r = fromUi(ui, s.pair); return r > 0n ? r.toString() : null; };
      function paintChips() {
        const opts = isSol() ? ["0", "0.1", "0.5", "1"] : ["0", ...(s.bal && s.bal !== "0" ? ["max"] : [])];
        $("#llChips", root).innerHTML = opts.map((v) => `<button type="button" class="chip ${(buy.value.trim() || "0") === v ? "on" : ""}" data-v="${v}">${v === "max" ? "Max" : `${v} ${esc(s.pair?.symbol || "")}`}</button>`).join("");
      }
      $("#llChips", root).onclick = (e) => {
        const c = e.target.closest(".chip"); if (!c) return;
        buy.value = c.dataset.v === "0" ? "" : c.dataset.v === "max" ? fmt.units(toUi(s.bal, s.pair).toString(), s.pair.decimals, s.pair.decimals).replace(/,/g, "") : c.dataset.v;
        quote();
      };
      let bSeq = 0;
      async function paintBalance() {
        const el = $("#llBal", root), w = window.wallet.address, seq = ++bSeq, pair = s.pair;
        s.bal = null; el.textContent = "";
        if (!w || !pair) return paintChips();
        const raw = await balanceOf(w, pair);
        if (!B.alive(root) || seq !== bSeq) return;
        s.bal = raw; el.textContent = raw == null ? "" : `You have ${amt(raw, pair)} ${pair.symbol}`;
        paintChips();
      }
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paintBalance(); };
      window.addEventListener("wallet", onWallet);

      // Every option, as the raw values the server takes. Throws plain words.
      function options() {
        const lib = window.LaunchLib, p = s.pair;
        if (!lib || !p || !s.platform) throw new Error("LaunchLab's settings are still loading.");
        const sup = $("#llSupply", root).value.replace(/[,\s]/g, "");
        if (!/^\d{1,13}$/.test(sup) || sup === "0") throw new Error("Enter the total supply as a whole number of tokens.");
        const supply = BigInt(sup) * TEN6;
        const sellBps = lib.pctToBps($("#llSell", root).value);
        if (!sellBps || sellBps >= 10000) throw new Error("Enter the share sold on the curve as a percent below 100, like 79.31.");
        const lockT = $("#llLock", root).value.trim(), lockBps = !lockT || Number(lockT) === 0 ? 0 : lib.pctToBps(lockT);
        if (lockBps == null) throw new Error("Enter the locked share as a percent, like 10.");
        const raiseUi = lib.toUnits($("#llRaise", root).value, p.decimals);
        if (!raiseUi || raiseUi === "0") throw new Error(`Enter the raise target in ${p.symbol}.`);
        const secs = (id, what) => { const t = $(id, root).value.trim(); if (!t) return "0"; const u = lib.toUnits(t, 4); if (u == null) throw new Error(`Enter the ${what} in days, like 30.`); return ((BigInt(u) * 86400n) / 10000n).toString(); };
        const o = {
          platform: s.platform.id, quoteMint: p.mint, migrateType: "cpmm", creatorFeeOn: s.platform.cpCreator ? 0 : s.feeOn,
          supply: supply.toString(), totalSellA: ((supply * BigInt(sellBps)) / 10000n).toString(), raise: fromUi(raiseUi, p).toString(),
          totalLocked: ((supply * BigInt(lockBps)) / 10000n).toString(), cliff: lockBps ? secs("#llCliff", "cliff") : "0", unlock: lockBps ? secs("#llUnlock", "unlock period") || "0" : "0",
          token2022: $("#llT22", root).checked,
        };
        if (lockBps && o.unlock === "0") o.unlock = String(30 * 86400); // the placeholder's 30 days
        if (o.token2022) {
          const ft = $("#llTfee", root).value.trim();
          if (ft && Number(ft) > 0) {
            const bps = lib.pctToBps(ft);
            if (!bps || bps > 500) throw new Error("The transfer fee can be up to 5%, with up to 2 decimals.");
            const mx = lib.toUnits($("#llTmax", root).value.trim() || "1000000", D);
            if (!mx || mx === "0") throw new Error("Enter the fee cap per transfer in tokens.");
            Object.assign(o, { transferFeeBps: bps, transferFeeMax: mx });
          }
        }
        const sl = $("#llSlip", root).value.trim();
        o.slippageBps = !sl || Number(sl) === 0 ? 0 : lib.pctToBps(sl);
        if (o.slippageBps == null || o.slippageBps > 5000) throw new Error("Slippage can be 0% to 50%.");
        const dev = isSol() ? lib.toUnits(buy.value, 9) : toRawPair(buy.value);
        if (dev == null) throw new Error(`Enter the dev buy as a number of ${p.symbol}, like ${isSol() ? "0.5" : "10"}.`);
        if (!isSol() && dev !== "0" && s.bal != null && BigInt(dev) > BigInt(s.bal)) throw new Error(`You have ${amt(s.bal, p)} ${p.symbol}. Lower the dev buy.`);
        o.devBuy = dev;
        return o;
      }

      let qTimer, qSeq = 0;
      function quote() {
        paintChips(); clearTimeout(qTimer);
        const q = $("#llQuote", root), seq = ++qSeq;
        let o; try { o = options(); } catch (e) { q.textContent = s.opts ? e.message : ""; return; }
        if (o.devBuy === "0") { q.textContent = "Buy your own coin in the same transaction as the launch, before anyone else can."; return; }
        q.textContent = "Working out tokens…";
        qTimer = setTimeout(async () => {
          try {
            const r = await B.post("/api/launchlab/quote", o);
            if (B.alive(root) && seq === qSeq) q.textContent = `About ${tokenText(r.tokens)} tokens, ${pctOf(r.tokens, r.supply)} of supply (at least ${tokenText(r.minTokens)}).`;
          } catch (e) { if (B.alive(root) && seq === qSeq) q.textContent = e.message; }
        }, 300);
      }
      buy.oninput = quote;

      // Action area: blocked, no Ed25519, or the launch button
      const act = $("#llAct", root);
      act.innerHTML = `<button class="btn btn-wide" id="llGo" type="submit">${icon("rocket")}Launch coin</button>`;
      B.config().then(() => { if (B.alive(root) && B.cfg.blocked) act.innerHTML = B.blockedNotice(); });
      loadLib().then((lib) => lib.newMint()).then((m) => { s.mint = m; quote(); }).catch((e) => {
        if (!B.alive(root)) return;
        const no = $("#llNo", root); no.hidden = false;
        no.innerHTML = `<div class="notice" style="margin-bottom:14px">${icon("circle-alert")}<div>${/helper/.test(e?.message) ? esc(e.message) : "This browser can't make the coin's address key (it needs Ed25519 in WebCrypto). Use a current Chrome, Edge, Firefox or Safari."}</div></div>`;
        f.hidden = true;
      });
      loadOptions();

      f.onsubmit = (e) => {
        e.preventDefault();
        const btn = $("#llGo", root); if (!btn) return;
        B.busy(btn, async (step) => {
          let o, name, symbol, pair;
          try {
            name = $("#llName", root).value.trim(); symbol = $("#llSym", root).value.trim();
            if (!s.file) throw new Error("Add an image for the coin.");
            if (!name) throw new Error("Add a name.");
            if (!symbol) throw new Error("Add a ticker.");
            if (/\s/.test(symbol)) throw new Error("The ticker can't have spaces.");
            o = options(); pair = s.pair; // same tick as options(): a chip tapped during connect can't change it (review 5, S1)
          } catch (err) { return B.toast(err.message, "err"); }
          const sol = pair.mint === SOL_MINT;
          let created = null;
          try {
            await B.config(); if (B.cfg.blocked) return;
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            const wallet = window.wallet.address, lib = await loadLib();
            if (!s.mint) throw new Error("The coin address key isn't ready. Reload the page.");
            if (s.imageFor !== s.file) { step("Uploading image…"); s.image = await upload(s.file); s.imageFor = s.file; }
            const links = s.links ? { twitter: $("#llX", root).value.trim(), telegram: $("#llTg", root).value.trim(), website: $("#llWeb", root).value.trim() } : {};
            const meta = { name, symbol, description: $("#llDesc", root).value.trim(), image: s.image, ...links }, key = JSON.stringify(meta);
            if (s.uriFor !== key) { step("Saving details…"); s.uri = (await B.post("/api/launch/metadata", meta)).uri; s.uriFor = key; }
            step("Checking…");
            const r = await B.post("/api/launchlab/build", { ...o, wallet, mint: s.mint.pubkey, name, symbol, uri: s.uri });
            if (!B.alive(root)) return;
            if (r.problem) return B.toast(r.problem, "err");
            const m = r.summary, P = m.platform, tok = (raw) => `${tokenText(raw)} (${pctOf(raw, m.supply)})`, unit = esc(pair.symbol), pf = m.quote.transferFee;
            const ok = await B.confirm({
              title: `Launch ${m.name}?`, ok: "Launch",
              body: `<div class="kv"><span>Coin</span><span>${esc(m.name)} <span class="mono">${esc(m.symbol)}</span></span></div>
                <div class="kv"><span>Platform</span><span>${esc(P.label)}</span></div>
                <div class="kv"><span>Paired with</span>${coinTag(pair)}</div>
                ${pair.listed ? "" : `<div class="kv"><span>Pair address</span>${B.copyBtn(pair.mint)}</div>`}
                <div class="kv"><span>Curve trading fee</span><span class="num">${rate(BigInt(P.feeRate) + BigInt(P.creatorFeeRate) + BigInt(m.protocolFeeRate))} (${rate(P.creatorFeeRate)} to you)</span></div>
                <div class="kv"><span>Supply</span><span class="num">${tokenText(m.supply)} tokens${m.token2022 ? ", Token-2022" : ""}</span></div>
                <div class="kv"><span>Sold on the curve</span><span class="num">${tok(m.totalSellA)}</span></div>
                <div class="kv"><span>Raise target</span><span class="num">${amt(m.raise, pair)} ${unit}</span></div>
                <div class="kv"><span>Moves to</span><span>${P.cpCreator ? `Raydium CPMM pool. Its creator fee goes to ${esc(P.label)}, not to you` : `Raydium CPMM pool, creator fees in ${m.creatorFeeOn ? "both tokens" : unit}`}</span></div>
                <div class="kv"><span>Locked for you</span><span class="num">${m.totalLocked === "0" ? "None" : `${tok(m.totalLocked)}, ${m.cliff === "0" ? "no cliff" : `${days(m.cliff)} cliff`}, then over ${days(m.unlock)}`}</span></div>
                ${m.transferFee ? `<div class="kv"><span>Transfer fee</span><span class="num">${m.transferFee.bps / 100}%, at most ${tokenText(m.transferFee.maxFee)} tokens a transfer</span></div>
                <div class="note">Nobody can collect this fee, not even you. Holders lose it on every transfer, including your dev buy.</div>` : ""}
                <div class="kv"><span>Dev buy</span><span class="num">${m.devBuy === "0" ? "None" : `exactly ${amt(m.devBuy, pair)} ${unit}`}</span></div>
                ${m.devBuy !== "0" ? `<div class="kv"><span>You get</span><span class="num">about ${tok(m.tokens)}, at least ${tokenText(m.minTokens)}${pf ? `, after ${esc(pair.symbol)}'s own ${pf.bps / 100}% transfer fee` : ""}</span></div>` : ""}
                <div class="kv"><span>${sol ? "Leaves your wallet (test run)" : "SOL for the launch (test run)"}</span><span class="num">${m.costLamports ? fmt.sol(m.costLamports, 6) + " SOL" : "–"}</span></div>
                <div class="note" style="margin-top:8px"><b>Launching is permanent.</b> The name, ticker, image, platform, pair, supply, curve, raise target, lock${m.transferFee ? ", transfer fee" : ""} and creator fee option can't be changed.</div>`,
            });
            if (!ok || !B.alive(root)) return;
            step("Approve in your wallet…");
            // The mint signs first: wallets won't touch a tx another key already signed. Re-sign over what came back.
            const pre = await lib.signWith(window.wallet.fromB64(r.createTx), s.mint.pubkey, s.mint.privateKey);
            const [signed] = await window.wallet.signAll([window.wallet.toB64(pre)]);
            const final = window.wallet.toB64(await lib.signWith(window.wallet.fromB64(signed), s.mint.pubkey, s.mint.privateKey));
            created = { ...m, pair, mint: s.mint.pubkey, image: URL.createObjectURL(s.file) };
            // Keep the key until the create confirms (review 5, N8): a retry after a definite failure reuses it, so only one coin can land.
            const mint = s.mint.pubkey;
            if (!sol) { const l = B.store.get(PAIRS_KEY, []); if (!l.includes(pair.mint)) B.store.set(PAIRS_KEY, [...l, pair.mint].slice(-20)); }
            const sig = await B.sendSigned(final, (t) => step(t === "Sending…" ? "Launching…" : t));
            if (B.alive(root)) done(root, { ...created, mint, sig });
            B.toast(`${m.name} is live on LaunchLab.`, "ok", { href: B.solscan(sig), text: "View" });
          } catch (err) {
            // An error with .unknown has no answer yet and may still land: never shown as failed (review 4, S2).
            if (created && err?.unknown && B.alive(root)) return done(root, { ...created, sig: err.signature, pending: true });
            B.fail(err);
          }
        });
      };
    },
  });

  function done(root, c) {
    const plat = c.platform.label === "LetsBonk" ? `https://letsbonk.fun/token/${encodeURIComponent(c.mint)}` : `https://raydium.io/launchpad/token/?mint=${encodeURIComponent(c.mint)}`;
    root.innerHTML = `
      <h1 class="page-h">${c.pending ? "Launch sent" : "Coin launched"}</h1>
      <p class="page-sub" id="llDoneSub">${c.pending ? "It isn't confirmed yet and may still land. Don't launch it again until you've checked your wallet's activity." : `It's live on ${esc(c.platform.label)} now.`}</p>
      <div class="tool-narrow">
        <div class="card">
          <div class="ln-done"><img src="${esc(c.image)}" alt=""><div><div class="row-name">${esc(c.name)}</div><div class="row-sub mono">${esc(c.symbol)}</div></div></div>
          <div class="kv"><span>Coin address</span>${B.copyBtn(c.mint)}</div>
          <div class="kv"><span>Paired with</span>${coinTag(c.pair)}</div>
          ${c.devBuy !== "0" ? `<div class="kv"><span>Dev buy</span><span class="num">${amt(c.devBuy, c.pair)} ${esc(c.pair.symbol)} for at least ${tokenText(c.minTokens)} tokens</span></div>` : ""}
          ${c.totalLocked !== "0" ? `<div class="kv"><span>Locked for you</span><span class="num">${tokenText(c.totalLocked)} tokens</span></div>` : ""}
          <div class="sep"></div>
          <div class="links">
            <a class="btn btn-sm" href="${esc(plat)}" target="_blank" rel="noopener">${icon("external-link")}${esc(c.platform.label)}</a>
            <a class="btn btn-ghost btn-sm" href="#/coin/${esc(c.mint)}">${icon("coins")}Coin page</a>
            ${c.sig ? `<a class="btn btn-ghost btn-sm" href="${esc(B.solscan(c.sig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a>` : ""}
            <a class="btn btn-ghost btn-sm" href="#/launchlab" id="llAgain">${icon("plus")}Launch another</a>
          </div>
        </div>
      </div>`;
    $("#llAgain", root).onclick = async (e) => {
      e.preventDefault();
      if (c.pending && !(await B.confirm({ title: "Launch another coin?", ok: "Launch another", body: "Your last launch isn't confirmed yet and may still land. If it does, you'll have two coins and two dev buys. Check your wallet's activity first." }))) return;
      B.render();
    };
    if (c.pending && c.sig && B.watch) B.watch(c.sig).then(() => {
      c.pending = false;
      if (!B.alive(root)) return;
      root.querySelector(".page-h").textContent = "Coin launched";
      $("#llDoneSub", root).textContent = `It's live on ${c.platform.label} now.`;
    }, (e) => {
      if (!B.alive(root) || e?.unknown) return;
      root.querySelector(".page-h").textContent = "Launch didn't go through";
      $("#llDoneSub", root).textContent = `${e.message} Nothing was launched. You can try again with a new coin address.`;
    });
  }

  // ---------------- claim ----------------
  B.tool({
    id: "launchlab-claim", group: "Launch", title: "Claim LaunchLab fees", desc: "Claim creator fees from your LaunchLab coins", icon: "hand-coins", order: 16,
    render(root) {
      root.innerHTML = `
        <h1 class="page-h">Claim LaunchLab fees</h1>
        <p class="page-sub">Collect the creator fees your LaunchLab coins earned while trading on their curve.</p>
        <div class="tool-narrow" id="lcBody"></div>`;
      const body = $("#lcBody", root);
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paint(); };
      window.addEventListener("wallet", onWallet);
      paint();

      async function paint() {
        const wallet = B.needWallet(body, "see your LaunchLab creator fees");
        if (!wallet) return;
        body.innerHTML = `<div class="card">${B.skeleton(2)}</div>`;
        let r;
        try { await B.config(); r = await B.post("/api/launchlab/claim", { wallet, quoteMints: B.store.get(PAIRS_KEY, []) }); }
        catch (e) {
          if (!B.alive(root) || window.wallet.address !== wallet) return;
          body.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="lcRetry">${icon("refresh-cw")}Try again</button></div></div></div>`;
          $("#lcRetry", root).onclick = paint; return;
        }
        if (!B.alive(root) || window.wallet.address !== wallet) return;
        const what = (x) => `${amt(x.amount, x)} ${x.symbol}`;
        body.innerHTML = `
          <div class="card">
            <span class="label">Ready to claim</span>
            ${r.fees.length ? r.fees.map((x) => `<div class="kv">${coinTag(x)}<span class="num">${esc(what(x))}</span></div>`).join("") : ""}
            <div class="sep"></div>
            <div id="lcAct">${B.cfg.blocked ? B.blockedNotice() : r.fees.length ? `<button class="btn btn-wide" id="lcGo">${icon("hand-coins")}Claim ${r.fees.length > 1 ? "all" : esc(what(r.fees[0]))}</button>` : `<div class="empty">No LaunchLab creator fees to claim yet. Fees from coins you launched show up here as people trade them on the curve.</div>`}</div>
          </div>
          <p class="note" style="margin-top:10px">Fees from the CPMM pool after a coin moves, and unlocked vested tokens, are claimed on Raydium. On LetsBonk coins, the pool's creator fee goes to LetsBonk.</p>`;
        const go = $("#lcGo", root);
        if (go) go.onclick = () => B.busy(go, async (step) => {
          try {
            step("Checking…");
            const b = await B.post("/api/launchlab/claim", { wallet, build: true, quoteMints: B.store.get(PAIRS_KEY, []) });
            if (b.problem) return B.toast(b.problem, "err");
            step("Approve in your wallet…");
            const signed = await window.wallet.signAll(b.transactions);
            let sig, pending = false;
            for (const [n, tx] of signed.entries()) {
              try { sig = await B.sendSigned(tx, (t) => step(signed.length > 1 && t === "Sending…" ? `Claiming ${n + 1} of ${signed.length}…` : t)); }
              catch (e) { if (!e?.unknown) throw e; pending = true; sig = e.signature; } // may still land: not a failure (S2)
            }
            B.toast(pending ? "Claim sent, not confirmed yet. Check your wallet's activity before claiming again." : `Claimed ${b.fees.map(what).join(", ")}.`, pending ? "info" : "ok", sig ? { href: B.solscan(sig), text: "View" } : null);
            if (B.alive(root)) paint();
          } catch (e) { B.fail(e); if (B.alive(root)) paint(); }
        });
      }
    },
  });
})();
