// Privacy check and Rings activity (T29). Read-only, from /api/privacy/*. Uses .ut-* styles from utilities.js.
(() => {
  const { $, esc, icon, api, alive, skeleton, toast, fmt, copyBtn } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  // RingScan links come from the server (RINGSCAN_URL); none when it isn't set.
  const rsLink = (base, path = "") => base ? `<a class="note" href="${esc(base + path)}" target="_blank" rel="noopener">RingScan ${icon("external-link")}</a>` : "";

  document.head.insertAdjacentHTML("beforeend", `<style>
    .pv-tip{display:flex;gap:8px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13.5px;line-height:1.5}.pv-tip:last-child{border-bottom:0}
    .pv-tip .i{flex:none;margin-top:2px;color:var(--soft)}
    .pv-bars{display:grid;grid-template-columns:repeat(24,1fr);gap:2px;align-items:end;height:64px;margin-top:6px}
    .pv-bars span{background:var(--soft);border-radius:2px 2px 0 0;min-height:2px;opacity:.55}.pv-bars span.top{opacity:1}
    .pv-axis{display:flex;justify-content:space-between;font-size:11px;color:var(--faint);margin-top:4px}
    .pv-band{display:grid;grid-template-columns:minmax(0,1fr) 60px 60px;gap:8px;padding:5px 0;font-size:13px;border-bottom:1px solid var(--line)}.pv-band:last-child{border-bottom:0}
    .pv-band.best{color:var(--up)} .pv-band .num{text-align:right}
    .pv-addr{font-size:12.5px;min-width:0;overflow:hidden;text-overflow:ellipsis}
    .ut-l1>.tag.pv-n{width:auto;min-width:54px}
    .pv-who{display:inline-flex;gap:6px;align-items:center;min-width:0;max-width:100%}.pv-who b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pv-who .addr{flex:none}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div data-body></div></div>`; return $("[data-body]", root); };
  const when = (t) => (t ? new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Unknown");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const short = (a) => `<span class="mono pv-addr" title="${esc(a)}">${esc(fmt.short(a))}</span>`;
  const amt = (n) => (n == null ? "Unknown" : n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 4 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 3 }));
  // Band b counts moves from 10^b up to 10^(b+1).
  const band = (b) => `${amt(10 ** b)} to ${amt(10 ** (b + 1))}`;
  const err = (out, msg, retry) => { out.innerHTML = `<div class="notice err">${icon("circle-alert")}<div>${esc(msg)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`; $("[data-retry]", out).onclick = retry; };
  const LEVEL = { risk: ["err", "Risk"], watch: ["warn", "Watch"], good: ["ok", "Good"] };
  // A level tag, or an empty slot of the same width so values in one card line up.
  const tag = (lv) => (lv ? `<span class="tag ${LEVEL[lv][0]}">${LEVEL[lv][1]}</span>` : `<span class="ut-slot"></span>`);
  const line = (label, value, why, cls = "", end = "") => `<div class="ut-line"><div class="ut-l1"><span>${esc(label)}</span><span class="ut-v ${cls}">${value}</span>${end}</div>${why ? `<div class="ut-why">${why}</div>` : ""}</div>`;
  const who = (label, a) => `<span class="pv-who">${label ? `<b>${esc(label)}</b>` : ""}${copyBtn(a)}</span>`;

  B.tool({
    id: "privacy-check", group: "Privacy", title: "Privacy check", desc: "How easy it is to tie a wallet to you or to its Rings moves", icon: "eye-off", order: 60,
    render(root, arg) {
      const el = page(root, "Privacy check", "One wallet in: whether its Privacy Rings moves can be matched, and what public data ties it to a person. Read-only.");
      el.innerHTML = `<div class="card"><div class="input-row"><input class="input mono" data-a placeholder="Wallet address" aria-label="Wallet address" autocomplete="off" spellcheck="false" value="${esc(ADDR.test(arg || "") ? arg : window.wallet?.address || "")}"><button class="btn" data-go>${icon("shield-check")}Check wallet</button></div></div><div data-out class="ut-col" style="margin-top:14px"></div>`;
      const inp = $("[data-a]", el), out = $("[data-out]", el);
      const go = () => { const a = inp.value.trim(); if (!ADDR.test(a)) return toast("That isn't a valid wallet address.", "err"); location.hash === `#/privacy-check/${a}` ? B.render() : (location.hash = `#/privacy-check/${a}`); };
      $("[data-go]", el).onclick = go; inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
      if (!ADDR.test(arg || "")) return;
      const load = async () => {
        out.innerHTML = `<div class="card">${skeleton(5)}<p class="note" style="margin-top:8px">Reading RingScan and this wallet's public history. This can take up to 30 seconds.</p></div>`;
        let d;
        try { d = await api(`/api/privacy/check?address=${arg}`); } catch (e) { if (alive(root)) err(out, e.message, load); return; }
        if (alive(root)) paint(out, d);
      };
      load();
    },
  });

  function paint(out, d) {
    const r = d.rings, f = d.funder;
    const bad = [
      r.up && r.score >= 50 && `Its Rings moves can be matched (${r.score}/100).`,
      f?.label?.exchange && `First funded from ${f.label.name}, an exchange.`,
      d.name && `${d.name.name || "A .sol name"} is set as its name.`,
    ].filter(Boolean);
    const caveat = "From public data only: an exchange or RPC provider can see more.";
    // Parts that couldn't be read at all, so "nothing ties it to you" isn't claimed on missing data.
    const gaps = d.nameError || d.counterparties == null;
    const [cls, ic, h, p] = bad.length ? ["err", "shield-off", "This wallet can be tied to you", [...bad, !r.up && "RingScan isn't answering, so the Rings part wasn't checked.", caveat]]
      : !r.up && d.nameError && d.counterparties == null ? ["warn", "circle-alert", "Couldn't check this wallet right now", ["RingScan and the wallet's history didn't answer. Try again in a minute."]]
      : gaps ? ["warn", "circle-alert", "Only partly checked", [!r.up && "RingScan isn't answering, so the Rings part wasn't checked.", r.up && r.score != null && `The best Rings deposit and withdrawal pair scores ${r.score}/100.`, "Some public data couldn't be read right now, so this may miss something. Try again in a minute.", caveat]]
      : !r.up ? ["warn", "circle-alert", "Rings part not checked", ["RingScan isn't answering right now. Nothing else we read ties this wallet to you.", caveat]]
      : r.score != null ? ["warn", "circle-alert", "Some Rings moves could be matched", [`The best deposit and withdrawal pair scores ${r.score}/100. Nothing else we read ties this wallet to you.`, caveat]]
      : ["ok", "shield-check", "Nothing obvious ties this wallet to you", [caveat]];
    const head = `<div class="verdict ${cls}">${icon(ic)}<div><h3>${h}</h3><p>${p.filter(Boolean).map(esc).join(" ")}</p></div></div>`;

    let rings = "";
    if (r.up && !r.count) rings = `<div class="card"><div class="card-h"><h3>Privacy Rings</h3></div><p class="note" style="margin:0">No Rings activity for this wallet.</p></div>`;
    else if (r.up) {
      const links = r.links.map((l) => `<div class="ut-line"><div class="ut-l1"><span>${short(l.depositor)} ${icon("arrow-right")} ${short(l.receiver)}</span><span class="tag pv-n ${l.score >= 50 ? "err" : "warn"}">${l.score}/100</span></div><div class="ut-why">${esc(amt(l.deposited))} in, ${esc(amt(l.withdrawn))} out. ${esc(l.reasons.join(", ").replace(/^./, (c) => c.toUpperCase()))}.</div></div>`).join("");
      rings = `<div class="card"><div class="card-h"><h3>Privacy Rings</h3>${rsLink(d.ringscan, "/#/" + d.address)}</div>
        ${line("Linkability", r.score == null ? "No pair found" : `${r.score}/100`, r.score == null ? "No deposit and later withdrawal of a matching size by another wallet within a day." : "How strongly the best-matching deposit and withdrawal tie two wallets: few same-size deposits and a fast withdrawal score high.", "num", tag(r.score == null ? "good" : r.score >= 50 ? "risk" : "watch"))}
        ${line("Moves", `${r.deposits} in · ${r.withdrawals} out · ${r.private} private`, "", "num", tag())}
        ${links ? `<div class="sep"></div><div class="note" style="margin-bottom:2px">Possible links</div>${links}` : ""}</div>`;
    }

    const funder = f?.found
      ? line("First funder", who(f.label?.name, f.address), `Sent its first SOL ${esc(when(f.time))}.${f.label ? ` Label from ${esc(f.label.source)}.` : " Not a wallet we have a label for."}`, "", tag(f.label?.exchange ? "risk" : null))
      : line("First funder", "Unknown", esc(f?.reason || ""), "", tag());
    const name = d.nameError ? line(".sol name", "Unknown", "Couldn't read SNS right now.", "", tag())
      : d.name ? line(".sol name", `<b>${esc(d.name.name || "a subdomain")}</b>`, d.name.owned ? "Set as this wallet's primary name: anyone who sees the wallet sees the name." : "Set as this wallet's primary name. The name is wrapped or held elsewhere, but still shows on explorers.", "", tag("risk"))
      : line(".sol name", "None", "No primary .sol name points at this wallet.", "", tag("good"));
    const cps = d.counterparties == null ? line("Who it moves funds with", "Unknown", "Couldn't read recent transfers right now.", "", tag())
      : !d.counterparties.length ? line("Who it moves funds with", "No regular contacts", `No wallet appears twice in its last ${plural(d.counterpartiesScanned, "transfer")}.`, "", tag("good"))
      : line("Who it moves funds with", "", `Wallets seen 2 or more times in its last ${plural(d.counterpartiesScanned, "transfer")}.`, "", tag()) +
        d.counterparties.map((c) => `<div class="ut-line"><div class="ut-l1"><span>${who(c.label?.name, c.address)}</span><span class="ut-v num muted" style="flex:none">${c.sent} out · ${c.received} in</span></div></div>`).join("");

    const tips = d.advice.length ? `<div class="card"><div class="card-h"><h3>What to do</h3></div>${d.advice.map((t) => `<div class="pv-tip">${icon("lightbulb")}<div>${esc(t)}</div></div>`).join("")}</div>` : "";
    out.innerHTML = `${head}${rings}<div class="card"><div class="card-h"><h3>What ties it to a person</h3></div>${funder}${name}${cps}</div>${tips}`;
  }

  B.tool({
    id: "rings-activity", group: "Privacy", title: "Rings activity", desc: "When and what size moves blend in on Privacy Rings", icon: "activity", order: 70,
    render(root) {
      const el = page(root, "Rings activity", "The last 24 hours on Privacy Rings: how busy it is, which coins are in it and the sizes people move. Moving with the crowd makes your moves harder to match.");
      const load = async () => {
        el.innerHTML = `<div class="card">${skeleton(6)}</div>`;
        let d;
        try { d = await api("/api/privacy/rings"); } catch (e) { if (alive(root)) err(el, e.message, load); return; }
        if (!alive(root)) return;
        const day = d.day || {}, max = Math.max(1, ...d.hours.map((h) => h.n));
        const busy = d.hours.slice().sort((a, b) => b.n - a.n).slice(0, 3).filter((h) => h.n > 0).map((h) => h.h);
        const bars = d.hours.map((h) => `<span class="${busy.includes(h.h) ? "top" : ""}" style="height:${Math.round((h.n / max) * 100)}%" title="${h.h}:00 UTC: ${h.n}"></span>`).join("");
        const top = d.top.map((t) => `<div class="ut-line"><div class="ut-l1"><span>${esc(t.symbol || fmt.short(t.mint))}</span><span class="ut-v num">${fmt.usd(t.usd)}</span></div></div>`).join("");
        const bands = d.bands.map((b) => `<div class="card"><div class="card-h"><h3>${esc(b.symbol)} sizes</h3><span class="note">${b.crowd.day == null ? "" : `${plural(b.crowd.day, "wallet")} deposited today`}</span></div>
          <div class="pv-band note"><span>Size</span><span class="num">In</span><span class="num">Out</span></div>
          ${b.rows.map((r) => `<div class="pv-band ${r.band === b.best ? "best" : ""}"><span>${esc(band(r.band))} ${esc(b.symbol)}</span><span class="num">${r.deposit}</span><span class="num">${r.withdraw}</span></div>`).join("")}
          ${b.best != null ? `<p class="note" style="margin:8px 0 0">Busiest size: ${esc(band(b.best))} ${esc(b.symbol)}. A size few people use is easy to match.</p>` : ""}</div>`).join("");
        el.innerHTML = `<div class="ut-col">
          <div class="card"><div class="card-h"><h3>Last 24 hours</h3>${rsLink(d.ringscan)}</div>
            ${line("Deposits", String(day.deposit ?? 0), "", "num")}${line("Withdrawals", String(day.withdraw ?? 0), "", "num")}${line("Private transfers", String(day.private ?? 0), "", "num")}${line("Wallets", d.wallets == null ? "Unknown" : String(d.wallets), "", "num")}</div>
          <div class="card"><div class="card-h"><h3>Deposits and withdrawals by hour</h3><span class="note">UTC</span></div><div class="pv-bars">${bars}</div><div class="pv-axis"><span>0:00</span><span>12:00</span><span>23:00</span></div>
            ${busy.length ? `<p class="note" style="margin:8px 0 0">Busiest: ${busy.map((h) => `${h}:00`).join(", ")} UTC. More moves in the same hour means more to hide among.</p>` : ""}</div>
          ${top ? `<div class="card"><div class="card-h"><h3>Top coins in the ring</h3><span class="note">Held now</span></div>${top}</div>` : ""}
          ${bands}
          <div class="card"><div class="card-h"><h3>How moves get linked</h3></div>
            <div class="pv-tip">${icon("lightbulb")}<div>Withdrawing the same amount you deposited links the two: change the amount and split it.</div></div>
            <div class="pv-tip">${icon("lightbulb")}<div>Fast in-and-out links wallets: wait hours, not minutes, and move in a busy hour.</div></div>
            <div class="pv-tip">${icon("lightbulb")}<div>Round amounts are common, which helps, but only in a busy size. A rare size stands out even when round.</div></div></div>
        </div>`;
      };
      load();
    },
  });
})();
