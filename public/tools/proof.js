// Privacy group: Proof card (T28). The wallet signs a message naming this site, the server checks it and reads the PnL
// the same way the PnL card does, then keeps a card with no wallet address. #/proof makes one, #/proof/<id> verifies one.
// By default the card shows coarse totals only; listing coins is opt-in because it makes the wallet findable (review 5, B1).
(() => {
  const { $, esc, icon, fmt, api, post, alive, skeleton, toast, busy } = B;
  const ID = /^[0-9a-f]{24}$/, LABEL = /^@[A-Za-z0-9_]{1,31}$/;
  const COINS_WARNING = "Listing coins lets anyone find your wallet from public trade lists.";

  document.head.insertAdjacentHTML("beforeend", `<style>
    .pf-card canvas{display:block;width:100%;height:auto;border-radius:8px}
    .pf-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    .pf-sum .stats{margin:14px 0 0;padding-bottom:0;border-bottom:0}
  </style>`);

  // Must match proofMessage() in src/proof.js exactly, or the signature won't check out.
  const message = (nonce, ts, host, label, coins) =>
    `edgekit proof card\nSite: ${host}\nSign to prove this wallet's trading results. The card shows totals, not your address.\n` +
    (coins ? `List my coins: yes. ${COINS_WARNING}\n` : "") +
    (label ? `Card for: ${label}\n` : "") +
    `This doesn't send a transaction or move coins.\nNonce: ${nonce}\nTime: ${new Date(ts * 1000).toISOString()}`;
  const signed = (l) => { const s = fmt.sol(l); return s === "–" ? s : (BigInt(l) > 0n ? "+" : "") + s; };
  const tone = (l) => (BigInt(l) > 0n ? "up" : BigInt(l) < 0n ? "down" : "");
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
  // from/to are Mondays (UTC): the card only says which weeks.
  const period = (d) => (d.from ? (d.from === d.to ? `Week of ${day(d.from)}` : `Weeks of ${day(d.from)} – ${day(d.to)}`) : "Unknown");
  const pctText = (p) => (p == null ? "–" : `${p >= 0 ? "+" : ""}${p}%`);
  const swapsText = (d) => (d.swaps ? `Last ${d.swaps} swap transactions` : "Fewer than 100 swap transactions");
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const leftOut = (d) => {
    if (d.held == null) return "";
    const parts = [d.held && plural(d.held, "coin still held", "coins still held"), d.unmatched && plural(d.unmatched, "coin sold with no buy in these swaps", "coins sold with no buy in these swaps"), d.skipped && plural(d.skipped, "swap that wasn't a SOL trade", "swaps that weren't SOL trades")].filter(Boolean);
    return parts.length ? `Not counted: ${parts.join(", ")}.` : "Nothing in these swaps was left out.";
  };
  const link = (id) => `${location.origin}/#/proof/${id}`;
  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div data-body></div></div>`; return $("[data-body]", root); };
  const notice = (text) => `<div class="notice err">${icon("circle-alert")}<div>${esc(text)}</div></div>`;
  const DISCLOSURE = "Past results from one window of trades, not advice or a promise of future returns.";

  async function names(mints) {
    const out = new Map();
    if (mints.length) for (const c of await api(`/api/tokens?ids=${mints.map(encodeURIComponent).join(",")}`).catch(() => [])) out.set(c.mint, c);
    return out;
  }
  const nameOf = (m, mint) => m.get(mint)?.symbol || m.get(mint)?.name || fmt.short(mint);

  // Share card: our PnL card look, with a verified badge, the signer's handle and the verify link instead of the wallet.
  // N4: coin symbols are chosen by each coin's creator, and the PNG is a plain image: the verify page is the check.
  function drawProof(cv, d, m) {
    const W = 1200, H = 675, x = cv.getContext("2d");
    cv.width = W; cv.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#111"); g.addColorStop(1, "#050505");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = "#2a2a2a"; x.lineWidth = 2; x.strokeRect(1, 1, W - 2, H - 2);
    const F = (w, s, mono) => (x.font = `${w} ${s}px ${mono ? "Geist Mono, ui-monospace, monospace" : "Geist, system-ui, sans-serif"}`);
    const up = BigInt(d.realised) >= 0n;
    x.textBaseline = "alphabetic";
    // Badge: green disc with a tick, then the words.
    x.fillStyle = "#62c073"; x.beginPath(); x.arc(90, 94, 18, 0, Math.PI * 2); x.fill();
    x.strokeStyle = "#0c0c0c"; x.lineWidth = 4; x.lineCap = "round"; x.lineJoin = "round";
    x.beginPath(); x.moveTo(81, 94); x.lineTo(88, 101); x.lineTo(100, 87); x.stroke();
    x.fillStyle = "#ededed"; F(600, 28); x.fillText("Verified by edgekit", 122, 104);
    x.fillStyle = "#a1a1a1"; F(500, 24, true); x.textAlign = "right"; x.fillText(period(d), W - 72, 104); x.textAlign = "left";
    x.fillStyle = "#808080"; F(500, 26); x.fillText(d.label ? `Realised PnL · ${d.label}` : "Realised PnL", 72, 210);
    x.fillStyle = up ? "#62c073" : "#ff6166"; F(700, 112); x.fillText(`${signed(d.realised)} SOL`, 66, 330);
    const stats = [[pctText(d.pct), "Return"], [d.winRate == null ? "–" : `${d.winRate}%`, "Win rate"], [String(d.closed), "Coins closed"]];
    stats.forEach(([v, l], i) => { x.fillStyle = "#ededed"; F(600, 40); x.fillText(v, 72 + i * 250, 420); x.fillStyle = "#808080"; F(500, 22); x.fillText(l, 72 + i * 250, 454); });
    const top = d.coins.slice(0, 3);
    x.fillStyle = "#808080"; F(500, 22); x.fillText(top.length ? "Top coins" : leftOut(d), 72, 530);
    top.forEach((c, i) => {
      const cx = 72 + i * 360;
      x.fillStyle = "#ededed"; F(600, 30); x.fillText(nameOf(m, c.mint).slice(0, 12), cx, 574);
      x.fillStyle = (c.pct ?? 0) >= 0 ? "#62c073" : "#ff6166"; F(500, 24, true); x.fillText(pctText(c.pct), cx, 610);
    });
    x.fillStyle = "#595959"; F(500, 20, true); x.textAlign = "right"; x.fillText(link(d.id).replace(/^https?:\/\//, ""), W - 72, 650); x.textAlign = "left";
  }
  function download(cv, name) {
    cv.toBlob((b) => {
      if (!b) return toast("Couldn't make the image. Try again.", "err");
      const u = URL.createObjectURL(b), a = document.createElement("a");
      a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    }, "image/png");
  }

  function makePage(root) {
    const el = page(root, "Proof card", "Prove your trading results without showing your address. You sign a message, we check it and your last 100 swaps, and the card shows rounded totals.");
    const paint = () => {
      if (!alive(root)) return window.removeEventListener("wallet", paint);
      const w = B.needWallet(el, "make a proof card"); if (!w) return;
      el.innerHTML = `<div class="card">
        <ol class="steps"><li>Sign a message with ${esc(fmt.short(w))}. It names this site and doesn't send a transaction or move coins.</li>
          <li>We check the signature and read this wallet's realised PnL from its last 100 swaps, the same way the PnL card does.</li>
          <li>We keep rounded totals (PnL to 2 figures, whole percents, the week) with a link anyone can check. Your address isn't stored or shown.</li></ol>
        <div class="sep"></div>
        <div class="field"><label class="label" for="pfLabel">Your X handle (optional, shown on the card)</label>
          <input class="input" id="pfLabel" maxlength="32" placeholder="@handle" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label class="check"><input type="checkbox" id="pfCoins"><span>List my coins on the card. ${esc(COINS_WARNING)}</span></label></div>
        <button class="btn btn-wide" data-go>${icon("signature")}Sign and make my card</button>
        <p class="note" style="margin:10px 0 0">What stays hidden: your address. What doesn't: rounded totals, the weeks traded, and coins if you list them. Very unusual totals can still narrow down who you are. edgekit's server logs may keep this request for a few days. One card per wallet for the same trades; each card says how many this wallet has made.</p></div>
        <div data-msg style="margin-top:14px" hidden></div>`;
      $("[data-go]", el).onclick = (ev) => busy(ev.currentTarget, async (step) => {
        const msg = $("[data-msg]", el); msg.hidden = true;
        try {
          let label = $("#pfLabel", el).value.trim();
          if (label && !label.startsWith("@")) label = "@" + label;
          if (label && !LABEL.test(label)) throw new Error("An X handle is @ then up to 31 letters, digits or _.");
          const coins = $("#pfCoins", el).checked;
          const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
          const ts = Math.floor(Date.now() / 1000);
          step("Approve in your wallet…");
          const sig = await window.wallet.signMessage(new TextEncoder().encode(message(nonce, ts, location.host, label || null, coins)));
          step("Checking your trades…");
          const r = await post("/api/proof/card", { address: w, nonce, ts, signature: window.wallet.toB64(sig), label: label || null, coins });
          if (r.existing) toast("You already have a card for these trades. Here it is.", "info");
          location.hash = `#/proof/${r.id}`;
        } catch (e) {
          if (window.wallet.cancelled(e)) return toast("Cancelled in your wallet.", "info");
          if (alive(root)) { msg.hidden = false; msg.innerHTML = notice(e.message || "Something went wrong. Try again."); }
        }
      });
    };
    window.addEventListener("wallet", paint);
    paint();
  }

  function verifyPage(root, id) {
    const el = page(root, "Proof card", "A trading result checked by edgekit. The card doesn't show the wallet's address; it shows rounded totals.");
    if (!ID.test(id)) { el.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>That isn't a proof card link. <a class="btn btn-ghost btn-sm" href="#/proof">Make a card</a></div></div>`; return; }
    el.innerHTML = `<div class="card">${skeleton(4)}</div>`;
    (async () => {
      let d, m;
      try { d = await api(`/api/proof/card/${id}`); m = await names(d.coins.map((c) => c.mint)); }
      catch (e) { if (alive(root)) el.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(e.message)} <a class="btn btn-ghost btn-sm" href="#/proof">Make a card</a></div></div>`; return; }
      if (!alive(root)) return;
      const kv = (l, r) => `<div class="kv"><span>${l}</span><span class="num">${r}</span></div>`;
      const row = (c) => `<div class="row ut-row-x"><div class="row-main"><div class="row-name">${esc(nameOf(m, c.mint))}</div><div class="row-sub mono">${esc(fmt.short(c.mint))}</div></div>
        <div class="row-r"><span class="num ${(c.pct ?? 0) > 0 ? "up" : (c.pct ?? 0) < 0 ? "down" : ""}">${esc(pctText(c.pct))}</span></div></div>`;
      el.innerHTML = `<div class="ut-col">
        <div class="verdict ok">${icon("badge-check")}<div><h3>Verified by edgekit</h3><p>${d.label ? `Signed for ${esc(d.label)}. ` : ""}The wallet's owner signed for this card, and we read its trades ourselves.</p></div></div>
        <div class="card pf-sum"><div class="label">Realised PnL</div>
          <div class="big ${tone(d.realised)}">${signed(d.realised)} SOL</div>
          <div class="stats"><div><span class="label">Return</span><span class="num">${esc(pctText(d.pct))}</span></div><div><span class="label">Win rate</span><span class="num">${d.winRate == null ? "–" : d.winRate + "%"}</span></div><div><span class="label">Coins closed</span><span class="num">${d.closed}</span></div></div>
          ${leftOut(d) ? `<p class="note" style="margin:10px 0 0">${esc(leftOut(d))}</p>` : ""}
          <p class="note" style="margin:10px 0 0">${d.nth > 1 ? `Card ${d.nth} from this wallet. ` : d.nth === 1 ? "This wallet's first card. " : ""}${esc(DISCLOSURE)}</p></div>
        <div class="card pf-card"><div class="card-h"><h2>Share card</h2></div><canvas data-cv aria-label="Proof card image"></canvas>
          <div class="pf-acts"><button class="btn" data-dl>${icon("download")}Download PNG</button><button class="btn btn-ghost" data-copy="${esc(link(id))}">${icon("copy")}Copy link</button></div>
          <p class="note" style="margin:10px 0 0">An image can be edited. Check that its numbers match this page.</p></div>
        <div class="card"><div class="card-h"><h2>What was checked</h2></div>
          ${kv("Wallet ownership", "Signed by the wallet")}${kv("Signed for", esc(d.label || "Nobody named"))}${kv("Checked", esc(day(d.created)))}${kv("Trades read", esc(swapsText(d)))}${kv("Period", esc(period(d)))}
          <details class="ut-more" style="margin-top:8px"><summary>${icon("chevron-right")}How we checked</summary><p class="note">The wallet owner signed a one-time message naming this site (a random code and the time, accepted for 5 minutes, usable once)${d.label ? ", and the X handle above" : ""}, and we checked that signature against the wallet. We then read that wallet's recent swap transactions from Helius and worked out realised PnL per coin: only coins bought and sold in SOL inside that window count, at average cost, network fees included. Each swap's SOL and coins are checked against the swap itself, so a transfer riding in the same transaction isn't counted; a transaction that doesn't add up is skipped. Coin-to-coin swaps, plain transfers and coins bought before the window are left out. We can't rule out trades against the trader's own pools or wallets. The PnL is rounded to 2 figures, percents to whole numbers and dates to the week. We keep no wallet address, only one-way codes so the same wallet can't make two cards for the same trades and its cards can be counted.</p></details></div>
        ${d.coins.length ? `<div class="card"><div class="card-h"><h2>Coins</h2><span class="muted num">${d.coins.length}</span></div><div class="rows">${d.coins.map(row).join("")}</div>${d.more ? `<p class="note" style="margin:10px 0 0">And ${plural(d.more, "more coin", "more coins")} not listed (counted in the totals).</p>` : ""}</div>` : ""}</div>`;
      const cv = $("[data-cv]", el);
      (document.fonts?.ready || Promise.resolve()).then(() => { if (alive(root)) drawProof(cv, d, m); });
      $("[data-dl]", el).onclick = () => download(cv, `proof-${id.slice(0, 8)}.png`);
    })();
  }

  B.tool({
    id: "proof", group: "Privacy", title: "Proof card", desc: "Prove your PnL without showing your address", icon: "badge-check", order: 40,
    render(root, arg) { return arg ? verifyPage(root, arg) : makePage(root); },
  });
})();
