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
    .dt-ctl{display:flex;flex-direction:column;gap:12px}
    .dt-ctl .seg{flex-wrap:wrap}
    .dt-amt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dt-row-r{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="dt"></div></div>`; return $("#dt", root); };
  const errBox = (msg, retry) => `<div class="notice">${icon("circle-alert")}<div>${esc(msg)}${retry ? ` <button class="btn btn-ghost btn-sm" data-retry>Try again</button>` : ""}</div></div>`;
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${v}</span></div>`;
  const signed = (raw, d, dp = 4) => { const n = BigInt(raw); return `<span class="num ${n >= 0n ? "up" : "down"}">${n >= 0n ? "+" : ""}${fmt.units(raw, d, dp)}</span>`; };
  // Input + button that routes to #/<id>/<value>, so each result has its own link.
  function ask(el, id, { placeholder, label, test, bad }) {
    el.innerHTML = `<div class="card"><div class="input-row"><input class="input mono" id="q" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><button class="btn" id="go">${icon("search")}${esc(label)}</button></div><div id="msg"></div></div>`;
    const q = $("#q", el);
    const go = () => { const v = q.value.trim(); if (test(v)) location.hash = `#/${id}/${v}`; else $("#msg", el).innerHTML = `<p class="note" style="margin:10px 0 0">${esc(bad)}</p>`; };
    $("#go", el).onclick = go; q.onkeydown = (e) => { if (e.key === "Enter") go(); }; q.focus();
  }
  async function load(root, el, path, retry, rows = 6) {
    el.innerHTML = `${path.includes("/holders") ? `<p class="note">Big coins can take up to a minute: every holder account is read from chain.</p>` : ""}<div class="card">${skeleton(rows)}</div>`;
    try { return await api(path); }
    catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true); $("[data-retry]", el).onclick = retry; } return null; }
  }
  const holderRow = (h, i, d) => `<div class="row"><span class="dim num dt-rank">${i + 1}</span><div class="row-main"><div class="row-name">${copyBtn(h.owner)}</div><div class="row-sub">${esc(h.label || "")}</div></div><div class="row-r dt-row-r"><span class="num">${h.pct != null ? h.pct + "%" : "–"}</span><span class="dim num">${fmt.units(h.amount, d, 2)}</span></div></div>`;

  // ---------- holder snapshot ----------
  B.tool({
    id: "holders", group: "Data", title: "Holder snapshot", desc: "Every holder of a coin, with a CSV", icon: "users", order: 10,
    async render(root, arg) {
      const el = page(root, "Holder snapshot", "Every wallet holding a coin right now, merged by owner. Top 100 shown; the CSV has them all.");
      if (!ADDR.test(arg)) return ask(el, "holders", { placeholder: "Coin address", label: "Snapshot", test: (v) => ADDR.test(v), bad: "Paste a coin's contract address." });
      const s = await load(root, el, `/api/data/holders?mint=${arg}`, () => this.render(root, arg), 8);
      if (!s || !alive(root)) return;
      el.innerHTML = `<div class="dt-stack">
        <div class="stats" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div><span class="label">Holders</span><span class="num">${s.holders.length.toLocaleString("en-US")}</span></div><div><span class="label">Accounts read</span><span class="num">${s.accounts.toLocaleString("en-US")}</span></div><div><span class="label">Supply</span><span class="num">${fmt.num(Number(rawText(s.supply, s.decimals)))}</span></div></div>
        ${s.capped ? `<div class="notice">${icon("info")}<div>This coin has more than 20,000 token accounts. Only the first 20,000 were read, so this list is partial and may miss some big holders.</div></div>` : ""}
        <div class="card"><div class="card-h"><h3>Top ${Math.min(100, s.holders.length)}</h3><span class="dim">${esc(fmt.ago(s.at))} ago</span></div>
          ${s.holders.length ? `<div class="rows dt-list">${s.holders.slice(0, 100).map((h, i) => holderRow(h, i, s.decimals)).join("")}</div>` : `<div class="empty">No wallet holds this coin yet. Holders appear here once someone buys.</div>`}</div>
        <p class="note">Pools, curves and other program accounts are marked where we can tell. Amounts are in whole coins.</p>
        <div class="links"><a class="btn btn-ghost btn-sm" href="/api/data/holders.csv?mint=${esc(s.mint)}" download>${icon("download")}Download CSV</a><a class="btn btn-ghost btn-sm" href="#/snapshot-drop/${esc(s.mint)}">${icon("gift")}Airdrop to holders</a><a class="btn btn-ghost btn-sm" href="#/holders">Another coin</a></div></div>`;
    },
  });

  // ---------- snapshot airdrop ----------
  B.tool({
    id: "snapshot-drop", group: "Data", title: "Snapshot airdrop", desc: "Send to a coin's holders with Multisend", icon: "gift", order: 20,
    async render(root, arg) {
      const el = page(root, "Snapshot airdrop", "Pick holders from a snapshot, set the amounts, and open the list in Multisend to check and send.");
      await B.config(); if (!alive(root)) return;
      if (B.cfg.blocked) { el.innerHTML = B.blockedNotice(); return; }
      if (!ADDR.test(arg)) return ask(el, "snapshot-drop", { placeholder: "Coin whose holders get the drop", label: "Snapshot", test: (v) => ADDR.test(v), bad: "Paste a coin's contract address." });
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
        keep(); const out = $("#out", el), say = (m) => (out.innerHTML = `<div class="sep"></div>${errBox(m)}`);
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
        out.innerHTML = `<div class="sep"></div>${kv("Wallets", rows.length)}${kv("Total", `${fmt.units(total, d, d)} ${sym}`)}
          ${me ? "" : `<p class="note">Connect your wallet in Multisend; your own wallet is left off the list.</p>`}
          <button class="btn btn-wide" id="open">${icon("send")}Open in Multisend</button>`;
        $("#open", out).onclick = () => {
          B.store.set("multisendPrefill", { mint: mint === WSOL ? "SOL" : mint, text: lines(rows, d), at: Date.now() });
          location.hash = "#/multisend";
        };
      };
      paint();
    },
  });

  // ---------- transaction decoder ----------
  B.tool({
    id: "tx-decode", group: "Data", title: "Transaction decoder", desc: "What a transaction did, in plain words", icon: "file-search", order: 30,
    async render(root, arg) {
      const el = page(root, "Transaction decoder", "Paste a signature to see who paid, what moved and which programs ran.");
      if (!SIG.test(arg)) return ask(el, "tx-decode", { placeholder: "Transaction signature", label: "Decode", test: (v) => SIG.test(v), bad: "Paste a transaction signature (the long string from Solscan or your wallet)." });
      const t = await load(root, el, `/api/data/tx?sig=${arg}`, () => this.render(root, arg));
      if (!t || !alive(root)) return;
      const sol = t.sol.length ? `<div class="rows">${t.sol.map((x) => `<div class="row"><div class="row-main"><div class="row-name">${copyBtn(x.account)}</div><div class="row-sub">${x.account === t.signer ? "Signer" : ""}</div></div><div class="row-r dt-amt">${signed(x.change, 9, 6)} SOL</div></div>`).join("")}</div>` : `<div class="empty">No SOL balances changed.</div>`;
      const tok = t.tokens.length ? `<div class="rows">${t.tokens.map((x) => `<div class="row"><div class="row-main"><div class="row-name">${copyBtn(x.owner)}</div><div class="row-sub">${esc(x.name || fmt.short(x.mint))}</div></div><div class="row-r dt-amt">${signed(x.change, x.decimals)} ${esc(x.symbol || "")}</div></div>`).join("")}</div>` : `<div class="empty">No token balances changed.</div>`;
      el.innerHTML = `<div class="dt-stack"><div class="card">
          ${kv("Status", t.ok ? `<span class="up">Succeeded</span>` : `<span class="down">Failed</span>`)}
          ${t.err ? `<p class="note mono" style="word-break:break-all">${esc(t.err)}</p>` : ""}
          ${kv("Time", t.time ? esc(new Date(t.time).toLocaleString()) : "–")}${kv("Network fee", `${fmt.sol(t.fee, 9)} SOL`)}
          <div class="kv"><span>Signer</span>${t.signer ? copyBtn(t.signer) : "–"}</div></div>
        <div class="card"><div class="card-h"><h3>SOL changes</h3></div>${sol}<p class="note">Includes the network fee paid by the signer.</p></div>
        <div class="card"><div class="card-h"><h3>Token changes</h3></div>${tok}</div>
        <div class="card"><div class="card-h"><h3>Programs called</h3></div><div class="rows">${t.programs.map((p) => `<div class="row"><div class="row-main"><div class="row-name">${esc(p.name || "Unknown program")}</div></div><div class="row-r">${copyBtn(p.id)}</div></div>`).join("")}</div></div>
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
        el.innerHTML = `<div class="dt-stack"><div class="input-row" style="justify-content:space-between;flex-wrap:wrap"><div class="chips">${FOR.map(([v, t]) => `<button class="chip ${v === pick ? "on" : ""}" data-for="${v}">${esc(t)}</button>`).join("")}</div><button class="btn btn-ghost btn-sm" id="re">${icon("refresh-cw")}Refresh</button></div><div id="lv"></div></div>`;
        el.querySelectorAll("[data-for]").forEach((b) => (b.onclick = () => { pick = b.dataset.for; B.store.set("prioFor", pick); paint(); }));
        $("#re", el).onclick = paint;
        const lv = $("#lv", el), r = await load(root, lv, `/api/data/fees?for=${pick}`, paint, 4);
        if (!r || !alive(root)) return;
        lv.innerHTML = `<div class="card"><div class="rows">${r.levels.map((l) => `<div class="row"><div class="row-main"><div class="row-name">${LEVEL[l.level] || esc(l.level)}</div><div class="row-sub num">${l.microLamports.toLocaleString("en-US")} micro-lamports per CU</div></div><div class="row-r num">${fmt.sol(l.lamports, 9)} SOL</div></div>`).join("")}</div></div>
          <p class="note">An estimate, not a promise. The 5,000 lamport base fee per signature is extra.</p>`;
      };
      paint();
    },
  });

  // ---------- dev history ----------
  B.tool({
    id: "dev-coins", group: "Data", title: "Dev history", desc: "Every pump.fun coin a dev made", icon: "history", order: 50,
    async render(root, arg) {
      const el = page(root, "Dev history", "Paste a coin or a wallet to see the other pump.fun coins its creator made.");
      if (!ADDR.test(arg)) return ask(el, "dev-coins", { placeholder: "Coin or creator wallet", label: "Look up", test: (v) => ADDR.test(v), bad: "Paste a coin address or a wallet address." });
      const r = await load(root, el, `/api/data/dev?q=${arg}`, () => this.render(root, arg));
      if (!r || !alive(root)) return;
      const grads = r.coins.filter((c) => c.graduated).length;
      const right = (c) => `<span class="num">${fmt.usd(c.mcap)}</span><span class="dim">${c.graduated ? "Graduated" : ""}</span>`;
      el.innerHTML = `<div class="dt-stack"><div class="card">
          <div class="kv"><span>Creator</span>${copyBtn(r.creator)}</div>
          ${kv("Coins made", r.count)}${r.source === "pump" ? kv("Graduated", `${grads} of ${r.coins.length}`) : ""}</div>
        ${r.source === "chain" ? `<div class="notice">${icon("info")}<div>pump.fun's list isn't answering, so this shows what the chain lists for this creator. It can miss pump.fun coins and has no market caps.</div></div>` : ""}
        <div class="card">${r.coins.length ? `<div class="rows">${r.coins.map((c) => B.coinRow(c, { right: right(c) })).join("")}</div>` : `<div class="empty">No coins found for this creator. Coins they launch appear here.</div>`}
        ${r.count > r.coins.length ? `<p class="note">Showing the newest ${r.coins.length} of ${r.count}.</p>` : ""}</div>
        <div class="links"><a class="btn btn-ghost btn-sm" href="#/dev-coins">Look up another</a></div></div>`;
    },
  });
})();
