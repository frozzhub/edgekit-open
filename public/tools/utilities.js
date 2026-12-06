// Tools group: reclaim rent, burn, multisend, wallet maker, token check. The server builds unsigned transactions
// (src/tools.js); the wallet signs; we relay. Wallet keys made here never leave the browser.
(() => {
  const { $, esc, icon, fmt, api, post, rpc, alive, skeleton, copyBtn } = B;

  // Layout only; colours come from the shared CSS variables. Other tool files use .ut-row, .ut-stack and the
  // result parts (.ut-col, .ut-line, .ut-more) too.
  if (!document.getElementById("ut-css")) document.head.insertAdjacentHTML("beforeend", `<style id="ut-css">
    .ut-row{width:100%;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;text-decoration:none}
    .ut-pick{max-height:360px;overflow:auto}
    .ut-sig{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--ring);border-radius:8px}.ut-sig .mono{flex:1;min-width:0;word-break:break-all;font-size:12.5px}
    .ut-amt{display:flex;flex-direction:column;gap:8px}
    .ut-act{margin-top:16px}
    #ut [hidden]{display:none!important}
    .ut-line{padding:10px 0;border-bottom:1px solid var(--line)} .ut-line:last-child{border-bottom:0}
    .ut-l1{display:flex;gap:10px;align-items:baseline;justify-content:space-between}
    .ut-l1>span:first-child{font-weight:500;min-width:0} .ut-l1 .ut-v{margin-left:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ut-l1>.tag,.ut-slot{flex:none;width:54px;justify-content:center}
    .ut-why{margin-top:3px;font-size:12.5px;color:var(--faint)}
    .ut-errs{margin:0;padding-left:18px;font-size:13px} .ut-errs li{margin:2px 0}
    .ut-table{max-height:320px;overflow:auto}
    .ut-tr{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:10px;padding:6px 2px;font-size:13px;border-bottom:1px solid var(--line)}
    .ut-tr:last-child{border-bottom:0}
    .ut-addrs .row-name{overflow:hidden;text-overflow:ellipsis}
    .ut-stack{display:flex;flex-direction:column;gap:14px}
    .ut-col{display:flex;flex-direction:column;gap:14px}.ut-col>.card+.card{margin-top:0}
    .verdict .ut-host{margin-top:4px}
    .ut-head{display:flex;gap:12px;align-items:center;min-width:0;margin-bottom:14px} .ut-head h2{margin:0;font-size:18px;letter-spacing:-.01em} .ut-head>div{min-width:0}
    .ut-meta{margin-top:3px;font-size:12.5px;color:var(--faint)}
    .ut-host{font:12.5px/1.5 var(--mono);color:var(--soft);overflow-wrap:anywhere}
    .ut-more>summary{display:flex;align-items:center;gap:6px;min-height:32px;cursor:pointer;list-style:none;font-size:13px;color:var(--soft);border-radius:6px;width:max-content;max-width:100%}
    .ut-more>summary::-webkit-details-marker{display:none}
    .ut-more>summary:hover{color:var(--text)}
    .ut-more>summary .i{width:14px;height:14px;transition:transform .15s}
    .ut-more[open]>summary .i{transform:rotate(90deg)}
    .ut-more>:not(summary){margin-top:6px}
    .row.ut-row-x{cursor:default}
  </style>`);

  // Shared logic (parsing, base58) lives in /lib/utilities.js so Node tests can run it too.
  let libP;
  const lib = () => window.BU ? Promise.resolve(window.BU) : (libP ||= new Promise((ok, no) => {
    const s = document.createElement("script"); s.src = "/lib/utilities.js";
    s.onload = () => ok(window.BU); s.onerror = () => { libP = null; no(new Error("Couldn't load this tool. Reload the page.")); };
    document.head.append(s);
  }));

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="ut"></div></div>`; return $("#ut", root); };
  // Blocked region → notice; no wallet → connect card. Returns the address or null.
  async function gate(root, el, what) {
    await B.config();
    if (!alive(root)) return null;
    if (B.cfg.blocked) { el.innerHTML = B.blockedNotice(); return null; }
    return B.needWallet(el, what);
  }
  // One listener per page: a re-render replaces it instead of stacking another.
  function onWallet(root, fn) { window.removeEventListener("wallet", root.utWallet); const h = (root.utWallet = () => (alive(root) ? fn() : window.removeEventListener("wallet", h))); window.addEventListener("wallet", h); }
  const errBox = (msg, retry) => `<div class="notice err">${icon("circle-alert")}<div>${esc(msg)}${retry ? ` <button class="btn btn-ghost btn-sm" data-retry>Try again</button>` : ""}</div></div>`;
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${v}</span></div>`;
  const solTxt = (l) => `${fmt.sol(l, 9)} SOL`;

  // One wallet prompt for every tx, then send them three at a time. Never resends.
  async function signSend(txs, step) {
    step(txs.length > 1 ? `Approve ${txs.length} transactions…` : "Approve in your wallet…");
    const signed = await window.wallet.signAll(txs);
    const res = []; let next = 0, done = 0;
    const run = async () => {
      while (next < signed.length) {
        const i = next++;
        try { res[i] = { ok: true, sig: await B.sendSigned(signed[i]) }; }
        catch (e) { res[i] = { ok: false, sig: e.signature || null, error: e.message || "Didn't go through." }; }
        step(`Sent ${++done} of ${signed.length}…`);
      }
    };
    await Promise.all([run(), run(), run()]);
    return res;
  }
  const results = (res, label) => `<div class="rows">${res.map((r, i) => `<div class="row ut-row-x"><div class="row-main"><div class="row-name">${esc(label(i))}</div><div class="row-sub ${r.ok ? "up" : "down"}">${r.ok ? "Confirmed" : esc(r.error)}</div></div><div class="row-r">${r.sig ? `<a class="btn btn-ghost btn-sm" href="${esc(B.solscan(r.sig))}" target="_blank" rel="noopener">View${icon("external-link")}</a>` : ""}</div></div>`).join("")}</div>`;
  const failNote = `<div class="notice warn" style="margin-top:12px">${icon("circle-alert")}<div>Some didn't go through. Check the ones marked above, and your wallet's activity, before trying again.</div></div>`;

  // Coins the wallet holds (balance > 0), summed per mint, with names from /api/tokens.
  async function holdings(owner) {
    const U = await lib();
    const lists = await Promise.all(U.TOKEN_PROGRAMS.map((p) => rpc("getTokenAccountsByOwner", [owner, { programId: p }, { encoding: "jsonParsed", commitment: "confirmed" }])));
    const by = new Map();
    for (const a of lists.flatMap((l) => l?.value || [])) {
      const i = a.account?.data?.parsed?.info; if (!i?.tokenAmount) continue;
      const raw = BigInt(i.tokenAmount.amount); if (raw === 0n) continue;
      const h = by.get(i.mint) || { mint: i.mint, decimals: i.tokenAmount.decimals, raw: 0n, coin: null };
      h.raw += raw; by.set(i.mint, h);
    }
    const list = [...by.values()];
    const meta = list.length ? await api(`/api/tokens?ids=${list.slice(0, 50).map((h) => h.mint).join(",")}`).catch(() => []) : [];
    for (const h of list) h.coin = meta.find((c) => c.mint === h.mint) || null;
    return list.sort((a, b) => (!!b.coin - !!a.coin) || String(a.coin?.name || a.mint).localeCompare(String(b.coin?.name || b.mint)));
  }
  const coinName = (h) => h.coin?.name || fmt.short(h.mint);
  const coinSym = (h) => h.coin?.symbol || "";
  const pickRow = (h, tag = "button") => `<${tag} class="row${tag === "button" ? " ut-row" : " ut-row-x"}" data-pick="${esc(h.mint)}">${B.avatar(h.coin)}<div class="row-main"><div class="row-name">${esc(coinName(h))}</div><div class="row-sub">${esc(coinSym(h) || fmt.short(h.mint))}</div></div><div class="row-r num">${fmt.units(h.raw, h.decimals)}</div></${tag}>`;

  // ---------- reclaim ----------
  B.tool({
    id: "reclaim", group: "Token", title: "Reclaim rent", desc: "Close empty token accounts and get the rent back", icon: "recycle", order: 20,
    async render(root) {
      const el = page(root, "Reclaim rent", "Every coin you've held keeps a small token account open, with SOL locked in it as rent. Closing the empty ones sends that SOL back to you.");
      onWallet(root, () => this.render(root));
      const w = await gate(root, el, "find your empty accounts"); if (!w) return;
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(3)}</div>`;
        let r;
        try { r = await post("/api/tools/close", { wallet: w }); } catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true); $("[data-retry]", el).onclick = load; } return; }
        if (!alive(root)) return;
        const s = r.summary, sk = s.skipped || {};
        const skipped = [sk.withheld && `${sk.withheld} hold back transfer fees for the coin's creator, so they can't close yet`, sk.frozen && `${sk.frozen} are frozen by their coin`, sk.authority && `${sk.authority} can only be closed by another address`, sk.confidential && `${sk.confidential} use confidential balances`].filter(Boolean);
        const skipHtml = skipped.length ? `<p class="note" style="margin:12px 0 0">Left open: ${esc(skipped.join("; "))}.</p>` : "";
        if (!s.count) { el.innerHTML = `<div class="card"><div class="empty">No empty token accounts in this wallet. When you sell all of a coin, its account shows up here to close.</div>${skipHtml}</div>`; return; }
        el.innerHTML = `<div class="card">
          <div class="label">You get back</div><div class="big">${solTxt(s.lamports)}</div>
          <p class="muted" style="margin:4px 0 10px">From ${s.count} empty account${s.count > 1 ? "s" : ""}.</p>
          ${kv("Network fee", "about " + solTxt(s.fees))}${kv("Transactions to approve", r.txs.length)}
          ${s.more ? `<p class="note" style="margin:8px 0 0">${s.more} more after this. Run it again once these are closed.</p>` : ""}${skipHtml}
          <button class="btn btn-wide ut-act" id="go">${icon("recycle")}Close ${s.count} account${s.count > 1 ? "s" : ""}</button>
          <div id="out"></div></div>`;
        $("#go", el).onclick = (ev) => B.busy(ev.currentTarget, async (step) => {
          try {
            step("Building…");
            const fresh = await post("/api/tools/close", { wallet: w }); // fresh blockhash
            if (!fresh.txs.length) throw new Error("Nothing left to close.");
            const res = await signSend(fresh.txs, step);
            if (!alive(root)) return;
            const ok = res.filter((x) => x.ok).length;
            $("#out", el).innerHTML = `<div class="sep"></div>${results(res, (i) => `Batch ${i + 1} of ${res.length}`)}${ok < res.length ? failNote : ""}`;
            $("#go", el).hidden = true;
            if (ok) B.toast(ok === res.length ? `Closed ${fresh.summary.count} accounts. ${solTxt(fresh.summary.lamports)} is back in your wallet.` : `${ok} of ${res.length} batches went through.`, ok === res.length ? "ok" : "info");
          } catch (e) { B.fail(e); }
        });
      };
      load();
    },
  });

  // ---------- burn ----------
  B.tool({
    id: "burn", group: "Token", title: "Burn", desc: "Burn tokens you don't want", icon: "flame-kindling", order: 30,
    async render(root) {
      const el = page(root, "Burn", "Destroy coins you don't want. Burned coins are gone for good.");
      onWallet(root, () => this.render(root));
      const w = await gate(root, el, "burn coins"); if (!w) return;
      const U = await lib().catch((e) => { el.innerHTML = errBox(e.message); return null; }); if (!U) return;
      let list = [];
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(5)}</div>`;
        try { list = (await holdings(w)).filter((h) => h.mint !== U.WSOL); } catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true); $("[data-retry]", el).onclick = load; } return; }
        if (!alive(root)) return;
        el.innerHTML = `<div class="card"><div class="card-h"><h3>Your coins</h3></div>${list.length ? `<div class="rows ut-pick">${list.map((h) => pickRow(h)).join("")}</div>` : `<div class="empty">Coins in your wallet show up here.</div>`}</div>`;
        el.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => pick(list.find((h) => h.mint === b.dataset.pick))));
      };
      const done = (sig, title, note, kind = "ok") => {
        el.innerHTML = `<div class="verdict ${kind}">${icon(kind === "ok" ? "check" : "circle-alert")}<div><h3>${esc(title)}</h3>${note ? `<p>${esc(note)}</p>` : ""}</div></div>
          <div class="card" style="margin-top:14px">
          <div class="field"><label>Transaction</label><div class="ut-sig"><span class="mono">${esc(sig)}</span><button class="btn btn-ghost btn-sm" data-copy="${esc(sig)}">${icon("copy")}Copy</button></div></div>
          <div class="links"><a class="btn btn-ghost btn-sm" href="${esc(B.solscan(sig))}" target="_blank" rel="noopener">${icon("external-link")}View on Solscan</a><button class="btn btn-ghost btn-sm" id="again">${icon("flame-kindling")}Burn another</button></div></div>`;
        $("#again", el).onclick = load;
      };
      const pick = (h) => {
        let all = false;
        el.innerHTML = `<div class="card">
          <div class="card-h"><h3>Burn ${esc(coinSym(h) || coinName(h))}</h3><button class="btn btn-ghost btn-sm" id="back">Change coin</button></div>
          <div class="rows">${pickRow(h, "div")}</div>
          <div class="field" style="margin-top:14px"><label for="amt">Amount</label><div class="ut-amt"><input class="input num" id="amt" inputmode="decimal" autocomplete="off" placeholder="0">
            <div class="chips">${[25, 50, 100].map((p) => `<button class="chip" data-pct="${p}">${p === 100 ? "All" : p + "%"}</button>`).join("")}</div></div></div>
          <label class="check"><input type="checkbox" id="close"><span>Also close the account and get its rent back (only when you burn all of it)</span></label>
          <button class="btn btn-danger btn-wide ut-act" id="go">${icon("flame-kindling")}Burn</button></div>`;
        const inp = $("#amt", el), chips = el.querySelectorAll("[data-pct]");
        $("#back", el).onclick = load;
        chips.forEach((c) => (c.onclick = () => { const p = +c.dataset.pct; all = p === 100; inp.value = fmt.units(U.share(h.raw, p), h.decimals, h.decimals); chips.forEach((x) => x.classList.toggle("on", x === c)); }));
        inp.oninput = () => { all = false; chips.forEach((x) => x.classList.remove("on")); };
        $("#go", el).onclick = (ev) => B.busy(ev.currentTarget, async (step) => {
          const raw = all ? h.raw.toString() : U.toRaw(inp.value, h.decimals);
          if (!raw) return B.toast(`Enter an amount, with up to ${h.decimals} decimal places.`, "err");
          if (BigInt(raw) > h.raw) return B.toast("That's more than you hold.", "err");
          try {
            step("Building…");
            const r = await post("/api/tools/burn", { wallet: w, mint: h.mint, ...(all ? { all: true } : { amount: raw }), close: $("#close", el).checked });
            const s = r.summary;
            if (!alive(root)) return;
            const ok = await B.confirm({
              title: `Burn ${fmt.units(s.amount, s.decimals, s.decimals)} ${coinSym(h) || "coins"}?`,
              body: `Burned coins are destroyed and can't be got back.${s.closed ? ` The account closes and ${esc(solTxt(s.rentBack))} rent comes back to you.` : ""}${s.note ? ` ${esc(s.note)}` : ""} Network fee about ${esc(solTxt(s.fees))}.`,
              ok: "Burn", typed: "BURN",
            });
            if (!ok) return;
            const [res] = await signSend(r.txs, step);
            if (!res.ok) throw Object.assign(new Error(res.error), { signature: res.sig });
            B.toast(`Burned ${fmt.units(s.amount, s.decimals)} ${coinSym(h) || "coins"}.`, "ok");
            if (alive(root)) done(res.sig, `Burned ${fmt.units(s.amount, s.decimals)} ${coinSym(h) || "coins"}`, s.closed ? `The account closed and ${solTxt(s.rentBack)} rent came back to you.` : "");
          } catch (e) {
            B.fail(e);
            if (e?.signature && alive(root)) done(e.signature, "Burn not confirmed", "This transaction may still land. Check it on Solscan before you burn again.", "warn");
          }
        });
      };
      load();
    },
  });

  // ---------- multisend ----------
  B.tool({
    id: "multisend", group: "Wallets", title: "Multisend", desc: "Send SOL or a coin to many wallets", icon: "send", order: 50,
    async render(root) {
      const el = page(root, "Multisend", "Send SOL or a coin to up to 200 wallets. You approve once; it goes out in as few transactions as fit.");
      onWallet(root, () => this.render(root));
      const w = await gate(root, el, "send to many wallets"); if (!w) return;
      const U = await lib().catch((e) => { el.innerHTML = errBox(e.message); return null; }); if (!U) return;
      let list = [];
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(5)}</div>`;
        try {
          const [hs, bal] = await Promise.all([holdings(w), rpc("getBalance", [w, { commitment: "confirmed" }])]);
          list = [{ mint: "SOL", decimals: 9, raw: BigInt(bal?.value ?? 0), coin: { name: "SOL", symbol: "SOL", icon: null } }, ...hs.filter((h) => h.mint !== U.WSOL)];
        } catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true); $("[data-retry]", el).onclick = load; } return; }
        if (!alive(root)) return;
        el.innerHTML = `<div class="card"><div class="card-h"><h3>What to send</h3></div><div class="rows ut-pick">${list.map((h) => pickRow(h)).join("")}</div></div>`;
        el.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => pick(list.find((h) => h.mint === b.dataset.pick))));
        // Snapshot airdrop (public/tools/data.js) hands a list over once; stale (>10 min) ones are dropped.
        const pre = B.store.get("multisendPrefill", null);
        if (pre) {
          B.store.set("multisendPrefill", null);
          if (typeof pre.text === "string" && Date.now() - pre.at < 600_000) {
            const h = list.find((x) => x.mint === pre.mint);
            if (h) { pick(h); $("#list", el).value = pre.text; B.toast("Airdrop list loaded. Press Check list.", "info"); }
            else B.toast("This wallet doesn't hold the coin from your airdrop list, so it wasn't loaded.", "info");
          }
        }
      };
      const pick = (h) => {
        const sym = coinSym(h) || coinName(h);
        el.innerHTML = `<div class="card">
          <div class="card-h"><h3>Send ${esc(sym)}</h3><button class="btn btn-ghost btn-sm" id="back">Change</button></div>
          ${kv("You have", `${fmt.units(h.raw, h.decimals)} ${esc(sym)}`)}
          <label class="check" style="margin:8px 0 14px"><input type="checkbox" id="same"><span>Same amount for everyone</span></label>
          <div class="field" id="oneF" hidden><label for="one">Amount each</label><input class="input num" id="one" inputmode="decimal" autocomplete="off" placeholder="0"></div>
          <div class="field"><label for="list" id="listL">One per line: address, amount</label><textarea class="input mono" id="list" rows="8" spellcheck="false" autocomplete="off" placeholder="address, amount"></textarea></div>
          <button class="btn btn-ghost btn-wide" id="parse">${icon("list")}Check list</button>
          <div id="out"></div></div>`;
        const same = $("#same", el);
        same.onchange = () => { $("#oneF", el).hidden = !same.checked; $("#listL", el).textContent = same.checked ? "One address per line" : "One per line: address, amount"; $("#list", el).placeholder = same.checked ? "address" : "address, amount"; $("#out", el).innerHTML = ""; };
        $("#back", el).onclick = load;
        $("#parse", el).onclick = () => {
          const p = U.parseRows($("#list", el).value, h.decimals, { oneAmount: same.checked ? $("#one", el).value : null, wallet: w });
          const out = $("#out", el), over = BigInt(p.total) > h.raw;
          if (p.errors.length) {
            out.innerHTML = `<div class="sep"></div><div class="notice err">${icon("circle-alert")}<div>Fix these, then check again.<ul class="ut-errs">${p.errors.slice(0, 20).map((e) => `<li>${e.line ? `Line ${e.line}: ` : ""}${esc(e.msg)}</li>`).join("")}${p.errors.length > 20 ? `<li>And ${p.errors.length - 20} more.</li>` : ""}</ul></div></div>`;
            return;
          }
          out.innerHTML = `<div class="sep"></div>
            <div class="ut-table">${p.rows.map((r) => `<div class="ut-tr"><span class="dim num">${r.line}</span><span class="mono">${esc(fmt.short(r.to))}</span><span class="num">${fmt.units(r.amount, h.decimals, h.decimals)}</span></div>`).join("")}</div>
            <div class="sep"></div>${kv("Wallets", p.rows.length)}${kv("Total", `${fmt.units(p.total, h.decimals, h.decimals)} ${esc(sym)}`)}${kv("You have", `${fmt.units(h.raw, h.decimals)} ${esc(sym)}`)}
            ${over ? `<div class="notice err" style="margin-top:10px">${icon("circle-alert")}<div>That's more than you have. Lower the amounts or remove some lines.</div></div>` : `<button class="btn btn-wide ut-act" id="go">${icon("send")}Send to ${p.rows.length} wallet${p.rows.length > 1 ? "s" : ""}</button>`}
            <div id="res"></div>`;
          const go = $("#go", out); if (!go) return;
          go.onclick = () => B.busy(go, async (step) => {
            try {
              step("Building…");
              const r = await post("/api/tools/multisend", { wallet: w, mint: h.mint, rows: p.rows.map(({ line, to, amount }) => ({ line, to, amount })) });
              const s = r.summary;
              if (!alive(root)) return;
              const body = [
                `Sending <b class="num">${fmt.units(s.total, s.decimals, s.decimals)} ${esc(sym)}</b> to ${s.rows} wallets.`,
                s.newAccounts ? `${s.newAccounts} of them don't have an account for this coin yet. Opening one costs ${esc(solTxt(s.rentEach))} each, ${esc(solTxt(s.rent))} in all, paid by you.` : "",
                s.transferFeeBps ? `This coin takes ${s.transferFeeBps / 100}% of every transfer, so they receive less.` : "",
                `Network fee about ${esc(solTxt(s.fees))}, over ${s.txCount} transaction${s.txCount > 1 ? "s" : ""}.`,
              ].filter(Boolean).join(" ");
              if (!(await B.confirm({ title: "Send now?", body, ok: "Send" }))) return;
              const res = await signSend(r.txs, step);
              if (!alive(root)) return;
              let start = 0; const ranges = (s.split || []).map((n) => { const a = p.rows[start]?.line, b = p.rows[start + n - 1]?.line; start += n; return a === b ? `Line ${a}` : `Lines ${a}–${b}`; });
              $("#res", out).innerHTML = `<div class="sep"></div>${results(res, (i) => ranges[i] || `Transaction ${i + 1}`)}${res.some((x) => !x.ok) ? failNote : ""}`;
              go.hidden = true; $("#parse", el).hidden = true;
              const ok = res.filter((x) => x.ok).length;
              B.toast(ok === res.length ? `Sent to ${s.rows} wallets.` : `${ok} of ${res.length} transactions went through.`, ok === res.length ? "ok" : "info");
            } catch (e) { B.fail(e); }
          });
        };
      };
      load();
    },
  });

  // ---------- wallet maker ----------
  B.tool({
    id: "wallets", group: "Wallets", title: "Wallet maker", desc: "Make fresh wallets in your browser", icon: "key-round", order: 60,
    async render(root) {
      const el = page(root, "Wallet maker", "Make new Solana wallets right here in your browser. The keys are made on this device and are never sent anywhere, including to us.");
      const U = await lib().catch((e) => { el.innerHTML = errBox(e.message); return null; }); if (!U) return;
      let made = []; // only in memory; gone when you leave the page
      el.innerHTML = `<div class="card">
        <div class="field"><label for="n">How many (1 to 50)</label><input class="input num" id="n" inputmode="numeric" autocomplete="off" value="5"></div>
        <button class="btn btn-wide" id="make">${icon("key-round")}Make wallets</button><div id="out"></div></div>`;
      const download = (name, text, type) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
      $("#make", el).onclick = (ev) => B.busy(ev.currentTarget, async (step) => {
        const n = Number($("#n", el).value);
        if (!Number.isInteger(n) || n < 1 || n > 50) return B.toast("Pick a number from 1 to 50.", "err");
        step("Making…");
        try {
          const next = [];
          for (let i = 0; i < n; i++) {
            const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
            const pk8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
            if (pk8.length !== 48 || pub.length !== 32) throw new Error("bad key size");
            const secret = new Uint8Array(64); secret.set(pk8.slice(16)); secret.set(pub, 32);
            next.push({ address: U.b58encode(pub), secret });
          }
          made = next;
        } catch { return B.toast("This browser can't make keys safely. Update it (Chrome 113+, Safari 17+ or Firefox 129+) and try again.", "err"); }
        if (!alive(root)) return;
        $("#out", el).innerHTML = `<div class="sep"></div>
          <div class="notice warn">${icon("circle-alert")}<div>Whoever has these keys controls the wallets and anything in them. Save the file somewhere safe now: we don't keep a copy, and leaving this page clears them.</div></div>
          <div class="input-row" style="margin:14px 0;flex-wrap:wrap"><button class="btn" id="dlJson">${icon("download")}Download JSON</button><button class="btn btn-ghost" id="dlB58">${icon("download")}Download base58 keys</button></div>
          <div class="rows ut-addrs">${made.map((m, i) => `<div class="row ut-row-x"><span class="dim num" style="width:22px">${i + 1}</span><div class="row-main"><div class="row-name mono">${esc(m.address)}</div></div><div class="row-r">${copyBtn(m.address, "Copy")}</div></div>`).join("")}</div>
          <p class="note" style="margin:12px 0 0">JSON holds each wallet's 64-byte key as a number array, the format the Solana CLI uses. The base58 file has one "address key" per line, for importing into Phantom or Solflare.</p>`;
        const stamp = new Date().toISOString().slice(0, 10);
        $("#dlJson", el).onclick = () => download(`wallets-${stamp}.json`, JSON.stringify(made.map((m) => ({ address: m.address, secretKey: Array.from(m.secret) })), null, 1), "application/json");
        $("#dlB58", el).onclick = () => download(`wallets-${stamp}.txt`, made.map((m) => `${m.address} ${U.b58encode(m.secret)}`).join("\n") + "\n", "text/plain");
      });
    },
  });

  // ---------- token check ----------
  const KIND = { curve: "Bonding curve", pool: "PumpSwap pool", program: "Program account", burn: "Burned", creator: "Creator", wallet: "Wallet", unknown: "Unknown" };
  const LEVEL = { risk: ["err", "Risk"], watch: ["warn", "Watch"], good: ["ok", "Good"] };
  const RANK = { risk: 0, watch: 1 };
  B.tool({
    id: "check", group: "Token", title: "Token check", desc: "Check a coin's safety basics", icon: "shield-check", order: 10,
    async render(root, arg) {
      const el = page(root, "Token check", "What a coin's contract allows, and who holds it. Read from the chain now.");
      const U = await lib().catch((e) => { el.innerHTML = errBox(e.message); return null; }); if (!U) return;
      if (!U.isAddress(arg)) return search(root, el, U);
      el.innerHTML = `<div class="card">${skeleton(6)}</div>`;
      let r;
      try { r = await api(`/api/tools/check/${arg}`); } catch (e) { if (alive(root)) { el.innerHTML = errBox(e.message, true) + `<p style="margin-top:12px"><a class="muted" href="#/check">Check another coin</a></p>`; $("[data-retry]", el).onclick = () => this.render(root, arg); } return; }
      if (!alive(root)) return;
      const isAddr = (v) => U.isAddress(v);
      const line = (l) => `<div class="ut-line"><div class="ut-l1"><span>${esc(l.label)}</span><span class="ut-v ${isAddr(l.value) ? "mono" : "num"}" title="${esc(l.value)}">${esc(isAddr(l.value) ? fmt.short(l.value) : l.value)}</span>${LEVEL[l.level] ? `<span class="tag ${LEVEL[l.level][0]}">${LEVEL[l.level][1]}</span>` : `<span class="ut-slot"></span>`}</div><div class="ut-why">${esc(l.why)}</div></div>`;
      // The verdict, then its reasons: risks and watch items first, each level in the server's order.
      const lines = r.lines.map((l, i) => [l, i]).sort((a, b) => (RANK[a[0].level] ?? 2) - (RANK[b[0].level] ?? 2) || a[1] - b[1]).map(([l]) => l);
      const risks = r.lines.filter((l) => l.level === "risk"), watch = r.lines.filter((l) => l.level === "watch");
      const names = (ls) => esc(ls.map((l) => l.label).join(", "));
      const [cls, ic, head, sub] = risks.length ? ["err", "shield-off", `${risks.length} risk${risks.length > 1 ? "s" : ""} found`, `${names(risks)}${watch.length ? `, and ${watch.length} more to watch` : ""}.`]
        : watch.length ? ["warn", "circle-alert", `${watch.length} thing${watch.length > 1 ? "s" : ""} to watch`, `${names(watch)}.`]
        : ["ok", "shield-check", "No red flags found", r.holders ? "Nothing risky in the contract or the top 10 holders." : "Nothing risky in the contract. The top holders couldn't be read."];
      const whale = (h) => (h.kind === "wallet" || h.kind === "creator") && h.pct > 20; // what "Largest wallet" flags
      const holders = r.holders ? `<div class="rows">${r.holders.map((h, i) => `<div class="row ut-row-x"><span class="dim num" style="width:22px">${i + 1}</span><div class="row-main"><div class="row-name">${h.owner ? copyBtn(h.owner) : esc(fmt.short(h.account))}</div><div class="row-sub">${esc(KIND[h.kind] || "")}</div></div><div class="row-r num${whale(h) ? " down" : ""}">${h.pct}%</div></div>`).join("")}</div>`
        : `<div class="empty">Couldn't read the top holders right now. Try again in a minute.</div>`;
      const c = r.coin || {};
      el.innerHTML = `<div class="ut-head">${B.avatar(c)}<div><h2>${esc(c.name || "Unknown coin")} <span class="muted" style="font-weight:500">${esc(c.symbol || "")}</span></h2>${copyBtn(r.mint)}
          <div class="ut-meta">${r.program === "Token" ? "SPL Token" : esc(r.program)} · ${fmt.num(Number(fmt.units(r.supply, r.decimals, 0).replace(/,/g, "")))} supply · ${r.decimals} decimals</div></div></div>
        <div class="ut-col">
          <div class="verdict ${cls}">${icon(ic)}<div><h3>${head}</h3><p>${sub}</p></div></div>
          <div class="card">${lines.map(line).join("")}</div>
          <div class="card"><div class="card-h"><h3>Top 10 holders</h3></div>${holders}</div>
          <p class="note">A reading of the chain right now, not advice. It covers the basics and can't catch every risk.</p>
          <div class="links"><a class="btn btn-ghost btn-sm" href="#/coin/${esc(r.mint)}">${icon("coins")}Coin page</a><a class="btn btn-ghost btn-sm" href="#/check">Check another</a></div></div>`;
    },
  });
  function search(root, el, U) {
    el.innerHTML = `<div class="card"><div class="input-row"><input class="input" id="q" placeholder="Coin name, ticker or address" autocomplete="off" spellcheck="false"><button class="btn" id="go">${icon("shield-check")}Check token</button></div><div id="res"></div></div>`;
    const q = $("#q", el), res = $("#res", el);
    const go = async () => {
      const v = q.value.trim();
      if (U.isAddress(v)) { location.hash = `#/check/${v}`; return; }
      if (v.length < 2) { res.innerHTML = `<div class="empty">Type a coin name, ticker or address.</div>`; return; }
      res.innerHTML = `<div style="margin-top:12px">${skeleton(4)}</div>`;
      try {
        const list = await api(`/api/search?q=${encodeURIComponent(v)}`);
        if (!alive(root) || q.value.trim() !== v) return;
        res.innerHTML = list.length ? `<div class="rows" style="margin-top:12px">${list.slice(0, 10).map((c) => `<a class="row ut-row" href="#/check/${esc(c.mint)}">${B.avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name)}</div><div class="row-sub">${esc(c.symbol || "")}</div></div><div class="row-r num">${fmt.usd(c.mcap)}</div></a>`).join("")}</div>` : `<div class="empty">No coins match "${esc(v)}".</div>`;
      } catch (e) { if (alive(root)) res.innerHTML = `<div style="margin-top:12px">${errBox(e.message)}</div>`; }
    };
    $("#go", el).onclick = go;
    q.onkeydown = (e) => { if (e.key === "Enter") go(); };
    q.focus();
  }
})();
