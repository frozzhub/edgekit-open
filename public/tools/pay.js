// Payment request (T26): a Solana Pay link + QR for SOL or USDC, priced in the token or a fiat currency, and a live
// "paid" check. The server (/api/pay/*) builds the link, locks the rate and decides "paid"; this page only shows it.
// Needs /lib/calc.js (window.BC) for the QR encoder.
(() => {
  const { $, esc, icon, post, api, alive, copyBtn, store, busy, fmt, solscan } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const FIATS = ["USD", "EUR", "GBP", "THB", "JPY", "AUD", "CAD", "CHF", "SGD", "INR", "PHP", "IDR", "VND", "KRW", "BRL", "MXN", "AED", "TRY", "NGN"];
  const POLL_MS = 4000;

  if (!document.getElementById("pay-css")) document.head.insertAdjacentHTML("beforeend", `<style id="pay-css">
    .pay-two{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
    .pay-qr{display:flex;justify-content:center;padding:4px 0 12px}
    .pay-qr canvas{width:100%;max-width:260px;height:auto;image-rendering:pixelated;border-radius:8px}
    .pay-amt{text-align:center;margin:2px 0 4px}
    .pay-err:not(:empty){margin-bottom:12px}
    .pay-st{display:flex;align-items:center;gap:8px;justify-content:center;padding:12px;border-radius:8px;background:var(--g1);margin-top:12px;font-size:14px}
    .pay-st:has(.up){background:color-mix(in srgb,var(--green) 8%,var(--bg));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--green) 30%,transparent)}
    .pay-st:has(.down){background:color-mix(in srgb,var(--red) 8%,var(--bg));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--red) 30%,transparent)}
    .pay-link{font:12px/1.5 var(--mono);word-break:break-all;margin:6px 0 0;color:var(--soft)}
    .pay-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    @media (max-width:520px){.pay-two{grid-template-columns:1fr}}
  </style>`);

  const seg = (name, opts, on) => `<div class="seg" data-seg="${name}">${opts.map(([v, t]) => `<button type="button" data-v="${esc(v)}" class="${v === on ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="num">${v}</span></div>`;
  const warn = (t, kind = "err") => `<div class="notice ${kind}">${icon("circle-alert")}<div>${esc(t)}</div></div>`;
  const n = (x, dp) => (isFinite(x) ? x.toLocaleString("en-US", { maximumFractionDigits: dp }) : "Unknown");

  function draw(q, scale) {
    const c = document.createElement("canvas"), px = (q.size + 8) * scale; c.width = c.height = px;
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, px, px); g.fillStyle = "#000";
    q.modules.forEach((r, y) => r.forEach((d, x) => d && g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
    return c;
  }

  B.tool({
    id: "pay", group: "Wallets", title: "Payment request", desc: "A Solana Pay link and QR that shows when it's paid", icon: "circle-dollar-sign", order: 70,
    render(root) {
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Payment request</h1>
        <p class="page-sub">Ask for SOL or USDC with a link and a QR code any Solana Pay wallet can scan. This page shows when the payment lands in your wallet. We never sign or send anything.</p>
        <div id="pay"></div></div>`;
      const el = $("#pay", root);
      let priceIn = "SOL", payIn = "SOL";
      el.innerHTML = `<div class="card">
        <div class="field"><label for="to">Your wallet (receives the payment)</label><input class="input mono" id="to" autocomplete="off" spellcheck="false" placeholder="Wallet address" value="${esc(window.wallet.address || "")}"></div>
        <div class="field"><label>Price in</label>${seg("in", [["SOL", "SOL"], ["USDC", "USDC"], ["fiat", "Currency"]], priceIn)}</div>
        <div id="fiatRow" hidden><div class="pay-two"><div class="field"><label for="cur">Currency</label><select class="input" id="cur">${FIATS.map((f) => `<option${f === "USD" ? " selected" : ""}>${f}</option>`).join("")}</select></div>
          <div class="field"><label>Paid in</label>${seg("pay", [["SOL", "SOL"], ["USDC", "USDC"]], payIn)}</div></div></div>
        <div class="field"><label for="amt" id="amtL">Amount (SOL)</label><input class="input num" id="amt" inputmode="decimal" autocomplete="off" placeholder="0.5"><p class="note" style="margin:6px 0 0">Use a dot for decimals, like 0.5. No commas.</p></div>
        <div class="pay-two"><div class="field"><label for="lab">Label (optional)</label><input class="input" id="lab" maxlength="32" autocomplete="off" placeholder="Your shop"></div>
          <div class="field"><label for="msg">Note (optional)</label><input class="input" id="msg" maxlength="80" autocomplete="off" placeholder="Order 42"></div></div>
        <div id="err" class="pay-err"></div><button class="btn btn-wide" id="go">${icon("qr-code")}Make request</button></div>
        <div id="out" style="margin-top:14px"></div>`;
      const fiatRow = $("#fiatRow", el), amtL = $("#amtL", el);
      const paintLabel = () => { fiatRow.hidden = priceIn !== "fiat"; amtL.textContent = `Amount (${priceIn === "fiat" ? $("#cur", el).value : priceIn})`; };
      el.querySelectorAll("[data-seg]").forEach((s) => s.querySelectorAll("button").forEach((b) => (b.onclick = () => {
        s.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        if (s.dataset.seg === "in") priceIn = b.dataset.v; else payIn = b.dataset.v;
        paintLabel();
      })));
      $("#cur", el).onchange = paintLabel;
      const onWallet = () => { if (!alive(root)) return window.removeEventListener("wallet", onWallet); const t = $("#to", el); if (!t.value && window.wallet.address) t.value = window.wallet.address; };
      window.addEventListener("wallet", onWallet);

      let run = 0; // bumps on each new request so an old poll loop stops
      $("#go", el).onclick = (e) => busy(e.currentTarget, async (step) => {
        const err = $("#err", el), to = $("#to", el).value.trim();
        err.innerHTML = "";
        if (!ADDR.test(to)) { err.innerHTML = warn("Enter the Solana wallet address that should receive the payment."); return; }
        if (!$("#amt", el).value.trim()) { err.innerHTML = warn("Enter an amount."); return; }
        step(priceIn === "fiat" ? "Locking the rate…" : "Making…");
        let r;
        try {
          r = await post("/api/pay/request", { recipient: to, token: priceIn === "fiat" ? payIn : priceIn, fiat: priceIn === "fiat" ? $("#cur", el).value : null, amount: $("#amt", el).value.trim(), label: $("#lab", el).value, message: $("#msg", el).value });
        } catch (x) { if (alive(root)) err.innerHTML = warn(x.message); return; }
        if (alive(root)) show(r, ++run);
      });

      function show(r, id) {
        const out = $("#out", el), q = r.qr ? window.BC.qr(r.qr) : null;
        const fx = r.fiat;
        out.innerHTML = `<div class="card">
          <div class="card-h"><h2>Request</h2><span class="muted">${esc(r.label || "")}</span></div>
          ${q ? `<div class="pay-qr"></div>` : warn("This request is too long for a QR code. Share the link instead.", "warn")}
          <div class="big pay-amt">${esc(r.amount)} ${esc(r.token)}</div>
          ${fx ? `<p class="note" style="text-align:center;margin:0">${esc(fx.amount)} ${esc(fx.code)}, rate locked at 1 ${esc(r.token)} = ${esc(n(fx.perToken, 2))} ${esc(fx.code)}</p>` : ""}
          ${r.dropped.length ? `<p class="note" style="text-align:center">The QR code leaves out the ${esc(r.dropped.join(" and "))} so it fits. The link below has everything.</p>` : ""}
          <div class="sep"></div>
          ${kv("To", copyBtn(r.recipient))}${r.message ? kv("Note", esc(r.message)) : ""}${kv("Reference", copyBtn(r.reference))}
          ${fx ? kv("Rates from", esc(new Date(fx.ratesAt).toLocaleString())) : ""}
          <p class="pay-link">${esc(r.link)}</p>
          <div class="pay-acts"><button class="btn btn-ghost btn-sm" data-copy="${esc(r.link)}">${icon("copy")}Copy link</button>${q ? `<button class="btn btn-ghost btn-sm" data-dl>${icon("download")}Download QR</button>` : ""}</div>
          <div class="pay-st" data-st>${icon("loader", "spin")}<span>Waiting for payment…</span></div>
          <p class="note" style="margin-top:10px">Only a confirmed payment of at least ${esc(r.amount)} ${esc(r.token)} into this wallet, made with this request, shows as paid. Check your wallet too before you hand anything over.</p></div>`;
        if (q) {
          $(".pay-qr", out).append(draw(q, 8));
          $("[data-dl]", out).onclick = () => draw(q, Math.max(8, Math.floor(1024 / (q.size + 8)))).toBlob((b) => {
            if (!b) return B.toast("Couldn't make the image. Try again.", "err");
            const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "payment-request.png"; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }, "image/png");
        }
        poll(r, id, $("[data-st]", out));
      }

      async function poll(r, id, st) {
        const qs = `reference=${r.reference}&recipient=${r.recipient}&amount=${r.raw}${r.mint ? `&mint=${r.mint}` : ""}`;
        while (alive(root) && id === run) {
          await B.wait(POLL_MS);
          if (!alive(root) || id !== run) return;
          let s;
          try { s = await api(`/api/pay/status?${qs}`); } catch { st.innerHTML = `${icon("loader", "spin")}<span>Waiting for payment… (couldn't check just now, still trying)</span>`; continue; }
          if (!alive(root) || id !== run) return;
          if (s.status === "paid") {
            // One transaction can carry two references: never count the same payment for two requests.
            const seen = store.get("pay-sigs", {});
            if (seen[s.signature] && seen[s.signature] !== r.reference) { st.innerHTML = `${icon("circle-alert", "down")}<span class="down">That payment was already counted for another request. Still waiting…</span>`; continue; }
            seen[s.signature] = r.reference; store.set("pay-sigs", Object.fromEntries(Object.entries(seen).slice(-200)));
            st.innerHTML = `${icon("check", "up")}<span class="up">Paid: ${esc(fmt.units(s.received, r.decimals, r.decimals))} ${esc(r.token)} received.</span> <a href="${esc(solscan(s.signature))}" target="_blank" rel="noopener">View</a>`;
            B.toast("Payment received.", "ok");
            return;
          }
          st.innerHTML = s.status === "mismatch" ? `${icon("circle-alert", "down")}<span class="down">${s.reason === "toomany" ? "" : "Doesn't match: "}${esc(s.message)} Still waiting…</span>` : `${icon("loader", "spin")}<span>Waiting for payment…</span>`;
        }
      }
    },
  });
})();
