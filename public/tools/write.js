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
  const { $, esc, icon, store } = B;
  if (!document.getElementById("wr-css")) document.head.insertAdjacentHTML("beforeend", `<style id="wr-css">
    .wr-out{white-space:pre-wrap;word-break:break-word;line-height:1.6;font-size:14px}
    .wr-acts{display:flex;gap:6px;flex-wrap:wrap}
    .wr-post{padding:12px 0;border-bottom:1px solid var(--line)} .wr-post:last-child{border-bottom:0}
    .wr-post p{margin:0 0 6px;white-space:pre-wrap;word-break:break-word;line-height:1.55;font-size:14px}
    .wr-meta{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px}
    .wr-two{display:grid;grid-template-columns:1fr 120px;gap:10px} @media(max-width:480px){.wr-two{grid-template-columns:1fr 96px}}
    .wr-opts{display:flex;flex-direction:column;gap:8px;margin-bottom:14px}
    .wr-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}
    .wr-stat{padding:10px;border-radius:8px;box-shadow:inset 0 0 0 1px var(--line)} .wr-stat b{display:block;font-size:18px} .wr-stat span{font-size:12px;color:var(--faint)}
    @media(max-width:480px){.wr-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="wr"></div></div>`; return $("#wr", root); };
  const LOCAL = `<p class="note" style="margin:0 0 14px">Runs in your browser. Nothing is uploaded.</p>`;
  function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => B.toast("Copied.", "ok"), () => B.toast("Couldn't copy. Select the text and copy it.", "err"));
  const countLine = (text, limit) => { const n = xLen(text); return `<span class="num ${n > limit ? "down" : "dim"}">${n}/${limit}${n > limit ? " · too long" : ""}</span>`; };
  const postRows = (posts, limit) => posts.map((p, i) => `<div class="wr-post"><p>${esc(p)}</p><div class="wr-meta">${countLine(p, limit)}<button class="btn btn-ghost btn-sm" data-cp="${i}">${icon("copy")}Copy</button></div></div>`).join("");
  const bindCopies = (el, posts) => el.querySelectorAll("[data-cp]").forEach((b) => (b.onclick = () => copy(posts[+b.dataset.cp])));

  // ---------- AI writers ----------
  // [id, kind, title, desc, icon, post limit (posts shown one by one with a count) or 0]
  const WRITERS = [
    ["write-article", "article", "Article", "A 400-600 word intro to your coin", "newspaper", 0],
    ["write-thesis", "thesis", "Thesis", "What it is, what is real, the risks", "scroll-text", 0],
    ["write-thread", "thread", "X thread", "3 to 8 numbered posts", "message-square", 280],
    ["write-posts", "tweets", "Posts", "5 single X posts", "quote", 280],
    ["write-bio", "bio", "X bio", "3 profile bio options", "pen-line", 160],
    ["write-desc", "description", "Coin description", "A short launchpad description", "file-text", 0],
    ["write-roadmap", "roadmap", "Roadmap", "3 phases a small team can ship", "list-checks", 0],
    ["write-names", "names", "Name and ticker ideas", "12 names with tickers", "lightbulb", 0],
    ["write-lore", "lore", "Lore", "An origin story for your character", "sparkles", 0],
    ["write-faq", "faq", "FAQ", "Questions a new holder asks", "info", 0],
    ["write-announce", "announce", "Launch announcement", "An X post and a Telegram version", "radio", 0],
    ["write-website", "website", "Website copy", "Headline, features, closing line", "layout-template", 0],
  ];
  const TONES = [["plain", "Plain"], ["hype", "Hype"], ["funny", "Funny"], ["serious", "Serious"], ["degen", "Degen"]];
  const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  function writer(root, [id, kind, title, desc, , limit]) {
    const el = page(root, title, `${desc}. Add a coin address to use its facts from chain data, or a name and ticker. It only uses facts you give it, so check every line before you post.`);
    const saved = store.get("writeIn", {});
    let tone = TONES.some(([t]) => t === saved.tone) ? saved.tone : "plain";
    el.innerHTML = `<div class="card">
        <div class="field"><label for="wrMint">Coin address (optional)</label><input class="input mono" id="wrMint" autocomplete="off" spellcheck="false" placeholder="Paste a Solana token address"></div>
        <div class="wr-two">
          <div class="field"><label for="wrName">Name</label><input class="input" id="wrName" maxlength="60" autocomplete="off" placeholder="${kind === "names" ? "Theme or idea" : "Coin name"}"></div>
          <div class="field"><label for="wrSym">Ticker</label><input class="input mono" id="wrSym" maxlength="12" autocomplete="off" placeholder="TICKER"></div>
        </div>
        <div class="field"><label for="wrNotes">Notes</label><textarea class="input" id="wrNotes" maxlength="1500" placeholder="What it is, the meme, what's real today, links. Only facts you want used."></textarea></div>
        <div class="field"><span class="label">Tone</span><div class="chips" id="wrTone">${TONES.map(([t, l]) => `<button class="chip" data-t="${t}">${l}</button>`).join("")}</div></div>
        <div id="wrErr"></div>
        <button class="btn btn-wide" id="wrGo">${icon("pen-line")}Write</button>
      </div>
      <div id="wrOut"></div>`;
    const f = { mint: $("#wrMint", el), name: $("#wrName", el), symbol: $("#wrSym", el), notes: $("#wrNotes", el) };
    for (const k in f) f[k].value = saved[k] || "";
    const paintTone = () => $("#wrTone", el).querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c.dataset.t === tone));
    paintTone();
    $("#wrTone", el).onclick = (e) => { const c = e.target.closest("[data-t]"); if (c) { tone = c.dataset.t; paintTone(); } };
    const err = (m) => ($("#wrErr", el).innerHTML = m ? `<div class="notice" style="margin-bottom:12px">${icon("circle-alert")}<div>${esc(m)}</div></div>` : "");

    function paintOut(text, coin) {
      const out = $("#wrOut", el);
      const posts = limit ? parsePosts(text, kind) : [];
      out.innerHTML = `<div class="card" style="margin-top:16px">
        <div class="card-h"><h2>${esc(title)}${coin ? ` · ${esc(coin.name || coin.symbol || "")}` : ""}</h2>
          <div class="wr-acts"><button class="btn btn-ghost btn-sm" id="wrCopy">${icon("copy")}Copy</button><button class="btn btn-ghost btn-sm" id="wrDl">${icon("download")}.txt</button><button class="btn btn-ghost btn-sm" id="wrAgain">${icon("refresh-cw")}Regenerate</button></div></div>
        ${posts.length ? postRows(posts, limit) : `<div class="wr-out">${esc(text)}</div>`}
        <p class="note" style="margin:12px 0 0">AI writing. Check every fact before you post it.</p></div>`;
      bindCopies(out, posts);
      $("#wrCopy", out).onclick = () => copy(text);
      $("#wrDl", out).onclick = () => download(text, `${id}${coin?.symbol ? "-" + coin.symbol.toLowerCase().replace(/[^a-z0-9]/g, "") : ""}.txt`);
      $("#wrAgain", out).onclick = (e) => go(e.currentTarget);
    }

    async function go(btn) {
      const v = { mint: f.mint.value.trim(), name: f.name.value.trim(), symbol: f.symbol.value.trim().replace(/^\$+/, ""), notes: f.notes.value.trim() };
      if (v.mint && !MINT.test(v.mint)) return err("That isn't a Solana token address. Check it, or clear it and use a name.");
      if (!v.mint && !v.name && !v.notes) return err("Add a coin address, a name or a few notes to work from.");
      err(""); store.set("writeIn", { ...v, tone });
      await B.busy(btn, async (step) => {
        step(v.mint ? "Reading the coin…" : "Writing…");
        const t = v.mint ? setTimeout(() => step("Writing…"), 1500) : 0;
        try {
          const r = await B.post("/api/ai/write", { kind, tone, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x)) });
          if (!B.alive(root)) return;
          paintOut(r.text, r.coin);
        } catch (e) { if (B.alive(root)) err(e.message || "The writer didn't answer. Try again."); }
        finally { clearTimeout(t); }
      });
    }
    $("#wrGo", el).onclick = (e) => go(e.currentTarget);
  }
  WRITERS.forEach((w, i) => B.tool({ id: w[0], group: "Write", title: w[2], desc: w[3], icon: w[4], order: 10 + i, render: (root) => writer(root, w) }));

  // ---------- browser-only text tools ----------
  B.tool({ id: "thread-split", group: "Write", title: "X thread splitter", desc: "Long text into posts under 280", icon: "split", order: 40,
    render(root) {
      const el = page(root, "X thread splitter", "Paste long text. It splits into posts that fit X's 280 limit, at paragraph, sentence or word breaks.");
      let number = true;
      el.innerHTML = `${LOCAL}<div class="card">
        <div class="field"><label for="tsIn">Text</label><textarea class="input" id="tsIn" style="min-height:180px" placeholder="Paste your long post"></textarea></div>
        <label class="check"><input type="checkbox" id="tsNum" checked>Number the posts (1/5, 2/5…)</label></div>
        <div id="tsOut"></div>`;
      const paint = () => {
        const posts = splitThread($("#tsIn", el).value, { number });
        const out = $("#tsOut", el);
        if (!posts.length) { out.innerHTML = `<div class="empty">Your posts appear here.</div>`; return; }
        out.innerHTML = `<div class="card" style="margin-top:16px"><div class="card-h"><h2><span class="num">${posts.length}</span> post${posts.length > 1 ? "s" : ""}</h2><button class="btn btn-ghost btn-sm" id="tsAll">${icon("copy")}Copy all</button></div>${postRows(posts, 280)}</div>`;
        bindCopies(out, posts);
        $("#tsAll", out).onclick = () => copy(posts.join("\n\n"));
      };
      $("#tsIn", el).oninput = paint;
      $("#tsNum", el).onchange = (e) => { number = e.target.checked; paint(); };
      paint();
    } });

  B.tool({ id: "char-count", group: "Write", title: "Character counter", desc: "X 280 count, words and lines", icon: "ruler", order: 41,
    render(root) {
      const el = page(root, "Character counter", "Counts the way X does: links count 23 and emoji count 2.");
      el.innerHTML = `${LOCAL}<div class="card"><div class="field" style="margin:0"><label for="ccIn">Text</label><textarea class="input" id="ccIn" style="min-height:160px" placeholder="Type or paste"></textarea></div><div class="wr-stats" id="ccOut"></div></div>`;
      const paint = () => {
        const c = counts($("#ccIn", el).value), left = 280 - c.x;
        $("#ccOut", el).innerHTML = [[`${c.x}`, left < 0 ? `${-left} over 280` : `${left} left of 280`, left < 0], [c.chars, "characters"], [c.words, "words"], [c.lines, "lines"]]
          .map(([v, l, bad]) => `<div class="wr-stat"><b class="num ${bad ? "down" : ""}">${v}</b><span>${l}</span></div>`).join("");
      };
      $("#ccIn", el).oninput = paint; paint();
    } });

  B.tool({ id: "case-convert", group: "Write", title: "Case converter", desc: "UPPER, lower, Title and Sentence case", icon: "case-sensitive", order: 42,
    render(root) {
      const el = page(root, "Case converter", "Change the case of any text.");
      el.innerHTML = `${LOCAL}<div class="card">
        <div class="field"><label for="cvIn">Text</label><textarea class="input" id="cvIn" style="min-height:160px" placeholder="Type or paste"></textarea></div>
        <div class="wr-acts"><div class="seg" id="cvSeg"><button data-m="upper">UPPER</button><button data-m="lower">lower</button><button data-m="title">Title</button><button data-m="sentence">Sentence</button></div>
        <button class="btn btn-ghost btn-sm" id="cvCopy">${icon("copy")}Copy</button></div></div>`;
      $("#cvSeg", el).onclick = (e) => {
        const b = e.target.closest("[data-m]"); if (!b) return;
        $("#cvIn", el).value = toCase($("#cvIn", el).value, b.dataset.m);
        $("#cvSeg", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      };
      $("#cvCopy", el).onclick = () => copy($("#cvIn", el).value);
    } });

  B.tool({ id: "tag-clean", group: "Write", title: "Hashtag and cashtag cleaner", desc: "Tidy #tags and $TICKERS in a post", icon: "hash", order: 43,
    render(root) {
      const el = page(root, "Hashtag and cashtag cleaner", "Uppercases cashtags, removes repeated tags and can strip hashtags.");
      const o = { upper: true, dedupe: true, noHash: false };
      el.innerHTML = `${LOCAL}<div class="card">
        <div class="field"><label for="tcIn">Text</label><textarea class="input" id="tcIn" style="min-height:140px" placeholder="Paste a post with #tags or $tickers"></textarea></div>
        <div class="wr-opts"><label class="check"><input type="checkbox" data-o="upper" checked>Uppercase cashtags ($wif → $WIF)</label>
        <label class="check"><input type="checkbox" data-o="dedupe" checked>Remove repeated tags</label>
        <label class="check"><input type="checkbox" data-o="noHash">Remove all hashtags</label></div></div>
        <div id="tcOut"></div>`;
      const paint = () => {
        const src = $("#tcIn", el).value, out = $("#tcOut", el);
        if (!src.trim()) { out.innerHTML = `<div class="empty">The cleaned post appears here.</div>`; return; }
        const t = cleanTags(src, o), tags = tagList(t);
        out.innerHTML = `<div class="card" style="margin-top:16px"><div class="card-h"><h2>Cleaned</h2><button class="btn btn-ghost btn-sm" id="tcCopy">${icon("copy")}Copy</button></div>
          <div class="wr-out">${esc(t)}</div><div class="wr-meta" style="margin-top:10px">${countLine(t, 280)}<span class="dim">${tags.length ? esc(tags.join(" ")) : "No tags left"}</span></div></div>`;
        $("#tcCopy", out).onclick = () => copy(t);
      };
      $("#tcIn", el).oninput = paint;
      el.querySelectorAll("[data-o]").forEach((c) => (c.onchange = () => { o[c.dataset.o] = c.checked; paint(); }));
      paint();
    } });
})();
