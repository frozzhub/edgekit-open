// Domain check (T20): age, first seen live, and phishing red flags for a website. Uses .ut-* styles from utilities.js.
(() => {
  const { $, esc, icon, api, alive, skeleton } = B;
  const VERDICT = {
    red: ["ut-risk", "shield-off", "Red flags", "Don't connect a wallet or type anything here."],
    yellow: ["ut-watch", "circle-alert", "Be careful", "Some things to check before you trust it."],
    green: ["ut-good", "shield-check", "Nothing found", "No red flags in what we checked. That isn't a guarantee."],
  };
  const LEVEL = { red: ["ut-risk", "Risk"], yellow: ["ut-watch", "Watch"], info: ["muted", "Note"] };
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Unknown");
  const age = (d) => d == null ? "" : d < 1 ? "today" : d < 60 ? `${d} day${d === 1 ? "" : "s"} ago` : d < 730 ? `${Math.round(d / 30.4)} months ago` : `${(d / 365.25).toFixed(1)} years ago`;
  const line = (label, value, sub) => `<div class="ut-line"><div class="ut-l1"><span>${esc(label)}</span><span class="ut-v num" title="${esc(value)}">${esc(value)}</span></div>${sub ? `<div class="note" style="margin-top:3px">${esc(sub)}</div>` : ""}</div>`;

  B.tool({
    id: "domain", group: "Token", title: "Domain check", desc: "Check a website before you connect a wallet", icon: "link", order: 15,
    async render(root, arg) {
      root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">Domain check</h1><p class="page-sub">How old a website is, how long it has been live, and any phishing signs on it. Check a link before you connect a wallet.</p>
        <div class="card"><div class="input-row"><input class="input" id="q" placeholder="example.com or a full link" autocomplete="off" spellcheck="false" inputmode="url" value="${esc(arg ? decodeURIComponent(arg) : "")}"><button class="btn" id="go">${icon("search")}Check</button></div></div><div id="res" style="margin-top:14px"></div></div>`;
      const q = $("#q", root), res = $("#res", root);
      const go = () => { const v = q.value.trim(); if (!v) { q.focus(); return; } const h = encodeURIComponent(v.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0].toLowerCase()); if (location.hash !== `#/domain/${h}`) location.hash = `#/domain/${h}`; else run(decodeURIComponent(h)); };
      $("#go", root).onclick = go;
      q.onkeydown = (e) => { if (e.key === "Enter") go(); };
      const run = async (d) => {
        res.innerHTML = `<div class="card">${skeleton(6)}<p class="note" style="margin-top:8px">Reading the registry, the archive and the site. This can take up to 30 seconds.</p></div>`;
        let r;
        try { r = await api(`/api/domain?d=${encodeURIComponent(d)}`); }
        catch (e) { if (alive(root)) { res.innerHTML = `<div class="notice">${icon("circle-alert")}<div>${esc(e.message)} <button class="btn btn-ghost btn-sm" data-retry>Try again</button></div></div>`; $("[data-retry]", res).onclick = () => run(d); } return; }
        if (!alive(root)) return;
        const [cls, ic, word, why] = VERDICT[r.verdict];
        const order = { red: 0, yellow: 1, info: 2 };
        const flags = [...r.flags].sort((a, b) => order[a.level] - order[b.level]);
        const reg = r.registration;
        res.innerHTML = `<div class="ut-stack">
          <div class="card"><div class="ut-head" style="margin-bottom:6px"><span class="${cls}" style="display:flex">${icon(ic)}</span><div><h2 class="${cls}">${word}</h2><div class="mono muted" style="font-size:13px;word-break:break-all">${esc(r.host)}</div></div></div><p class="note" style="margin:0">${why}</p></div>
          ${flags.length ? `<div class="card"><div class="card-h"><h3>What we found</h3></div>${flags.map((f) => `<div class="ut-line"><div class="ut-l1"><span style="font-weight:400">${esc(f.text)}</span><span class="ut-word ${LEVEL[f.level][0]}">${LEVEL[f.level][1]}</span></div></div>`).join("")}</div>` : ""}
          <div class="card"><div class="card-h"><h3>Domain</h3></div>
            ${line("Registered", reg ? date(reg.registered) : "Unknown", reg?.ageDays != null ? age(reg.ageDays) : "The registry didn't say.")}
            ${line("First seen live", r.firstSeen ? date(r.firstSeen) : "Never archived", r.firstSeen ? `${age(r.liveDays)}, the first copy in the Internet Archive` : "The Internet Archive has no copy, which is common for brand-new sites.")}
            ${reg?.registrar ? line("Registrar", reg.registrar) : ""}
            ${reg?.expires ? line("Expires", date(reg.expires)) : ""}
            ${r.dns.length ? line("Points to", r.dns.slice(0, 2).join(", ")) : ""}
          </div>
          ${r.site.finalUrl ? `<div class="card"><div class="card-h"><h3>The site</h3></div>
            ${r.site.title ? line("Title", r.site.title) : ""}
            ${line("Opens at", r.site.finalUrl, r.site.redirects.length ? `After ${r.site.redirects.length} redirect${r.site.redirects.length === 1 ? "" : "s"} from ${r.site.redirects[0]}` : "")}
            ${line("Links / scripts", `${r.site.links} / ${r.site.scripts}`, "Linked sites and loaded code we checked against the blocklists.")}
          </div>` : ""}
          <p class="note">Checked ${esc(new Date(r.checkedAt).toLocaleTimeString())}: the domain registry (RDAP), the Internet Archive, DNS, Phantom's blocklist, ScamSniffer's database and the site's own page and code. A scan, not a guarantee: a site can turn bad after we look.</p>
        </div>`;
      };
      if (arg) run(decodeURIComponent(arg)); else q.focus();
    },
  });
})();
