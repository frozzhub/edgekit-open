// Rings wallet tools (T27, group Privacy): Private balance, Private send, Private pay link.
// Everything is built, proved and signed in this browser (window.Rings, /lib/rings.js, loaded on first use: ~6 MB).
// edgekit never holds funds; /api/rings/* only forwards checked calls so the Helius key stays on the server.
(() => {
  const { $, esc, icon, api, alive, skeleton, copyBtn, toast, busy, fmt, needWallet } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  // ---------- loading the SDK bundle once ----------
  let loading;
  const loadRings = () => (loading ||= (async () => {
    const [{ cluster }] = await Promise.all([
      api("/api/rings/config"),
      window.Rings ? null : new Promise((ok, no) => {
        const s = document.createElement("script");
        s.src = "/lib/rings.js"; s.onload = ok; s.onerror = () => no(new Error("Couldn't load the privacy module. Reload and try again."));
        document.head.append(s);
      }),
    ]);
    await window.Rings.init(cluster);
    return { R: window.Rings, cluster };
  })().catch((e) => { loading = null; throw e; }));
  window.loadRings = loadRings; // for later Privacy tools (Ghost Mode)

  // One money step at a time across all three tools: two at once would spend from the same balance.
  let running = false;
  async function step(btn, fn) {
    if (running) return toast("Wait for the current step to finish.", "info");
    running = true;
    try { return await busy(btn, fn); } finally { running = false; }
  }

  // Pay links this browser already paid: { sig, at, state } by recipient|amount|mint. localStorage, with this page's
  // memory as the fallback when storage is off.
  const paidMemo = new Map();
  const readPaid = (k) => { try { const v = localStorage.getItem(k); if (v) return JSON.parse(v); } catch {} return paidMemo.get(k) || null; };
  const writePaid = (k, v) => { paidMemo.set(k, v); try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  // Wallet switched: the private account belongs to the old wallet, so lock it.
  window.addEventListener("wallet", () => { if (window.Rings && window.Rings.funderAddress() === null) window.Rings.lock(); });

  // ---------- token labels ----------
  const labels = new Map();
  async function label(mint, R, cluster) {
    if (mint === R.SOL) return { symbol: "SOL", decimals: 9 };
    if (labels.has(mint)) return labels.get(mint);
    const { decimals } = await R.mintInfo(mint);
    let symbol = mint === R.USDC[cluster] ? "USDC" : fmt.short(mint), icon = null;
    if (cluster === "mainnet") { const t = (await api(`/api/tokens?ids=${mint}`).catch(() => []))[0]; if (t?.symbol) ({ symbol, icon } = { symbol: t.symbol, icon: t.icon }); }
    if (mint === R.WSOL) symbol = "wSOL"; // a separate asset from SOL here
    const v = { symbol, decimals, icon };
    labels.set(mint, v);
    return v;
  }
  const amt = (raw, decimals) => fmt.units(raw, decimals, Math.min(decimals, 6));
  // Labels a balance list. A token whose decimals can't be read is marked unreadable and never offered in a form:
  // guessing decimals would read typed amounts as raw units.
  const labelAll = (list, R, cluster) => Promise.all(list.map(async (b) => ({ ...b, ...(await label(b.mint, R, cluster).catch(() => (Number.isInteger(b.decimals) ? { symbol: fmt.short(b.mint), decimals: b.decimals } : { symbol: fmt.short(b.mint), decimals: null, unreadable: true }))) })));
  const shown = (b) => (b.unreadable ? `<span class="muted">couldn't read this token</span>` : amt(b.amount, b.decimals));

  const notice = (t, ic = "circle-alert", kind = ic === "info" ? "info" : "err") => `<div class="notice ${kind}">${icon(ic)}<div>${t}</div></div>`;
  const devnetNote = (cluster) => (cluster === "devnet" ? notice("Test network (devnet). Nothing here is real money.", "info") : "");
  const explain = (e) => (window.Rings ? window.Rings.explain(e) : e?.message || "Something went wrong.");
  const say = (e) => toast(explain(e), e?.sent ? "info" : "err", e?.signature ? { href: B.solscan(e.signature), text: "View" } : null);

  if (!document.getElementById("rings-css")) document.head.insertAdjacentHTML("beforeend", `<style id="rings-css">
    .rg-stack{display:flex;flex-direction:column;gap:14px}.rg-stack>.card{margin:0}
    .rg-gap>.notice{margin-bottom:12px}
    .rg-two{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
    .rg-bal{display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}
    .rg-bal:last-child{border-bottom:0}.rg-bal b{font-weight:500;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .rg-row{display:grid;grid-template-columns:1fr 120px 32px;gap:8px;align-items:start;margin-bottom:8px}
    .rg-st{grid-column:1/-1;font-size:12.5px;margin-top:-2px}
    .rg-acts{display:flex;gap:8px;flex-wrap:wrap}
    .rg-link{font:12px/1.5 var(--mono);word-break:break-all;color:var(--soft);margin:8px 0}
    @media (max-width:520px){.rg-two{grid-template-columns:1fr}.rg-row{grid-template-columns:1fr 96px 32px}}
  </style>`);

  /**
   * The shared gate: wallet → unlock → one-time set up. Calls ready({R, cluster}) once the private balance is usable.
   * `el` gets the prompts; the tool body is drawn by ready.
   */
  async function gate(root, el, ready, what) {
    if (!needWallet(el, what)) return;
    el.innerHTML = `<div class="card">${skeleton(3)}</div>`;
    let ctx;
    try { ctx = await loadRings(); } catch (e) { if (alive(root)) el.innerHTML = notice(esc(e.message)); return; }
    if (!alive(root)) return;
    const { R, cluster } = ctx;
    if (!R.isUnlocked()) {
      el.innerHTML = `<div class="card rg-gap">${devnetNote(cluster)}<p style="margin:0 0 6px"><b>Unlock your private balance</b></p>
        <p class="note" style="margin:0 0 14px">Your wallet signs one message. The signature is the key to your private balance: it stays on this page and is never sent anywhere. The same wallet opens the same balance on any device.</p>
        <button class="btn btn-wide" data-unlock>${icon("unlock")}Unlock</button></div>`;
      // Not while a money step runs: a batch confirmed for the old wallet must never continue under a new one.
      $("[data-unlock]", el).onclick = (e) => { if (running) return toast("Wait for the current step to finish.", "info"); return busy(e.currentTarget, async (s) => { s("Waiting for your wallet…"); try { await R.unlock(); gate(root, el, ready, what); } catch (x) { say(x); } }); };
      return;
    }
    let set;
    try { set = await R.isSetUp(); } catch (e) { if (alive(root)) el.innerHTML = notice(esc(explain(e))); return; }
    if (!alive(root)) return;
    if (!set) {
      el.innerHTML = `<div class="card rg-gap">${devnetNote(cluster)}<p style="margin:0 0 6px"><b>Set up your private balance (once)</b></p>
        <p class="note" style="margin:0 0 6px">This publishes your private address on Solana Privacy Rings so you can receive private payments.</p>
        <p class="note" style="margin:0 0 6px">Your wallet signs the unlock message once more (to check it always signs it the same way), then moves up to 0.006 SOL to your private account (<span class="mono">${esc(fmt.short(R.ringsAddress()))}</span>) to pay its network fees. That SOL stays yours: later steps use it, and Return to wallet in Private balance moves it back.</p>
        <p class="note" style="margin:0 0 14px">Your wallet's transfers to your private account show on chain, so anyone can see this wallet funds that private address.</p>
        <button class="btn btn-wide" data-setup>${icon("key-round")}Set up</button></div>`;
      $("[data-setup]", el).onclick = (e) => step(e.currentTarget, async (s) => { s("Setting up…"); try { await R.setUp(); toast("Private balance is ready.", "ok"); gate(root, el, ready, what); } catch (x) { say(x); } });
      return;
    }
    ready(ctx);
  }
  // Redraw the tool when the wallet connects or changes.
  function onWallet(root, again) {
    const f = () => { if (!alive(root)) return window.removeEventListener("wallet", f); again(); };
    window.addEventListener("wallet", f);
  }
  const addrCard = (R) => `<div class="card"><div class="card-h"><h3>Your private address</h3>${copyBtn(R.ringsAddress())}</div>
    <p class="note" style="margin:0">Others pay you privately at this address. Funds you move out go to your connected wallet <span class="mono">${esc(fmt.short(R.funderAddress()))}</span>.</p></div>`;

  // ---------- Private balance ----------
  B.tool({
    id: "private-balance", group: "Privacy", title: "Private balance", desc: "Move SOL and tokens into a private balance and back", icon: "eye-off", order: 10,
    render(root) {
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Private balance</h1>
        <p class="page-sub">Hold SOL and tokens on Helius Privacy Rings. Moving in and out shows on chain; what you hold and send privately does not. You sign every step; edgekit never holds your funds.</p><div id="rg"></div></div>`;
      const el = $("#rg", root);
      const draw = () => gate(root, el, (ctx) => body(ctx), "use a private balance");
      onWallet(root, draw);
      draw();

      async function body({ R, cluster }) {
        el.innerHTML = `<div class="rg-stack">${devnetNote(cluster)}${addrCard(R)}
          <div class="card"><div class="card-h"><h3>Private</h3><button class="icon-btn" data-refresh aria-label="Refresh">${icon("refresh-cw")}</button></div><div id="priv">${skeleton(2)}</div></div>
          <div class="card"><div class="card-h"><h3>Move in from your wallet</h3></div><div id="inF">${skeleton(1)}</div></div>
          <div class="card"><div class="card-h"><h3>Move out to your wallet</h3></div><div id="outF"></div></div><div id="stray" style="display:contents"></div>
          <p class="note">Tip: amounts and times other people use are harder to link. Round numbers and moving straight back out make your wallet easier to trace.</p></div>`;
        $("[data-refresh]", el).onclick = () => body({ R, cluster });
        let priv, pub;
        try { [priv, pub] = await Promise.all([R.privateBalances(), R.publicBalances()]); }
        catch (e) { if (alive(root)) $("#priv", el).innerHTML = notice(`${esc(explain(e))} <button class="btn btn-ghost btn-sm" data-retry>Try again</button>`); $("[data-retry]", el)?.addEventListener("click", () => body({ R, cluster })); return; }
        if (!alive(root)) return;
        [priv, pub] = await Promise.all([labelAll(priv, R, cluster), labelAll(pub, R, cluster)]);
        if (!alive(root)) return;
        const list = (l) => l.map((b) => `<div class="rg-bal">${B.avatar({ icon: b.icon }, "av-sm")}<b>${esc(b.symbol)}</b><span class="num">${shown(b)}</span></div>`).join("");
        $("#priv", el).innerHTML = priv.length ? list(priv) : `<p class="note" style="margin:0">Nothing here yet. Move some in below.</p>`;
        form($("#inF", el), pub.filter((b) => !b.onPrivate && !b.unreadable), "in");
        form($("#outF", el), priv.filter((b) => !b.unreadable), "out");
        // Public funds on the private account: the fee SOL, payouts sent to the private address, unfinished move-ins.
        const stray = pub.filter((b) => b.onPrivate);
        if (stray.length) {
          $("#stray", el).innerHTML = (`<div class="card"><div class="card-h"><h3>Public on your private account</h3></div>${list(stray)}
            <p class="note" style="margin:8px 0 12px">Not in your private balance: the SOL kept for fees, anything paid to your private address publicly, and moves in that didn't finish. Return to wallet sends it all to <span class="mono">${esc(fmt.short(R.funderAddress()))}</span> and closes the emptied token accounts (their rent comes back too). Later private steps top the fee SOL up from your wallet again.</p>
            <button class="btn btn-ghost btn-wide" data-sweep>${icon("wallet")}Return to wallet</button></div>`);
          const sw = $("[data-sweep]", el);
          if (sw) sw.onclick = (e) => step(e.currentTarget, async (s) => {
            if (!(await B.confirm({ title: "Return to wallet?", ok: "Return", body: `Send everything listed under Public on your private account to your wallet <span class="mono">${esc(R.funderAddress())}</span>. This shows on chain.` }))) return;
            try { s("Returning…"); const sigs = await R.returnToWallet(); toast("Returned to your wallet.", "ok", sigs.length ? { href: B.solscan(sigs.at(-1)), text: "View" } : null); body({ R, cluster }); }
            catch (x) { say(x); }
          });
        }
      }

      function form(box, list, dir) {
        if (!list.length) { box.innerHTML = `<p class="note" style="margin:0">${dir === "in" ? "Your wallet is empty." : "Nothing to move out."}</p>`; return; }
        box.innerHTML = `<div class="rg-two"><div class="field"><label>Asset</label><select class="input" data-a>${list.map((b, i) => `<option value="${i}">${esc(b.symbol)} · ${amt(b.amount, b.decimals)}</option>`).join("")}</select></div>
          <div class="field"><label>Amount</label><div class="input-row"><input class="input num" data-n inputmode="decimal" autocomplete="off" placeholder="0.0"><button class="btn btn-ghost btn-sm" data-max>Max</button></div></div></div>
          <button class="btn btn-wide" data-go>${icon(dir === "in" ? "lock" : "unlock")}${dir === "in" ? "Move in" : "Move out"}</button>`;
        const sel = () => list[+$("[data-a]", box).value], n = $("[data-n]", box);
        $("[data-max]", box).onclick = () => {
          const b = sel();
          // Keep SOL in the wallet for the fees of moving in (up to 0.006 SOL top-up + network fees).
          const raw = dir === "in" && b.mint === window.Rings.SOL ? BigInt(b.amount) - 10_000_000n : BigInt(b.amount);
          n.value = raw > 0n ? window.Rings.fromRaw(raw, b.decimals) : "";
        };
        $("[data-go]", box).onclick = (e) => step(e.currentTarget, async (s) => {
          const R = window.Rings, b = sel(), raw = R.toRaw(n.value, b.decimals);
          if (raw == null) return toast("Enter an amount above 0.", "err");
          if (raw > BigInt(b.amount)) return toast("That's more than you have.", "err");
          if (!(await B.confirm({ title: dir === "in" ? "Move in?" : "Move out?", ok: dir === "in" ? "Move in" : "Move out",
            body: dir === "in" ? `Move <b>${esc(R.fromRaw(raw, b.decimals))} ${esc(b.symbol)}</b> from your wallet into your private balance. This step shows on chain.${b.mint === R.SOL ? "" : " The token passes through a token account on your private account, about 0.002 SOL of rent from your wallet; Return to wallet gets it back."}`
              : `Move <b>${esc(R.fromRaw(raw, b.decimals))} ${esc(b.symbol)}</b> to your wallet <span class="mono">${esc(R.funderAddress())}</span>. This step shows on chain.` }))) return;
          try {
            s(dir === "in" ? "Moving in…" : "Moving out…");
            const sig = dir === "in" ? await R.deposit(b, raw) : await R.withdraw(b.mint, raw);
            toast(dir === "in" ? "Moved in." : "Moved out.", "ok", { href: B.solscan(sig), text: "View" });
            body({ R, cluster: (await loadRings()).cluster });
          } catch (x) { say(x); }
        });
      }
    },
  });

  // ---------- Private send ----------
  B.tool({
    id: "private-send", group: "Privacy", title: "Private send", desc: "Pay up to 10 wallets from your private balance", icon: "send", order: 20,
    render(root, arg) {
      const pre = window.Rings ? window.Rings.parsePayLink(arg) : null;
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Private send</h1>
        <p class="page-sub">Send from your private balance. To another private balance, the asset and amount are hidden; only the two private addresses show on chain. Each private address is publicly funded by its owner's wallet (fee top-ups and moves in show on chain), so who pays whom can be linked. A payout to any wallet shows the amount arriving, not where it came from.</p><div id="rg"></div></div>`;
      const el = $("#rg", root);
      const draw = () => gate(root, el, (ctx) => body(ctx), "send privately");
      onWallet(root, draw);
      draw();

      async function body({ R, cluster }) {
        const link = pre || R.parsePayLink(arg);
        el.innerHTML = `<div class="card">${skeleton(3)}</div>`;
        let priv;
        try { priv = await R.privateBalances(); } catch (e) { if (alive(root)) el.innerHTML = notice(esc(explain(e))); return; }
        const all = await labelAll(priv, R, cluster);
        if (!alive(root)) return;
        priv = all.filter((b) => !b.unreadable);
        const skipped = all.length - priv.length;
        if (!priv.length) {
          el.innerHTML = all.length ? notice(`Couldn't read the tokens in your private balance. Try again in a minute.`) : notice(`Your private balance is empty. <a href="#/private-balance">Move some in</a> first.`, "info");
          return;
        }
        // A pay link fixes its asset (none named = SOL, as payLink() writes it): the amount is never sent in another one.
        const want = link.recipient ? R.assetMint(link.asset ?? "SOL", cluster) : null;
        if (link.recipient && !want) { el.innerHTML = notice(`This pay link's asset (${esc(link.asset)}) isn't valid on this network. Ask for a new link.`); return; }
        if (want && !priv.some((b) => b.mint === want)) {
          el.innerHTML = notice(`This pay link asks for ${esc(link.asset || "SOL")}, which isn't in your private balance. <a href="#/private-balance">Move some in</a> first.`, "circle-alert", "warn");
          return;
        }
        // What this browser already paid on this link (S3): shown, and named in the confirm.
        const paidKey = link.recipient ? `edgekit:paylink:${link.recipient}|${link.amount || ""}|${want}` : null;
        const paid = paidKey ? readPaid(paidKey) : null;
        const paidLine = paid ? `You already paid this link on ${esc(new Date(paid.at).toLocaleString())}${paid.state === "unknown" ? " (sent, not confirmed yet)" : ""}. Sending again pays it a second time.` : "";
        let mode = "private";
        const rows = link.recipient ? [{ to: link.recipient, amount: link.amount || "" }] : [{ to: "", amount: "" }];
        const state = rows.map(() => null); // null | "sending" | "sent" | "unknown" | "failed"
        const start = Math.max(0, want ? priv.findIndex((b) => b.mint === want) : 0);
        el.innerHTML = `<div class="rg-stack">${devnetNote(cluster)}
          ${paid ? notice(`${paidLine}${paid.sig ? ` <a href="${B.solscan(paid.sig)}" target="_blank" rel="noopener">View</a>` : ""}`, "circle-alert", "warn") : ""}
          ${skipped ? notice(`${skipped} token${skipped === 1 ? "" : "s"} in your private balance couldn't be read and ${skipped === 1 ? "isn't" : "aren't"} shown.`, "info") : ""}
          ${link.recipient ? notice(`Filled in from a pay link. Check the address and amount before you send.`, "info") : ""}
          <div class="card">
            <div class="field"><label>Send to</label><div class="seg full" data-mode><button class="on" data-v="private">A private balance</button><button data-v="public">Any wallet (payout)</button></div></div>
            <div class="field"><label>Asset</label><select class="input" id="as">${priv.map((b, i) => `<option value="${i}" ${i === start ? "selected" : ""}>${esc(b.symbol)} · ${amt(b.amount, b.decimals)} private</option>`).join("")}</select></div>
            <label class="label">Recipients (up to ${R.MAX_RECIPIENTS})</label><div id="rows" style="margin-top:6px"></div>
            <button class="btn btn-ghost btn-sm" id="add">${icon("plus")}Add recipient</button>
            <div class="sep"></div><div class="kv"><span>Total</span><span class="num" id="tot">0</span></div>
            <p class="note" id="modeNote"></p>
            <button class="btn btn-wide" id="go">${icon("send")}Send</button>
          </div></div>`;
        const asset = () => priv[+$("#as", el).value];
        const paintNote = () => ($("#modeNote", el).textContent = mode === "private"
          ? "Each recipient needs a private balance set up. Each one is its own private transfer."
          : "Each recipient gets a public payout from the ring into their wallet. Anyone can see the amount arrive. A token payout to a wallet that never held that token also pays about 0.002 SOL of account rent from your private account's fee SOL.");
        function paintRows() {
          if (!$("#rows", el)) return; // the page was redrawn (wallet changed) while a send ran
          $("#rows", el).innerHTML = rows.map((r, i) => {
            const st = state[i], lockd = st === "sent" || st === "sending" || st === "unknown";
            const txt = { sending: `<span class="muted">${icon("loader", "spin")}Sending…</span>`, sent: `<span class="up">${icon("check")}Sent</span>`, unknown: `<span style="color:var(--amber)">Sent, not confirmed yet. Check before sending again.</span>`, failed: `<span class="down">${esc(r.err || "Failed")}</span>` }[st] || "";
            return `<div class="rg-row" data-i="${i}"><input class="input mono" data-to placeholder="Address" autocomplete="off" spellcheck="false" value="${esc(r.to)}" ${lockd ? "disabled" : ""} aria-label="Recipient ${i + 1} address">
              <input class="input num" data-amt inputmode="decimal" placeholder="Amount" autocomplete="off" value="${esc(r.amount)}" ${lockd ? "disabled" : ""} aria-label="Recipient ${i + 1} amount">
              <button class="icon-btn" data-rm aria-label="Remove recipient ${i + 1}" ${lockd ? "disabled" : ""}>${icon("x")}</button>${r.sig ? `<div class="rg-st">${txt} <a href="${B.solscan(r.sig)}" target="_blank" rel="noopener" class="muted">View</a></div>` : txt ? `<div class="rg-st">${txt}</div>` : ""}</div>`;
          }).join("");
          $("#rows", el).querySelectorAll(".rg-row").forEach((row) => {
            const i = +row.dataset.i;
            $("[data-to]", row).oninput = (e) => { rows[i].to = e.target.value.trim(); state[i] = null; total(); };
            $("[data-amt]", row).oninput = (e) => { rows[i].amount = e.target.value.trim(); state[i] = null; total(); };
            $("[data-rm]", row).onclick = () => { if (rows.length === 1) { rows[0] = { to: "", amount: "" }; state[0] = null; } else { rows.splice(i, 1); state.splice(i, 1); } paintRows(); };
          });
          $("#add", el).disabled = rows.length >= R.MAX_RECIPIENTS;
          // Once anything went out, the asset and mode stay as they were for the rest of the list.
          const started = state.some((x) => x === "sent" || x === "sending" || x === "unknown");
          $("#as", el).disabled = started || !!want;
          el.querySelectorAll("[data-mode] button").forEach((x) => (x.disabled = started));
          total();
        }
        function total() {
          const b = asset();
          let t = 0n; for (const r of rows) t += R.toRaw(r.amount, b.decimals) ?? 0n;
          $("#tot", el).textContent = `${amt(t, b.decimals)} ${b.symbol}`;
        }
        $("#add", el).onclick = () => { if (rows.length < R.MAX_RECIPIENTS) { rows.push({ to: "", amount: "" }); state.push(null); paintRows(); } };
        $("#as", el).onchange = total;
        el.querySelectorAll("[data-mode] button").forEach((b) => (b.onclick = () => { mode = b.dataset.v; el.querySelectorAll("[data-mode] button").forEach((x) => x.classList.toggle("on", x === b)); paintNote(); }));
        paintNote(); paintRows();

        $("#go", el).onclick = (e) => step(e.currentTarget, async (s) => {
          const b = asset();
          // Only rows not yet sent go out; a sent or unconfirmed row is never sent again from here.
          // Sent rows go in blank, so checkRows skips them and each result's src is its row on screen.
          const done = (i) => state[i] === "sent" || state[i] === "unknown";
          if (rows.every((_, i) => done(i))) return toast("Everything here is sent.", "info");
          let checked;
          try { checked = R.checkRows(rows.map((r, i) => (done(i) ? { to: "", amount: "" } : r)), b.decimals, b.amount); }
          catch (x) { return toast(x.message, "err"); }
          if (mode === "private") {
            s("Checking recipients…");
            const reg = await Promise.all(checked.map((c) => R.isRegistered(c.to).catch(() => null)));
            if (reg.some((v) => v !== true)) {
              checked.forEach((c, k) => { if (reg[k] !== true) { state[c.src] = "failed"; rows[c.src].err = reg[k] === null ? "Couldn't check this address. Try again." : "No private balance set up here. Use a payout instead, or ask them to set one up."; } });
              paintRows();
              return toast("Some recipients can't be paid privately. Nothing was sent.", "err");
            }
          } else {
            // A payout to a mint, token account or program (or a private address) is refused before anything goes out.
            s("Checking recipients…");
            let bad;
            try { bad = await R.checkPayouts(checked, b.mint); } catch { return toast("Couldn't check the recipients. Try again. Nothing was sent.", "err"); }
            if (bad.length) {
              for (const x of bad) { const c = checked.find((y) => y.to === x.to); state[c.src] = "failed"; rows[c.src].err = x.why; }
              paintRows();
              return toast("Some recipients can't take a payout. Nothing was sent.", "err");
            }
          }
          const list = checked.map((c) => `<li><span class="mono" style="word-break:break-all">${esc(c.to)}</span>: <b>${esc(c.amount)} ${esc(b.symbol)}</b></li>`).join("");
          if (!(await B.confirm({ title: `Send to ${checked.length} ${checked.length === 1 ? "recipient" : "recipients"}?`, ok: "Send",
            body: `${paid ? `<p style="margin:0 0 8px"><b>${paidLine}</b></p>` : ""}${mode === "private" ? "Private transfers" : "Public payouts"} from your private balance:<ol style="padding-left:18px;margin:8px 0">${list}</ol>Check every address. A send can't be undone.` }))) return;
          // The whole list was confirmed for this wallet: a switch mid-batch stops it, even after unlocking the new one.
          const who = R.funderAddress();
          for (let k = 0; k < checked.length; k++) {
            const c = checked[k], i = c.src;
            if (!who || R.funderAddress() !== who) {
              for (const r of checked.slice(k)) { state[r.src] = "failed"; rows[r.src].err = "Not sent: your wallet changed."; }
              paintRows();
              return toast("Your wallet changed, so the rest wasn't sent.", "err");
            }
            state[i] = "sending"; rows[i].err = null; paintRows();
            s(`Sending ${k + 1} of ${checked.length}…`);
            try {
              rows[i].sig = mode === "private" ? await R.send(c.to, b.mint, c.raw) : await R.withdraw(b.mint, c.raw, c.to);
              state[i] = "sent";
            } catch (x) {
              if (x?.sent) { state[i] = "unknown"; rows[i].sig = x.signature; } else { state[i] = "failed"; rows[i].err = explain(x); }
            }
            if (paidKey && c.to === link.recipient && (state[i] === "sent" || state[i] === "unknown")) writePaid(paidKey, { sig: rows[i].sig, at: Date.now(), state: state[i] });
            if (state[i] === "unknown") { paintRows(); toast("One send isn't confirmed yet. Stopped here; check your balance before sending the rest.", "info"); return; }
            paintRows();
          }
          const sent = checked.filter((c) => state[c.src] === "sent").length;
          toast(`${sent} of ${checked.length} sent.`, sent === checked.length ? "ok" : "err");
        });
      }
    },
  });

  // ---------- Private pay link ----------
  B.tool({
    id: "private-pay-link", group: "Privacy", title: "Private pay link", desc: "A link that opens Private send filled in for the payer", icon: "link", order: 30,
    render(root) {
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Private pay link</h1>
        <p class="page-sub">Make a link that opens Private send with your address, amount and asset filled in. The payer checks it and sends from their own private balance.</p>
        <div class="card"><div class="field"><label for="to">Private address to pay</label><div class="input-row"><input class="input mono" id="to" autocomplete="off" spellcheck="false" placeholder="Address"><button class="btn btn-ghost btn-sm" id="mine">Mine</button></div></div>
          <div class="rg-two"><div class="field"><label for="am">Amount (optional)</label><input class="input num" id="am" inputmode="decimal" autocomplete="off" placeholder="0.5"></div>
          <div class="field"><label for="as">Asset</label><input class="input" id="as" autocomplete="off" spellcheck="false" placeholder="SOL, USDC or a token address" value="SOL"></div></div>
          <button class="btn btn-wide" id="go">${icon("link")}Make link</button></div><div id="out" style="margin-top:14px"></div></div>`;
      const to = $("#to", root), out = $("#out", root);
      if (window.Rings?.isUnlocked()) to.value = window.Rings.ringsAddress();
      $("#mine", root).onclick = async (e) => {
        if (!window.wallet.address) return B.connect();
        await busy(e.currentTarget, async (s) => {
          try { s("…"); const { R } = await loadRings(); if (!R.isUnlocked()) await R.unlock(); if (alive(root)) to.value = R.ringsAddress(); }
          catch (x) { say(x); }
        });
      };
      $("#go", root).onclick = (e) => busy(e.currentTarget, async (s) => {
        const a = to.value.trim(), n = $("#am", root).value.trim(), as = $("#as", root).value.trim() || "SOL";
        if (!ADDR.test(a)) return toast("That isn't a valid address.", "err");
        let ctx;
        try { s("Checking…"); ctx = await loadRings(); } catch (x) { return toast(x.message, "err"); }
        const { R, cluster } = ctx;
        let hash;
        try { hash = R.payLink(a, n, as); } catch (x) { return toast(/AMOUNT/.test(x.message) ? "Enter an amount above 0, or leave it empty." : /ASSET/.test(x.message) ? "Asset must be SOL, USDC or a token address." : "That isn't a valid address.", "err"); }
        const mint = R.assetMint(as, cluster);
        const [reg, tok] = await Promise.all([R.isRegistered(a).catch(() => null), mint === R.SOL ? { symbol: "SOL", decimals: 9 } : label(mint, R, cluster).catch(() => null)]);
        if (!alive(root)) return;
        if (!tok) return toast("That isn't a token on this network.", "err");
        if (n && R.toRaw(n, tok.decimals) == null) return toast(`${tok.symbol} has ${tok.decimals} decimals; that amount is too small.`, "err");
        const url = `${location.origin}/#/${hash}`;
        out.innerHTML = `<div class="card rg-gap">${devnetNote(cluster)}
          ${reg === false ? notice("This address has no private balance set up yet, so it can't be paid privately. The payer can still send a public payout to it.", "circle-alert", "warn") : reg === null ? notice("Couldn't check this address right now. The link still works; Private send checks the address again before the payer sends.", "circle-alert", "warn") : notice("This address can be paid privately.", "check", "ok")}
          <div class="kv"><span>Pay</span><span class="mono">${esc(fmt.short(a))}</span></div>
          <div class="kv"><span>Amount</span><span class="num">${n ? `${esc(n)} ${esc(tok.symbol)}` : `Payer chooses (${esc(tok.symbol)})`}</span></div>
          <p class="rg-link">${esc(url)}</p>
          <div class="rg-acts"><button class="btn btn-ghost btn-sm" data-copy="${esc(url)}">${icon("copy")}Copy link</button><a class="btn btn-ghost btn-sm" href="#/${esc(hash)}">${icon("external-link")}Open</a></div>
          <p class="note" style="margin:10px 0 0">The link only fills in the form. The payer still checks and signs the send in their own wallet.</p></div>`;
      });
    },
  });
})();
