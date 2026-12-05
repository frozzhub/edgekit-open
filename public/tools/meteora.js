// Meteora tools: "meteora" (make a coin and its Meteora DAMM v2 pool, or a pool for a coin you hold) and
// "meteora-claim" (claim the trading fees your DAMM v2 positions earned). The coin's mint key and the pool
// position's NFT key are made here with WebCrypto Ed25519 and never leave the browser.
(() => {
  const B = window.B, { $, esc, icon, fmt } = B;
  const MAX_IMAGE = 2 * 1024 * 1024, TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SOL = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9, scale: 1 };
  const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6, scale: 1 };

  let libP;
  const loadLib = () => (libP ||= new Promise((res, rej) => {
    if (window.LaunchLib) return res(window.LaunchLib);
    const s = document.createElement("script");
    s.src = "/lib/launch.js";
    s.onload = () => res(window.LaunchLib);
    s.onerror = () => { libP = null; rej(new Error("Couldn't load the launch helper. Reload the page.")); };
    document.head.append(s);
  }));

  // Layout only; colours come from the shared variables.
  if (!document.getElementById("mt-css")) {
    const st = document.createElement("style");
    st.id = "mt-css";
    st.textContent = `
#mtForm [hidden],.mt-adv [hidden]{display:none!important}
.mt-top{display:grid;grid-template-columns:112px minmax(0,1fr);gap:16px;margin-bottom:14px}
.mt-top .field:last-child{margin-bottom:0}
.mt-drop{position:relative;width:112px;height:112px;border-radius:var(--r);border:1px dashed var(--line2);background:var(--panel2);display:grid;place-items:center;text-align:center;cursor:pointer;overflow:hidden;color:var(--muted);font-size:12px;padding:8px}
.mt-drop:focus-within,.mt-drop.over{border-color:var(--accent)}
.mt-drop input{position:absolute;inset:0;opacity:0;cursor:pointer}
.mt-drop img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.mt-drop .i{display:block;margin:0 auto 6px}
.mt-2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.mt-names{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:10px}
.mt-count{float:right}
.mt-unit{position:relative;min-width:0}
.mt-unit .input{padding-right:var(--pad,56px)}
.mt-unit span{position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:13px;pointer-events:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mt-seg{margin-bottom:10px;flex-wrap:wrap}
.mt-more{display:flex;align-items:center;gap:6px;width:100%;justify-content:space-between;padding:4px 0;color:var(--soft);font-size:13px;font-weight:500}
.mt-more .i{transition:transform .15s}.mt-more[aria-expanded="true"] .i{transform:rotate(180deg)}
.mt-adv h3{font-size:12.5px;color:var(--faint);font-weight:500;margin:16px 0 8px}
.mt-adv h3:first-child{margin-top:8px}
.mt-preview{padding:10px 12px;border-radius:8px;background:var(--g1);font-size:13px;color:var(--soft);margin-bottom:14px}
.mt-preview .kv{padding:3px 0}
.mt-done{display:flex;gap:14px;align-items:center;margin-bottom:14px}
.mt-done img{width:56px;height:56px;border-radius:var(--r-sm);object-fit:cover;flex:none}
.mt-pos{display:flex;gap:12px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}
.mt-pos:first-of-type{border-top:0}
.mt-pos .row-main{min-width:0;flex:1}
.mt-tag{display:inline-block;font-size:11px;padding:1px 6px;border-radius:4px;background:var(--g2);color:var(--soft);margin-left:6px;vertical-align:1px}
@media (max-width:520px){.mt-top{grid-template-columns:1fr}.mt-drop{width:100%;height:auto;aspect-ratio:1/1;max-width:180px}.mt-names{grid-template-columns:minmax(0,1fr) 96px}.mt-2{grid-template-columns:1fr}}`;
    document.head.append(st);
  }

  async function upload(file) {
    const fd = new FormData(); fd.append("file", file);
    const res = await fetch("/api/launch/media", { method: "POST", body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "The image didn't upload. Try again.");
    return d.image;
  }
  // Raw balance of a token in the wallet (SOL: lamports), or null if it can't be read.
  async function balanceOf(wallet, t) {
    try {
      if (t.mint === SOL.mint) return String((await B.rpc("getBalance", [wallet, { commitment: "confirmed" }])).value);
      const r = await B.rpc("getTokenAccountsByOwner", [wallet, { mint: t.mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      return String(r.value.reduce((n, a) => n + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n));
    } catch { return null; }
  }
  // ScaledUiAmount (review 4, B1): wallets show raw x scale / 10^decimals. Converted only here, rounding down.
  const ONE = 10n ** 12n, mult = (t) => BigInt(Math.round((t?.scale > 0 ? t.scale : 1) * 1e12));
  const toUi = (raw, t) => (BigInt(raw) * mult(t)) / ONE, fromUi = (ui, t) => (BigInt(ui) * ONE) / mult(t);
  const amt = (raw, t, dp = Math.min(t.decimals, 6)) => fmt.units(toUi(raw, t).toString(), t.decimals, dp);
  // Typed amount (wallet units) -> raw string; "0" for blank; null if not a number.
  const rawOf = (text, t) => { const ui = window.LaunchLib?.toUnits(text, t.decimals); if (ui == null || ui === "0") return ui; return fromUi(ui, t).toString(); };
  const pctBps = (text) => { const t = String(text ?? "").trim(); if (!/^\d{1,3}(\.\d{0,2})?$/.test(t)) return null; const [w, f = ""] = t.split("."); return Number(w) * 100 + Number((f + "00").slice(0, 2)); };
  const bpsText = (b) => `${(b / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
  const meteoraPool = (pool) => `https://app.meteora.ag/dammv2/${encodeURIComponent(pool)}`;
  const seg = (id, opts, on) => `<div class="seg mt-seg" id="${id}" role="group">${opts.map(([v, t]) => `<button type="button" data-v="${v}" class="${v === on ? "on" : ""}" aria-pressed="${v === on}">${t}</button>`).join("")}</div>`;
  const onSeg = (root, id, fn) => { $(`#${id}`, root).onclick = (e) => { const b = e.target.closest("button"); if (!b) return; root.querySelectorAll(`#${id} button`).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b); }); fn(b.dataset.v); }; };

  // ---------------- launch ----------------
  B.tool({
    id: "meteora", group: "Launch", title: "Launch on Meteora", desc: "Make a coin and its Meteora pool", icon: "droplets", order: 25,
    render(root, arg) {
      const prefill = ADDR.test(arg || "") ? arg : null; // #/meteora/<mint>: open a pool for a coin you hold
      const s = {
        kind: prefill ? "have" : "new", file: null, image: null, imageFor: null, uri: null, uriFor: null, mint: null, nft: null, links: false,
        base: null, baseBal: null, quote: SOL, quoteBal: null, start: "coins", sched: "none", curve: "linear", collect: "both", open: "now", lock: "keep", tp: "spl", adv: false,
      };
      root.innerHTML = `
        <h1 class="page-h">Launch on Meteora</h1>
        <p class="page-sub">Make a coin and open its Meteora pool from your own wallet, or open a pool for a coin you hold. You sign everything.</p>
        <div class="tool-narrow">
          <div id="mtNo" hidden></div>
          <form class="card" id="mtForm" novalidate>
            ${seg("mtKind", [["new", "New coin"], ["have", "Coin I have"]], s.kind)}
            <div id="mtNew">
              <div class="mt-top">
                <label class="mt-drop" id="mtDrop"><input type="file" id="mtFile" accept="${TYPES.join(",")}" aria-label="Coin image"><div id="mtDropTxt">${icon("image-plus")}Drop an image or choose one</div></label>
                <div>
                  <div class="mt-names">
                    <div class="field"><label for="mtName">Name</label><input class="input" id="mtName" maxlength="32" autocomplete="off" placeholder="Coin name"></div>
                    <div class="field"><label for="mtSym">Ticker</label><input class="input mono" id="mtSym" maxlength="10" autocomplete="off" placeholder="TICKER"></div>
                  </div>
                  <p class="note" style="margin:0">PNG, JPG, WebP or GIF, up to 2 MB.</p>
                </div>
              </div>
              <div class="field"><label for="mtDesc">Description <span class="mt-count dim num" id="mtCount">0/500</span></label><textarea class="input" id="mtDesc" maxlength="500" placeholder="What's the coin about? (optional)"></textarea></div>
              <button type="button" class="btn btn-ghost btn-sm" id="mtLinksBtn">${icon("link")}Add links</button>
              <div id="mtLinks" hidden style="margin-top:6px">
                <div class="field"><label for="mtX">X</label><input class="input" id="mtX" inputmode="url" placeholder="https://x.com/…" autocomplete="off"></div>
                <div class="field"><label for="mtTg">Telegram</label><input class="input" id="mtTg" inputmode="url" placeholder="https://t.me/…" autocomplete="off"></div>
                <div class="field"><label for="mtWeb">Website</label><input class="input" id="mtWeb" inputmode="url" placeholder="https://…" autocomplete="off"></div>
              </div>
            </div>
            <div id="mtHave" hidden>
              <div class="field"><label for="mtBase">Coin address</label><input class="input mono" id="mtBase" placeholder="Paste the coin's address" autocomplete="off" spellcheck="false"><div class="note" id="mtBaseNote">The coin must be in your wallet.</div></div>
            </div>
            <div class="sep"></div>
            <div class="field">
              <label>Quote token</label>
              <div class="chips" id="mtQuotes"></div>
              <input class="input mono" id="mtQuoteQ" placeholder="Or paste any token address" autocomplete="off" spellcheck="false" aria-label="Quote token address" style="margin-top:8px">
              <div class="note" id="mtQuoteNote">Your coin trades against SOL.</div>
            </div>
            <div class="field">
              <label>How the pool starts</label>
              ${seg("mtStart", [["coins", "Coins only"], ["both", "Coins + quote"]], s.start)}
              <div class="note" id="mtStartNote"></div>
            </div>
            <div class="mt-2">
              <div class="field"><label for="mtAmt">Coins into the pool <span class="mt-count dim num" id="mtBaseBal"></span></label><div class="mt-unit"><input class="input num" id="mtAmt" inputmode="decimal" autocomplete="off"><span id="mtAmtU">coins</span></div></div>
              <div class="field" id="mtPriceF"><label for="mtPrice">Start price</label><div class="mt-unit"><input class="input num" id="mtPrice" inputmode="decimal" placeholder="0.0000001" autocomplete="off"><span id="mtPriceU">SOL</span></div></div>
              <div class="field" id="mtQAmtF" hidden><label for="mtQAmt">Quote into the pool <span class="mt-count dim num" id="mtQuoteBal"></span></label><div class="mt-unit"><input class="input num" id="mtQAmt" inputmode="decimal" placeholder="1" autocomplete="off"><span id="mtQAmtU">SOL</span></div></div>
            </div>
            <div class="field"><label for="mtFee">Trading fee</label><div class="mt-unit" style="--pad:30px"><input class="input num" id="mtFee" inputmode="decimal" value="1" autocomplete="off"><span>%</span></div><div class="note" id="mtFeeNote">Every trade pays this. It goes to whoever holds the pool position: you.</div></div>
            <div class="mt-preview" id="mtPrev" aria-live="polite">Enter the amounts to see the pool.</div>
            <button type="button" class="mt-more" id="mtAdvBtn" aria-expanded="false" aria-controls="mtAdv">Advanced${icon("chevron-down")}</button>
            <div class="mt-adv" id="mtAdv" hidden>
              <h3>Fee schedule</h3>
              ${seg("mtSched", [["none", "Fixed"], ["time", "Falls over time"], ["mcap", "Falls as price rises"]], s.sched)}
              <div id="mtSchedBox" hidden>
                <div class="mt-2">
                  <div class="field"><label for="mtEndFee">Ending fee</label><div class="mt-unit" style="--pad:30px"><input class="input num" id="mtEndFee" inputmode="decimal" value="0.25"><span>%</span></div></div>
                  <div class="field"><label for="mtSteps">Steps</label><input class="input num" id="mtSteps" inputmode="numeric" value="10"></div>
                  <div class="field" id="mtStepF"><label for="mtStep" id="mtStepL">Each step lasts (minutes)</label><input class="input num" id="mtStep" inputmode="numeric" value="6"></div>
                  <div class="field" id="mtMultF" hidden><label for="mtMult">Fee bottoms out at price ×</label><input class="input num" id="mtMult" inputmode="decimal" value="10"></div>
                  <div class="field" id="mtExpF" hidden><label for="mtExp" id="mtExpL">Schedule ends after (hours)</label><input class="input num" id="mtExp" inputmode="numeric" value="24"></div>
                </div>
                ${seg("mtCurve", [["linear", "Linear"], ["exponential", "Exponential"]], s.curve)}
                <div class="note" id="mtSchedNote"></div>
              </div>
              <label class="check" style="margin-top:12px"><input type="checkbox" id="mtDyn"><span>Dynamic fee: add up to 20% more fee when the price swings</span></label>
              <div class="field" id="mtDynF" hidden style="margin-top:10px"><label for="mtDynMove">Price move that counts as a swing</label><div class="mt-unit" style="--pad:30px"><input class="input num" id="mtDynMove" inputmode="decimal" value="15"><span>%</span></div><div class="note">0.01% to 15%. Meteora's default is 15%.</div></div>
              <h3>Fees paid in</h3>
              ${seg("mtCollect", [["both", "Both tokens"], ["quote", "Quote only"], ["compound", "Compounding"]], s.collect)}
              <div class="field" id="mtCompF" hidden><label for="mtComp">Share of fees added back to the pool</label><div class="mt-unit" style="--pad:30px"><input class="input num" id="mtComp" inputmode="decimal" value="50"><span>%</span></div></div>
              <div class="note" id="mtCollectNote"></div>
              <div id="mtRangeBox">
                <h3>Price range</h3>
                <label class="check"><input type="checkbox" id="mtFull" checked><span id="mtFullL">Full range (any price)</span></label>
                <div class="mt-2" id="mtRange" hidden style="margin-top:10px">
                  <div class="field" id="mtMinF"><label for="mtMin">Lowest price</label><div class="mt-unit"><input class="input num" id="mtMin" inputmode="decimal" autocomplete="off"><span class="mt-qu">SOL</span></div></div>
                  <div class="field"><label for="mtMax">Highest price</label><div class="mt-unit"><input class="input num" id="mtMax" inputmode="decimal" autocomplete="off"><span class="mt-qu">SOL</span></div></div>
                </div>
              </div>
              <h3>Trading opens</h3>
              ${seg("mtOpen", [["now", "When the pool lands"], ["time", "At a time"], ["slot", "At a slot"]], s.open)}
              <div class="field" id="mtOpenF" hidden><input class="input num" id="mtOpenAt" autocomplete="off" aria-label="Opening time or slot"><div class="note" id="mtOpenNote"></div></div>
              <h3>Your pool position</h3>
              ${seg("mtLock", [["keep", "Keep it"], ["lock", "Lock forever"]], s.lock)}
              <div class="note" id="mtLockNote"></div>
              <div id="mtTokAdv">
                <h3>The coin</h3>
                <div class="mt-2">
                  <div class="field"><label for="mtSupply">Supply</label><input class="input num" id="mtSupply" inputmode="numeric" value="1000000000"></div>
                  <div class="field"><label for="mtDec">Decimals</label><input class="input num" id="mtDec" inputmode="numeric" value="6"></div>
                </div>
                ${seg("mtTp", [["spl", "SPL Token"], ["t22", "Token-2022"]], s.tp)}
                <label class="check" style="margin-top:6px"><input type="checkbox" id="mtRevoke" checked><span>Turn off minting after the supply is made (nobody can ever mint more)</span></label>
                <label class="check" style="margin-top:8px"><input type="checkbox" id="mtMutable"><span>Keep the name, ticker and image editable by you</span></label>
              </div>
            </div>
            <div class="sep"></div>
            <div id="mtAct"></div>
            <p class="note" style="margin:10px 0 0">You'll see the exact cost from a test run before you sign. Launching is permanent.</p>
          </form>
        </div>`;
      const f = $("#mtForm", root), q = (id) => $(`#${id}`, root);
      const unitOf = () => (s.kind === "new" ? { decimals: Number(q("mtDec").value) || 0, scale: 1, symbol: q("mtSym").value.trim() || "coins", mint: null } : s.base);

      // ---- coin: new (image, names) or pasted
      const drop = q("mtDrop"), fileIn = q("mtFile");
      function setFile(file) {
        if (!file) return;
        if (!TYPES.includes(file.type)) return B.toast("Use a PNG, JPG, WebP or GIF image.", "err");
        if (file.size > MAX_IMAGE) return B.toast("The image can be at most 2 MB.", "err");
        s.file = file;
        q("mtDropTxt").innerHTML = `<img alt="Coin image preview" src="${URL.createObjectURL(file)}">`;
      }
      fileIn.onchange = () => setFile(fileIn.files[0]);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
      drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); setFile(e.dataTransfer.files[0]); };
      q("mtDesc").oninput = (e) => (q("mtCount").textContent = `${e.target.value.length}/500`);
      q("mtLinksBtn").onclick = () => { s.links = !s.links; q("mtLinks").hidden = !s.links; q("mtLinksBtn").innerHTML = s.links ? `${icon("minus")}Hide links` : `${icon("link")}Add links`; };
      q("mtSym").oninput = () => { paintUnits(); preview(); };
      q("mtSupply").oninput = q("mtDec").oninput = () => { if (s.kind === "new" && !q("mtAmt").dataset.touched) q("mtAmt").value = q("mtSupply").value; preview(); };

      function paintKind() {
        q("mtNew").hidden = s.kind !== "new"; q("mtHave").hidden = s.kind !== "have"; q("mtTokAdv").hidden = s.kind !== "new";
        if (s.kind === "new" && !q("mtAmt").dataset.touched) q("mtAmt").value = q("mtSupply").value;
        if (s.kind === "have" && !q("mtAmt").dataset.touched) q("mtAmt").value = "";
        paintUnits(); paintBalances(); preview();
      }
      q("mtAmt").oninput = () => { q("mtAmt").dataset.touched = "1"; preview(); };

      let bSeq = 0, bPend = null, qPend = null; // token lookups still out: Launch waits for them (B1)
      q("mtBase").oninput = () => {
        const v = q("mtBase").value.trim(), seq = ++bSeq;
        s.base = null; s.baseBal = null; bPend = null; paintUnits(); preview();
        if (!v) return (q("mtBaseNote").textContent = "The coin must be in your wallet.");
        if (!ADDR.test(v)) return (q("mtBaseNote").textContent = "That isn't a token address.");
        q("mtBaseNote").textContent = "Checking that coin…";
        bPend = B.api(`/api/meteora/token?mint=${encodeURIComponent(v)}`).finally(() => { if (seq === bSeq) bPend = null; }).then((r) => {
          if (!B.alive(root) || seq !== bSeq) return;
          if (!r.ok) return (q("mtBaseNote").textContent = r.reason);
          s.base = r;
          q("mtBaseNote").textContent = `${r.name ? r.name + " · " : ""}${r.symbol}, ${r.program === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? "Token-2022" : "SPL Token"}${r.freeze ? ". Its creator can still freeze holders' tokens." : ""}`;
          paintUnits(); paintBalances(); preview();
        }).catch((e) => { if (B.alive(root) && seq === bSeq) q("mtBaseNote").textContent = e.message; });
      };

      // ---- quote token: SOL, USDC or any pasted mint (checked by the server)
      let qSeq = 0;
      function paintQuotes() {
        const list = [SOL, USDC, ...(s.quote.mint !== SOL.mint && s.quote.mint !== USDC.mint ? [s.quote] : [])];
        q("mtQuotes").innerHTML = list.map((t) => `<button type="button" class="chip ${t.mint === s.quote.mint ? "on" : ""}" aria-pressed="${t.mint === s.quote.mint}" data-m="${esc(t.mint)}">${esc(t.symbol)}</button>`).join("");
        q("mtQuoteNote").textContent = `Your coin trades against ${s.quote.symbol}.${s.quote.mint === SOL.mint || s.quote.mint === USDC.mint ? "" : ` Check ${fmt.short(s.quote.mint)} is the token you meant: any token can copy a name.`}`;
      }
      q("mtQuotes").onclick = (e) => { const c = e.target.closest("[data-m]"); if (!c) return; s.quote = [SOL, USDC].find((t) => t.mint === c.dataset.m) || s.quote; q("mtQuoteQ").value = ""; ++qSeq; qPend = null; paintQuotes(); paintUnits(); paintBalances(); preview(); };
      q("mtQuoteQ").oninput = () => {
        const v = q("mtQuoteQ").value.trim(), seq = ++qSeq;
        qPend = null;
        if (!v) return paintQuotes();
        if (!ADDR.test(v)) return (q("mtQuoteNote").textContent = "That isn't a token address.");
        q("mtQuoteNote").textContent = "Checking that token…";
        qPend = B.api(`/api/meteora/token?mint=${encodeURIComponent(v)}`).finally(() => { if (seq === qSeq) qPend = null; }).then((r) => {
          if (!B.alive(root) || seq !== qSeq) return;
          if (!r.ok) return (q("mtQuoteNote").textContent = r.reason);
          s.quote = r; paintQuotes(); paintUnits(); paintBalances(); preview();
        }).catch((e) => { if (B.alive(root) && seq === qSeq) q("mtQuoteNote").textContent = e.message; });
      };

      function paintUnits() {
        const u = unitOf(), qs = s.quote.symbol, us = u?.symbol || "coins";
        q("mtAmtU").textContent = us; q("mtQAmtU").textContent = qs; q("mtPriceU").textContent = qs;
        root.querySelectorAll(".mt-qu").forEach((x) => (x.textContent = qs));
        for (const [i, t] of [["mtAmt", us], ["mtQAmt", qs], ["mtPrice", qs], ["mtMin", qs], ["mtMax", qs]]) q(i).style.setProperty("--pad", `calc(${Math.min(t.length, 10)}ch + 26px)`);
      }
      async function paintBalances() {
        const w = window.wallet.address, seq = ++bSeq2, base = s.kind === "have" ? s.base : null, quote = s.quote;
        q("mtBaseBal").textContent = ""; q("mtQuoteBal").textContent = "";
        if (!w) return;
        const [bb, qb] = await Promise.all([base ? balanceOf(w, base) : null, balanceOf(w, quote)]);
        if (!B.alive(root) || seq !== bSeq2) return;
        s.baseBal = bb; s.quoteBal = qb;
        if (bb != null) q("mtBaseBal").textContent = `You have ${amt(bb, base)}`;
        if (qb != null) q("mtQuoteBal").textContent = `You have ${amt(qb, quote)}`;
      }
      let bSeq2 = 0;
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paintBalances(); };
      window.addEventListener("wallet", onWallet);

      // ---- start, fees, advanced
      function paintStart() {
        const coins = s.start === "coins";
        q("mtPriceF").hidden = !coins; q("mtQAmtF").hidden = coins;
        q("mtStartNote").textContent = coins ? "You put in only your coin and set its start price. Buyers bring the quote token; the price rises as they buy." : "You put in your coin and some quote token. Their ratio sets the start price.";
        q("mtFullL").textContent = coins ? "No price cap (the pool can sell up to any price)" : "Full range (any price)";
        q("mtMinF").hidden = coins; // one-sided: the bottom of the range is the start price
        if (coins && s.collect === "compound") { s.collect = "both"; root.querySelectorAll("#mtCollect button").forEach((x) => { x.classList.toggle("on", x.dataset.v === "both"); x.setAttribute("aria-pressed", x.dataset.v === "both"); }); paintCollect(); }
        preview();
      }
      onSeg(root, "mtStart", (v) => { s.start = v; paintStart(); });
      function paintSched() {
        q("mtSchedBox").hidden = s.sched === "none";
        const slot = s.open === "slot";
        q("mtStepF").hidden = s.sched !== "time"; q("mtMultF").hidden = q("mtExpF").hidden = s.sched !== "mcap";
        q("mtStepL").textContent = slot ? "Each step lasts (slots)" : "Each step lasts (minutes)";
        q("mtExpL").textContent = slot ? "Schedule ends after (slots)" : "Schedule ends after (hours)";
        q("mtFeeNote").textContent = s.sched === "none" ? "Every trade pays this. It goes to whoever holds the pool position: you." : "The starting fee. It steps down to the ending fee.";
        q("mtSchedNote").textContent = s.sched === "time" ? "A high launch fee that falls step by step slows down snipers." : s.sched === "mcap" ? "The fee falls one step each time the price rises enough, reaching the ending fee at the price multiple. After the end time it stays at the ending fee." : "";
      }
      onSeg(root, "mtSched", (v) => { s.sched = v; paintSched(); });
      onSeg(root, "mtCurve", (v) => (s.curve = v));
      q("mtDyn").onchange = () => (q("mtDynF").hidden = !q("mtDyn").checked);
      function paintCollect() {
        q("mtCompF").hidden = s.collect !== "compound";
        q("mtRangeBox").hidden = s.collect === "compound";
        q("mtCollectNote").textContent = { both: "Fees build up in whichever token traders pay with.", quote: `Fees are always taken in ${s.quote.symbol}, so you never collect your own coin back.`, compound: "A constant-product pool over every price. Part of each fee is added back to the pool; you claim the rest. Needs both tokens to start." }[s.collect];
        if (s.collect === "compound" && s.start === "coins") { s.start = "both"; root.querySelectorAll("#mtStart button").forEach((x) => { x.classList.toggle("on", x.dataset.v === "both"); x.setAttribute("aria-pressed", x.dataset.v === "both"); }); paintStart(); }
        preview();
      }
      onSeg(root, "mtCollect", (v) => { s.collect = v; paintCollect(); });
      q("mtFull").onchange = () => { q("mtRange").hidden = q("mtFull").checked; preview(); };
      q("mtMin").oninput = q("mtMax").oninput = q("mtPrice").oninput = q("mtQAmt").oninput = q("mtFee").oninput = () => preview();
      function paintOpen() {
        q("mtOpenF").hidden = s.open === "now";
        const inp = q("mtOpenAt");
        if (s.open === "time") { inp.type = "datetime-local"; inp.removeAttribute("inputmode"); q("mtOpenNote").textContent = "Your local time, within 31 days. Nobody can trade before it."; }
        if (s.open === "slot") { inp.type = "text"; inp.inputMode = "numeric"; inp.placeholder = "Slot number"; q("mtOpenNote").textContent = "A future Solana slot (about 2.5 per second), within 31 days."; }
        paintSched();
      }
      onSeg(root, "mtOpen", (v) => { s.open = v; q("mtOpenAt").value = ""; paintOpen(); });
      function paintLock() { q("mtLockNote").textContent = s.lock === "lock" ? "Your liquidity is locked in the pool forever. You still claim its trading fees, but you can never take the coins or quote back out." : "You get a position NFT. Whoever holds it can claim the fees and take the liquidity out."; }
      onSeg(root, "mtLock", (v) => { s.lock = v; paintLock(); });
      onSeg(root, "mtTp", (v) => (s.tp = v));
      q("mtAdvBtn").onclick = () => { s.adv = !s.adv; q("mtAdv").hidden = !s.adv; q("mtAdvBtn").setAttribute("aria-expanded", s.adv); };

      // ---- the form -> the server's body (amounts raw, prices as typed)
      function read(forPreview = false) {
        const u = unitOf();
        if (s.kind === "have" && !s.base) throw new Error("Paste the coin's address first.");
        if (s.kind === "new") {
          const dec = Number(q("mtDec").value);
          if (!Number.isInteger(dec) || dec < 0 || dec > 9) throw new Error("Decimals must be a whole number from 0 to 9.");
        }
        const baseAmount = rawOf(q("mtAmt").value, u);
        if (!baseAmount || baseAmount === "0") throw new Error("Enter how many coins go into the pool.");
        const fee = pctBps(q("mtFee").value);
        if (!fee || fee > 9900) throw new Error("The trading fee must be between 0.01% and 99%.");
        const b = {
          quoteMint: s.quote.mint, baseAmount, pricing: s.start === "coins" ? "price" : "amounts", oneSided: s.start === "coins",
          collectFeeMode: { both: 0, quote: 1, compound: 2 }[s.collect],
          fee: { startBps: fee, scheduler: s.sched, curve: s.curve, dynamic: q("mtDyn").checked },
        };
        if (s.kind === "new") Object.assign(b, { decimals: Number(q("mtDec").value), token2022: s.tp === "t22" });
        else b.baseMint = s.base.mint;
        if (s.start === "coins") { const p = q("mtPrice").value.trim(); if (!p) throw new Error("Enter the start price."); b.price = p; }
        else { const qa = rawOf(q("mtQAmt").value, s.quote); if (!qa || qa === "0") throw new Error(`Enter how much ${s.quote.symbol} goes into the pool.`); b.quoteAmount = qa; }
        if (s.collect !== "compound" && !q("mtFull").checked) b.range = { full: false, min: s.start === "coins" ? null : q("mtMin").value.trim() || null, max: q("mtMax").value.trim() || null };
        if (forPreview) return b;
        if (s.sched !== "none") {
          const end = pctBps(q("mtEndFee").value), steps = Number(q("mtSteps").value);
          if (!end || end >= fee) throw new Error("The ending fee must be lower than the trading fee.");
          if (!Number.isInteger(steps) || steps < 1 || steps > 1000) throw new Error("Steps must be a whole number from 1 to 1000.");
          Object.assign(b.fee, { endBps: end, periods: steps });
          const slot = s.open === "slot";
          if (s.sched === "time") { const n = Number(q("mtStep").value); if (!(n > 0)) throw new Error("Set how long each step lasts."); b.fee.periodLength = slot ? Math.floor(n) : Math.round(n * 60); }
          else {
            const m = Number(q("mtMult").value), h = Number(q("mtExp").value);
            if (!(m > 1)) throw new Error("The price multiple must be more than 1.");
            if (!(h > 0)) throw new Error("Set when the fee schedule ends.");
            b.fee.priceMultiple = m; b.fee.expiration = slot ? Math.floor(h) : Math.round(h * 3600);
          }
        }
        if (q("mtDyn").checked) { const m = pctBps(q("mtDynMove").value); if (!m || m > 1500) throw new Error("The dynamic fee's price move must be 0.01% to 15%."); b.fee.maxPriceChangeBps = m; }
        if (s.collect === "compound") { const c = pctBps(q("mtComp").value); if (c == null || c > 10000) throw new Error("The share added back must be 0% to 100%."); b.fee.compoundingBps = c; }
        if (s.open === "time") { const t = new Date(q("mtOpenAt").value).getTime(); if (!isFinite(t)) throw new Error("Pick the opening time."); b.activation = { type: "timestamp", at: Math.floor(t / 1000) }; }
        else if (s.open === "slot") { const n = Number(q("mtOpenAt").value); if (!Number.isSafeInteger(n)) throw new Error("Enter the opening slot."); b.activation = { type: "slot", at: n }; }
        b.lock = s.lock === "lock";
        if (s.kind === "new") {
          const supply = window.LaunchLib.toUnits(q("mtSupply").value, b.decimals);
          if (!supply || supply === "0") throw new Error("Enter the supply.");
          if (BigInt(supply) > 18446744073709551615n) throw new Error("That supply is too large for these decimals.");
          if (BigInt(baseAmount) > BigInt(supply)) throw new Error("The pool can't hold more coins than the supply.");
          Object.assign(b, { supply, revokeMint: q("mtRevoke").checked, mutable: q("mtMutable").checked });
        }
        return b;
      }

      // ---- live preview from the server's exact maths
      let pTimer, pSeq = 0;
      function preview() {
        clearTimeout(pTimer);
        const el = q("mtPrev"), seq = ++pSeq;
        let b; try { b = read(true); } catch (e) { el.textContent = e.message; return; }
        el.textContent = "Working out the pool…";
        pTimer = setTimeout(async () => {
          try {
            const r = await B.post("/api/meteora/quote", b);
            if (!B.alive(root) || seq !== pSeq) return;
            const u = unitOf(), us = esc(u.symbol || "coins"), qs = esc(s.quote.symbol);
            const supplyRaw = s.kind === "new" ? window.LaunchLib?.toUnits(q("mtSupply").value, u.decimals) : null;
            const one = s.start === "coins", qAmt = one ? "" : ` + ${esc(amt(r.tokenB, s.quote, s.quote.decimals))} ${qs}`;
            el.innerHTML = `<div class="kv"><span>You put in</span><span class="num">${esc(amt(r.tokenA, u, u.decimals))} ${us}${qAmt}</span></div>
              <div class="kv"><span>Start price</span><span class="num">${esc(r.price)} ${qs}</span></div>
              ${supplyRaw ? `<div class="kv"><span>Start market cap</span><span class="num">${esc(mcap(r.price, supplyRaw, u.decimals))} ${qs}</span></div>` : ""}
              ${one ? (r.maxPrice ? `<div class="kv"><span>Sells up to</span><span class="num">${esc(r.maxPrice)} ${qs}</span></div>` : "") : r.minPrice || r.maxPrice ? `<div class="kv"><span>Price range</span><span class="num">${esc(r.minPrice || "0")} to ${esc(r.maxPrice || "any")} ${qs}</span></div>` : ""}`;
          } catch (e) { if (B.alive(root) && seq === pSeq) el.textContent = e.message; }
        }, 350);
      }
      // price (decimal text) x supply (raw) -> rounded-down text. Display only.
      function mcap(price, supplyRaw, dec) {
        const [w, fr = ""] = String(price).split("."), p = BigInt(w + fr), sc = 10n ** BigInt(fr.length);
        const v = (p * BigInt(supplyRaw) * 100n) / sc / 10n ** BigInt(dec); // hundredths
        return fmt.units(v.toString(), 2, 2);
      }

      // ---- action
      const act = q("mtAct");
      act.innerHTML = `<button class="btn btn-wide" id="mtGo" type="submit">${icon("droplets")}<span id="mtGoT">Launch coin and pool</span></button>`;
      const paintGo = () => { const t = q("mtGoT"); if (t) t.textContent = s.kind === "new" ? "Launch coin and pool" : "Open pool"; };
      onSeg(root, "mtKind", (v) => { s.kind = v; paintKind(); paintGo(); });
      B.config().then(() => { if (B.alive(root) && B.cfg.blocked) act.innerHTML = B.blockedNotice(); });
      loadLib().then(async (lib) => { s.mint = await lib.newMint(); s.nft = await lib.newMint(); preview(); }).catch((e) => {
        if (!B.alive(root)) return;
        const no = q("mtNo"); no.hidden = false;
        no.innerHTML = `<div class="notice" style="margin-bottom:14px">${icon("circle-alert")}<div>${/helper/.test(e?.message) ? esc(e.message) : "This browser can't make the coin's address key (it needs Ed25519 in WebCrypto). Use a current Chrome, Edge, Firefox or Safari."}</div></div>`;
        f.hidden = true;
      });

      f.onsubmit = (e) => {
        e.preventDefault();
        const btn = q("mtGo");
        if (!btn) return;
        B.busy(btn, async (step) => {
          let v, name, symbol, file;
          try {
            // A pasted address still being checked: wait for it, so we never launch against the old quote or coin.
            if (qPend || bPend) { step("Checking the token…"); while (qPend || bPend) await (qPend || bPend); if (!B.alive(root)) return; }
            const qv = q("mtQuoteQ").value.trim();
            if (qv && qv !== s.quote.mint) throw new Error("The quote token address didn't check out. Fix it or clear it.");
            v = read(); file = s.file;
            if (s.kind === "new") {
              name = q("mtName").value.trim(); symbol = q("mtSym").value.trim();
              if (!file) throw new Error("Add an image for the coin.");
              if (!name) throw new Error("Add a name.");
              if (!symbol || /\s/.test(symbol)) throw new Error("Add a ticker, with no spaces.");
            }
          } catch (err) { return B.toast(err.message, "err"); }
          try {
            await B.config();
            if (B.cfg.blocked) return;
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            const wallet = window.wallet.address, lib = await loadLib();
            if (!s.nft || (s.kind === "new" && !s.mint)) throw new Error("The keys this page makes aren't ready. Reload the page.");
            if (s.kind === "new") {
              if (s.imageFor !== file) { step("Uploading image…"); s.image = await upload(file); s.imageFor = file; }
              const links = s.links ? { twitter: q("mtX").value.trim(), telegram: q("mtTg").value.trim(), website: q("mtWeb").value.trim() } : {};
              const meta = { name, symbol, description: q("mtDesc").value.trim(), image: s.image, ...links };
              const key = JSON.stringify(meta);
              if (s.uriFor !== key) { step("Saving details…"); s.uri = (await B.post("/api/launch/metadata", meta)).uri; s.uriFor = key; }
              Object.assign(v, { mint: s.mint.pubkey, name, symbol, uri: s.uri });
            }
            step("Checking…");
            const r = await B.post("/api/meteora/build", { ...v, wallet, positionNft: s.nft.pubkey });
            if (!B.alive(root)) return;
            if (r.problem) return B.toast(r.problem, "err");
            // The confirm and done screen come only from what the txs were built with, never the live form (B1).
            const sm = r.summary, base = sm.base, quote = sm.quote, fresh = !!r.tokenTx;
            if (!base || !quote || quote.mint !== v.quoteMint || base.mint !== (v.baseMint || v.mint) || sm.fresh !== !v.baseMint || sm.fresh !== fresh) throw new Error("The pool we built doesn't match what you sent. Nothing was signed. Try again.");
            if (!(await B.confirm({ title: fresh ? `Launch ${sm.name} on Meteora?` : `Open a ${base.symbol}/${quote.symbol} pool?`, ok: fresh ? "Launch" : "Open pool", body: confirmBody(sm, base, quote, fresh) })) || !B.alive(root)) return;
            step("Approve in your wallet…");
            // Our keys sign first (wallets won't touch a tx another key already signed), then again over what the wallet returned.
            const pre = [];
            if (r.tokenTx) pre.push(window.wallet.toB64(await lib.signWith(window.wallet.fromB64(r.tokenTx), s.mint.pubkey, s.mint.privateKey)));
            pre.push(window.wallet.toB64(await lib.signWith(window.wallet.fromB64(r.poolTx), s.nft.pubkey, s.nft.privateKey)));
            const signed = await window.wallet.signAll(pre);
            const resign = async (b64, k) => window.wallet.toB64(await lib.signWith(window.wallet.fromB64(b64), k.pubkey, k.privateKey));
            const tokenSigned = r.tokenTx ? await resign(signed[0], s.mint) : null, poolSigned = await resign(signed[signed.length - 1], s.nft);
            const nftKey = s.nft;
            s.nft = await lib.newMint(); // used: never reuse
            let tokenSig = null;
            const image = file ? URL.createObjectURL(file) : null;
            if (tokenSigned) {
              try { tokenSig = await B.sendSigned(tokenSigned, (t) => step(t === "Sending…" ? "Making the coin…" : t)); }
              catch (err) {
                if (!err?.unknown) throw err;
                // No answer yet: the coin may be live at this address. Show it (N3); the form goes, so a relaunch can't quietly make a second coin.
                if (B.alive(root)) done(root, { ...sm, base, quote, image, coinErr: { sig: err.signature || null } });
                return B.toast("The coin isn't confirmed yet. Its address is on screen.", "info");
              }
              s.mint = await lib.newMint();
            }
            // An error with .unknown has no answer yet and may still land: never shown as failed (S2).
            let poolErr = null, poolSig = null;
            try {
              if (tokenSigned) {
                step("Checking the pool…");
                // Only now can the pool be test-run: its coin exists from the token tx on.
                const c = await B.post("/api/meteora/check", { wallet, positionNft: nftKey.pubkey, transaction: poolSigned });
                if (c.problem) throw new Error(c.problem);
              }
              poolSig = await B.sendSigned(poolSigned, (t) => step(t === "Sending…" ? "Opening the pool…" : t));
            } catch (err) {
              if (!tokenSigned) throw err; // pool only: nothing else landed, the usual error
              poolErr = { text: window.wallet.cancelled(err) ? "Cancelled." : err.message, unknown: !!err?.unknown, sig: err?.signature || null };
            }
            if (B.alive(root)) done(root, { ...sm, base, quote, tokenSig, poolSig, poolErr, image });
            B.toast(poolErr ? `${sm.name} is made; its pool isn't open yet.` : "The pool is open on Meteora.", poolErr ? "info" : "ok", { href: B.solscan(poolSig || tokenSig), text: "View" });
          } catch (err) { B.fail(err); }
        });
      };

      paintQuotes(); paintStart(); paintSched(); paintCollect(); paintOpen(); paintLock(); paintKind(); paintGo();
      if (prefill) { q("mtBase").value = prefill; q("mtBase").oninput(); }
    },
  });

  // Every permanent choice, in the units the wallet shows.
  function confirmBody(sm, base, quote, fresh) {
    const coll = ["Both tokens", `${quote.symbol} only`, `Compounding (${bpsText(sm.compoundingBps)} added back to the pool)`][sm.collectFeeMode];
    const sched = sm.scheduler === "none" ? bpsText(sm.startFeeBps)
      : `${bpsText(sm.startFeeBps)} falling to ${bpsText(sm.endFeeBps)} in ${sm.periods} ${sm.curve} steps ${sm.scheduler === "time" ? `of ${sm.periodLength} ${sm.activationType === "slot" ? "slots" : "seconds"}` : `as the price rises to ${sm.priceMultiple}x`}`;
    const opens = sm.activationPoint == null ? "When the pool lands" : sm.activationType === "slot" ? `Slot ${sm.activationPoint}` : new Date(sm.activationPoint * 1000).toLocaleString();
    const kv = (k, v) => `<div class="kv"><span>${k}</span><span class="num">${v}</span></div>`;
    return `${fresh ? `${kv("Coin", `${esc(sm.name)} <span class="mono">${esc(sm.symbol)}</span>`)}
      ${kv("Supply", `${esc(fmt.units(sm.supply, sm.decimals, sm.decimals))} (${sm.decimals} decimals, ${sm.token2022 ? "Token-2022" : "SPL Token"})`)}
      ${kv("Minting", sm.revokeMint ? "Off for good after the supply is made" : "<span class=\"down\">Stays on: you can mint more</span>")}
      ${kv("Name, ticker, image", sm.mutable ? "Editable by you" : "Locked")}` : kv("Coin", `${esc(base.symbol)} ${B.copyBtn(sm.mint)}`)}
      ${kv("Quote token", `${esc(quote.symbol)}${quote.mint === SOL.mint || quote.mint === USDC.mint ? "" : " " + B.copyBtn(quote.mint)}`)}
      ${kv("You put in", `${esc(amt(sm.tokenA, base, base.decimals))} ${esc(base.symbol)}${sm.pricing === "price" && sm.tokenB === "1" ? "" : ` + ${esc(amt(sm.tokenB, quote, quote.decimals))} ${esc(quote.symbol)}`}`)}
      ${kv("Start price", `${esc(sm.price)} ${esc(quote.symbol)}`)}
      ${kv("Price range", sm.minPrice || sm.maxPrice ? `${esc(sm.minPrice || "0")} to ${esc(sm.maxPrice || "any")} ${esc(quote.symbol)}` : "Any price")}
      ${kv("Trading fee", esc(sched))}
      ${sm.dynamic ? kv("Dynamic fee", "On") : ""}
      ${kv("Fees paid in", esc(coll))}
      ${kv("Trading opens", esc(opens))}
      ${kv("Your position", sm.lock ? "<span class=\"down\">Locked forever</span>" : "Kept (position NFT)")}
      ${kv(fresh ? "SOL for the coin (test run)" : "Leaves your wallet (test run)", sm.costLamports ? `${fmt.sol(sm.costLamports, 6)} SOL` : "–")}
      ${fresh ? `<div class="note">The pool is a second transaction, sent right after the coin is made, plus about 0.02 SOL of rent for the pool's accounts. Until it lands, nobody can trade the coin.</div>` : ""}
      ${sm.tokenB === "1" && sm.pricing === "price" ? `<div class="note">Meteora takes 1 smallest unit of ${esc(quote.symbol)} to open a coins-only pool.</div>` : ""}
      <div class="note">Each coin and quote pair gets one pool like this on Meteora.</div>
      <div class="note" style="margin-top:8px"><b>Launching is permanent.</b> The quote, price, range, fees, opening time${sm.lock ? ", the lock" : ""}${fresh ? ", supply and minting" : ""} can't be changed.</div>`;
  }

  function done(root, c) {
    if (c.coinErr) return coinUnknown(root, c);
    const okPool = !c.poolErr;
    root.innerHTML = `
      <h1 class="page-h">${okPool ? "Pool open" : "Coin made"}</h1>
      <p class="page-sub">${okPool ? (c.activationPoint == null ? "It's trading on Meteora now." : "It opens for trading at the time you set.") : "The coin is in your wallet. Its pool isn't open yet."}</p>
      <div class="tool-narrow">
        <div class="card">
          ${c.image ? `<div class="mt-done"><img src="${esc(c.image)}" alt=""><div><div class="row-name">${esc(c.name)}</div><div class="row-sub mono">${esc(c.symbol)}</div></div></div>` : ""}
          <div class="kv"><span>Coin address</span>${B.copyBtn(c.mint)}</div>
          <div class="kv"><span>Pool</span><span id="mtPoolRow">${okPool ? B.copyBtn(c.pool) : c.poolErr.unknown ? "Not confirmed yet" : "<span class=\"down\">Not open</span>"}</span></div>
          <div class="kv"><span>Your position</span><span>${c.lock ? "Locked forever" : "Position NFT in your wallet"}</span></div>
          <div id="mtPoolNote">${!c.poolErr ? "" : c.poolErr.unknown
            ? `<div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>The pool was sent but isn't confirmed yet, and it may still land. Don't open it again until you've checked your wallet's activity.${c.poolErr.sig ? ` <a href="${esc(B.solscan(c.poolErr.sig))}" target="_blank" rel="noopener">View it</a>` : ""}</div></div>`
            : `<div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>The pool didn't open (${esc(c.poolErr.text)}). Your coins are in your wallet. <div style="margin-top:10px"><button class="btn btn-sm" id="mtRetry">${icon("droplets")}Open the pool</button></div></div></div>`}</div>
          <div class="sep"></div>
          <div class="links">
            ${okPool ? `<a class="btn btn-sm" href="${esc(meteoraPool(c.pool))}" target="_blank" rel="noopener">${icon("external-link")}Meteora</a>` : ""}
            <a class="btn btn-ghost btn-sm" href="#/coin/${esc(c.mint)}">${icon("coins")}Coin page</a>
            <a class="btn btn-ghost btn-sm" href="${esc(B.solscan(c.poolSig || c.tokenSig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a>
            <a class="btn btn-ghost btn-sm" href="#/meteora-claim">${icon("hand-coins")}Claim fees</a>
          </div>
        </div>
      </div>`;
    // The coin landed but its pool didn't: rebuild the pool for the coin now in the wallet.
    const retry = $("#mtRetry", root);
    if (retry) retry.onclick = () => { location.hash = `#/meteora/${encodeURIComponent(c.mint)}`; };
    if (c.poolErr?.unknown && c.poolErr.sig && B.watch) B.watch(c.poolErr.sig).then(() => {
      if (!B.alive(root)) return;
      $("#mtPoolRow", root).innerHTML = B.copyBtn(c.pool); $("#mtPoolNote", root).innerHTML = "";
    }, (e) => {
      if (!B.alive(root) || e?.unknown) return;
      $("#mtPoolRow", root).innerHTML = "<span class=\"down\">Not open</span>";
      $("#mtPoolNote", root).innerHTML = `<div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>The pool didn't open (${esc(e.message)}). Your coins are in your wallet; open its pool from "Coin I have".</div></div>`;
    });
  }

  // The coin's create was sent but has no answer yet (N3): its address, a watch, and the way on from there.
  function coinUnknown(root, c) {
    const sig = c.coinErr.sig, pool = `#/meteora/${encodeURIComponent(c.mint)}`;
    root.innerHTML = `
      <h1 class="page-h">Not confirmed yet</h1>
      <p class="page-sub">${esc(c.name)} was sent and may still land at this address.</p>
      <div class="tool-narrow">
        <div class="card">
          ${c.image ? `<div class="mt-done"><img src="${esc(c.image)}" alt=""><div><div class="row-name">${esc(c.name)}</div><div class="row-sub mono">${esc(c.symbol)}</div></div></div>` : ""}
          <div class="kv"><span>Coin address</span>${B.copyBtn(c.mint)}</div>
          <div id="mtCoinNote"><div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>Don't launch it again until you've checked your wallet's activity: a second launch makes a second coin. If it lands, open its pool from here.</div></div></div>
          <div class="sep"></div>
          <div class="links">
            ${sig ? `<a class="btn btn-ghost btn-sm" href="${esc(B.solscan(sig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a>` : ""}
            <a class="btn btn-ghost btn-sm" href="${esc(pool)}">${icon("droplets")}Open its pool</a>
          </div>
        </div>
      </div>`;
    if (sig && B.watch) B.watch(sig).then(() => {
      if (!B.alive(root)) return;
      $("#mtCoinNote", root).innerHTML = `<div class="note" style="margin:8px 0">The coin is made and in your wallet. Its pool isn't open yet.</div>`;
    }, (e) => {
      if (!B.alive(root) || e?.unknown) return;
      $("#mtCoinNote", root).innerHTML = `<div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>The coin wasn't made (${esc(e.message)}). <a href="#/meteora">Start again</a></div></div>`;
    });
  }

  // ---------------- claim ----------------
  B.tool({
    id: "meteora-claim", group: "Launch", title: "Claim Meteora fees", desc: "Claim fees from your Meteora pools", icon: "hand-coins", order: 26,
    render(root) {
      root.innerHTML = `
        <h1 class="page-h">Claim Meteora fees</h1>
        <p class="page-sub">Collect the trading fees your Meteora DAMM v2 pool positions have earned, locked ones included.</p>
        <div class="tool-narrow" id="mcBody"></div>`;
      const body = $("#mcBody", root);
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paint(); };
      window.addEventListener("wallet", onWallet);
      paint();

      async function paint() {
        const wallet = B.needWallet(body, "see your Meteora fees");
        if (!wallet) return;
        body.innerHTML = `<div class="card">${B.skeleton(2)}</div>`;
        let r;
        try { await B.config(); r = await B.post("/api/meteora/positions", { wallet }); }
        catch (e) { if (B.alive(root) && window.wallet.address === wallet) { body.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="mcRetry">${icon("refresh-cw")}Try again</button></div></div></div>`; $("#mcRetry", root).onclick = paint; } return; }
        if (!B.alive(root) || window.wallet.address !== wallet) return;
        const has = (p) => p.readable && (p.feeA !== "0" || p.feeB !== "0");
        const ready = r.positions.filter(has);
        const one = (fee, shown, sym, mint) => (fee === "0" ? "" : shown == null ? `Fees in ${sym || fmt.short(mint)}` : `${shown} ${sym || fmt.short(mint)}`); // unreadable token: no amount, never "null"
        const feeText = (p) => [one(p.feeA, p.feeAShown, p.symbolA, p.mintA), one(p.feeB, p.feeBShown, p.symbolB, p.mintB)].filter(Boolean).join(" + ") || "Nothing yet";
        body.innerHTML = `
          <div class="card">
            <span class="label">${r.positions.length ? `${r.positions.length} position${r.positions.length > 1 ? "s" : ""}` : "Positions"}</span>
            ${r.positions.length ? r.positions.map((p) => `
              <div class="mt-pos">
                <div class="row-main"><div class="row-name">${esc(p.symbolA || fmt.short(p.mintA))}/${esc(p.symbolB || fmt.short(p.mintB))}${p.locked ? `<span class="mt-tag">Locked</span>` : ""}</div><div class="row-sub num">${esc(feeText(p))}</div></div>
                ${has(p) && !B.cfg.blocked ? `<button class="btn btn-ghost btn-sm" data-claim="${esc(p.position)}">Claim</button>` : `<a class="btn btn-ghost btn-sm" href="${esc(meteoraPool(p.pool))}" target="_blank" rel="noopener" aria-label="Open pool on Meteora">${icon("external-link")}</a>`}
              </div>`).join("") : `<div class="empty">No Meteora DAMM v2 positions in this wallet.</div>`}
            ${B.cfg.blocked ? `<div class="sep"></div>${B.blockedNotice()}` : ready.length > 1 ? `<div class="sep"></div><button class="btn btn-wide" id="mcAll">${icon("hand-coins")}Claim all (${Math.min(ready.length, 10)})</button>` : ""}
          </div>
          <p class="note" style="margin-top:10px">Fees are paid to this wallet. Positions you've sold or sent away aren't shown.</p>`;
        const claim = (btn, ids) => B.busy(btn, async (step) => {
          try {
            step("Checking…");
            const b = await B.post("/api/meteora/positions", { wallet, build: true, positions: ids });
            if (b.problem) return B.toast(b.problem, "err");
            step("Approve in your wallet…");
            const signed = await window.wallet.signAll(b.transactions.map((t) => t.transaction));
            let sig;
            for (const [n, tx] of signed.entries()) sig = await B.sendSigned(tx, (t) => step(signed.length > 1 && t === "Sending…" ? `Claiming ${n + 1} of ${signed.length}…` : t));
            B.toast("Fees claimed.", "ok", { href: B.solscan(sig), text: "View" });
            if (B.alive(root)) paint();
          } catch (e) { B.fail(e); if (B.alive(root)) paint(); }
        });
        body.querySelectorAll("[data-claim]").forEach((b) => (b.onclick = () => claim(b, [b.dataset.claim])));
        const all = $("#mcAll", root);
        if (all) all.onclick = () => claim(all, ready.slice(0, 10).map((p) => p.position));
      }
    },
  });
})();
