// Meteora DBC tools: "dbc" (launch a coin on Meteora's Dynamic Bonding Curve, on an existing config or the wallet's
// own, with an optional first buy) and "dbc-claim" (creator and partner trading fees). The coin's mint key and the
// config key are made here with WebCrypto Ed25519 (LaunchLib.newMint) and never leave the browser.
(() => {
  const B = window.B, { $, esc, icon, fmt } = B;
  const MAX_IMAGE = 2 * 1024 * 1024, TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SOL = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", icon: null, decimals: 9, scale: 1 };
  const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", icon: null, decimals: 6, scale: 1 };
  const POOLS_KEY = "dbcPools"; // pools this browser launched, shown first on the claim page
  const CONFIGS_KEY = "dbcConfigs"; // own configs this browser made: sent with the claim so their partner fees are always read

  let libP;
  const loadLib = () => (libP ||= new Promise((res, rej) => {
    if (window.LaunchLib) return res(window.LaunchLib);
    const s = document.createElement("script");
    s.src = "/lib/launch.js";
    s.onload = () => res(window.LaunchLib);
    s.onerror = () => { libP = null; rej(new Error("Couldn't load the launch helper. Reload the page.")); };
    document.head.append(s);
  }));

  if (!document.getElementById("db-css")) {
    const st = document.createElement("style");
    st.id = "db-css";
    st.textContent = `
.db-top{display:grid;grid-template-columns:128px minmax(0,1fr);gap:16px;margin-bottom:14px}
.db-drop{position:relative;width:128px;height:128px;border-radius:var(--r);border:1px dashed var(--line2);background:var(--panel2);display:grid;place-items:center;text-align:center;cursor:pointer;overflow:hidden;color:var(--muted);font-size:12px;padding:8px}
.db-drop:focus-within,.db-drop.over{border-color:var(--accent)}
.db-drop input{position:absolute;inset:0;opacity:0;cursor:pointer}
.db-drop img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.db-drop .i{display:block;margin:0 auto 6px}
.db-names{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:10px}
.db-count{float:right}
.db-unit{position:relative;flex:1;min-width:0}
.db-unit span{position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:13px;pointer-events:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px}
.db-grid .wide{grid-column:1/-1}
.db-h{font-size:13px;font-weight:600;margin:16px 0 8px}
.db-h:first-child{margin-top:4px}
.db-adv{margin-top:12px}
.db-q{display:inline-flex;align-items:center;gap:6px;padding-left:6px;max-width:100%}
.db-q .av{width:16px;height:16px;border-radius:4px}
.db-q b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db-coin{display:inline-flex;align-items:center;gap:6px;min-width:0}
.db-coin .av{width:18px;height:18px;border-radius:5px}
.db-set .kv span:last-child{text-align:right;min-width:0;overflow-wrap:anywhere}
.db-done{display:flex;gap:14px;align-items:center;margin-bottom:14px}
.db-done img{width:56px;height:56px;border-radius:var(--r-sm);object-fit:cover;flex:none}
.db-big{font-size:28px;font-weight:600;margin:4px 0 2px}
select.input{appearance:auto}
@media (max-width:520px){.db-top{grid-template-columns:1fr}.db-drop{width:100%;height:auto;aspect-ratio:1/1;max-width:200px}.db-names{grid-template-columns:minmax(0,1fr) 96px}.db-grid{grid-template-columns:minmax(0,1fr)}}`;
    document.head.append(st);
  }

  async function upload(file) {
    const fd = new FormData(); fd.append("file", file);
    const res = await fetch("/api/launch/media", { method: "POST", body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "The image didn't upload. Try again.");
    return d.image;
  }
  // Token-2022 ScaledUiAmount: wallets show raw x scale. Converted only at the page's edges, rounding down both ways.
  const ONE = 10n ** 12n, mult = (p) => BigInt(Math.round((p?.scale > 0 ? p.scale : 1) * 1e12));
  const toUi = (raw, p) => (BigInt(raw) * mult(p)) / ONE, fromUi = (ui, p) => (BigInt(ui) * ONE) / mult(p);
  const amt = (raw, p, dp = Math.min(p.decimals, 6)) => fmt.units(toUi(raw, p).toString(), p.decimals, dp);
  const exact = (raw, p) => fmt.units(toUi(raw, p).toString(), p.decimals, p.decimals);
  const coinTag = (c) => `<span class="db-coin">${B.avatar(c)}<span>${esc(c.symbol)}</span></span>`;
  const pctOf = (tokens, supply) => { try { return (Number((BigInt(tokens) * 10000n) / BigInt(supply)) / 100).toFixed(2) + "%"; } catch { return ""; } };
  const tok = (raw, decimals) => fmt.units(raw, decimals, 0);
  // "1.25" % -> 125 bps; up to 2 decimals; 0 allowed. null if not a plain percent.
  const bps = (t) => { const v = String(t ?? "").trim(); if (!/^\d{1,3}(\.\d{0,2})?$/.test(v)) return null; const [w, f = ""] = v.split("."); const n = Number(w) * 100 + Number((f + "00").slice(0, 2)); return n <= 10000 ? n : null; };
  const whole = (t) => { const v = String(t ?? "").trim().replace(/,/g, ""); return /^\d{1,16}$/.test(v) ? v : null; };

  const FEE_OPTS = ["0.25%", "0.3%", "1%", "2%", "4%", "6%", "Custom"];
  const COLLECT = ["the pair token", "both tokens"], MCOLLECT = ["the pair token", "both tokens", "compounding into the pool"];
  const AUTH = ["Creator can update the coin's details", "Nobody (immutable)", "Partner can update the coin's details"];
  const pctTxt = (b) => `${(b / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  const dur = (s) => { s = Number(s); return s >= 86400 ? `${+(s / 86400).toFixed(2)} days` : s >= 3600 ? `${+(s / 3600).toFixed(2)} hours` : s >= 60 ? `${+(s / 60).toFixed(2)} min` : `${s} s`; };
  const vestTxt = (v) => (v && v.pct ? `, ${v.pct}% vesting (${pctTxt(v.bpsPerPeriod)} every ${dur(v.frequency)} x ${v.periods}${v.cliff ? ` after ${dur(v.cliff)}` : ""})` : "");

  const TF_AFTER = ["it stays fixed", "it's removed", "the creator can change it", "the partner can change it"];
  // Owner's decision (review 5 B1), same rule as the server: no launch when 20%+ of the supply goes to someone else.
  const leftoverBlocked = (d, wallet) => !!d.leftoverReceiver && d.leftoverReceiver !== wallet && BigInt(d.leftover || "0") * 5n >= BigInt(d.supply);

  // Every permanent setting of a config, in plain words. d = describe() from the server, q = its pair token.
  // d.partner is null on the wallet's own config (the wallet is the partner).
  function settingsHtml(d, q) {
    const f = d.fee, m = d.migration, lp = d.lp, v = d.vesting, step = d.activation === 0 ? "slots" : "seconds", own = !d.partner, w = window.wallet.address;
    const locked = BigInt(v.perPeriod) * BigInt(v.periods) + BigInt(v.cliffUnlock);
    const feeLine = f.endBps == null || f.endBps === f.startBps || !f.periods ? pctTxt(f.startBps) : `${pctTxt(f.startBps)} falling to ${pctTxt(f.endBps)} (${f.mode === 1 ? "exponential" : "linear"}, ${f.periods} steps of ${f.periodLength} ${step})`;
    const row = (k, val) => `<div class="kv"><span>${k}</span><span>${val}</span></div>`;
    const left = BigInt(d.leftover || "0"), leftTo = d.leftoverReceiver === w ? "you" : `<span class="mono">${esc(fmt.short(d.leftoverReceiver || ""))}</span>`;
    return `<div class="db-set">
      ${own ? "" : `<div class="kv"><span>Partner</span>${B.copyBtn(d.partner)}</div>`}
      ${left > 0n && d.leftoverReceiver ? row("Leftover at graduation", `<span class="${d.leftoverReceiver === w ? "" : "down"}"><span class="num">${pctOf(left, d.supply)}</span> of supply to ${leftTo} (<span class="num">${tok(d.leftover, d.decimals)}</span> tokens)</span>`) : ""}
      ${row("Paired with", coinTag(q))}
      ${row("Token", `${d.tokenType === 1 ? "Token-2022" : "SPL token"}, ${d.decimals} decimals`)}
      ${row("Supply", `<span class="num">${tok(d.supply, d.decimals)}</span>`)}
      ${row("Starts at", `<span class="num">about ${esc(d.startMcap ?? "–")} ${esc(q.symbol)}</span> market cap`)}
      ${row("Graduates at", `<span class="num">about ${esc(d.graduationMcap ?? "–")} ${esc(q.symbol)}</span>, once <span class="num">${esc(exact(d.threshold, q))} ${esc(q.symbol)}</span> is raised`)}
      ${row("Trading fee", `<span class="num">${feeLine}</span>${f.dynamic ? " + dynamic fee" : ""}, paid in ${COLLECT[f.collect] || "–"}`)}
      ${row("Trading fee split", `Meteora keeps 20%; of the rest, creator <span class="num">${f.creatorPct}%</span> (partner ${100 - f.creatorPct}%)`)}
      ${f.firstSwapMinFee ? row("First buy", "at the minimum fee") : ""}
      ${row("Graduates to", `Meteora DAMM v2, pool fee ${m.feeOption === 6 ? `${pctTxt(m.poolFeeBps)} in ${MCOLLECT[m.poolCollect] || "–"}` : FEE_OPTS[m.feeOption] || "–"}`)}
      ${row("Graduation fee", `<span class="num">${m.feePct}%</span>${m.feePct ? ` (creator gets ${m.creatorFeePct}% of it)` : ""}`)}
      ${row("Partner LP", `<span class="num">${lp.partnerLocked}%</span> locked, <span class="num">${lp.partner}%</span> unlocked${vestTxt(lp.partnerVesting)}`)}
      ${row("Creator LP", `<span class="num">${lp.creatorLocked}%</span> locked, <span class="num">${lp.creator}%</span> unlocked${vestTxt(lp.creatorVesting)}`)}
      ${row("Locked tokens", locked > 0n ? `<span class="num">${tok(locked.toString(), d.decimals)}</span> to the creator: ${tok(v.cliffUnlock, d.decimals)} after ${dur(v.cliff)} from graduation, then ${tok(v.perPeriod, d.decimals)} every ${dur(v.frequency)} x ${v.periods}` : "None")}
      ${row("Coin details", AUTH[d.authority] || "–")}
      ${d.transferFeeBps ? row("Transfer fee", `<span class="num">${pctTxt(d.transferFeeBps)}</span> on every transfer, collected by ${own ? "you" : d.transferFeeWho === 1 ? "the creator (you)" : "the partner"}; after graduation <span class="${!own && d.transferFeeAfter === 3 ? "down" : ""}">${TF_AFTER[d.transferFeeAfter] || "–"}</span>`) : ""}
      ${row("Pool creation fee", BigInt(d.poolCreationFee) ? `<span class="num">${fmt.sol(d.poolCreationFee, 9)} SOL</span>, paid by whoever launches` : "None")}
    </div>`;
  }

  // The launch confirm: every setting plus the dev buy, its fee and the cost. sm = the build's summary.
  function confirmBody(sm, two) {
    const q = sm.quote, d = sm.settings, buy = sm.devBuyAmount !== "0", fee = BigInt(sm.devBuyFee || "0");
    // Fee share of what the buy spends: in the pair token against the buy, in the coin against the coins it bought.
    const feePct = !buy || fee === 0n ? 0n : sm.devBuyFeeInQuote ? (fee * 10_000n) / BigInt(sm.devBuyAmount) : (fee * 10_000n) / (fee + BigInt(sm.tokens));
    const high = feePct > 500n;
    return `<div class="kv"><span>Coin</span><span>${esc(sm.name)} <span class="mono">${esc(sm.symbol)}</span></span></div>
      <div class="kv"><span>${sm.mode === "own" ? "Your config" : "Config"}</span>${B.copyBtn(sm.config)}</div>
      ${q.mint !== SOL.mint && q.mint !== USDC.mint ? `<div class="kv"><span>Pair address</span>${B.copyBtn(q.mint)}</div><div class="note">Check this is the token you meant: any token can copy a name and icon.</div>` : ""}
      ${q.scaleNext ? `<div class="note">Wallets count ${esc(q.symbol)} with a multiplier that changes on ${esc(new Date(q.scaleNext.at * 1000).toLocaleString())}. Amounts here use today's.</div>` : ""}
      ${settingsHtml(d, q)}
      ${sm.mode === "own" ? `<div class="note">On your own config your wallet is both the partner and the creator, so the 80% of trading fees left after Meteora's cut comes to you.</div>` : ""}
      <div class="sep"></div>
      <div class="kv"><span>Dev buy</span><span class="num">${buy ? `${esc(exact(sm.devBuyAmount, q))} ${esc(q.symbol)}` : "None"}</span></div>
      ${buy ? `<div class="kv"><span>You get</span><span class="num">about ${tok(sm.tokens, d.decimals)} (${pctOf(sm.tokens, d.supply)}), at least ${tok(sm.minTokens, d.decimals)}</span></div>
      <div class="kv"><span>Fee on your dev buy</span><span class="num ${high ? "down" : ""}">${sm.devBuyFeeInQuote ? `${esc(amt(String(fee), q))} ${esc(q.symbol)}` : `${tok(String(fee), d.decimals)} ${esc(sm.symbol)}`} (${pctTxt(Number(feePct))})</span></div>
      ${high ? `<div class="note down">Most of a buy this early goes to fees. Wait until the fee drops, or buy less.</div>` : ""}` : ""}
      <div class="kv"><span>${q.mint === SOL.mint && !two ? "Leaves your wallet (test run)" : "SOL for the launch (test run)"}</span><span class="num">${sm.costLamports ? fmt.sol(sm.costLamports, 6) + " SOL" : "–"}</span></div>
      ${two ? `<div class="note">This launch is two transactions: your config first, then the coin's pool${buy ? " with your dev buy in the same transaction" : ""}. We test-run the second once the first lands.</div>` : ""}
      <div class="note" style="margin-top:8px"><b>Launching is permanent.</b> None of these settings, the name, ticker or image can be changed.</div>`;
  }

  // Advanced fields for "my own curve": [id, label, type, default, extra]. Types: num (text), sel (options), chk.
  const ADV = [
    ["h", "Coin"],
    ["tokenType", "Token program", "sel", "0", ["SPL token", "Token-2022"]],
    ["decimals", "Decimals", "sel", "6", { 6: "6", 7: "7", 8: "8", 9: "9" }],
    ["supply", "Total supply", "num", "1000000000"],
    ["leftover", "Leftover (tokens kept back for rounding)", "num", "0"],
    ["authority", "Who can update the coin's details", "sel", "1", AUTH, "wide"],
    ["h", "Curve"],
    ["kind", "Curve shape", "sel", "mcap", { mcap: "By market cap (simple)", threshold: "By graduation amount", two: "Two segments", mid: "Two segments with a middle price", weights: "16 liquidity weights" }, "wide"],
    ["pctOnMigration", "Supply sold on the curve %", "num", "20", null, null, ["threshold", "two", "mid"]],
    ["threshold", "Graduation amount (pair token)", "num", "85", null, null, ["threshold"]],
    ["midPrice", "Middle price (pair token per coin)", "num", "", null, null, ["mid"]],
    ["weights", "Liquidity weights (16, comma separated)", "num", "1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1", null, "wide", ["weights"]],
    ["activation", "Clock", "sel", "1", ["Slots", "Seconds"]],
    ["h", "Trading fee"],
    ["startFee", "Starting fee %", "num", "1"],
    ["endFee", "Ending fee %", "num", "1"],
    ["feeMode", "Fee drop", "sel", "0", ["Linear", "Exponential"]],
    ["feeSteps", "Steps", "num", "0"],
    ["feeLength", "Schedule length (seconds or slots)", "num", "0", null, "wide"],
    ["collect", "Fees paid in", "sel", "0", COLLECT],
    ["creatorPct", "Creator's share of fees %", "num", "0"],
    ["dynamic", "Add a dynamic fee when the price swings", "chk", false, null, "wide"],
    ["firstSwapMinFee", "First buy at the minimum fee (your dev buy)", "chk", false, null, "wide"],
    ["poolFee", "Pool creation fee (SOL, 0 or 0.001 to 100)", "num", "0", null, "wide"],
    ["h", "Graduation"],
    ["feeOption", "Graduated pool fee (DAMM v2)", "sel", "2", FEE_OPTS],
    ["gradFee", "Graduation fee % (of the raise)", "num", "0"],
    ["gradCreator", "Creator's share of the graduation fee %", "num", "0", null, "wide"],
    ["mPoolFee", "Custom pool fee %", "num", "1", null, null, ["custom"]],
    ["mCollect", "Graduated fees paid in", "sel", "0", MCOLLECT, null, ["custom"]],
    ["mCompound", "Compounding share %", "num", "0", null, null, ["custom"]],
    ["mDynamic", "Graduated dynamic fee", "sel", "0", ["Off", "On"], null, ["custom"]],
    ["mBaseMode", "Graduated fee schedule", "sel", "0", { 0: "Fixed (time linear)", 1: "Time exponential", 3: "By market cap, linear", 4: "By market cap, exponential" }, null, ["custom"]],
    ["mEnd", "Ending fee % (market cap schedule)", "num", "", null, null, ["mcapsched"]],
    ["mSteps", "Steps (market cap schedule)", "num", "", null, null, ["mcapsched"]],
    ["mMultiple", "Price multiple at the last step", "num", "", null, null, ["mcapsched"]],
    ["mExpiry", "Schedule ends after (seconds)", "num", "", null, null, ["mcapsched"]],
    ["h", "LP at graduation (must add up to 100%, 10%+ locked on day one)"],
    ["partnerLocked", "Partner locked %", "num", "0"], ["partner", "Partner unlocked %", "num", "0"],
    ["creatorLocked", "Creator locked %", "num", "100"], ["creator", "Creator unlocked %", "num", "0"],
    ["pVest", "Partner vesting % (vesting LP: %, bps per period, periods, cliff s, length s)", "num", "", null, "wide"],
    ["cVest", "Creator vesting % (same format)", "num", "", null, "wide"],
    ["h", "Locked tokens for the creator (unlock after graduation)"],
    ["vAmount", "Locked tokens", "num", "0"], ["vCliffAmount", "Unlocked at the cliff", "num", "0"],
    ["vCliffDays", "Cliff (days after graduation)", "num", "0"], ["vPeriods", "Unlock periods", "num", "0"],
    ["vDays", "Unlock over (days)", "num", "0", null, "wide"],
    ["h", "Transfer fee (Token-2022 only)"],
    ["tfOn", "Charge a transfer fee on every transfer", "chk", false, null, "wide"],
    ["tfPct", "Transfer fee %", "num", "0", null, null, ["tf"]],
    ["tfWho", "Fees withheld for", "sel", "1", ["Partner", "Creator"], null, ["tf"]],
    ["tfAfter", "After graduation", "sel", "0", ["Fixed forever", "Removed (0%)", "Creator can change", "Partner can change"], "wide", ["tf"]],
  ];
  const advHtml = () => {
    let out = "", open = false;
    for (const [id, label, type, def, opts, cls, when] of ADV) {
      if (id === "h") { if (open) out += "</div>"; out += `<div class="db-h">${esc(label)}</div><div class="db-grid">`; open = true; continue; }
      const w = when ? ` data-when="${when.join(" ")}"` : "", c = cls ? ` ${cls}` : "";
      if (type === "chk") { out += `<label class="check field${c}"${w}><input type="checkbox" id="db_${id}"${def ? " checked" : ""}><span>${esc(label)}</span></label>`; continue; }
      if (type === "sel") { const o = Array.isArray(opts) ? opts.map((t, i) => [String(i), t]) : Object.entries(opts); out += `<div class="field${c}"${w}><label for="db_${id}">${esc(label)}</label><select class="input" id="db_${id}">${o.map(([v, t]) => `<option value="${esc(v)}"${v === def ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`; continue; }
      out += `<div class="field${c}"${w}><label for="db_${id}">${esc(label)}</label><input class="input num" id="db_${id}" value="${esc(def)}" autocomplete="off" spellcheck="false"></div>`;
    }
    return out + (open ? "</div>" : "");
  };

  // ---------------- launch ----------------
  B.tool({
    id: "dbc", group: "Launch", title: "Launch on Meteora DBC", desc: "Launch a coin on Meteora's bonding curve", icon: "rocket", order: 20,
    render(root) {
      const s = { file: null, image: null, imageFor: null, uri: null, uriFor: null, mint: null, cfgKey: null, mode: "own", pair: SOL, cfg: null, bal: null, adv: false, links: false, slip: 100 };
      root.innerHTML = `
        <h1 class="page-h">Launch on Meteora DBC</h1>
        <p class="page-sub">Launch a coin on Meteora's Dynamic Bonding Curve from your own wallet. You sign everything.</p>
        <div class="tool-narrow">
          <div id="dbNo" hidden></div>
          <form class="card" id="dbForm" novalidate>
            <div class="db-top">
              <label class="db-drop" id="dbDrop"><input type="file" id="dbFile" accept="${TYPES.join(",")}" aria-label="Coin image"><div id="dbDropTxt">${icon("image-plus")}Drop an image or choose one</div></label>
              <div>
                <div class="db-names">
                  <div class="field"><label for="dbName">Name</label><input class="input" id="dbName" maxlength="32" autocomplete="off" placeholder="Coin name"></div>
                  <div class="field"><label for="dbSym">Ticker</label><input class="input mono" id="dbSym" maxlength="10" autocomplete="off" placeholder="TICKER"></div>
                </div>
                <p class="note" style="margin:0">PNG, JPG, WebP or GIF, up to 2 MB. Square works best.</p>
              </div>
            </div>
            <div class="field"><label for="dbDesc">Description <span class="db-count dim num" id="dbCount">0/500</span></label><textarea class="input" id="dbDesc" maxlength="500" placeholder="What's the coin about? (optional)"></textarea></div>
            <button type="button" class="btn btn-ghost btn-sm" id="dbLinksBtn">${icon("link")}Add links</button>
            <div id="dbLinks" hidden style="margin-top:6px">
              <div class="field"><label for="dbX">X</label><input class="input" id="dbX" inputmode="url" placeholder="https://x.com/…" autocomplete="off"></div>
              <div class="field"><label for="dbTg">Telegram</label><input class="input" id="dbTg" inputmode="url" placeholder="https://t.me/…" autocomplete="off"></div>
              <div class="field"><label for="dbWeb">Website</label><input class="input" id="dbWeb" inputmode="url" placeholder="https://…" autocomplete="off"></div>
            </div>
            <div class="sep"></div>
            <div class="field">
              <label>Curve</label>
              <div class="seg full" id="dbMode"><button type="button" data-v="own" class="on">My own curve</button><button type="button" data-v="config">Existing config</button></div>
            </div>
            <div id="dbOwn">
              <div class="field">
                <label for="dbPairQ">Pair with</label>
                <div class="chips" id="dbPairs"></div>
                <input class="input mono" id="dbPairQ" placeholder="Or paste a token address" autocomplete="off" spellcheck="false" style="margin-top:8px">
                <div class="note" id="dbPairNote">Your coin trades against SOL.</div>
              </div>
              <div class="db-grid">
                <div class="field"><label for="dbStart">Starting market cap</label><div class="db-unit"><input class="input num" id="dbStart" inputmode="decimal" value="30" autocomplete="off"><span class="dbU">SOL</span></div></div>
                <div class="field"><label for="dbEnd">Graduation market cap</label><div class="db-unit"><input class="input num" id="dbEnd" inputmode="decimal" value="400" autocomplete="off"><span class="dbU">SOL</span></div></div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="dbAdvBtn">${icon("sliders-horizontal")}Advanced</button>
              <div id="dbAdv" class="db-adv" hidden>${advHtml()}</div>
              <div class="note" id="dbPreview" style="margin-top:10px"></div>
            </div>
            <div id="dbCfg" hidden>
              <div class="field"><label for="dbCfgAddr">Config address</label><input class="input mono" id="dbCfgAddr" placeholder="Paste a Meteora DBC config address" autocomplete="off" spellcheck="false"><div class="note" id="dbCfgNote">A launchpad's config sets the curve, fees and graduation for every coin made on it.</div></div>
              <div id="dbCfgSet"></div>
            </div>
            <div class="sep"></div>
            <div class="field">
              <label for="dbBuy">Dev buy (optional) <span class="db-count dim num" id="dbBal"></span></label>
              <div class="db-unit"><input class="input num" id="dbBuy" inputmode="decimal" placeholder="0" autocomplete="off"><span class="dbU" id="dbBuyU">SOL</span></div>
              <div class="note" id="dbQuote">Buy your own coin first, in the same transaction as the pool.</div>
            </div>
            <div class="field"><label>Dev buy slippage</label><div class="seg" id="dbSlip">${[50, 100, 300, 500].map((v) => `<button type="button" data-v="${v}" class="${v === 100 ? "on" : ""}">${v / 100}%</button>`).join("")}</div></div>
            <div class="sep"></div>
            <div id="dbWait" hidden></div>
            <div id="dbAct"></div>
            <p class="note" style="margin:10px 0 0">You'll see every setting and the cost from a test run before you sign. Launching is permanent.</p>
          </form>
        </div>`;
      const f = $("#dbForm", root);
      const drop = $("#dbDrop", root), fileIn = $("#dbFile", root);
      function setFile(file) {
        if (!file) return;
        if (!TYPES.includes(file.type)) return B.toast("Use a PNG, JPG, WebP or GIF image.", "err");
        if (file.size > MAX_IMAGE) return B.toast("The image can be at most 2 MB.", "err");
        s.file = file;
        $("#dbDropTxt", root).innerHTML = `<img alt="Coin image preview" src="${URL.createObjectURL(file)}">`;
      }
      fileIn.onchange = () => setFile(fileIn.files[0]);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
      drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); setFile(e.dataTransfer.files[0]); };
      $("#dbDesc", root).oninput = (e) => ($("#dbCount", root).textContent = `${e.target.value.length}/500`);
      $("#dbLinksBtn", root).onclick = () => { s.links = !s.links; $("#dbLinks", root).hidden = !s.links; $("#dbLinksBtn", root).innerHTML = s.links ? `${icon("minus")}Hide links` : `${icon("link")}Add links`; };

      const pair = () => (s.mode === "own" ? s.pair : s.cfg?.quote || null);
      const v = (id) => $(`#db_${id}`, root);
      const val = (id) => (v(id).type === "checkbox" ? v(id).checked : v(id).value.trim());

      // Mode
      $("#dbMode", root).onclick = (e) => {
        const b = e.target.closest("button"); if (!b || b.dataset.v === s.mode) return;
        s.mode = b.dataset.v; root.querySelectorAll("#dbMode button").forEach((x) => x.classList.toggle("on", x === b));
        $("#dbOwn", root).hidden = s.mode !== "own"; $("#dbCfg", root).hidden = s.mode !== "config";
        $("#dbBuy", root).value = ""; paintUnits(); paintBalance(); refresh();
      };
      $("#dbAdvBtn", root).onclick = () => { s.adv = !s.adv; $("#dbAdv", root).hidden = !s.adv; $("#dbAdvBtn", root).innerHTML = `${icon(s.adv ? "minus" : "sliders-horizontal")}${s.adv ? "Hide advanced" : "Advanced"}`; showWhen(); };
      function showWhen() {
        const kind = val("kind"), on = new Set([kind, ...(val("feeOption") === "6" ? ["custom"] : []), ...(val("feeOption") === "6" && +val("mBaseMode") >= 3 ? ["mcapsched"] : []), ...(val("tfOn") ? ["tf"] : [])]);
        // style, not [hidden]: .field sets display:flex, which beats the hidden attribute
        root.querySelectorAll("#dbAdv [data-when]").forEach((el) => { el.style.display = el.dataset.when.split(" ").some((w) => on.has(w)) ? "" : "none"; });
        const mc = kind !== "threshold";
        $("#dbStart", root).closest(".field").style.display = mc ? "" : "none"; $("#dbEnd", root).closest(".field").style.display = mc ? "" : "none";
        if (kind !== "mcap" && val("leftover") === "0") v("leftover").value = "1000"; // the other shapes need a few spare tokens for rounding
      }
      showWhen();

      // Pair (own curve): SOL, USDC or a pasted mint the server checks.
      const pairsEl = $("#dbPairs", root), pairNote = $("#dbPairNote", root);
      function paintPairs() {
        const list = [SOL, USDC, ...(s.found ? [s.found] : [])];
        pairsEl.innerHTML = list.map((r) => `<button type="button" class="chip db-q ${r.mint === s.pair.mint ? "on" : ""}" aria-pressed="${r.mint === s.pair.mint}" data-m="${esc(r.mint)}">${B.avatar(r)}<b>${esc(r.symbol)}</b>${r === s.found ? `<span class="dim mono">${esc(fmt.short(r.mint))}</span>` : ""}</button>`).join("");
        pairNote.textContent = `Your coin trades against ${s.pair.symbol}. Market caps, the graduation amount and fees are in ${s.pair.symbol}.`;
      }
      pairsEl.onclick = (e) => {
        const c = e.target.closest("[data-m]"); if (!c) return;
        const next = [SOL, USDC, s.found].find((r) => r && r.mint === c.dataset.m);
        if (!next || next.mint === s.pair.mint) return;
        s.pair = next; $("#dbBuy", root).value = ""; paintPairs(); paintUnits(); paintBalance(); refresh();
      };
      let pSeq = 0;
      $("#dbPairQ", root).oninput = async (e) => {
        const m = e.target.value.trim(), seq = ++pSeq;
        if (!ADDR.test(m)) return;
        pairNote.textContent = "Checking that token…";
        try {
          const r = await B.api(`/api/dbc/quote-mint?mint=${encodeURIComponent(m)}`);
          if (!B.alive(root) || seq !== pSeq) return;
          if (!r.ok) { pairNote.textContent = r.reason; return; }
          s.found = r; s.pair = r; paintPairs(); paintUnits(); paintBalance(); refresh();
          pairNote.textContent = `Pairing with ${r.name || r.symbol} (${fmt.short(r.mint)}). Check the address: any token can copy a name and icon.`;
        } catch (err) { if (B.alive(root) && seq === pSeq) pairNote.textContent = err.message; }
      };
      paintPairs();

      // Units + balance
      function paintUnits() {
        const p = pair(), sym = p ? p.symbol : "";
        root.querySelectorAll(".dbU").forEach((u) => (u.textContent = sym));
        $("#dbBuy", root).style.paddingRight = `calc(${Math.min(sym.length, 12)}ch + 26px)`;
      }
      let bSeq = 0;
      async function paintBalance() {
        const el = $("#dbBal", root), w = window.wallet.address, p = pair(), seq = ++bSeq;
        s.bal = null; el.textContent = "";
        if (!w || !p) return;
        try {
          const raw = p.mint === SOL.mint ? String((await B.rpc("getBalance", [w, { commitment: "confirmed" }])).value)
            : String((await B.rpc("getTokenAccountsByOwner", [w, { mint: p.mint }, { encoding: "jsonParsed", commitment: "confirmed" }])).value.reduce((t, a) => t + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n));
          if (!B.alive(root) || seq !== bSeq) return;
          s.bal = raw; el.textContent = `You have ${amt(raw, p)} ${p.symbol}`;
        } catch {}
      }
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paintBalance(); };
      window.addEventListener("wallet", onWallet);
      paintUnits(); paintBalance();

      const buyRaw = () => {
        const p = pair(); if (!p || !window.LaunchLib) return null;
        const ui = window.LaunchLib.toUnits($("#dbBuy", root).value, p.decimals);
        if (ui == null || ui === "0") return ui;
        const r = fromUi(ui, p);
        return r > 0n ? r.toString() : null;
      };
      $("#dbSlip", root).onclick = (e) => { const b = e.target.closest("button"); if (!b) return; s.slip = +b.dataset.v; root.querySelectorAll("#dbSlip button").forEach((x) => x.classList.toggle("on", x === b)); };

      // The own-curve settings -> the spec the server checks. Throws plain words for what the page can see.
      function spec() {
        const p = s.pair, n = (id, what) => { const x = whole(val(id)); if (x == null) throw new Error(`${what} must be a whole number.`); return Number(x); };
        const pc = (id, what) => { const x = bps(val(id)); if (x == null) throw new Error(`${what} must be a percent like 1.5.`); return x; };
        const ip = (id, what) => { const x = n(id, what); if (x > 100) throw new Error(`${what} can be at most 100.`); return x; };
        const out = { quoteMint: p.mint, curve: { kind: s.adv ? val("kind") : "mcap", initialMcap: $("#dbStart", root).value.trim(), migrationMcap: $("#dbEnd", root).value.trim() } };
        if (!s.adv) return out;
        const c = out.curve;
        if (["threshold", "two", "mid"].includes(c.kind)) c.pctOnMigration = val("pctOnMigration");
        if (c.kind === "threshold") c.threshold = val("threshold");
        if (c.kind === "mid") c.midPrice = val("midPrice");
        if (c.kind === "weights") c.weights = val("weights").split(",").map((x) => x.trim());
        const start = pc("startFee", "Starting fee"), end = pc("endFee", "Ending fee");
        const vest = (id, who) => { const t = val(id); if (!t) return undefined; const a = t.split(",").map((x) => x.trim()); if (a.length !== 5 || a.some((x) => !/^\d+$/.test(x))) throw new Error(`${who} vesting needs 5 whole numbers: %, bps per period, periods, cliff seconds, length seconds.`); return { vestingPercentage: +a[0], bpsPerPeriod: +a[1], numberOfPeriods: +a[2], cliffDurationFromMigrationTime: +a[3], totalDuration: +a[4] }; };
        const sol = window.LaunchLib.toUnits(val("poolFee"), 9);
        if (sol == null) throw new Error("The pool creation fee must be a number of SOL.");
        Object.assign(out, {
          tokenType: +val("tokenType"), decimals: +val("decimals"), supply: n("supply", "Total supply"), leftover: n("leftover", "Leftover"), authority: +val("authority"), activation: +val("activation"),
          fee: { startBps: start, endBps: end, mode: +val("feeMode"), periods: start === end ? 0 : n("feeSteps", "Fee steps"), duration: start === end ? 0 : n("feeLength", "Schedule length"), collect: +val("collect"), creatorPct: ip("creatorPct", "Creator's share"), dynamic: val("dynamic"), firstSwapMinFee: val("firstSwapMinFee") },
          poolCreationFee: sol,
          migration: { feeOption: +val("feeOption"), feePct: ip("gradFee", "Graduation fee"), creatorFeePct: ip("gradCreator", "Creator's share of the graduation fee"),
            ...(val("feeOption") === "6" ? { pool: { poolFeeBps: pc("mPoolFee", "Custom pool fee"), collectFeeMode: +val("mCollect"), compoundingFeeBps: pc("mCompound", "Compounding share"), dynamicFee: +val("mDynamic"), baseFeeMode: +val("mBaseMode"),
              ...(+val("mBaseMode") >= 3 ? { endBps: pc("mEnd", "Ending fee"), periods: n("mSteps", "Steps"), priceMultiple: val("mMultiple"), expiry: n("mExpiry", "Schedule end") } : {}) } } : {}) },
          lp: { partnerLocked: ip("partnerLocked", "Partner locked LP"), partner: ip("partner", "Partner LP"), creatorLocked: ip("creatorLocked", "Creator locked LP"), creator: ip("creator", "Creator LP"), partnerVesting: vest("pVest", "Partner"), creatorVesting: vest("cVest", "Creator") },
          vesting: { amount: n("vAmount", "Locked tokens"), cliffAmount: n("vCliffAmount", "Cliff unlock"), cliff: Math.round(Number(val("vCliffDays") || 0) * 86400), periods: n("vPeriods", "Unlock periods"), duration: Math.round(Number(val("vDays") || 0) * 86400) },
          ...(val("tfOn") ? { transferFee: { bps: pc("tfPct", "Transfer fee"), withheld: +val("tfWho"), after: +val("tfAfter") } } : {}),
        });
        return out;
      }

      // Live preview (own) or config summary (existing), with the dev buy estimate.
      let rTimer, rSeq = 0;
      const prev = $("#dbPreview", root), qEl = $("#dbQuote", root);
      function refresh() {
        clearTimeout(rTimer);
        const seq = ++rSeq;
        rTimer = setTimeout(async () => {
          await loadLib().catch(() => null);
          const raw = buyRaw(), p = pair();
          if (p && $("#dbBuy", root).value.trim() && raw == null) qEl.textContent = `Enter an amount like ${p?.mint === SOL.mint ? "0.5" : "10"}.`;
          try {
            if (s.mode === "own") {
              let sp; try { sp = spec(); } catch (e) { prev.textContent = e.message; return; }
              prev.textContent = "Working out the curve…";
              const r = await B.post("/api/dbc/preview", { spec: sp, amount: raw && raw !== "0" ? raw : undefined });
              if (!B.alive(root) || seq !== rSeq) return;
              const d = r.config, q = r.quote;
              prev.innerHTML = `Starts at about <b class="num">${esc(d.startMcap)} ${esc(q.symbol)}</b> market cap and graduates to Meteora DAMM v2 at about <b class="num">${esc(d.graduationMcap)} ${esc(q.symbol)}</b>, once <span class="num">${esc(exact(d.threshold, q))} ${esc(q.symbol)}</span> is raised.`;
              paintBuy(r.buy, d);
            } else {
              const a = $("#dbCfgAddr", root).value.trim(), box = $("#dbCfgSet", root), note = $("#dbCfgNote", root);
              if (!ADDR.test(a)) { s.cfg = null; box.innerHTML = ""; paintUnits(); return; }
              if (s.cfg?.address !== a) { note.textContent = "Reading that config…"; box.innerHTML = ""; }
              const r = await B.api(`/api/dbc/config?address=${encodeURIComponent(a)}${raw && raw !== "0" ? `&amount=${raw}` : ""}`);
              if (!B.alive(root) || seq !== rSeq) return;
              if (!r.ok) { s.cfg = null; note.textContent = r.reason; box.innerHTML = ""; paintUnits(); return; }
              const fresh = s.cfg?.address !== a;
              s.cfg = r; note.innerHTML = leftoverBlocked(r.config, window.wallet.address)
                ? `<span class="down">We won't launch on this config: ${pctOf(r.config.leftover, r.config.supply)} of the supply goes to <span class="mono">${esc(fmt.short(r.config.leftoverReceiver))}</span> when the coin graduates.</span>`
                : `Partner (gets the partner fees): <span class="mono">${esc(fmt.short(r.partner))}</span>`;
              box.innerHTML = settingsHtml(r.config, r.quote);
              if (fresh) { paintUnits(); paintBalance(); if ($("#dbBuy", root).value.trim()) return refresh(); } // the pair just became known: re-quote the dev buy in it
              paintBuy(r.buy, r.config);
            }
          } catch (e) { if (B.alive(root) && seq === rSeq) (s.mode === "own" ? prev : $("#dbCfgNote", root)).textContent = e.message; }
        }, 350);
      }
      function paintBuy(buy, d) {
        if (buy) qEl.textContent = `About ${tok(buy.tokens, d.decimals)} tokens, ${pctOf(buy.tokens, d.supply)} of supply, before slippage.${BigInt(buy.fee || "0") > 0n ? ` Fee on it: ${buy.feeInQuote ? `${amt(buy.fee, pair())} ${pair().symbol}` : `${tok(buy.fee, d.decimals)} tokens`}.` : ""}`;
        else if (!$("#dbBuy", root).value.trim()) qEl.textContent = "Buy your own coin first, in the same transaction as the pool.";
      }
      root.querySelector("#dbOwn").addEventListener("input", (e) => { if (e.target.id !== "dbPairQ") refresh(); });
      root.querySelector("#dbOwn").addEventListener("change", () => { showWhen(); refresh(); });
      $("#dbCfgAddr", root).oninput = refresh;
      $("#dbBuy", root).oninput = refresh;
      refresh();

      const act = $("#dbAct", root);
      act.innerHTML = `<button class="btn btn-wide" id="dbGo" type="submit">${icon("rocket")}Launch coin</button>`;
      B.config().then(() => { if (B.alive(root) && B.cfg.blocked) act.innerHTML = B.blockedNotice(); });
      loadLib().then(async (lib) => { s.mint = await lib.newMint(); s.cfgKey = await lib.newMint(); }).catch((e) => {
        if (!B.alive(root)) return;
        const no = $("#dbNo", root);
        no.hidden = false;
        no.innerHTML = `<div class="notice" style="margin-bottom:14px">${icon("circle-alert")}<div>${/helper/.test(e?.message) ? esc(e.message) : "This browser can't make the coin's address key (it needs Ed25519 in WebCrypto). Use a current Chrome, Edge, Firefox or Safari."}</div></div>`;
        f.hidden = true;
      });

      f.onsubmit = (e) => {
        e.preventDefault();
        const btn = $("#dbGo", root);
        if (!btn) return;
        B.busy(btn, async (step) => {
          let name, symbol, sp = null, raw;
          try {
            name = $("#dbName", root).value.trim(); symbol = $("#dbSym", root).value.trim();
            if (!s.file) throw new Error("Add an image for the coin.");
            if (!name) throw new Error("Add a name.");
            if (!symbol) throw new Error("Add a ticker.");
            if (/\s/.test(symbol)) throw new Error("The ticker can't have spaces.");
            if (s.mode === "config" && !s.cfg) throw new Error("Paste a config address that can launch coins.");
            if (s.mode === "own") sp = spec();
            raw = buyRaw();
            const p = pair();
            if (raw == null) throw new Error(`Enter the dev buy as a number of ${p.symbol}, like ${p.mint === SOL.mint ? "0.5" : "10"}.`);
            if (raw !== "0" && s.bal != null && BigInt(raw) > BigInt(s.bal)) throw new Error(`You have ${amt(s.bal, p)} ${p.symbol}. Lower the dev buy.`);
          } catch (err) { return B.toast(err.message, "err"); }
          try {
            await B.config();
            if (B.cfg.blocked) return;
            if (!window.wallet.address) { await B.connect(); if (!window.wallet.address) return; }
            const wallet = window.wallet.address, lib = await loadLib();
            if (!s.mint || !s.cfgKey) throw new Error("The coin address key isn't ready. Reload the page.");
            if (s.imageFor !== s.file) { step("Uploading image…"); s.image = await upload(s.file); s.imageFor = s.file; }
            const meta = { name, symbol, description: $("#dbDesc", root).value.trim(), image: s.image, ...(s.links ? { twitter: $("#dbX", root).value.trim(), telegram: $("#dbTg", root).value.trim(), website: $("#dbWeb", root).value.trim() } : {}) };
            const key = JSON.stringify(meta);
            if (s.uriFor !== key) { step("Saving details…"); s.uri = (await B.post("/api/launch/metadata", meta)).uri; s.uriFor = key; }
            step("Checking…");
            const r = await B.post("/api/dbc/build", { wallet, mint: s.mint.pubkey, name, symbol, uri: s.uri, devBuy: raw, slippageBps: s.slip, mode: s.mode, ...(s.mode === "own" ? { configKey: s.cfgKey.pubkey, spec: sp } : { config: s.cfg.address }) });
            if (!B.alive(root)) return;
            if (r.refused) { await B.confirm({ title: "We won't launch on this config", ok: "OK", cancel: "Back", body: `<div class="notice" style="margin-bottom:8px">${icon("circle-alert")}<div class="down">${esc(r.refused)} Nothing was signed.</div></div>${confirmBody(r.summary, false)}` }); return; }
            if (r.problem) return B.toast(r.problem, "err");
            const sm = r.summary, two = r.transactions.length > 1;
            const ok = await B.confirm({ title: `Launch ${sm.name}?`, ok: "Launch", body: confirmBody(sm, two) });
            if (!ok || !B.alive(root)) return;
            step("Approve in your wallet…");
            const keys = { mint: s.mint, config: s.cfgKey };
            const signKeys = async (b64, who) => { let bytes = window.wallet.fromB64(b64); for (const k of who) bytes = await lib.signWith(bytes, keys[k].pubkey, keys[k].privateKey); return window.wallet.toB64(bytes); };
            // Our keys sign first (wallets won't add to a tx another key signed after them), then again over what the wallet returned.
            const pre = await Promise.all(r.transactions.map((t) => signKeys(t.tx, t.sign)));
            const signed = await window.wallet.signAll(pre);
            const ready = await Promise.all(signed.map((b64, i) => signKeys(b64, r.transactions[i].sign)));
            const mint = s.mint.pubkey;
            // The keys stay until the first tx confirms: a retry before then rebuilds the same coin, so only one can land (S1).
            const landed = () => {
              if (s.mint?.pubkey === mint) { s.mint = null; s.cfgKey = null; } // used: never reuse
              if (sm.mode === "own") B.store.set(CONFIGS_KEY, [...new Set([sm.config, ...B.store.get(CONFIGS_KEY, [])])].slice(0, 50));
              $("#dbWait", root).hidden = true;
            };
            const errOf = (err) => ({ text: window.wallet.cancelled(err) ? "Cancelled." : err.message, unknown: !!err?.unknown, sig: err?.signature || null });
            let sig1;
            try { sig1 = await B.sendSigned(ready[0], (t) => step(t === "Sending…" ? (two ? "Making your config…" : "Launching…") : t)); }
            catch (err) {
              if (!err?.unknown) throw err;
              const w = $("#dbWait", root);
              w.hidden = false;
              w.innerHTML = `<div class="notice" style="margin-bottom:14px">${icon("circle-alert")}<div><b>Not confirmed yet.</b> It may still land: check your wallet's activity.${err.signature ? ` <a href="${esc(B.solscan(err.signature))}" target="_blank" rel="noopener">View it</a> <span class="mono dim">${esc(fmt.short(err.signature))}</span>` : ""} Don't reload the page: launching again from here uses the same coin address, so only one launch can land.</div></div>`;
              // Keep watching it: if it lands, show where the launch stands.
              if (err.signature && B.watch) B.watch(err.signature).then(() => {
                if (s.mint?.pubkey !== mint) return; // a retry already finished
                landed();
                if (B.alive(root)) done(root, { ...sm, mint, sig: err.signature, sig1: err.signature, image: URL.createObjectURL(s.file), poolErr: two ? { text: "the coin's pool wasn't sent", unknown: false, sig: null } : null });
              }).catch(() => {});
              return;
            }
            landed();
            let sig = sig1, poolErr = null;
            if (two) {
              step("Checking the launch…");
              try {
                const c = await B.post("/api/dbc/check", { wallet, mint, config: sm.config, transaction: ready[1] });
                if (c.problem) poolErr = { text: c.problem, unknown: false, sig: null };
                else sig = await B.sendSigned(ready[1], (t) => step(t === "Sending…" ? "Launching…" : t));
              } catch (err) { poolErr = errOf(err); }
            }
            if (!poolErr) B.store.set(POOLS_KEY, [...new Set([mint, ...B.store.get(POOLS_KEY, [])])].slice(0, 20));
            if (B.alive(root)) done(root, { ...sm, mint, sig, sig1, image: URL.createObjectURL(s.file), poolErr });
            if (!poolErr) B.toast(`${sm.name} is live on Meteora.`, "ok", { href: B.solscan(sig), text: "View" });
          } catch (err) { B.fail(err); }
        });
      };
    },
  });

  function done(root, c) {
    const q = c.quote, live = !c.poolErr;
    root.innerHTML = `
      <h1 class="page-h">${live ? "Coin launched" : c.poolErr.unknown ? "Launch not confirmed yet" : "Config made, coin not launched"}</h1>
      <p class="page-sub">${live ? "It's live on Meteora's bonding curve now." : c.poolErr.unknown ? "The launch was sent but isn't confirmed yet. It may still land." : "Your config landed but the coin's pool didn't. You can launch on your config again."}</p>
      <div class="tool-narrow">
        <div class="card">
          <div class="db-done"><img src="${esc(c.image)}" alt=""><div><div class="row-name">${esc(c.name)}</div><div class="row-sub mono">${esc(c.symbol)}</div></div></div>
          ${live ? `<div class="kv"><span>Coin address</span>${B.copyBtn(c.mint)}</div>` : ""}
          <div class="kv"><span>${c.mode === "own" ? "Your config" : "Config"}</span>${B.copyBtn(c.config)}</div>
          <div class="kv"><span>Paired with</span>${coinTag(q)}</div>
          ${live && c.devBuyAmount !== "0" ? `<div class="kv"><span>Dev buy</span><span class="num">${esc(exact(c.devBuyAmount, q))} ${esc(q.symbol)}</span></div>` : ""}
          ${c.poolErr ? `<div class="notice" style="margin:8px 0">${icon("circle-alert")}<div>${c.poolErr.unknown ? `Don't launch again until it shows in your wallet's activity.${c.poolErr.sig ? ` <a href="${esc(B.solscan(c.poolErr.sig))}" target="_blank" rel="noopener">View it</a>` : ""}` : `The coin's launch didn't go through (${esc(c.poolErr.text)}). Nothing was bought. Launch again with "Existing config" and your config address above.`}</div></div>` : ""}
          <div class="sep"></div>
          <div class="links">
            ${live ? `<a class="btn btn-sm" href="#/coin/${esc(c.mint)}">${icon("coins")}Coin page</a>` : ""}
            <a class="btn btn-ghost btn-sm" href="${esc(B.solscan(c.sig))}" target="_blank" rel="noopener">${icon("external-link")}Transaction</a>
            <a class="btn btn-ghost btn-sm" href="#/dbc" id="dbAgain">${icon("plus")}Launch another</a>
          </div>
        </div>
      </div>`;
    $("#dbAgain", root).onclick = (e) => { e.preventDefault(); B.render(); };
  }

  // ---------------- claim ----------------
  B.tool({
    id: "dbc-claim", group: "Launch", title: "Claim DBC fees", desc: "Claim your Meteora DBC trading fees", icon: "hand-coins", order: 21,
    render(root) {
      root.innerHTML = `
        <h1 class="page-h">Claim DBC fees</h1>
        <p class="page-sub">Collect the trading fees your Meteora DBC coins have earned, as their creator or as the partner of your own config.</p>
        <div class="tool-narrow" id="dcBody"></div>`;
      const body = $("#dcBody", root);
      const onWallet = () => { if (!B.alive(root)) return window.removeEventListener("wallet", onWallet); paint(); };
      window.addEventListener("wallet", onWallet);
      paint();
      async function paint() {
        const wallet = B.needWallet(body, "see your Meteora fees");
        if (!wallet) return;
        body.innerHTML = `<div class="card">${B.skeleton(2)}</div>`;
        let r;
        try { await B.config(); r = await B.post("/api/dbc/claim", { wallet, configs: B.store.get(CONFIGS_KEY, []) }); }
        catch (e) { if (B.alive(root) && window.wallet.address === wallet) { body.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="dcRetry">${icon("refresh-cw")}Try again</button></div></div></div>`; $("#dcRetry", root).onclick = paint; } return; }
        if (!B.alive(root) || window.wallet.address !== wallet) return;
        const mine = B.store.get(POOLS_KEY, []), pools = [...r.pools].sort((a, b) => mine.includes(b.baseMint) - mine.includes(a.baseMint));
        const line = (p) => [BigInt(p.quoteAmount) > 0n ? `${amt(p.quoteAmount, p.quote)} ${p.quote.symbol}` : "", BigInt(p.base) > 0n ? `${tok(p.base, p.baseDecimals)} ${p.symbol}` : ""].filter(Boolean).join(" + ");
        body.innerHTML = `
          <div class="card">
            <span class="label">Ready to claim</span>
            ${pools.length ? pools.map((p) => `<div class="kv"><span class="db-coin">${B.avatar({ symbol: p.symbol, icon: p.icon, mint: p.baseMint })}<span>${esc(p.symbol)} <span class="dim">as ${p.role}</span></span></span><span class="num">${esc(line(p))}</span></div>`).join("") : ""}
            <div class="sep"></div>
            <div id="dcAct">${B.cfg.blocked ? B.blockedNotice() : pools.length ? `<button class="btn btn-wide" id="dcGo">${icon("hand-coins")}Claim all</button>` : `<div class="empty">No Meteora DBC fees to claim yet. Fees from coins you launched show up here as people trade them.</div>`}</div>
          </div>
          <p class="note" style="margin-top:10px">${r.skipped ? `${r.skipped} coin${r.skipped > 1 ? "s use" : " uses"} a transfer hook and can't be claimed here. ` : ""}${r.more ? "Only your first 50 configs were read. " : ""}Up to 10 coins at a time. Fees after graduation are claimed on Meteora's DAMM v2 pool, not here.</p>`;
        const go = $("#dcGo", root);
        if (go) go.onclick = () => B.busy(go, async (step) => {
          try {
            step("Checking…");
            const b = await B.post("/api/dbc/claim", { wallet, build: true, configs: B.store.get(CONFIGS_KEY, []) });
            if (!b.transactions.length) return B.toast(b.problem || "Nothing can be claimed right now.", "err");
            // Pools that failed their own test run stay unclaimed; the rest go ahead.
            const skip = (b.failed || []).map((x) => `${x.symbol}: ${x.problem}`).join(" ");
            step("Approve in your wallet…");
            const signed = await window.wallet.signAll(b.transactions);
            let sig;
            for (const [n, tx] of signed.entries()) sig = await B.sendSigned(tx, (t) => step(signed.length > 1 && t === "Sending…" ? `Claiming ${n + 1} of ${signed.length}…` : t));
            B.toast(`Claimed ${b.pools.map(line).join(", ")}.`, "ok", { href: B.solscan(sig), text: "View" });
            if (skip) B.toast(`Not claimed: ${skip}`, "err");
            if (B.alive(root)) paint();
          } catch (e) { B.fail(e); if (B.alive(root)) paint(); }
        });
      }
    },
  });
})();
