// Website builder (T21, from Ship It): describe a site, we build it, change it with more prompts, put it live at /s/<name>.
// The edit key for each site stays in this browser (localStorage "mySites").
(() => {
  const { $, esc, icon, api, post, alive } = B;
  const KEY = "mySites";
  const STYLES = [["", "Let it pick"], ["Mascot poster", "Mascot poster"], ["Sticker cartoon", "Sticker cartoon"], ["Neo-brutalist", "Brutalist"], ["Terminal", "Terminal"], ["Pixel arcade", "Pixel"], ["Cinematic premium", "Cinematic"]];
  const EXPECT = 22_000; // typical page length in characters, for the progress bar
  if (!document.getElementById("st-css")) document.head.insertAdjacentHTML("beforeend", `<style id="st-css">
    .st-grid{display:grid;grid-template-columns:minmax(0,360px) minmax(0,1fr);gap:16px;align-items:start}
    @media (max-width:1000px){.st-grid{grid-template-columns:minmax(0,1fr)}.st-grid>#stMain{order:-1}.st-none{display:none}}
    .st-frame{position:relative;border-radius:10px;overflow:hidden;box-shadow:inset 0 0 0 1px var(--line);background:var(--g1);aspect-ratio:4/5;max-height:78vh;width:100%}
    .st-frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff}
    .st-frame .empty{position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:24px}
    .st-bar{height:4px;border-radius:2px;background:var(--g2);overflow:hidden;margin:10px 0 6px}.st-bar i{display:block;height:100%;background:var(--accent);width:0;transition:width .4s}
    .st-view{display:flex;gap:6px;margin-bottom:8px;align-items:center}.st-view .grow{flex:1}
    .st-frame.phone{max-width:390px;margin:0 auto;aspect-ratio:390/760}
    .st-stack{display:flex;flex-direction:column;gap:14px}
    .st-live{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
    .st-url{display:inline-flex;align-items:center;min-height:32px;min-width:0;font-size:13px;overflow-wrap:anywhere;text-decoration:underline;text-decoration-color:var(--line2);text-underline-offset:3px}
    .st-url:hover{text-decoration-color:currentColor}
    .st-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.st-acts .st-down{color:var(--red)}
    .st-slug{display:flex;align-items:center;gap:0}.st-slug span{font:13px var(--mono);color:var(--soft);padding:0 8px 0 0;white-space:nowrap}
    .st-v{padding:9px 0;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:flex-start}.st-v:last-child{border-bottom:0}
    .st-v .row-main{min-width:0;flex:1}.st-v .note{margin-top:2px}
    .st-v .tag{flex:none}
  </style>`);

  const mine = () => B.store.get(KEY, []);
  const remember = (s) => { const l = mine().filter((x) => x.id !== s.id); l.unshift(s); B.store.set(KEY, l.slice(0, 30)); };
  const keyOf = (id) => mine().find((x) => x.id === id)?.key;
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

  // POST that answers with Server-Sent Events. onEvent(name, data) per event.
  async function stream(path, b, onEvent) {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    if (!r.ok || !/event-stream/.test(r.headers.get("content-type") || "")) { let m = "Something went wrong. Try again."; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
    const rd = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = chunk.match(/^event: (.+)$/m)?.[1], data = chunk.match(/^data: (.+)$/m)?.[1];
        if (ev && data) onEvent(ev, JSON.parse(data));
      }
    }
  }

  B.tool({
    id: "site", group: "Create", title: "Website", desc: "Build a coin or project site from one prompt and put it live", icon: "globe", order: 5,
    async render(root, id) {
      const list = mine();
      root.innerHTML = `<h1 class="page-h">Website</h1><p class="page-sub">Describe the site. An AI model builds it in about a minute, you change it with more prompts, then put it live on edgekit with one click.</p>
        <div class="st-grid"><div class="st-stack" id="stSide"></div><div id="stMain"></div></div>`;
      const side = $("#stSide", root), main = $("#stMain", root);
      const st = { id: id && keyOf(id) ? id : null, site: null, versions: [], view: "desk", building: false };

      const frame = (msg) => `<div class="st-view"><div class="chips grow" id="vw"><button class="chip ${st.view === "desk" ? "on" : ""}" data-v="desk">Desktop</button><button class="chip ${st.view === "phone" ? "on" : ""}" data-v="phone">Phone</button></div>${st.site?.previewUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(st.site.previewUrl)}" target="_blank" rel="noopener">${icon("external-link")}Open</a>` : ""}</div>
        <div class="st-frame ${st.view === "phone" ? "phone" : ""}">${st.site?.previewUrl && !msg ? `<iframe title="Site preview" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="${esc(st.site.previewUrl)}?v=${st.site.version}"></iframe>` : `<div class="empty">${msg || "Your site shows here."}</div>`}</div>`;
      const paintMain = (msg) => {
        main.innerHTML = frame(msg);
        main.classList.toggle("st-none", !st.site?.previewUrl && !msg); // phones: no empty box above the form
        main.querySelectorAll("#vw [data-v]").forEach((b) => (b.onclick = () => { st.view = b.dataset.v; paintMain(); }));
      };

      const notice = () => { const e = st.error; st.error = null; return e ? `<div class="notice err">${icon("circle-alert")}<div>${esc(e)}</div></div>` : ""; };
      const paintNew = (draft = {}) => {
        side.innerHTML = `${notice()}<div class="card">
          <div class="field"><label for="stCoin">Coin address (optional)</label><input class="input mono" id="stCoin" placeholder="Leave empty for a project site" autocomplete="off" spellcheck="false" value="${esc(draft.mint || "")}"><div class="note" style="margin-top:4px">With a coin, the site gets a Buy button, live chart, price and a copyable CA.</div></div>
          <div class="field"><label for="stPrompt">Describe it</label><textarea class="input" id="stPrompt" maxlength="2000" rows="6" placeholder="A loud sky-blue site for a dog in a knitted hat. Lowercase jokes, a big mascot, links to our X and Telegram.">${esc(draft.prompt || "")}</textarea></div>
          <div class="field"><label>Style</label><div class="chips" id="stStyle">${STYLES.map(([v, l]) => `<button class="chip ${v === (draft.style || "") ? "on" : ""}" data-v="${esc(v)}">${esc(l)}</button>`).join("")}</div></div>
          <button class="btn btn-wide" id="stGo">${icon("wand-sparkles")}Build the site</button>
          <p class="note" style="margin:10px 0 0">Your brief goes to an AI model on our server. Sites can't ask for wallets or seed phrases: we block that code.</p></div>
          ${list.length ? `<div class="card"><div class="card-h"><h3>Your sites</h3></div><div class="rows">${list.map((s) => `<a class="row ut-row" href="#/site/${esc(s.id)}"><div class="row-main"><div class="row-name">${esc(s.name || "Untitled site")}</div><div class="row-sub">${s.slug ? `Live at /s/${esc(s.slug)}` : "Not live"}</div></div></a>`).join("")}</div></div>` : ""}`;
        $("#stStyle", side).querySelectorAll("button").forEach((b) => (b.onclick = () => { $("#stStyle", side).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); }));
        $("#stGo", side).onclick = () => {
          const prompt = $("#stPrompt", side).value.trim(), mint = $("#stCoin", side).value.trim(), style = $("#stStyle .on", side)?.dataset.v;
          if (prompt.length < 8) { B.toast("Describe the site in a sentence or two.", "err"); return $("#stPrompt", side).focus(); }
          if (mint && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { B.toast("That isn't a coin address.", "err"); return; }
          run({ prompt: style ? `${prompt}\n\nStyle: ${style}.` : prompt, mint: mint || undefined }, prompt.slice(0, 40), { prompt, mint, style });
        };
        paintMain();
      };

      const paintSite = () => {
        const s = st.site, pubOn = !s.liveUrl || s.publishedVersion !== s.version;
        // One primary button: publishing while there is something to put live, otherwise the edit.
        side.innerHTML = `${notice()}<div class="card">
            <div class="field"><label for="stEdit">Change something</label><textarea class="input" id="stEdit" maxlength="2000" rows="4" placeholder="Make the hero bigger and add a roadmap section with three phases."></textarea></div>
            <button class="btn btn-wide${pubOn ? " btn-ghost" : ""}" id="stEditGo">${icon("wand-sparkles")}Apply change</button>
            ${s.summary?.length ? `<div class="note" style="margin-top:10px">Last build: ${s.summary.map(esc).join(" · ")}</div>` : ""}</div>
          <div class="card"><div class="card-h"><h3>${s.liveUrl ? "Live" : "Put it live"}</h3>${s.liveUrl ? (s.publishedVersion !== s.version ? `<span class="tag warn">Version ${s.publishedVersion} is live</span>` : `<span class="tag ok">${icon("check")}Version ${s.version} is live</span>`) : ""}</div>
            ${s.liveUrl ? `<div class="st-live"><a class="mono st-url" href="${esc(s.liveUrl)}" target="_blank" rel="noopener">${esc(s.liveUrl.replace(/^https?:\/\//, ""))}</a></div>
              ${s.publishedVersion !== s.version ? `<p class="note">Your latest is version ${s.version}. Put it live to replace version ${s.publishedVersion}.</p>` : ""}
              <div class="st-acts">${s.publishedVersion !== s.version ? `<button class="btn btn-sm" id="stPub">${icon("upload")}Put version ${s.version} live</button>` : ""}<button class="btn btn-ghost btn-sm" data-copy="${esc(s.liveUrl)}">${icon("copy")}Copy link</button><button class="btn btn-ghost btn-sm st-down" id="stUnpub">Take it down</button></div>`
            : `<div class="field"><label for="stSlug">Link</label><div class="st-slug"><span>${esc(location.host)}/s/</span><input class="input mono" id="stSlug" maxlength="32" value="${esc(s.slug || (s.coin?.symbol || "").toLowerCase().replace(/[^a-z0-9-]/g, ""))}" placeholder="yourname"></div></div>
              <button class="btn btn-wide" id="stPub">${icon("upload")}Put it live</button>`}
          </div>
          <div class="card"><div class="card-h"><h3>Versions</h3></div>${st.versions.map((v) => `<div class="st-v"><span class="tag num">v${v.version}</span><div class="row-main"><div>${esc(v.prompt)}</div><div class="note">${ago(v.createdAt)}</div></div>${v.live ? `<span class="tag ok">Live</span>` : ""}${v.current ? `<span class="tag">Current</span>` : `<button class="btn btn-ghost btn-sm" data-restore="${v.version}">Restore</button>`}</div>`).join("")}</div>
          <div><a class="btn btn-ghost btn-sm" href="#/site/new">${icon("plus")}Build another site</a></div>`;
        $("#stEditGo", side).onclick = () => { const p = $("#stEdit", side).value.trim(); if (p.length < 4) return $("#stEdit", side).focus(); run({ prompt: p, id: st.id, key: keyOf(st.id), mode: "edit" }); };
        const pub = $("#stPub", side);
        if (pub) pub.onclick = () => act(pub, "/api/sites/publish", { slug: $("#stSlug", side)?.value.trim().toLowerCase() || s.slug }, "Your site is live.");
        const slug = $("#stSlug", side);
        if (slug) slug.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) pub.click(); };
        const un = $("#stUnpub", side);
        if (un) un.onclick = async () => { if (await B.confirm({ title: "Take the site down?", body: "The link stops working until you put it live again.", ok: "Take it down", danger: true })) act(un, "/api/sites/unpublish", {}, "Taken down."); };
        side.querySelectorAll("[data-restore]").forEach((b) => (b.onclick = () => act(b, "/api/sites/restore", { version: +b.dataset.restore }, "Restored as a new version.")));
        paintMain();
      };

      const apply = (r) => {
        st.site = r.site; st.versions = r.versions || st.versions;
        const m = mine().find((x) => x.id === st.id);
        if (m) remember({ ...m, slug: r.site.liveUrl ? r.site.slug : null });
      };
      async function act(btn, path, extra, done) {
        btn.disabled = true;
        try { apply(await post(path, { id: st.id, key: keyOf(st.id), ...extra })); if (alive(root)) { paintSite(); B.toast(done, "ok"); } }
        catch (e) { B.toast(e.message, "err"); btn.disabled = false; }
      }
      async function load() {
        paintMain("Loading…");
        try { apply(await post("/api/sites/mine", { id: st.id, key: keyOf(st.id) })); if (alive(root)) st.site.version ? paintSite() : paintNew(); }
        catch (e) { if (alive(root)) { st.id = null; paintNew(); B.toast(e.message, "err"); } }
      }

      async function run(b, name, draft) {
        if (st.building) return;
        st.building = true;
        side.querySelectorAll("button,textarea,input").forEach((x) => (x.disabled = true));
        main.classList.remove("st-none"); // phones hide the empty preview; the progress must show
        main.innerHTML = `<div class="card"><h3 style="margin:0">${b.mode === "edit" ? "Changing your site" : "Building your site"}</h3><div class="st-bar"><i id="bar"></i></div><div class="note" id="prog">Starting the model…</div><p class="note" style="margin-top:10px">This takes about a minute. You can leave this page: the build finishes and saves either way.</p></div>`;
        let failed = null;
        try {
          await stream("/api/sites/build", b, (ev, d) => {
            if (!alive(root)) return;
            if (ev === "progress" && d.retry) $("#prog", main).textContent = "Trying again: the first draft had wallet text we don't publish.";
            if (ev === "progress" && d.chars) { $("#bar", main).style.width = Math.min(95, (d.chars / EXPECT) * 100) + "%"; $("#prog", main).textContent = `Writing the page · ${d.chars.toLocaleString()} characters`; }
            if (ev === "done" || ev === "error") {
              // A failed first build leaves nothing worth keeping: stay on the form with what was typed.
              if (d.key && ev === "done") { st.id = d.site.id; remember({ id: st.id, key: d.key, name: name || "Untitled site" }); }
              if (ev === "done") { st.site = d.site; } else failed = d.error;
            }
          });
        } catch (e) { failed = e.message; }
        st.building = false;
        if (!alive(root)) return;
        if (failed) st.error = failed;
        if (failed && !st.id) return paintNew(draft);
        if (st.id && location.hash !== `#/site/${st.id}`) { location.hash = `#/site/${st.id}`; return; } // re-renders and loads
        if (st.id) load(); else paintNew();
      }

      if (st.id) load(); else paintNew();
    },
  });
})();
