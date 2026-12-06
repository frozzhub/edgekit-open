// Create group: logo maker, meme maker, banner maker, CA card. Everything is drawn on a canvas in the browser;
// only AI pictures go through the server (/api/ai/image). No real meme templates: uploads and AI only.
(() => {
  // ---------- pure helpers (Node tests load this file too) ----------
  // Rect that covers dw x dh with an sw x sh image, centred (like CSS object-fit: cover).
  const coverRect = (sw, sh, dw, dh) => { const s = Math.max(dw / sw, dh / sh), w = sw * s, h = sh * s; return [(dw - w) / 2, (dh - h) / 2, w, h]; };
  // Word wrap to maxW using measure(text) → width; a word longer than a line is broken by characters.
  function wrapLines(text, maxW, measure) {
    const out = [];
    for (const para of String(text ?? "").split("\n")) {
      let line = "";
      for (let w of para.split(/\s+/).filter(Boolean)) {
        while (w.length > 1 && measure(w) > maxW) {
          let i = w.length - 1; while (i > 1 && measure(w.slice(0, i)) > maxW) i--;
          if (line) { out.push(line); line = ""; }
          out.push(w.slice(0, i)); w = w.slice(i);
        }
        const t = line ? line + " " + w : w;
        if (!line || measure(t) <= maxW) line = t; else { out.push(line); line = w; }
      }
      if (line) out.push(line);
    }
    return out;
  }
  // Largest whole size from start down to min whose measureAt(size) fits maxW (min if none fits).
  const fitSize = (maxW, start, min, measureAt) => { let s = start; while (s > min && measureAt(s) > maxW) s--; return s; };
  const STYLES = { flat: "flat vector style, clean shapes", "3d": "3D render, soft lighting", pixel: "pixel art", cartoon: "cartoon style, bold outlines" };
  const withStyles = (prompt, picked) => [String(prompt ?? "").trim(), ...picked.filter((k) => STYLES[k]).map((k) => STYLES[k])].filter(Boolean).join(", ");
  const ticker = (s) => { const t = String(s ?? "").trim().replace(/^\$+/, "").replace(/\s+/g, ""); return t ? "$" + t.toUpperCase() : ""; };
  const isMint = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s ?? "").trim());
  const pure = { coverRect, wrapLines, fitSize, withStyles, ticker, isMint, STYLES };
  if (typeof module !== "undefined") module.exports = pure;
  if (typeof window === "undefined" || !window.B) return;

  // ---------- browser ----------
  const { $, esc, icon, fmt, api, post, alive } = B;
  if (!document.getElementById("cr-css")) document.head.insertAdjacentHTML("beforeend", `<style id="cr-css">
    .cr-stage{position:relative;border-radius:8px;overflow:hidden}
    .cr-stage canvas{display:block;width:100%;height:auto;background:var(--g1);background-image:linear-gradient(45deg,var(--g2) 25%,transparent 25%,transparent 75%,var(--g2) 75%),linear-gradient(45deg,var(--g2) 25%,transparent 25%,transparent 75%,var(--g2) 75%);background-size:16px 16px;background-position:0 0,8px 8px}
    .cr-stage .empty{background:var(--g1);padding:56px 16px}
    .cr-prev{scroll-margin:64px 0 16px}
    .cr-drag{touch-action:none;cursor:grab} .cr-drag:active{cursor:grabbing}
    .cr-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    .cr-ctl .field:last-child{margin-bottom:0}
    .cr-ctl .chips{margin-top:2px}
    .cr-sw{width:32px;height:32px;border-radius:6px;padding:0;box-shadow:inset 0 0 0 1px var(--line2)} .cr-sw.on{box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--text)}
    .cr-coin{margin-top:10px}
    .cr-coin .notice{padding:10px 12px}
    .cr-loaded{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:8px;background:var(--g1)}
    .cr-loaded .row-r{text-align:right}
    /* Up to 1000px the side-by-side preview would be under ~300px wide, so stack: the form comes first until
       there is something to preview; then the preview leads, never taller than the screen. */
    @media (max-width:1000px){.cr-page .grid2{grid-template-columns:minmax(0,1fr)}.cr-prev.cr-none{display:none}.cr-stage canvas{width:auto;max-width:100%;max-height:70vh;margin:0 auto}}
  </style>`);

  const loadImg = (src, cors) => new Promise((ok, no) => { const i = new Image(); if (cors) i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = () => no(new Error("Couldn't load that image.")); i.src = src; });
  // Coin icons mostly come without CORS headers, which would block the download. Try direct, then our same-origin copy.
  const loadIcon = async (url) => {
    if (!url || !/^https:\/\//.test(url)) return null;
    for (const u of [url, `/api/img?url=${encodeURIComponent(url)}`]) { try { return await loadImg(u, true); } catch {} }
    return null;
  };
  const fontsReady = () => (document.fonts?.ready || Promise.resolve()).catch(() => {});
  const SANS = 'Geist, system-ui, -apple-system, "Segoe UI", sans-serif', MONO = '"Geist Mono", ui-monospace, monospace';

  function download(canvas, name) {
    try {
      canvas.toBlob((b) => {
        if (!b) return B.toast("Couldn't make the file. Try again.", "err");
        const u = URL.createObjectURL(b), a = document.createElement("a");
        a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
      }, "image/png");
    } catch { B.toast("This browser blocked the download because of the coin icon. Upload the icon yourself and try again.", "err"); }
  }
  const slug = (s) => String(s || "image").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image";

  // Single-pick .seg/.chips: marks the clicked button "on" and calls onPick(value).
  function pick(el, onPick) { el.querySelectorAll("button").forEach((b) => (b.onclick = () => { el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); onPick(b.dataset.v); })); }
  const opts = (list, on, cls = "chip") => list.map(([v, l]) => `<button type="button" class="${cls}${v === on ? " on" : ""}" data-v="${esc(v)}">${esc(l)}</button>`).join("");

  async function aiImage(btn, kind, prompt) {
    if (String(prompt || "").trim().length < 3) { B.toast("Describe the picture in a few words first.", "err"); return null; }
    try {
      return (await B.busy(btn, async (step) => { step("Making the picture…"); const r = await post("/api/ai/image", { kind, prompt }); step("Loading…"); return loadImg(r.image); })) || null;
    } catch (e) { B.fail(e); return null; }
  }
  // Hidden file input behind a button; calls onImg(img) with a decoded image. Nothing leaves the browser.
  function uploader(btn, onImg) {
    const f = document.createElement("input"); f.type = "file"; f.accept = "image/png,image/jpeg,image/webp,image/gif"; f.hidden = true; btn.after(f);
    btn.onclick = () => f.click();
    f.onchange = async () => {
      const file = f.files?.[0]; f.value = ""; if (!file) return;
      if (!/^image\//.test(file.type)) return B.toast("That file isn't an image. Use PNG, JPG, WebP or GIF.", "err");
      if (file.size > 15e6) return B.toast("That image is over 15 MB. Use a smaller one.", "err");
      const u = URL.createObjectURL(file);
      try { onImg(await loadImg(u)); } catch (e) { B.toast("Couldn't read that image. Try another file.", "err"); } finally { URL.revokeObjectURL(u); }
    };
  }
  // Mint field + Load; calls onCoin(coin, iconImg). Prefills from the page arg (#/tool/<mint>).
  function coinLoader(el, arg, root, onCoin) {
    el.innerHTML = `<label for="crMint">Coin address</label><div class="input-row"><input class="input mono" id="crMint" placeholder="Paste a token address" autocomplete="off" spellcheck="false"><button type="button" class="btn btn-ghost" id="crLoad">Load</button></div><div id="crCoin" class="cr-coin"></div>`;
    const inp = $("#crMint", el), out = $("#crCoin", el);
    const say = (kind, text) => (out.innerHTML = `<div class="notice ${kind}">${icon("circle-alert")}<div>${esc(text)}</div></div>`);
    const go = async () => {
      const m = inp.value.trim();
      if (!isMint(m)) return say("warn", "That isn't a valid token address. Paste the full address.");
      out.innerHTML = `<div class="skel skel-row"></div>`;
      try {
        const c = await api(`/api/coin/${m}`);
        const img = await loadIcon(c.icon);
        if (!alive(root)) return;
        // Not a B.coinRow: that row opens the coin page on tap, which would leave this editor.
        out.innerHTML = `<div class="cr-loaded">${B.avatar(c)}<div class="row-main"><div class="row-name">${esc(c.name || c.symbol || "")}</div><div class="row-sub">${esc(ticker(c.symbol))}</div></div>${c.mcap != null ? `<div class="row-r"><span class="num">${fmt.usd(c.mcap)}</span><div class="row-sub">market cap</div></div>` : ""}</div>${c.icon && !img ? `<p class="note" style="margin:6px 0 0">Couldn't use this coin's icon. Upload one instead.</p>` : ""}`;
        onCoin(c, img);
      } catch (e) { if (alive(root)) say("err", e.status === 404 ? "Couldn't find that coin. Check the address." : e.message); }
    };
    $("#crLoad", el).onclick = go; inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
    if (isMint(arg)) { inp.value = arg; go(); }
  }

  // Layout: preview on the left (main column), controls in the side column. On phones the empty preview hides,
  // so the form comes first; show(true, true) brings a new picture into view after an action (not while typing).
  const reveal = (el) => el?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const page = (root, title, sub, controls, empty, note) => {
    root.innerHTML = `<div class="cr-page"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p>
      <div class="grid2"><div class="cr-prev cr-none"><div class="card"><div class="cr-stage" id="crStage"><div class="empty">${esc(empty)}</div><canvas id="crCv" hidden></canvas></div><div class="cr-acts" id="crActs" hidden></div></div><p class="note" style="margin:10px 2px 0">${esc(note)}</p></div>
      <div class="card cr-ctl">${controls}</div></div></div>`;
    return { cv: $("#crCv", root), acts: $("#crActs", root), show: (on, scroll) => {
      $("#crCv", root).hidden = !on; $("#crStage .empty", root).hidden = on; $("#crActs", root).hidden = !on;
      const prev = $(".cr-prev", root); prev.classList.toggle("cr-none", !on);
      if (on && scroll) reveal(prev);
    } };
  };
  const circle = (ctx, img, x, y, d) => { ctx.save(); ctx.beginPath(); ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, ...coverRect(img.width, img.height, d, d).map((v, i) => v + (i === 0 ? x : i === 1 ? y : 0))); ctx.restore(); };
  // Initial in a circle when there's no usable icon.
  const letterDot = (ctx, x, y, d, text, bg, ink) => { ctx.save(); ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = ink; ctx.font = `600 ${Math.round(d * 0.42)}px ${SANS}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText((String(text || "?").replace(/^\$/, "")[0] || "?").toUpperCase(), x + d / 2, y + d / 2 + d * 0.02); ctx.restore(); };
  // Draws lines of text fitted to maxW; returns the y below the last line.
  function textBlock(ctx, text, x, y, maxW, { size, min, weight = 600, family = SANS, color, lh = 1.15, maxLines = 3, align = "left" }) {
    if (!text) return y;
    ctx.font = `${weight} ${size}px ${family}`;
    const s = fitSize(maxW, size, min, (n) => { ctx.font = `${weight} ${n}px ${family}`; return ctx.measureText(text).width; });
    ctx.font = `${weight} ${s}px ${family}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "top";
    let lines = wrapLines(text, maxW, (t) => ctx.measureText(t).width);
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/.$/, "…"); }
    for (const l of lines) { ctx.fillText(l, x, y); y += s * lh; }
    return y;
  }

  // ---------- logo maker ----------
  B.tool({
    id: "logo-maker", group: "Create", title: "Logo maker", desc: "Make a coin logo or PFP with AI", icon: "wand-sparkles", order: 10,
    render(root) {
      const st = { kind: "logo", styles: [], img: null, round: false };
      const ui = page(root, "Logo maker", "Describe your coin's logo or PFP and an AI model draws it. Download it at 1024 or 512 pixels.", `
        <div class="field"><label>Make a</label><div class="chips" id="crKind">${opts([["logo", "Logo"], ["pfp", "PFP"], ["sticker", "Sticker"], ["art", "Art"]], "logo")}</div></div>
        <div class="field"><label for="crPrompt">Describe it</label><textarea class="input" id="crPrompt" maxlength="500" placeholder="A frog in a cowboy hat, smiling"></textarea></div>
        <div class="field"><label>Style (optional)</label><div class="chips" id="crStyle">${opts([["flat", "Flat"], ["3d", "3D"], ["pixel", "Pixel"], ["cartoon", "Cartoon"]], null)}</div></div>
        <div class="field"><label class="check"><input type="checkbox" id="crRound"><span>Round crop for a PFP (clear corners)</span></label></div>
        <button class="btn btn-wide" id="crGo">${icon("wand-sparkles")}<span id="crGoL">Make logo</span></button>`,
        "Your picture appears here.", "AI pictures are made on our server from your description. Check it doesn't copy someone else's logo before you use it.");
      const draw = (cv, n) => { cv.width = cv.height = n; const c = cv.getContext("2d"); c.clearRect(0, 0, n, n); if (st.round) circle(c, st.img, 0, 0, n); else c.drawImage(st.img, ...coverRect(st.img.width, st.img.height, n, n)); };
      let jump = false; // bring the picture into view after Make, not after a tick box
      const paint = () => { if (!st.img) return; draw(ui.cv, 1024); ui.show(true, jump); jump = false; };
      const KIND = { logo: "Make logo", pfp: "Make PFP", sticker: "Make sticker", art: "Make art" };
      const label = () => { const l = $("#crGoL", root); if (l) l.textContent = KIND[st.kind]; };
      pick($("#crKind", root), (v) => { st.kind = v; label(); if (v === "pfp" && !st.round) { st.round = $("#crRound", root).checked = true; paint(); } });
      $("#crStyle", root).querySelectorAll("button").forEach((b) => (b.onclick = () => { b.classList.toggle("on"); st.styles = [...$("#crStyle", root).querySelectorAll(".on")].map((x) => x.dataset.v); }));
      $("#crRound", root).onchange = (e) => { st.round = e.target.checked; paint(); };
      const gen = async (btn) => {
        const img = await aiImage(btn, st.kind, withStyles($("#crPrompt", root).value, st.styles));
        if (!alive(root)) return;
        label(); // the busy button restores the label it had when pressed
        if (img) { st.img = img; jump = true; paint(); btn.classList.add("btn-ghost"); } // Download is the next step now
      };
      $("#crGo", root).onclick = (e) => gen(e.currentTarget);
      ui.acts.innerHTML = `<button class="btn btn-sm" data-dl="1024">${icon("download")}Download PNG</button><button class="btn btn-ghost btn-sm" data-dl="512">${icon("download")}512 px</button>`;
      ui.acts.querySelectorAll("[data-dl]").forEach((b) => (b.onclick = () => { const n = +b.dataset.dl; const cv = n === 1024 ? ui.cv : document.createElement("canvas"); if (n !== 1024) draw(cv, n); download(cv, `${slug($("#crPrompt", root).value)}-${n}.png`); }));
    },
  });

  // ---------- meme maker ----------
  const SIZES = [["s", "S", 0.07], ["m", "M", 0.09], ["l", "L", 0.11], ["xl", "XL", 0.13]];
  B.tool({
    id: "meme-maker", group: "Create", title: "Meme maker", desc: "Top and bottom text on your picture", icon: "laugh", order: 20,
    render(root) {
      const st = { img: null, size: "m", pos: { top: null, bottom: null } };
      const ui = page(root, "Meme maker", "Start from your own picture or an AI one, add top and bottom text, drag it where you want, then download.", `
        <div class="field"><label>Picture</label><div class="seg full" id="crSrc"><button type="button" class="on" data-v="up">Upload</button><button type="button" data-v="ai">AI picture</button></div></div>
        <div id="crUp" class="field"><button type="button" class="btn btn-ghost btn-wide" id="crFile">${icon("upload")}Choose a picture</button></div>
        <div id="crAi" hidden><div class="field"><label for="crPrompt">Describe the picture</label><textarea class="input" id="crPrompt" maxlength="500" placeholder="A cat in a suit at a trading desk, shocked"></textarea></div>
          <div class="field"><button type="button" class="btn btn-ghost btn-wide" id="crGen">${icon("wand-sparkles")}Make picture</button></div></div>
        <div class="sep"></div>
        <div class="field"><label for="crTop">Top text</label><input class="input" id="crTop" maxlength="120" autocomplete="off"></div>
        <div class="field"><label for="crBot">Bottom text</label><input class="input" id="crBot" maxlength="120" autocomplete="off"></div>
        <div class="field"><label>Text size</label><div class="seg full" id="crSize">${opts(SIZES.map(([v, l]) => [v, l]), "m", "")}</div></div>
        <button type="button" class="btn btn-ghost btn-sm" id="crReset">Reset text position</button>`,
        "Upload a picture or make one with AI.", "Your uploads stay in your browser. AI pictures are made on our server from your description.");
      const cv = ui.cv, ctx = cv.getContext("2d");
      cv.classList.add("cr-drag");
      const px = () => Math.round(cv.width * SIZES.find((s) => s[0] === st.size)[2]);
      const at = (k) => st.pos[k] || { x: cv.width / 2, y: k === "top" ? cv.width * 0.03 : cv.height - cv.width * 0.03 };
      const paint = () => {
        if (!st.img) return;
        ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(st.img, 0, 0, cv.width, cv.height);
        const n = px(); ctx.font = `${n}px Impact, Haettenschweiler, "Arial Narrow Bold", "Arial Black", sans-serif`;
        ctx.textAlign = "center"; ctx.lineJoin = "round"; ctx.lineWidth = Math.max(2, n * 0.14); ctx.strokeStyle = "#000"; ctx.fillStyle = "#fff";
        for (const [k, id] of [["top", "#crTop"], ["bottom", "#crBot"]]) {
          const lines = wrapLines($(id, root).value.toUpperCase(), cv.width * 0.92, (t) => ctx.measureText(t).width);
          const p = at(k), lh = n * 1.05;
          const y0 = k === "top" ? p.y : p.y - lines.length * lh;
          ctx.textBaseline = "top";
          lines.forEach((l, i) => { ctx.strokeText(l, p.x, y0 + i * lh); ctx.fillText(l, p.x, y0 + i * lh); });
        }
        ui.show(true, jump); jump = false;
      };
      let jump = false; // after an upload or an AI picture; never while typing or dragging
      const setImg = (img) => {
        if (!alive(root)) return;
        const s = Math.min(1, 1200 / Math.max(img.width, img.height));
        cv.width = Math.max(1, Math.round(img.width * s)); cv.height = Math.max(1, Math.round(img.height * s));
        st.img = img; st.pos = { top: null, bottom: null }; jump = true; paint();
      };
      pick($("#crSrc", root), (v) => { $("#crUp", root).hidden = v !== "up"; $("#crAi", root).hidden = v !== "ai"; });
      uploader($("#crFile", root), setImg);
      $("#crGen", root).onclick = async (e) => { const img = await aiImage(e.currentTarget, "meme", $("#crPrompt", root).value); if (img) setImg(img); };
      $("#crTop", root).oninput = $("#crBot", root).oninput = paint;
      pick($("#crSize", root), (v) => { st.size = v; paint(); });
      $("#crReset", root).onclick = () => { st.pos = { top: null, bottom: null }; paint(); };
      // Drag: grab whichever text anchor is nearer the pointer.
      let drag = null;
      const pt = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; };
      cv.onpointerdown = (e) => {
        if (!st.img) return; const p = pt(e), t = at("top"), b = at("bottom");
        const k = Math.abs(p.y - t.y) <= Math.abs(p.y - b.y) ? "top" : "bottom", a = at(k);
        drag = { k, dx: a.x - p.x, dy: a.y - p.y }; cv.setPointerCapture(e.pointerId);
      };
      cv.onpointermove = (e) => { if (!drag) return; const p = pt(e); st.pos[drag.k] = { x: Math.min(cv.width, Math.max(0, p.x + drag.dx)), y: Math.min(cv.height, Math.max(0, p.y + drag.dy)) }; paint(); };
      cv.onpointerup = cv.onpointercancel = () => (drag = null);
      ui.acts.innerHTML = `<button class="btn btn-sm" id="crDl">${icon("download")}Download PNG</button>`;
      $("#crDl", root).onclick = () => download(cv, `${slug($("#crTop", root).value || "meme")}.png`);
    },
  });

  // ---------- banner maker ----------
  const COLOURS = [
    ["black", "Black", ["#0a0a0a"]], ["navy", "Navy", ["#0b1f3a"]], ["forest", "Forest", ["#0f3d2e"]],
    ["dusk", "Dusk", ["#2b1055", "#7597de"]], ["sunset", "Sunset", ["#c2410c", "#f59e0b"]], ["sea", "Sea", ["#134e5e", "#71b280"]],
  ];
  const fillBg = (ctx, w, h, stops) => { if (stops.length === 1) ctx.fillStyle = stops[0]; else { const g = ctx.createLinearGradient(0, 0, w, h); stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c)); ctx.fillStyle = g; } ctx.fillRect(0, 0, w, h); };
  const swatches = (on) => COLOURS.map(([v, l, s]) => `<button type="button" class="chip cr-sw${v === on ? " on" : ""}" data-v="${v}" aria-label="${l}" title="${l}" style="background:${s.length > 1 ? `linear-gradient(135deg,${s.join(",")})` : s[0]}"></button>`).join("");

  B.tool({
    id: "banner-maker", group: "Create", title: "Banner maker", desc: "X header and share card for your coin", icon: "layout-template", order: 30,
    render(root, arg) {
      const st = { size: "x", bg: "colour", colour: "black", bgImg: null, icon: null, mint: "" };
      const ui = page(root, "Banner maker", "An X header (1500 x 500) or a share card (1200 x 630) with your coin's name, ticker and icon.", `
        <div class="field"><label>Size</label><div class="seg full" id="crSize"><button type="button" class="on" data-v="x">X header</button><button type="button" data-v="og">Share card</button></div></div>
        <div class="field" id="crMintBox"></div>
        <div class="field"><label for="crName">Name</label><input class="input" id="crName" maxlength="40" autocomplete="off" placeholder="dogwifhat"></div>
        <div class="field"><label for="crTick">Ticker</label><input class="input" id="crTick" maxlength="14" autocomplete="off" placeholder="WIF"></div>
        <div class="field"><label class="check"><input type="checkbox" id="crCa"><span>Show the contract address</span></label></div>
        <div class="field"><button type="button" class="btn btn-ghost btn-sm" id="crIcon">${icon("image-plus")}Upload an icon instead</button></div>
        <div class="sep"></div>
        <div class="field"><label>Background</label><div class="seg full" id="crBg"><button type="button" class="on" data-v="colour">Colour</button><button type="button" data-v="up">Upload</button><button type="button" data-v="ai">AI</button></div></div>
        <div id="crBgColour" class="field"><div class="chips" id="crSw">${swatches("black")}</div></div>
        <div id="crBgUp" class="field" hidden><button type="button" class="btn btn-ghost btn-wide" id="crFile">${icon("upload")}Choose a picture</button></div>
        <div id="crBgAi" hidden><div class="field"><label for="crPrompt">Describe the background</label><textarea class="input" id="crPrompt" maxlength="500" placeholder="Neon city skyline at night, purple haze"></textarea></div>
          <div class="field"><button type="button" class="btn btn-ghost btn-wide" id="crGen">${icon("wand-sparkles")}Make background</button></div></div>`,
        "Type a name or load a coin to see the banner.", "Your uploads stay in your browser. AI backgrounds are made on our server from your description.");
      const cv = ui.cv, ctx = cv.getContext("2d");
      const paint = async () => {
        const name = $("#crName", root).value.trim(), tk = ticker($("#crTick", root).value);
        if (!name && !tk) { ui.show(false); return; }
        await fontsReady(); if (!alive(root)) return;
        const [W, H] = st.size === "x" ? [1500, 500] : [1200, 630];
        cv.width = W; cv.height = H;
        const img = st.bg !== "colour" && st.bgImg;
        if (img) { ctx.drawImage(img, ...coverRect(img.width, img.height, W, H)); ctx.fillStyle = "rgba(0,0,0,.38)"; ctx.fillRect(0, 0, W, H); }
        else fillBg(ctx, W, H, COLOURS.find((c) => c[0] === st.colour)[2]);
        // Centre block: icon, then name + ticker. X covers the header's bottom-left with the profile picture, so stay central.
        const d = Math.round(H * 0.34), showCa = $("#crCa", root).checked && st.mint;
        const nameS = Math.round(H * 0.17), tickS = Math.round(H * 0.085), caS = Math.round(H * 0.04);
        const blockH = d + H * 0.05 + nameS * 1.1 + tickS * 1.2 + (showCa ? caS * 2 : 0);
        let y = (H - blockH) / 2;
        ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = H * 0.02;
        if (st.icon) circle(ctx, st.icon, (W - d) / 2, y, d); else letterDot(ctx, (W - d) / 2, y, d, name || tk, "rgba(255,255,255,.14)", "#fff");
        y += d + H * 0.05;
        y = textBlock(ctx, name, W / 2, y, W * 0.8, { size: nameS, min: Math.round(nameS * 0.5), color: "#fff", align: "center", maxLines: 1, lh: 1.1 });
        y = textBlock(ctx, tk, W / 2, y, W * 0.8, { size: tickS, min: Math.round(tickS * 0.6), weight: 500, family: MONO, color: "rgba(255,255,255,.78)", align: "center", maxLines: 1, lh: 1.2 });
        if (showCa) textBlock(ctx, st.mint, W / 2, y + caS * 0.6, W * 0.9, { size: caS, min: Math.round(caS * 0.6), weight: 400, family: MONO, color: "rgba(255,255,255,.7)", align: "center", maxLines: 2 });
        ctx.shadowBlur = 0;
        ui.show(true, jump); jump = false;
      };
      let jump = false; // after Load, an upload or an AI picture; never while typing
      coinLoader($("#crMintBox", root), arg, root, (c, img) => {
        st.mint = c.mint; st.icon = img; jump = true;
        $("#crName", root).value = c.name || ""; $("#crTick", root).value = String(c.symbol || "").replace(/^\$+/, "");
        $("#crCa", root).checked = true; paint();
      });
      pick($("#crSize", root), (v) => { st.size = v; paint(); });
      pick($("#crBg", root), (v) => { st.bg = v; $("#crBgColour", root).hidden = v !== "colour"; $("#crBgUp", root).hidden = v !== "up"; $("#crBgAi", root).hidden = v !== "ai"; st.bgImg = null; paint(); });
      pick($("#crSw", root), (v) => { st.colour = v; paint(); });
      uploader($("#crFile", root), (img) => { st.bgImg = img; jump = true; paint(); });
      uploader($("#crIcon", root), (img) => { st.icon = img; jump = true; paint(); });
      $("#crGen", root).onclick = async (e) => { const img = await aiImage(e.currentTarget, "banner", $("#crPrompt", root).value); if (img && alive(root)) { st.bgImg = img; jump = true; paint(); } };
      $("#crName", root).oninput = $("#crTick", root).oninput = $("#crCa", root).onchange = paint;
      ui.acts.innerHTML = `<button class="btn btn-sm" id="crDl">${icon("download")}Download PNG</button>`;
      $("#crDl", root).onclick = () => download(cv, `${slug($("#crName", root).value || "banner")}-${cv.width}x${cv.height}.png`);
    },
  });

  // ---------- CA card ----------
  B.tool({
    id: "ca-card", group: "Create", title: "CA card", desc: "A shareable card with a coin's contract address", icon: "frame", order: 40,
    render(root, arg) {
      const st = { size: "sq", theme: "dark", coin: null, icon: null, at: null };
      const ui = page(root, "CA card", "Load a coin to make a card with its icon, name, ticker, full contract address and market cap. Square (1080) or wide (1200 x 675).", `
        <div class="field" id="crMintBox"></div>
        <div class="field"><label for="crLine">Short line (optional)</label><input class="input" id="crLine" maxlength="90" autocomplete="off" placeholder="The dog with the hat"></div>
        <div class="field"><label>Size</label><div class="seg full" id="crSize"><button type="button" class="on" data-v="sq">Square</button><button type="button" data-v="wide">Wide</button></div></div>
        <div class="field"><label>Look</label><div class="seg full" id="crTheme"><button type="button" class="on" data-v="dark">Dark</button><button type="button" data-v="light">Light</button></div></div>`,
        "Load a coin to see its card.", "Drawn in your browser. Market cap is the figure when you loaded the coin; the card shows that date.");
      const cv = ui.cv, ctx = cv.getContext("2d");
      const paint = async () => {
        const c = st.coin; if (!c) return;
        await fontsReady(); if (!alive(root)) return;
        const sq = st.size === "sq", [W, H] = sq ? [1080, 1080] : [1200, 675];
        const dark = st.theme === "dark", ink = dark ? "#ededed" : "#171717", soft = dark ? "#a1a1a1" : "#595959", faint = dark ? "#707070" : "#808080";
        cv.width = W; cv.height = H;
        fillBg(ctx, W, H, dark ? ["#0a0a0a", "#1a1a1a"] : ["#ffffff", "#f0f0f0"]);
        ctx.strokeStyle = dark ? "#2a2a2a" : "#e0e0e0"; ctx.lineWidth = 2; ctx.strokeRect(1, 1, W - 2, H - 2);
        const P = sq ? 96 : 72, d = sq ? 220 : 180;
        const name = c.name || c.symbol || "Unnamed", tk = ticker(c.symbol);
        let x = P, y = P, colW = W - 2 * P;
        if (c.icon && st.icon) circle(ctx, st.icon, x, y, d); else letterDot(ctx, x, y, d, name, dark ? "#2a2a2a" : "#e0e0e0", ink);
        if (sq) y += d + 56; else { x = P + d + 56; colW = W - x - P; }
        y = textBlock(ctx, name, x, y, colW, { size: sq ? 84 : 68, min: 40, color: ink, maxLines: 2, lh: 1.08 });
        y = textBlock(ctx, tk, x, y + 6, colW, { size: sq ? 48 : 40, min: 28, weight: 500, family: MONO, color: soft, maxLines: 1 });
        if (!sq) y = Math.max(y, P + d);
        const line = $("#crLine", root).value.trim();
        y = textBlock(ctx, line, sq ? P : x, y + (sq ? 34 : 24), sq ? W - 2 * P : colW, { size: sq ? 40 : 32, min: 24, weight: 400, color: soft, maxLines: 2, lh: 1.3 });
        // Bottom: market cap and full CA, anchored to the bottom edge.
        const caS = fitSize(W - 2 * P, sq ? 34 : 30, 22, (n) => { ctx.font = `500 ${n}px ${MONO}`; return ctx.measureText(c.mint).width; });
        ctx.font = `500 ${caS}px ${MONO}`;
        const caLines = wrapLines(c.mint, W - 2 * P, (t) => ctx.measureText(t).width);
        let by = H - P - caLines.length * caS * 1.25;
        textBlock(ctx, "Contract address", P, by - 40, W, { size: 26, min: 26, weight: 400, color: faint });
        ctx.fillStyle = ink; ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.font = `500 ${caS}px ${MONO}`;
        caLines.forEach((l, i) => ctx.fillText(l, P, by + i * caS * 1.25));
        if (c.mcap != null && isFinite(c.mcap)) {
          const top = by - 40 - (sq ? 140 : 110);
          if (top > y + 10) {
            textBlock(ctx, `Market cap on ${st.at}`, P, top, W, { size: 26, min: 26, weight: 400, color: faint });
            textBlock(ctx, fmt.usd(c.mcap), P, top + 38, W, { size: sq ? 72 : 56, min: 40, color: ink, maxLines: 1 });
          }
        }
        ui.show(true, jump); jump = false;
      };
      let jump = false; // after Load only
      coinLoader($("#crMintBox", root), arg, root, (c, img) => {
        st.coin = c; st.icon = img; jump = true; st.at = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
        if (!$("#crLine", root).value && c.description) $("#crLine", root).value = String(c.description).split(/(?<=[.!?])\s/)[0].slice(0, 90);
        paint();
      });
      pick($("#crSize", root), (v) => { st.size = v; paint(); });
      pick($("#crTheme", root), (v) => { st.theme = v; paint(); });
      $("#crLine", root).oninput = paint;
      ui.acts.innerHTML = `<button class="btn btn-sm" id="crDl">${icon("download")}Download PNG</button>`;
      $("#crDl", root).onclick = () => download(cv, `${slug(st.coin?.symbol || "coin")}-ca-${cv.width}x${cv.height}.png`);
    },
  });
})();
