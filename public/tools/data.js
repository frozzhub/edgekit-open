// Data group: holder snapshot, snapshot airdrop (hands a list to Multisend), transaction decoder, priority fees,
// dev history. All reads go through /api/data/* (src/data.js); nothing here signs or sends.
(() => {
  // ---------- pure helpers (Node tests load this file too) ----------
  function rawText(raw, d) {
    const s = BigInt(raw).toString().padStart(d + 1, "0");
    if (!d) return s;
    const w = s.slice(0, -d), f = s.slice(-d).replace(/0+$/, "");
    return f ? `${w}.${f}` : w;
  }
  // holders [{owner, amount}] → [{owner, raw}]. "each": raw to every wallet. "total": raw split by holdings,
  // rounded down so the sum never passes the total; wallets whose share rounds to 0 are dropped.
  function split(holders, { mode, raw }) {
    const R = BigInt(raw);
    if (mode === "each") return holders.map((h) => ({ owner: h.owner, raw: R.toString() }));
    const sum = holders.reduce((s, h) => s + BigInt(h.amount), 0n);
    if (sum === 0n) return [];
    return holders.map((h) => ({ owner: h.owner, raw: ((R * BigInt(h.amount)) / sum).toString() })).filter((r) => r.raw !== "0");
  }
  // Multisend's "address, amount" lines, full precision, no thousands separators.
  const lines = (rows, d) => rows.map((r) => `${r.owner}, ${rawText(r.raw, d)}`).join("\n");
  if (typeof module !== "undefined") module.exports = { rawText, split, lines };
  if (typeof window === "undefined" || !window.B) return;

  const { $, esc, icon, fmt, api, alive, skeleton, copyBtn } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
  const MAX_DROP = 200; // Multisend's own limit (public/lib/utilities.js MAX_ROWS)
  const WSOL = "So11111111111111111111111111111111111111112";

  if (!document.getElementById("dt-css")) document.head.insertAdjacentHTML("beforeend", `<style id="dt-css">
    .dt-stack{display:flex;flex-direction:column;gap:14px}
    .dt-rank{width:28px;flex:none;text-align:right}
    .dt-list{max-height:520px;overflow:auto}
    .dt-rows .row{cursor:default}
    .dt-cardh{margin:0;padding:8px 8px 4px}
    .dt-foot{padding:4px 8px 6px}
    .dt-ctl{display:flex;flex-direction:column;gap:14px}
    .dt-ctl .field{margin:0}
    .dt-ctl .seg{flex-wrap:wrap}
    .dt-amt{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} .dt-amt .num{display:inline}
    .dt-row-r{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
    .dt-head .big{margin-top:2px;overflow-wrap:anywhere}
    .dt-sub{margin-top:4px;font-size:13px;color:var(--soft)}
    .dt-wrap,.dt-subs .row-sub{white-space:normal}
    .dt-bad{margin:10px 0 0;color:var(--amber)}
    .dt-ask .field{margin:0}
    @media (max-width:520px){.dt-ask .input-row{flex-wrap:wrap}.dt-ask .input-row .btn{width:100%}}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="dt"></div></div>`; return $("#dt", root); };
  // kind: err = a read that failed (red), warn = check what you typed (amber).
  const errBox = (msg, retry, kind = "err") => `<div class="notice ${kind}">${icon("circle-alert")}<div>${esc(msg)}${retry ? ` <button class="btn btn-ghost btn-sm" data-retry>Try again</button>` : ""}</div></div>`;
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${v}</span></div>`;
  // The headline figure of a result. value and sub are HTML.
  const head = (label, value, cls = "", sub = "") => `<div class="dt-head"><span class="label">${esc(label)}</span><div class="big ${cls}">${value}</div>${sub ? `<div class="dt-sub">${sub}</div>` : ""}</div>`;
  const signed = (raw, d, dp = 4) => { const n = BigInt(raw); return `<span class="num ${n >= 0n ? "up" : "down"}">${n >= 0n ? "+" : ""}${fmt.units(raw, d, dp)}</span>`; };
  // Labelled input + button that routes to #/<id>/<value>, so each result has its own link.
  function ask(el, id, { name, placeholder, label, test, bad }) {
    el.innerHTML = `<div class="card dt-ask"><div class="field"><label for="q">${esc(name)}</label><div class="input-row"><input class="input mono" id="q" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><button class="btn" id="go">${icon("search")}${esc(label)}</button></div></div><div id="msg"></div></div>`;
    const q = $("#q", el);
    const go = () => { const v = q.value.trim(); if (test(v)) location.hash = `#/${id}/${v}`; else $("#msg", el).innerHTML = `<p class="note dt-bad">${esc(bad)}</p>`; };
    $("#go", el).onclick = go; q.onkeydown = (e) => { if (e.key === "Enter") go(); }; q.focus();
  }
  async function load(root, el, path, retry, rows = 6) {
    el.innerHTML = `${path.includes("/holders") ? `<p class="note" style="margin-bottom:10px">Big coins can take up to a minute: every holder account is read from chain.</p>` : ""}<div class="card">${skeleton(rows)}</div>`;
    try { return await api(path); }
    catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true); $("[data-retry]", el).onclick = retry; } return null; }
  }
  const holderRow = (h, i, d) => `<div class="row"><span class="dim num dt-rank">${i + 1}</span><div class="row-main"><div class="row-name">${copyBtn(h.owner)}</div><div class="row-sub">${esc(h.label || "")}</div></div><div class="row-r dt-row-r"><span class="num">${h.pct != null ? h.pct + "%" : "–"}</span><span class="dim num">${fmt.units(h.amount, d, 2)}</span></div></div>`;

  // ---------- holder snapshot ----------
  B.tool({
    id: "holders", group: "Data", title: "Holder snapshot", desc: "Every holder of a coin, with a CSV", icon: "users", order: 10,
    async render(root, arg) {
      const el = page(root, "Holder snapshot", "Every wallet holding a coin right now, merged by owner. Top 100 shown; the CSV has them all.");
      if (!ADDR.test(arg)) return ask(el, "holders", { name: "Coin address", placeholder: "Paste a contract address", label: "Get holders", test: (v) => ADDR.test(v), bad: "That isn't a coin address. Paste the contract address (32 to 44 letters and numbers)." });
      const s = await load(root, el, `/api/data/holders?mint=${arg}`, () => this.render(root, arg), 8);
      if (!s || !alive(root)) return;
      const n = s.holders.length;
      el.innerHTML = `<div class="dt-stack">
        ${n ? head("Holders", n.toLocaleString("en-US") + (s.capped ? "+" : ""), "", `${s.accounts.toLocaleString("en-US")} token accounts read · supply ${fmt.num(Number(rawText(s.supply, s.decimals)))} · ${esc(fmt.ago(s.at))} ago`) : ""}
        ${s.capped ? `<div class="notice warn">${icon("info")}<div>This coin has more than 20,000 token accounts. Only the first 20,000 were read, so this list is partial and may miss some big holders.</div></div>` : ""}
        <div class="card" style="padding:6px">${n ? `<div class="card-h dt-cardh"><h3>Top ${Math.min(100, n)}</h3><h3>Share and coins held</h3></div><div class="rows dt-rows dt-list">${s.holders.slice(0, 100).map((h, i) => holderRow(h, i, s.decimals)).join("")}</div>` : `<div class="empty">No wallet holds this coin yet. Holders appear here once someone buys.</div>`}</div>
        ${n ? `<p class="note">Pools, curves and other program accounts are marked where we can tell.</p>` : ""}
        <div class="links">${n ? `<a class="btn btn-sm" href="/api/data/holders.csv?mint=${esc(s.mint)}" download>${icon("download")}Download CSV</a><a class="btn btn-ghost btn-sm" href="#/snapshot-drop/${esc(s.mint)}">${icon("gift")}Airdrop to holders</a>` : ""}<a class="btn btn-ghost btn-sm" href="#/holders">Another coin</a></div></div>`;
    },
  });

  // ---------- snapshot airdrop ----------
  B.tool({
    id: "snapshot-drop", group: "Data", title: "Snapshot airdrop", desc: "Send to a coin's holders with Multisend", icon: "gift", order: 20,
    async render(root, arg) {
      const el = page(root, "Snapshot airdrop", "Pick holders from a snapshot, set the amounts, and open the list in Multisend to check and send.");
      await B.config(); if (!alive(root)) return;
      if (B.cfg.blocked) { el.innerHTML = B.blockedNotice(); return; }
      if (!ADDR.test(arg)) return ask(el, "snapshot-drop", { name: "Coin whose holders get the drop", placeholder: "Paste a contract address", label: "Get holders", test: (v) => ADDR.test(v), bad: "That isn't a coin address. Paste the contract address (32 to 44 letters and numbers)." });
      const s = await load(root, el, `/api/data/holders?mint=${arg}`, () => this.render(root, arg));
      if (!s || !alive(root)) return;
      const st = { who: "top", n: "100", skip: true, send: "sol", other: "", mode: "each", amt: "" };
      const seg = (key, opts) => `<div class="seg" data-seg="${key}">${opts.map(([v, t]) => `<button data-v="${v}" class="${st[key] === v ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
      const paint = () => {
        el.innerHTML = `<div class="card dt-ctl">
          ${kv("Snapshot", `${s.holders.length.toLocaleString("en-US")} holders`)}
          ${s.capped ? `<p class="note" style="margin:0">Partial snapshot: this coin has more than 20,000 accounts.</p>` : ""}
          <div class="field"><label>Who</label>${seg("who", [["top", "Top holders"], ["all", "Everyone"]])}</div>
          ${st.who === "top" ? `<div class="field"><label for="n">How many (up to ${MAX_DROP})</label><input class="input num" id="n" inputmode="numeric" value="${esc(st.n)}" autocomplete="off"></div>` : `<p class="note" style="margin:0">Multisend takes up to ${MAX_DROP} wallets, so the biggest ${MAX_DROP} are used.</p>`}
          <label class="check"><input type="checkbox" id="skip" ${st.skip ? "checked" : ""}><span>Skip pools, curves and program accounts</span></label>
          <div class="field"><label>Send</label>${seg("send", [["sol", "SOL"], ["this", "This coin"], ["other", "Another coin"]])}</div>
          ${st.send === "other" ? `<div class="field"><label for="other">Coin address</label><input class="input mono" id="other" value="${esc(st.other)}" autocomplete="off" spellcheck="false"></div>` : ""}
          <div class="field"><label>Amount</label>${seg("mode", [["each", "Same for each"], ["total", "Split a total by holdings"]])}</div>
          <div class="field"><label for="amt">${st.mode === "each" ? "Amount each" : "Total to split"}</label><input class="input num" id="amt" inputmode="decimal" value="${esc(st.amt)}" placeholder="0" autocomplete="off"></div>
          <button class="btn btn-wide" id="prep">${icon("list")}Prepare list</button><div id="out"></div></div>`;
        el.querySelectorAll("[data-seg]").forEach((g) => g.querySelectorAll("button").forEach((b) => (b.onclick = () => { keep(); st[g.dataset.seg] = b.dataset.v; paint(); })));
        $("#prep", el).onclick = () => B.busy($("#prep", el), prep);
      };
      const keep = () => { st.n = $("#n", el)?.value ?? st.n; st.skip = $("#skip", el).checked; st.other = $("#other", el)?.value.trim() ?? st.other; st.amt = $("#amt", el).value; };
      const prep = async () => {
        keep(); const out = $("#out", el), say = (m) => (out.innerHTML = `<div class="sep"></div>${errBox(m, false, "warn")}`);
        const n = st.who === "all" ? MAX_DROP : Number(st.n);
        if (!Number.isInteger(n) || n < 1 || n > MAX_DROP) return say(`Pick between 1 and ${MAX_DROP} wallets.`);
        const mint = st.send === "sol" ? "SOL" : st.send === "this" ? s.mint : st.other;
        if (mint !== "SOL" && !ADDR.test(mint)) return say("Paste the address of the coin to send.");
        let d = 9;
        if (mint !== "SOL") {
          try { d = (await B.rpc("getTokenSupply", [mint]))?.value?.decimals; } catch { d = null; }
          if (!alive(root)) return;
          if (d == null) return say("That address isn't a coin we can read. Check it and try again.");
        }
        const raw = B.toRaw(st.amt, d);
        if (!raw) return say("Enter an amount above zero.");
        const me = window.wallet.address;
        const pool = s.holders.filter((h) => !(st.skip && h.label) && h.owner !== me).slice(0, n);
        const rows = split(pool, { mode: st.mode, raw });
        if (!rows.length) return say(pool.length ? "Every share rounds to zero. Raise the total." : "No holders match. Untick the skip box or pick another coin.");
        const total = rows.reduce((t, r) => t + BigInt(r.raw), 0n).toString(), sym = mint === "SOL" ? "SOL" : "coins";
        out.innerHTML = `<div class="sep"></div>${head("Total to send", `${fmt.units(total, d, d)} ${sym}`, "", `To ${rows.length.toLocaleString("en-US")} wallet${rows.length === 1 ? "" : "s"}`)}
          ${me ? "" : `<p class="note" style="margin:10px 0 0">No wallet connected, so your own wallet can't be left off. If you hold this coin, connect first and prepare again.</p>`}
          <button class="btn btn-wide" id="open" style="margin-top:14px">${icon("send")}Open in Multisend</button>`;
        $("#prep", el).classList.add("btn-ghost"); // one main button: Multisend now
        $("#open", out).onclick = () => {
          B.store.set("multisendPrefill", { mint: mint === WSOL ? "SOL" : mint, text: lines(rows, d), at: Date.now() });
          location.hash = "#/multisend";
        };
      };
      // A prepared list goes stale once an input changes: clear it so Multisend can't open the old one.
      el.oninput = (e) => { const out = $("#out", el); if (!out?.innerHTML || out.contains(e.target)) return; out.innerHTML = ""; $("#prep", el).classList.remove("btn-ghost"); };
      paint();
    },
  });

  // ---------- transaction decoder ----------
  B.tool({
    id: "tx-decode", group: "Data", title: "Transaction decoder", desc: "What a transaction did, in plain words", icon: "file-search", order: 30,
    async render(root, arg) {
      const el = page(root, "Transaction decoder", "Paste a signature to see who paid, what moved and which programs ran.");
      if (!SIG.test(arg)) return ask(el, "tx-decode", { name: "Transaction signature", placeholder: "Paste a signature", label: "Decode", test: (v) => SIG.test(v), bad: "That isn't a transaction signature. Paste the long string from Solscan or your wallet's activity." });
      const t = await load(root, el, `/api/data/tx?sig=${arg}`, () => this.render(root, arg));
      if (!t || !alive(root)) return;
      const sol = t.sol.map((x) => `<div class="row"><div class="row-main"><div class="row-name">${copyBtn(x.account)}</div><div class="row-sub">${x.account === t.signer ? "Signer" : ""}</div></div><div class="row-r dt-amt">${signed(x.change, 9, 9)}</div></div>`).join("");
      const tok = t.tokens.map((x) => `<div class="row"><div class="row-main"><div class="row-name">${copyBtn(x.owner)}</div><div class="row-sub">${x.name ? `${esc(x.name)} · ` : ""}${esc(fmt.short(x.mint))}</div></div><div class="row-r dt-amt">${signed(x.change, x.decimals)} ${esc(x.symbol || "")}</div></div>`).join("");
      const list = (title, rows, foot = "") => `<div class="card" style="padding:6px"><div class="card-h dt-cardh"><h3>${title}</h3></div><div class="rows dt-rows">${rows}</div>${foot}</div>`;
      el.innerHTML = `<div class="dt-stack">
        <div class="verdict ${t.ok ? "ok" : "err"}">${icon(t.ok ? "check" : "x")}<div style="min-width:0"><h3>${t.ok ? "Succeeded" : "Failed"}</h3>
          <p>${t.time ? `${esc(new Date(t.time).toLocaleString())} · ` : ""}Network fee ${fmt.sol(t.fee, 9)} SOL</p>
          ${t.signer ? `<p>Signed by ${copyBtn(t.signer)}</p>` : ""}
          ${t.err ? `<p class="mono" style="word-break:break-all;margin-top:6px">${esc(t.err)}</p>` : ""}</div></div>
        ${sol ? list("SOL changes", sol, `<p class="note dt-foot">Includes the network fee paid by the signer.</p>`) : ""}
        ${tok ? list("Token changes", tok) : ""}
        ${t.programs.length ? list("Programs called", t.programs.map((p) => `<div class="row"><div class="row-main"><div class="row-name dt-wrap">${esc(p.name || "Unknown program")}</div></div><div class="row-r">${copyBtn(p.id)}</div></div>`).join("")) : ""}
        <div class="links"><a class="btn btn-ghost btn-sm" href="${esc(B.solscan(t.signature))}" target="_blank" rel="noopener">${icon("external-link")}View on Solscan</a><a class="btn btn-ghost btn-sm" href="#/tx-decode">Decode another</a></div></div>`;
    },
  });

  // ---------- priority fees ----------
  const FOR = [["all", "All of Solana"], ["pump", "pump.fun"], ["pumpswap", "PumpSwap"], ["jupiter", "Jupiter"]];
  const LEVEL = { low: "Low", medium: "Medium", high: "High", veryHigh: "Very high" };
  B.tool({
    id: "prio-fee", group: "Data", title: "Priority fees", desc: "What to tip to land a transaction now", icon: "gauge", order: 40,
    render(root) {
      const el = page(root, "Priority fees", "Recent priority fees from about the last minute of blocks, per compute unit and for a 200,000 CU transaction.");
      let pick = B.store.get("prioFor", "all");
      if (!FOR.some(([v]) => v === pick)) pick = "all";
      const paint = async () => {
        el.innerHTML = `<div class="dt-stack"><div class="chips">${FOR.map(([v, t]) => `<button class="chip ${v === pick ? "on" : ""}" data-for="${v}">${esc(t)}</button>`).join("")}</div><div id="lv"></div></div>`;
        el.querySelectorAll("[data-for]").forEach((b) => (b.onclick = () => { pick = b.dataset.for; B.store.set("prioFor", pick); paint(); }));
        const lv = $("#lv", el), r = await load(root, lv, `/api/data/fees?for=${pick}`, paint, 4);
        if (!r || !alive(root)) return;
        const mid = r.levels.find((l) => l.level === "medium");
        lv.innerHTML = `<div class="dt-stack">${mid ? head("Medium priority fee", `${fmt.sol(mid.lamports, 9)} SOL`, "", `For a ${Number(r.cu || 200000).toLocaleString("en-US")} CU transaction · ${mid.microLamports.toLocaleString("en-US")} micro-lamports per CU`) : ""}
          <div class="card" style="padding:6px"><div class="rows dt-rows">${r.levels.map((l) => `<div class="row"><div class="row-main"><div class="row-name">${LEVEL[l.level] || esc(l.level)}</div><div class="row-sub num dt-wrap">${l.microLamports.toLocaleString("en-US")} micro-lamports per CU</div></div><div class="row-r num">${fmt.sol(l.lamports, 9)} SOL</div></div>`).join("")}</div></div>
          <p class="note">An estimate, not a promise. The 5,000 lamport base fee per signature is extra.</p>
          <div class="links"><button class="btn btn-ghost btn-sm" id="re">${icon("refresh-cw")}Refresh</button></div></div>`;
        $("#re", lv).onclick = paint;
      };
      paint();
    },
  });

  // ---------- dev history ----------
  B.tool({
    id: "dev-coins", group: "Data", title: "Dev history", desc: "Every pump.fun coin a dev made", icon: "history", order: 50,
    async render(root, arg) {
      const el = page(root, "Dev history", "Paste a coin or a wallet to see the other pump.fun coins its creator made.");
      if (!ADDR.test(arg)) return ask(el, "dev-coins", { name: "Coin or creator wallet", placeholder: "Paste a coin or wallet address", label: "Look up", test: (v) => ADDR.test(v), bad: "That isn't an address. Paste a coin address or a wallet address." });
      const r = await load(root, el, `/api/data/dev?q=${arg}`, () => this.render(root, arg));
      if (!r || !alive(root)) return;
      const grads = r.coins.filter((c) => c.graduated).length;
      const right = (c) => `<span class="num">${fmt.usd(c.mcap)}</span>${c.graduated ? `<span class="tag ok">Graduated</span>` : ""}`;
      el.innerHTML = `<div class="dt-stack">
        ${r.count ? head("Coins made", Number(r.count).toLocaleString("en-US"), "", `${r.source === "pump" ? `${grads} of ${r.coins.length} graduated · ` : ""}by ${copyBtn(r.creator)}`)
          : `<div class="card"><div class="kv"><span>Creator</span>${copyBtn(r.creator)}</div><div class="empty">No pump.fun coins found for this creator. Coins they launch appear here.</div></div>`}
        ${r.source === "chain" ? `<div class="notice warn">${icon("info")}<div>pump.fun's list isn't answering, so this shows what the chain lists for this creator. It can miss pump.fun coins and has no market caps.</div></div>` : ""}
        ${r.coins.length ? `<div class="card" style="padding:6px"><div class="rows dt-subs">${r.coins.map((c) => B.coinRow(c, { right: right(c) })).join("")}</div>
          ${r.count > r.coins.length ? `<p class="note dt-foot">Showing the newest ${r.coins.length} of ${r.count}.</p>` : ""}</div>` : ""}
        <div class="links"><a class="btn btn-ghost btn-sm" href="#/dev-coins">Look up another</a></div></div>`;
    },
  });
})();
