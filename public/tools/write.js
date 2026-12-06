// Write group: AI writers (POST /api/ai/write, fixed prompts in src/ai.js) and browser-only text tools.
// The pure text logic below is also loaded by Node tests (module.exports), so it must not touch window/B.
(() => {
  // ---------- pure logic ----------
  // X's weighted length (twitter-text v3): these ranges count 1, other code points 2, an emoji counts 2, a URL 23.
  // shortcut: only http(s) links count as URLs (X also links bare domains like pump.fun), fine for a counter.
  const LIGHT = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
  const cpWeight = (cp) => (LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2);
  const graphemes = (s) => (typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter().segment(s)].map((g) => g.segment) : [...s]);
  function xLen(text) {
    let n = 0;
    const rest = String(text || "").normalize("NFC").replace(/https?:\/\/\S+/g, () => { n += 23; return ""; });
    for (const g of graphemes(rest)) n += /\p{Extended_Pictographic}/u.test(g) ? 2 : [...g].reduce((s, c) => s + cpWeight(c.codePointAt(0)), 0);
    return n;
  }
  function counts(text) {
    const t = String(text || "");
    return { x: xLen(t), chars: graphemes(t).length, words: (t.match(/\S+/g) || []).length, lines: t ? t.split(/\r?\n/).length : 0 };
  }

  // Cut one piece that is too long at the last space (or hard cut if there is none) so each part fits max.
  function cutWords(s, max) {
    const out = [];
    let rest = s.trim();
    while (xLen(rest) > max) {
      let end = 0, lastSpace = -1;
      const chars = [...rest];
      for (let i = 1; i <= chars.length && xLen(chars.slice(0, i).join("")) <= max; i++) { end = i; if (chars[i] === " ") lastSpace = i; }
      const at = lastSpace > 0 ? lastSpace : Math.max(1, end);
      out.push(chars.slice(0, at).join("").trim()); rest = chars.slice(at).join("").trim();
    }
    if (rest) out.push(rest);
    return out;
  }
  // Long text → posts that each fit `limit` (X weighted), split at paragraph, then sentence, then word bounds.
  // number=true appends " i/n"; space for it is kept so a numbered post never goes over.
  function splitThread(text, { limit = 280, number = true } = {}) {
    const paras = String(text || "").replace(/\r/g, "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    if (!paras.length) return [];
    const pack = (max) => {
      const posts = [];
      for (const p of paras) {
        const units = p.split(/(?<=[.!?]["')\]]*)\s+|\n/).map((u) => u.trim()).filter(Boolean).flatMap((u) => cutWords(u, max));
        let cur = "";
        for (const u of units) {
          const next = cur ? cur + " " + u : u;
          if (xLen(next) <= max) cur = next; else { posts.push(cur); cur = u; }
        }
        if (cur) posts.push(cur);
      }
      return posts;
    };
    if (!number) return pack(limit);
    let n = 1, posts;
    for (let i = 0; i < 5; i++) { // the suffix length depends on the count; settle it
      posts = pack(limit - ` ${n}/${n}`.length);
      if (String(posts.length).length <= String(n).length) break;
      n = posts.length;
    }
    return posts.length === 1 ? posts : posts.map((p, i) => `${p} ${i + 1}/${posts.length}`);
  }
  // AI output → separate posts for the thread, posts and bio writers.
  function parsePosts(text, kind) {
    const t = String(text || "").replace(/\r/g, "").trim();
    if (!t) return [];
    if (kind === "thread" && /^\s*1\s*[/.)]/m.test(t)) return t.split(/\n+(?=\s*\d+\s*[/.)]\s)/).map((s) => s.trim()).filter(Boolean);
    const blocks = t.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    return blocks.length > 1 || kind !== "bio" ? blocks : t.split("\n").map((s) => s.trim()).filter(Boolean);
  }

  const CASES = {
    upper: (t) => t.toUpperCase(),
    lower: (t) => t.toLowerCase(),
    title: (t) => t.toLowerCase().replace(/(^|[\s\-("'/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()),
    sentence: (t) => t.toLowerCase().replace(/(^\s*|[.!?]\s+|\n\s*)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()),
  };
  const toCase = (text, mode) => (CASES[mode] || ((t) => t))(String(text || ""));

  // Tidy #hashtags and $cashtags: uppercase cashtags, drop repeats, optionally drop hashtags, fix spacing.
  function cleanTags(text, { upper = true, dedupe = true, noHash = false } = {}) {
    const seen = new Set();
    let t = String(text || "").replace(/(^|[^\w$#])([#$])([A-Za-z][\w]*)/g, (m, pre, mark, word) => {
      if (mark === "$" && /^\d/.test(word)) return m;
      if (mark === "#" && noHash) return pre;
      const tag = mark + (mark === "$" && upper ? word.toUpperCase() : word);
      const key = tag.toLowerCase();
      if (dedupe && seen.has(key)) return pre;
      seen.add(key);
      return pre + tag;
    });
    return t.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,!?])/g, "$1").replace(/[ \t]+\n/g, "\n").trim();
  }
  const tagList = (text) => [...new Set((String(text || "").match(/(?:^|[^\w$#])[#$][A-Za-z]\w*/g) || []).map((s) => s.trim().replace(/^[^#$]+/, "")))];

  const L = { xLen, counts, splitThread, parsePosts, toCase, cleanTags, tagList };
  if (typeof module !== "undefined") module.exports = L;
  if (typeof window === "undefined" || !window.B) return;

  // ---------- UI ----------
  // Every Write tool has the same parts: title and one line, an input card (fields, then an options row, then the
  // button on AI tools), and one result card below (heading and count, Copy / Download, the text).
  const { $, esc, icon, store } = B;
  if (!document.getElementById("wr-css")) document.head.insertAdjacentHTML("beforeend", `<style id="wr-css">
    .wr-res{margin-top:16px;scroll-margin:64px 0 16px}
    .wr-text{min-height:160px}
    .wr-two{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:10px} @media(max-width:480px){.wr-two{grid-template-columns:minmax(0,1fr) 96px}}
    .wr-opts{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:0 0 16px}
    .wr-opts:last-child{margin-bottom:0}
    .wr-opts>.label{flex:none}
    .wr-res-h{display:flex;flex-direction:column;align-items:flex-start;gap:10px;margin-bottom:6px}
    .wr-res-h h2{margin:0;font-size:14px;font-weight:600}
    .wr-res-h h2 span{font-weight:400}
    .wr-acts{display:flex;gap:6px;flex-wrap:wrap}
    .wr-out{padding:6px 0 2px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;font-size:14px}
    .wr-post{padding:12px 0;border-bottom:1px solid var(--line)} .wr-post:last-child{border-bottom:0;padding-bottom:0}
    .wr-post p{margin:0 0 6px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;font-size:14px}
    .wr-meta{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;min-height:32px}
    .wr-foot{margin:12px 0 0}
    .wr-wait{opacity:.5;pointer-events:none}
    .wr-sk{height:12px;margin:12px 0}
    .wr-count{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 10px}
    .wr-facts{display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:10px;font-size:13px;color:var(--soft)} .wr-facts b{color:var(--text);font-weight:500}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="wr"></div></div>`; return $("#wr", root); };
  const LOCAL = "Nothing leaves your browser.";
  function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => B.toast("Copied.", "ok"), () => B.toast("Couldn't copy. Select the text and copy it.", "err"));
  const countLine = (text, limit) => { const n = xLen(text); return n > limit ? `<span class="tag err num">${n}/${limit} · ${n - limit} over</span>` : `<span class="num dim">${n}/${limit}</span>`; };
  const postRows = (posts, limit) => posts.map((p, i) => `<div class="wr-post"><p>${esc(p)}</p><div class="wr-meta">${countLine(p, limit)}<button class="btn btn-ghost btn-sm" data-cp="${i}">${icon("copy")}Copy</button></div></div>`).join("");
  const bindCopies = (el, posts) => el.querySelectorAll("[data-cp]").forEach((b) => (b.onclick = () => copy(posts[+b.dataset.cp])));
  const textField = (id, placeholder) => `<div class="field"><label for="${id}">Text</label><textarea class="input wr-text" id="${id}" placeholder="${esc(placeholder)}"></textarea></div>`;
  const act = (id, ic, label) => `<button class="btn btn-ghost btn-sm" id="${id}">${icon(ic)}${label}</button>`;
  // The one result card: heading and a short count, then its own row of actions (from act()), then the text.
  const resCard = (h, meta, acts, body, foot = "") => `<div class="card wr-res"><div class="wr-res-h"><h2>${esc(h)}${meta ? ` <span class="dim">· ${esc(meta)}</span>` : ""}</h2>${acts ? `<div class="wr-acts">${acts}</div>` : ""}</div>${body}${foot}</div>`;
  const emptyRes = (text) => `<div class="empty wr-res">${esc(text)}</div>`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const words = (t) => (String(t).match(/\S+/g) || []).length;
  // Bring a new result into view when it lands below the fold (most often on phones).
  const reveal = (el) => el?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

  // ---------- AI writers ----------
  // [id, kind, title, desc, icon, post limit (posts shown one by one with a count) or 0, button, empty-state line]
  const WRITERS = [
    ["write-article", "article", "Article", "A 400-600 word intro to your coin", "newspaper", 0, "Write article", "Your article appears here."],
    ["write-thesis", "thesis", "Thesis", "What it is, what is real, the risks", "scroll-text", 0, "Write thesis", "Your thesis appears here."],
    ["write-thread", "thread", "X thread", "3 to 8 numbered posts", "message-square", 280, "Write thread", "Your thread appears here, post by post."],
    ["write-posts", "tweets", "Posts", "5 single X posts", "quote", 280, "Write posts", "Your posts appear here, each with its own copy button."],
    ["write-bio", "bio", "X bio", "3 profile bio options", "pen-line", 160, "Write bios", "Your bio options appear here."],
    ["write-desc", "description", "Coin description", "A short launchpad description", "file-text", 0, "Write description", "Your description appears here."],
    ["write-roadmap", "roadmap", "Roadmap", "3 phases a small team can ship", "list-checks", 0, "Write roadmap", "Your roadmap appears here."],
    ["write-names", "names", "Name and ticker ideas", "12 names with tickers", "lightbulb", 0, "Suggest names", "Your name ideas appear here."],
    ["write-lore", "lore", "Lore", "An origin story for your character", "sparkles", 0, "Write lore", "Your lore appears here."],
    ["write-faq", "faq", "FAQ", "Questions a new holder asks", "info", 0, "Write FAQ", "Your FAQ appears here."],
    ["write-announce", "announce", "Launch announcement", "An X post and a Telegram version", "radio", 0, "Write announcement", "Your announcement appears here."],
    ["write-website", "website", "Website copy", "Headline, features, closing line", "layout-template", 0, "Write website copy", "Your website copy appears here."],
  ];
  const TONES = [["plain", "Plain"], ["hype", "Hype"], ["funny", "Funny"], ["serious", "Serious"], ["degen", "Degen"]];
  const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SKEL = `<div class="card wr-res" aria-busy="true">${["62%", "92%", "84%", "70%"].map((w) => `<div class="skel wr-sk" style="width:${w}"></div>`).join("")}</div>`;

  function writer(root, [id, kind, title, desc, , limit, button, appears]) {
    const el = page(root, title, `${desc}. Start from a coin address or a name; it only uses the facts you give it.`);
    const saved = store.get("writeIn", {});
    let tone = TONES.some(([t]) => t === saved.tone) ? saved.tone : "plain", last = null, running = false;
    el.innerHTML = `<div class="card">
        <div class="field"><label for="wrMint">Coin address (optional)</label><input class="input mono" id="wrMint" autocomplete="off" spellcheck="false" placeholder="Paste a Solana token address"></div>
        <div class="wr-two">
          <div class="field"><label for="wrName">${kind === "names" ? "Theme" : "Name"}</label><input class="input" id="wrName" maxlength="60" autocomplete="off" placeholder="${kind === "names" ? "Theme or idea" : "Coin name"}"></div>
          <div class="field"><label for="wrSym">Ticker</label><input class="input mono" id="wrSym" maxlength="12" autocomplete="off" placeholder="WIF"></div>
        </div>
        <div class="field"><label for="wrNotes">Notes</label><textarea class="input" id="wrNotes" maxlength="1500" placeholder="What it is, the meme, what's real today, links. Only facts you want used."></textarea></div>
        <div class="wr-opts"><span class="label">Tone</span><div class="chips" id="wrTone">${TONES.map(([t, l]) => `<button class="chip" data-t="${t}">${l}</button>`).join("")}</div></div>
        <div id="wrErr"></div>
        <button class="btn btn-wide" id="wrGo">${icon("pen-line")}${esc(button)}</button>
      </div>
      <div id="wrOut">${emptyRes(appears)}</div>`;
    const f = { mint: $("#wrMint", el), name: $("#wrName", el), symbol: $("#wrSym", el), notes: $("#wrNotes", el) };
    for (const k in f) f[k].value = saved[k] || "";
    const paintTone = () => $("#wrTone", el).querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c.dataset.t === tone));
    paintTone();
    $("#wrTone", el).onclick = (e) => { const c = e.target.closest("[data-t]"); if (c) { tone = c.dataset.t; paintTone(); } };
    // Input problems show by the button (amber); a failed answer shows where the result goes (red).
    const err = (m) => ($("#wrErr", el).innerHTML = m ? `<div class="notice warn" style="margin-bottom:12px">${icon("circle-alert")}<div>${esc(m)}</div></div>` : "");

    function paintOut(failed) {
      const out = $("#wrOut", el);
      const note = failed ? `<div class="notice err wr-res">${icon("circle-alert")}<div>${esc(failed)}</div></div>` : "";
      if (!last) { out.innerHTML = note || emptyRes(appears); return; }
      const { text, coin } = last, posts = limit ? parsePosts(text, kind) : [];
      out.innerHTML = note + resCard(title, [coin?.name || coin?.symbol, posts.length ? plural(posts.length, kind === "bio" ? "option" : "post") : plural(words(text), "word")].filter(Boolean).join(" · "),
        act("wrCopy", "copy", posts.length ? "Copy all" : "Copy") + act("wrDl", "download", "Download"),
        posts.length ? postRows(posts, limit) : `<div class="wr-out">${esc(text)}</div>`,
        `<p class="note wr-foot">AI writing. Check every fact before you post it.</p>`);
      bindCopies(out, posts);
      $("#wrCopy", out).onclick = () => copy(text);
      $("#wrDl", out).onclick = () => download(text, `${id}${coin?.symbol ? "-" + coin.symbol.toLowerCase().replace(/[^a-z0-9]/g, "") : ""}.txt`);
    }

    async function go(btn) {
      if (running) return;
      const v = { mint: f.mint.value.trim(), name: f.name.value.trim(), symbol: f.symbol.value.trim().replace(/^\$+/, ""), notes: f.notes.value.trim() };
      if (v.mint && !MINT.test(v.mint)) return err("That isn't a Solana token address. Check it, or clear it and use a name.");
      if (!v.mint && !v.name && !v.notes) return err("Add a coin address, a name or a few notes to work from.");
      err(""); store.set("writeIn", { ...v, tone });
      const out = $("#wrOut", el);
      if (last) out.querySelector(".card.wr-res")?.classList.add("wr-wait"); else { out.innerHTML = SKEL; reveal(out.lastElementChild); }
      running = true;
      await B.busy(btn, async (step) => {
        step(v.mint ? "Reading the coin…" : "Writing…");
        const t = v.mint ? setTimeout(() => step("Writing…"), 1500) : 0;
        try {
          const r = await B.post("/api/ai/write", { kind, tone, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x)) });
          if (!B.alive(root)) return;
          last = { text: r.text, coin: r.coin };
          paintOut();
          reveal($(".card.wr-res", out));
        } catch (e) { if (B.alive(root)) { paintOut(e.message || "The writer didn't answer. Try again."); reveal(out.firstElementChild); } }
        finally { clearTimeout(t); running = false; }
      });
    }
    $("#wrGo", el).onclick = (e) => go(e.currentTarget);
    for (const k of ["mint", "name", "symbol"]) f[k].onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) $("#wrGo", el).click(); };
  }
  WRITERS.forEach((w, i) => B.tool({ id: w[0], group: "Write", title: w[2], desc: w[3], icon: w[4], order: 10 + i, render: (root) => writer(root, w) }));

  // ---------- browser-only text tools ----------
  // Same input card and result card as the writers; the result follows the text as you type.
  B.tool({ id: "thread-split", group: "Write", title: "X thread splitter", desc: "Long text into posts under 280", icon: "split", order: 40,
    render(root) {
      const el = page(root, "X thread splitter", `Splits long text into posts that fit X's 280 limit, at paragraph, sentence or word breaks. ${LOCAL}`);
      let number = true;
      el.innerHTML = `<div class="card">${textField("tsIn", "Paste your long post")}
        <div class="wr-opts"><label class="check"><input type="checkbox" id="tsNum" checked>Number the posts (1/5, 2/5…)</label></div></div>
        <div id="tsOut"></div>`;
      const paint = () => {
        const posts = splitThread($("#tsIn", el).value, { number });
        const out = $("#tsOut", el);
        if (!posts.length) { out.innerHTML = emptyRes("Your posts appear here, each with its own copy button."); return; }
        out.innerHTML = resCard("Thread", plural(posts.length, "post"), act("tsAll", "copy", "Copy all") + act("tsDl", "download", "Download"), postRows(posts, 280));
        bindCopies(out, posts);
        $("#tsAll", out).onclick = () => copy(posts.join("\n\n"));
        $("#tsDl", out).onclick = () => download(posts.join("\n\n"), "thread.txt");
      };
      $("#tsIn", el).oninput = paint;
      $("#tsNum", el).onchange = (e) => { number = e.target.checked; paint(); };
      paint();
    } });

  B.tool({ id: "char-count", group: "Write", title: "Character counter", desc: "X 280 count, words and lines", icon: "ruler", order: 41,
    render(root) {
      const el = page(root, "Character counter", `Counts the way X does: links count 23 and emoji count 2. ${LOCAL}`);
      el.innerHTML = `<div class="card">${textField("ccIn", "Type or paste a post")}</div><div id="ccOut"></div>`;
      const paint = () => {
        const text = $("#ccIn", el).value, c = counts(text), left = 280 - c.x, out = $("#ccOut", el);
        if (!text.trim()) { out.innerHTML = emptyRes("The X count appears here as you type."); return; }
        out.innerHTML = `<div class="card wr-res"><div class="wr-count"><span class="big ${left < 0 ? "down" : ""}">${c.x}</span><span class="num dim">/ 280</span>
            <span class="tag ${left < 0 ? "err" : "ok"}">${left < 0 ? `${-left} over, cut it or split it` : `Fits in one post, ${left} left`}</span></div>
          <div class="wr-facts"><span><b class="num">${c.chars}</b> characters</span><span><b class="num">${c.words}</b> ${c.words === 1 ? "word" : "words"}</span><span><b class="num">${c.lines}</b> ${c.lines === 1 ? "line" : "lines"}</span></div></div>`;
      };
      $("#ccIn", el).oninput = paint; paint();
    } });

  const CASE = [["upper", "UPPER"], ["lower", "lower"], ["title", "Title"], ["sentence", "Sentence"]];
  B.tool({ id: "case-convert", group: "Write", title: "Case converter", desc: "UPPER, lower, Title and Sentence case", icon: "case-sensitive", order: 42,
    render(root) {
      const el = page(root, "Case converter", `Change the case of any text. Your original stays as you typed it. ${LOCAL}`);
      let mode = "upper";
      el.innerHTML = `<div class="card">${textField("cvIn", "Type or paste")}
        <div class="wr-opts"><div class="seg" id="cvSeg">${CASE.map(([m, l]) => `<button data-m="${m}" class="${m === mode ? "on" : ""}">${l}</button>`).join("")}</div></div></div>
        <div id="cvOut"></div>`;
      const paint = () => {
        const src = $("#cvIn", el).value, out = $("#cvOut", el);
        if (!src.trim()) { out.innerHTML = emptyRes("The converted text appears here."); return; }
        const t = toCase(src, mode);
        out.innerHTML = resCard(`${CASE.find(([m]) => m === mode)[1]} case`, "", act("cvCopy", "copy", "Copy") + act("cvDl", "download", "Download"), `<div class="wr-out">${esc(t)}</div>`);
        $("#cvCopy", out).onclick = () => copy(t);
        $("#cvDl", out).onclick = () => download(t, `${mode}-case.txt`);
      };
      $("#cvSeg", el).onclick = (e) => {
        const b = e.target.closest("[data-m]"); if (!b) return;
        mode = b.dataset.m;
        $("#cvSeg", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        paint();
      };
      $("#cvIn", el).oninput = paint;
      paint();
    } });

  B.tool({ id: "tag-clean", group: "Write", title: "Hashtag and cashtag cleaner", desc: "Tidy #tags and $TICKERS in a post", icon: "hash", order: 43,
    render(root) {
      const el = page(root, "Hashtag and cashtag cleaner", `Uppercases cashtags, removes repeated tags and can strip hashtags. ${LOCAL}`);
      const o = { upper: true, dedupe: true, noHash: false };
      el.innerHTML = `<div class="card">${textField("tcIn", "Paste a post with #tags or $tickers")}
        <div class="wr-opts"><label class="check"><input type="checkbox" data-o="upper" checked>Uppercase cashtags ($wif → $WIF)</label>
        <label class="check"><input type="checkbox" data-o="dedupe" checked>Remove repeated tags</label>
        <label class="check"><input type="checkbox" data-o="noHash">Remove all hashtags</label></div></div>
        <div id="tcOut"></div>`;
      const paint = () => {
        const src = $("#tcIn", el).value, out = $("#tcOut", el);
        if (!src.trim()) { out.innerHTML = emptyRes("The cleaned post appears here."); return; }
        const t = cleanTags(src, o), tags = tagList(t);
        out.innerHTML = resCard("Cleaned post", "", act("tcCopy", "copy", "Copy") + act("tcDl", "download", "Download"),
          `<div class="wr-out">${esc(t)}</div><div class="wr-meta">${countLine(t, 280)}<span class="dim">${tags.length ? esc(tags.join(" ")) : "No tags left"}</span></div>`);
        $("#tcCopy", out).onclick = () => copy(t);
        $("#tcDl", out).onclick = () => download(t, "post.txt");
      };
      $("#tcIn", el).oninput = paint;
      el.querySelectorAll("[data-o]").forEach((c) => (c.onchange = () => { o[c.dataset.o] = c.checked; paint(); }));
      paint();
    } });
})();
