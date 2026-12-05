// Wallet safety (T24): Address poisoning and NFT check. Read-only, from /api/walletscan/*. Uses .ut-* styles from utilities.js.
(() => {
  const { $, esc, icon, api, alive, skeleton, toast, fmt } = B;
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  document.head.insertAdjacentHTML("beforeend", `<style>
    .ws-form{display:flex;gap:8px;flex-wrap:wrap}.ws-form .input{flex:1 1 200px;min-width:0}
    .ws-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;padding:12px 0;border-bottom:1px solid var(--line)}
    .ws-pair:last-child{border-bottom:0}
    .ws-addr{min-width:0}.ws-addr .label{display:block;font-size:12px;color:var(--faint);margin-bottom:3px}
    .ws-addr .mono{font-size:12.5px;word-break:break-all;line-height:1.5}
    .ws-addr mark{background:none;color:var(--down);font-weight:600;text-decoration:underline}
    .ws-meta{grid-column:1/-1;font-size:12px;color:var(--dim)}
    .ws-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:3px}
    .ws-tag{font-size:11.5px;padding:1px 6px;border-radius:5px;background:var(--g1);color:var(--soft)}
    .ws-tag.bad{color:var(--down)}
    .ws-item{padding:6px 0;border-bottom:1px solid var(--line);font-size:13px}.ws-item:last-child{border-bottom:0}
    .ws-item .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    details.ws-g{border-bottom:1px solid var(--line)}details.ws-g:last-child{border-bottom:0}
    details.ws-g summary{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:10px 0;cursor:pointer;list-style:none}
    details.ws-g summary::-webkit-details-marker{display:none}
    details.ws-g summary .row-main{min-width:0}
    .ws-list{padding:0 0 10px}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div data-body></div></div>`; return $("[data-body]", root); };
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "Unknown");
  function form(el, { value, button, id }) {
    el.innerHTML = `<div class="card"><div class="ws-form"><input class="input mono" data-a placeholder="Wallet address" autocomplete="off" spellcheck="false" value="${esc(value)}"><button class="btn" data-go>${icon("search")}${esc(button)}</button></div></div><div data-out class="ut-stack" style="margin-top:14px"></div>`;
    const inp = $("[data-a]", el);
    const go = () => { const a = inp.value.trim(); if (!ADDR.test(a)) return toast("That isn't a valid wallet address.", "err"); location.hash = `#/${id}/${a}`; };
    $("[data-go]", el).onclick = go; inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
    return $("[data-out]", el);
  }
  async function load(root, out, path, wait, paint) {
    out.innerHTML = `<div class="card">${skeleton(5)}<p class="note" style="margin-top:8px">${esc(wait)}</p></div>`;
    let d;
    try { d = await api(path); }
    catch (e) { if (alive(root)) { out.innerHTML = `<div class="notice">${icon("circle-alert")}<div>${esc(e.message)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`; $("[data-retry]", out).onclick = () => load(root, out, path, wait, paint); } return; }
    if (alive(root)) paint(d);
  }
  const start = (arg) => (ADDR.test(arg || "") ? arg : window.wallet?.address || "");

  // First 4 and last 4 match by definition; mark the middle characters that differ from the other address.
  function marked(a, b) {
    const mid = [...a.slice(4, -4)].map((c, i) => (c === b[i + 4] && a.length === b.length ? esc(c) : `<mark>${esc(c)}</mark>`)).join("");
    return `${esc(a.slice(0, 4))}${mid}${esc(a.slice(-4))}`;
  }

  B.tool({
    id: "address-poisoning", group: "Wallets", title: "Address poisoning", desc: "Find look-alike addresses planted in a wallet's history", icon: "fingerprint", order: 70,
    render(root, arg) {
      const el = page(root, "Address poisoning", "Scammers make addresses that start and end like ones you've sent to, then send you dust so they show up in your history. This finds them.");
      const out = form(el, { value: start(arg), button: "Check", id: "address-poisoning" });
      const rule = `<div class="notice">${icon("circle-alert")}<div>Never copy an address from your history. Copy it from the person or app you're paying, and check every character, not just the start and end.</div></div>`;
      if (!ADDR.test(arg || "")) { out.innerHTML = rule; return; }
      load(root, out, `/api/walletscan/poison?address=${arg}`, "Reading up to 300 transactions. This can take up to 30 seconds.", (d) => {
        const scope = `Checked this wallet's last ${d.scanned} transaction${d.scanned === 1 ? "" : "s"}${d.from ? `, back to ${day(d.from)}` : ""}. Older ones aren't checked.`;
        const pairs = d.lookalikes.map((p) => {
          const what = [p.zero && `${p.zero} zero-value`, p.dust && `${p.dust} dust`].filter(Boolean).join(", ");
          return `<div class="ws-pair">
            <div class="ws-addr"><span class="label">You sent to</span><div class="mono">${esc(p.real)}</div></div>
            <div class="ws-addr"><span class="label ut-risk">Look-alike</span><div class="mono">${marked(p.fake, p.real)}</div></div>
            <div class="ws-meta">${p.count} transfer${p.count === 1 ? "" : "s"} with the look-alike${what ? ` (${what})` : ""}, last ${day(p.last)}.${p.alsoSent ? ` <span class="ut-risk">You also sent value to this one. Check it's really yours.</span>` : ""}</div></div>`;
        }).join("");
        const sent = d.sent.slice(0, 20).map((s) => `<div class="ut-line"><div class="ut-l1"><span class="mono" style="font-weight:400;font-size:12.5px;min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(s.address)}</span><span class="ut-v num muted">${s.count}×</span></div></div>`).join("");
        out.innerHTML = `
          <div class="card"><div class="ut-head" style="margin-bottom:6px"><span class="${pairs ? "ut-risk" : "ut-good"}" style="display:flex">${icon(pairs ? "shield-off" : "shield-check")}</span><div><h2 class="${pairs ? "ut-risk" : "ut-good"}">${pairs ? `${d.lookalikes.length} look-alike${d.lookalikes.length === 1 ? "" : "s"} found` : "No look-alikes found"}</h2><div class="mono muted" style="font-size:13px;word-break:break-all">${esc(d.address)}</div></div></div><p class="note" style="margin:0">${esc(scope)}</p></div>
          ${pairs ? `<div class="card"><div class="card-h"><h3>Look-alikes</h3><span class="note">Different characters marked</span></div>${pairs}</div>` : ""}
          ${rule}
          ${sent ? `<div class="card"><div class="card-h"><h3>Addresses it really sent to</h3><span class="muted num">${d.sentCount}</span></div>${sent}${d.sentCount > 20 ? `<p class="note" style="margin-top:8px">Showing the 20 most recent.</p>` : ""}</div>` : `<div class="card"><div class="empty">No transfers out in this window.</div></div>`}`;
      });
    },
  });

  const FLAG = { link: "Has a link", words: "Says claim, reward or visit", unverified: "Unverified collection", compressed: "Compressed, no collection" };
  B.tool({
    id: "nft-check", group: "Wallets", title: "NFT check", desc: "A wallet's NFTs by collection, with scam airdrops flagged", icon: "image", order: 80,
    render(root, arg) {
      const el = page(root, "NFT check", "A wallet's NFTs and compressed NFTs by collection, with likely scam airdrops flagged. Never open links or sign anything a scam NFT asks for.");
      const out = form(el, { value: start(arg), button: "Check", id: "nft-check" });
      if (!ADDR.test(arg || "")) return;
      load(root, out, `/api/walletscan/nfts?address=${arg}`, "Reading this wallet's NFTs.", (d) => {
        if (!d.total) { out.innerHTML = `<div class="card"><div class="empty">This wallet holds no NFTs.</div></div>`; return; }
        const item = (n) => `<div class="ws-item"><div class="n">${esc(n.name || fmt.short(n.id))}</div><div class="ws-tags">${n.compressed ? `<span class="ws-tag">Compressed</span>` : ""}${n.flags.filter((f) => f !== "unverified").map((f) => `<span class="ws-tag bad">${FLAG[f]}</span>`).join("")}${B.copyBtn(n.id)}</div></div>`;
        const group = (g) => `<details class="ws-g"${g.scams && d.groups.length < 6 ? " open" : ""}><summary><div class="row-main"><div class="row-name">${esc(g.verified ? g.name || fmt.short(g.collection) : "No verified collection")}</div>
            <div class="row-sub">${g.count} NFT${g.count === 1 ? "" : "s"}${g.compressed ? ` · ${g.compressed} compressed` : ""}${g.verified ? "" : " · unverified"}</div></div>
            <span class="num ${g.scams ? "ut-risk" : "muted"}">${g.scams ? `${g.scams} likely scam${g.scams === 1 ? "" : "s"}` : "No flags"}</span></summary>
            <div class="ws-list">${g.items.slice(0, 100).map(item).join("")}${g.items.length > 100 ? `<p class="note">Showing 100 of ${g.items.length}.</p>` : ""}</div></details>`;
        out.innerHTML = `
          <div class="card"><div class="ut-head" style="margin-bottom:6px"><span class="${d.scams ? "ut-risk" : "ut-good"}" style="display:flex">${icon(d.scams ? "shield-off" : "shield-check")}</span><div><h2 class="${d.scams ? "ut-risk" : "ut-good"}">${d.scams ? `${d.scams} likely scam${d.scams === 1 ? "" : "s"}` : "No likely scams"}</h2><div class="muted num" style="font-size:13px">${d.total} NFT${d.total === 1 ? "" : "s"} in ${d.groups.length} group${d.groups.length === 1 ? "" : "s"}</div></div></div>
            <p class="note" style="margin:0">Flagged when the name or description has a link or says claim, reward or visit, or it's compressed with no verified collection. A guess from what the NFT says, not a guarantee. Floor values aren't shown: we have no free source for them.${d.capped ? ` Only the first ${d.max} are read.` : ""}</p></div>
          ${d.scams ? `<div class="notice">${icon("circle-alert")}<div>Don't visit links in scam NFTs or connect your wallet to them. Leaving them in your wallet is safe.</div></div>` : ""}
          <div class="card"><div class="card-h"><h3>Collections</h3><span class="muted num">${d.groups.length}</span></div>${d.groups.map(group).join("")}</div>`;
      });
    },
  });
})();
