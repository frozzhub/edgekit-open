// Images group: resize, crop, convert, compress, round PFP, favicons, metadata strip, palette, rotate, border.
// Everything runs on a canvas in the browser; files never leave the device. Maths lives in /lib/images.js (window.BI).
// Every tool has the same parts: the picker (drop zone, then the picked file), one options card ending in the main
// button, and one result card (headline if any, preview, file rows with Download).
(() => {
  const { $, esc, icon, toast, alive } = B;
  const I = window.BI;

  if (!document.getElementById("im-css")) document.head.insertAdjacentHTML("beforeend", `<style id="im-css">
    .im-drop{display:flex;flex-direction:column;align-items:center;gap:8px;width:100%;padding:40px 16px;border:1px dashed var(--line2);border-radius:10px;background:var(--bg);color:var(--text);font:inherit;font-size:14px;font-weight:500;cursor:pointer;text-align:center;transition:background .12s,border-color .12s}
    .im-drop:hover,.im-drop.im-over{background:var(--g1);border-color:var(--soft)}
    .im-drop .i{width:22px;height:22px;color:var(--soft)}
    .im-drop .note{font-weight:400}
    .im-file{display:flex;align-items:center;gap:12px;padding:12px}
    .im-file img{width:44px;height:44px;object-fit:cover;border-radius:6px;flex:none;background:var(--g1)}
    .im-file .row-name,.im-res .row-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .im-body{margin-top:14px;display:flex;flex-direction:column;gap:14px}
    .im-body .field{margin-bottom:0}
    #imOut{scroll-margin:64px 0 16px;transition:opacity .15s}
    #imOut.im-wait{opacity:.5}
    .im-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .im-chk{background-color:var(--g1);background-image:linear-gradient(45deg,var(--g2) 25%,transparent 25%,transparent 75%,var(--g2) 75%),linear-gradient(45deg,var(--g2) 25%,transparent 25%,transparent 75%,var(--g2) 75%);background-size:16px 16px;background-position:0 0,8px 8px}
    .im-big{display:flex;justify-content:center;border-radius:8px;overflow:hidden;margin-bottom:12px}
    .im-big img{display:block;max-width:100%;max-height:360px}
    .im-res{display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid var(--line)} .im-res:last-child{border-bottom:0;padding-bottom:0}
    .im-thumb{width:40px;height:40px;flex:none;border-radius:6px;display:grid;place-items:center;overflow:hidden}
    .im-thumb img{max-width:40px;max-height:40px;image-rendering:pixelated}
    .im-stage{position:relative;display:inline-block;max-width:100%;line-height:0;user-select:none;-webkit-user-select:none;overflow:hidden;border-radius:6px}
    .im-stage img{display:block;max-width:100%;max-height:60vh}
    .im-box{position:absolute;box-shadow:0 0 0 1px #fff,0 0 0 9999px rgba(0,0,0,.55);cursor:move;touch-action:none}
    .im-box:focus-visible{outline:2px solid var(--blue);border-radius:0}
    .im-handle{position:absolute;right:-9px;bottom:-9px;width:18px;height:18px;border-radius:4px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);cursor:nwse-resize;touch-action:none}
    .im-sw{width:100%;text-align:left;font:inherit;color:inherit}
    .im-sw i{width:32px;height:32px;border-radius:6px;flex:none;box-shadow:inset 0 0 0 1px var(--line)}
    .im-sw .i{color:var(--faint)} .im-sw:hover .i{color:var(--text)}
    .im-bar{display:flex;flex-wrap:wrap;gap:8px}
    .im-color{width:40px;height:32px;padding:0;border:0;border-radius:6px;background:none;cursor:pointer}
    .im-head{margin-bottom:12px}
    .im-head .big{display:block}
    .im-head .notice{margin:0}
  </style>`);

  // ---------- shared pieces ----------
  const page = (root, title, sub) => {
    root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="imPick"></div><div id="imBody" class="im-body"></div></div>`;
    return root;
  };
  // Bring a new result into view when it lands below the fold.
  const reveal = (el) => el?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const notice = (kind, ic, html) => `<div class="notice ${kind}">${icon(ic)}<div>${html}</div></div>`;
  const sameFmt = (src) => (src.type === "image/jpeg" ? "jpg" : src.type === "image/webp" ? "webp" : "png");
  const seg = (id, items, on) => `<div class="seg" id="${id}" style="flex-wrap:wrap">${items.map(([v, l]) => `<button data-v="${esc(v)}" class="${v === on ? "on" : ""}">${esc(l)}</button>`).join("")}</div>`;
  // Wire a .seg or .chips group: one "on" at a time, fn(value).
  const pickOne = (box, sel, fn) => box.querySelectorAll(`${sel} [data-v]`).forEach((b) => (b.onclick = () => { box.querySelectorAll(`${sel} [data-v]`).forEach((x) => x.classList.toggle("on", x === b)); fn(b.dataset.v); }));

  async function load(f) {
    if (!f) throw new Error("No file picked.");
    if (!/^image\//.test(f.type)) throw new Error("That file isn't an image. Pick a PNG, JPG, WebP, GIF or SVG.");
    if (f.size > I.MAX_BYTES) throw new Error(`That image is ${I.bytes(f.size)}. Pick one under 30 MB.`);
    const url = URL.createObjectURL(f), img = new Image();
    // onload, not img.decode(): decode() can hang in a background tab and rejects some SVGs in Firefox.
    try { await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; }); } catch { URL.revokeObjectURL(url); throw new Error("Couldn't open that image. It may be damaged, or a format your browser can't read (export HEIC photos as JPG first)."); }
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) { URL.revokeObjectURL(url); throw new Error("This image has no size set. Open it in an editor and export it as PNG."); }
    if (w > I.MAX_SIDE || h > I.MAX_SIDE) { URL.revokeObjectURL(url); throw new Error(`This image is ${w} × ${h}. Images up to ${I.MAX_SIDE} px a side work here.`); }
    return { img, url, w, h, name: f.name, size: f.size, type: f.type, file: f };
  }

  // File picker with drop. onLoad(src, body) runs once per picked image.
  function picker(root, onLoad) {
    const box = $("#imPick", root), body = $("#imBody", root);
    let cur = null;
    const input = `<input type="file" accept="image/*" hidden>`;
    const bind = () => {
      const inp = $("input[type=file]", box);
      inp.onchange = () => { if (inp.files[0]) take(inp.files[0]); inp.value = ""; };
      box.querySelectorAll("[data-choose]").forEach((b) => (b.onclick = () => inp.click()));
    };
    const empty = () => { box.innerHTML = `<button type="button" class="im-drop" data-choose>${icon("upload")}<span>Choose an image or drop it here</span><span class="note">PNG, JPG, WebP, GIF or SVG up to 30 MB. It stays on your device.</span></button>${input}`; bind(); };
    async function take(f) {
      try {
        const src = await load(f);
        if (!alive(root)) return URL.revokeObjectURL(src.url);
        if (cur) URL.revokeObjectURL(cur.url);
        cur = src;
        box.innerHTML = `<div class="card im-file"><img src="${src.url}" alt=""><div class="row-main"><div class="row-name">${esc(src.name)}</div><div class="row-sub num">${src.w} × ${src.h} · ${I.bytes(src.size)}</div></div><button class="btn btn-ghost btn-sm" data-choose>Change</button></div>${input}`;
        bind();
        clearOut(root);
        body.innerHTML = "";
        onLoad(src, body);
      } catch (e) { toast(e.message, "err"); }
    }
    box.ondragover = (e) => { e.preventDefault(); $(".im-drop", box)?.classList.add("im-over"); };
    box.ondragleave = () => $(".im-drop", box)?.classList.remove("im-over");
    box.ondrop = (e) => { e.preventDefault(); $(".im-drop", box)?.classList.remove("im-over"); if (e.dataTransfer.files[0]) take(e.dataTransfer.files[0]); };
    empty();
  }

  function canvas(w, h) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
    return [c, x];
  }
  // Draw rect r of src into a w x h canvas, halving first on big downscales so small sizes stay sharp.
  function draw(src, r, w, h) {
    let cur = src, cr = r;
    while (cr.w / 2 >= w && cr.h / 2 >= h) {
      const nw = Math.round(cr.w / 2), nh = Math.round(cr.h / 2), [c, x] = canvas(nw, nh);
      x.drawImage(cur, cr.x, cr.y, cr.w, cr.h, 0, 0, nw, nh);
      cur = c; cr = { x: 0, y: 0, w: nw, h: nh };
    }
    const [c, x] = canvas(w, h);
    x.drawImage(cur, cr.x, cr.y, cr.w, cr.h, 0, 0, w, h);
    return c;
  }
  const whole = (src) => ({ x: 0, y: 0, w: src.w, h: src.h });

  // Canvas → file. JPG has no see-through pixels, so those turn white. Reports the real format if the browser swapped it.
  async function encode(c, fmt, q = 0.92) {
    if (fmt === "jpg") { const [f, x] = canvas(c.width, c.height); x.fillStyle = "#fff"; x.fillRect(0, 0, f.width, f.height); x.drawImage(c, 0, 0); c = f; }
    const blob = await new Promise((ok) => c.toBlob(ok, I.FORMATS[fmt].type, q));
    if (!blob) throw new Error("Couldn't make the image. Try a smaller size.");
    const real = Object.keys(I.FORMATS).find((k) => I.FORMATS[k].type === blob.type) || "png";
    if (real !== fmt) toast(`Your browser can't save ${I.FORMATS[fmt].label}, so this is a ${I.FORMATS[real].label}.`, "info");
    return { blob, ext: I.FORMATS[real].ext, w: c.width, h: c.height };
  }

  function save({ blob, name }) {
    const u = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }
  function clearOut(root) { (root.imUrls || []).forEach((u) => URL.revokeObjectURL(u)); root.imUrls = []; $("#imOut", root)?.remove(); }
  // Result card: optional headline, then one big preview, or a list of small ones. items: [{blob, name, w, h}].
  // A single file gets the one primary Download; a list gets quiet ones. scroll=false keeps live tools still.
  function show(root, body, items, top = "", scroll = true) {
    clearOut(root);
    const url = (b) => { const u = URL.createObjectURL(b); root.imUrls.push(u); return u; };
    const one = items.length === 1;
    body.insertAdjacentHTML("beforeend", `<div class="card" id="imOut">${top ? `<div class="im-head">${top}</div>` : ""}
      ${one ? `<div class="im-big im-chk"><img src="${url(items[0].blob)}" alt="Result"></div>` : ""}
      ${items.map((it, i) => `<div class="im-res">${one ? "" : `<div class="im-thumb im-chk"><img src="${url(it.blob)}" alt=""></div>`}<div class="row-main"><div class="row-name">${esc(it.name)}</div><div class="row-sub num">${it.w} × ${it.h} · ${I.bytes(it.blob.size)}</div></div><button class="btn btn-sm ${one ? "" : "btn-ghost"}" data-dl="${i}">${icon("download")}Download</button></div>`).join("")}</div>`);
    $("#imOut", root).querySelectorAll("[data-dl]").forEach((b) => (b.onclick = () => save(items[b.dataset.dl])));
    if (one) $("#go", body)?.classList.add("btn-ghost"); // Download is the next step now
    // Wait for the preview to decode: measured before that, the card is short and Download lands below the fold.
    if (scroll) Promise.resolve($("#imOut img", root)?.decode()).catch(() => {}).finally(() => { if (alive(root)) reveal($("#imOut", root)); });
  }
  // Live tools redo the image on every change: dim the last result until the new one lands.
  const waiting = (root) => $("#imOut", root)?.classList.add("im-wait");
  const run = (root, btn, fn, label = "Working…") => B.busy(btn, async (step) => { try { step(label); await fn(); } catch (e) { if (alive(root)) toast(e.message || "Couldn't make the image.", "err"); } });
  const tool = (t) => B.tool({ group: "Images", ...t, render(root) { page(root, t.title, t.sub); picker(root, (src, body) => t.setup(root, src, body)); } });

  // ---------- resize ----------
  tool({
    id: "img-resize", title: "Resize", desc: "Resize an image or fit it to X, pump.fun or Telegram sizes", icon: "maximize", order: 10,
    sub: "Set a width and height, or pick a size made for X, pump.fun, Telegram or a link preview.",
    setup(root, src, body) {
      let keep = true;
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="chips" id="pre">${I.PRESETS.map((p) => `<button class="chip" data-p="${p.id}">${esc(p.label)} ${p.w}×${p.h}</button>`).join("")}</div>
        <div class="im-two"><div class="field"><label for="w">Width (px)</label><input class="input num" id="w" inputmode="numeric" autocomplete="off" value="${src.w}"></div>
          <div class="field"><label for="h">Height (px)</label><input class="input num" id="h" inputmode="numeric" autocomplete="off" value="${src.h}"></div></div>
        <label class="check"><input type="checkbox" id="keep" checked><span>Keep the shape. Off: the edges are cropped to fill the size; nothing is stretched.</span></label>
        <button class="btn btn-wide" id="go">${icon("maximize")}Resize</button></div>`;
      const W = $("#w", body), H = $("#h", body), K = $("#keep", body);
      const num = (el) => (/^\d+$/.test(el.value.trim()) ? Number(el.value) : 0);
      W.oninput = () => { if (keep && num(W)) H.value = I.dims(src.w, src.h, num(W), 0, true).h; };
      H.oninput = () => { if (keep && num(H)) W.value = I.dims(src.w, src.h, 0, num(H), true).w; };
      K.onchange = () => { keep = K.checked; if (keep) W.oninput(); };
      W.onkeydown = H.onkeydown = (e) => { if (e.key === "Enter") $("#go", body).click(); };
      body.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => {
        const p = I.PRESETS.find((x) => x.id === b.dataset.p);
        body.querySelectorAll("[data-p]").forEach((x) => x.classList.toggle("on", x === b));
        keep = K.checked = false; W.value = p.w; H.value = p.h;
      }));
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const d = I.dims(src.w, src.h, num(W), keep ? 0 : num(H), keep);
        if (!d) throw new Error("Enter a width and height in whole pixels.");
        const r = keep ? whole(src) : I.cover(src.w, src.h, d.w, d.h);
        const o = await encode(draw(src.img, r, d.w, d.h), sameFmt(src));
        if (alive(root)) show(root, body, [{ ...o, name: I.outName(src.name, `${o.w}x${o.h}`, o.ext) }]);
      }, "Resizing…");
    },
  });

  // ---------- crop ----------
  tool({
    id: "img-crop", title: "Crop", desc: "Crop to 1:1, 3:1, 16:9, 4:5 or any shape", icon: "crop", order: 20,
    sub: "Pick a shape, then drag the box to move it or its corner to resize. Arrow keys move it; Shift and arrows resize.",
    setup(root, src, body) {
      let ratio = 1, rect = I.aspectRect(src.w, src.h, 1);
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="chips" id="asp">${I.ASPECTS.map((a, i) => `<button class="chip ${i === 0 ? "on" : ""}" data-v="${i}">${a.label}</button>`).join("")}</div>
        <div style="text-align:center"><div class="im-stage"><img src="${src.url}" alt="Image to crop" draggable="false"><div class="im-box" tabindex="0" role="group" aria-label="Crop box"><div class="im-handle"></div></div></div></div>
        <div class="kv"><span>Selection</span><span class="num" id="sz"></span></div>
        <button class="btn btn-wide" id="go">${icon("crop")}Crop</button></div>`;
      const stage = $(".im-stage", body), box = $(".im-box", body);
      const paint = () => {
        Object.assign(box.style, { left: `${(rect.x / src.w) * 100}%`, top: `${(rect.y / src.h) * 100}%`, width: `${(rect.w / src.w) * 100}%`, height: `${(rect.h / src.h) * 100}%` });
        $("#sz", body).textContent = `${rect.w} × ${rect.h} px`;
      };
      pickOne(body, "#asp", (v) => { ratio = I.ASPECTS[v].r; rect = ratio ? I.aspectRect(src.w, src.h, ratio) : { x: Math.round(src.w * 0.1), y: Math.round(src.h * 0.1), w: Math.round(src.w * 0.8) || 1, h: Math.round(src.h * 0.8) || 1 }; paint(); });
      const drag = (el, fn) => el.addEventListener("pointerdown", (e) => {
        e.preventDefault(); e.stopPropagation(); el.setPointerCapture(e.pointerId);
        const start = rect, sx = e.clientX, sy = e.clientY, k = src.w / stage.clientWidth;
        el.onpointermove = (m) => { rect = fn(start, (m.clientX - sx) * k, (m.clientY - sy) * k); paint(); };
        el.onpointerup = el.onpointercancel = () => (el.onpointermove = null);
      });
      drag(box, (r, dx, dy) => I.moveRect(r, dx, dy, src.w, src.h));
      drag($(".im-handle", box), (r, dx, dy) => I.resizeRect(r, dx, dy, ratio, src.w, src.h));
      box.onkeydown = (e) => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d) return;
        e.preventDefault(); const step = Math.max(1, Math.round(src.w / 50));
        // With a fixed shape only the width drives a resize, so up/down change it too.
        rect = e.shiftKey ? I.resizeRect(rect, ratio && !d[0] ? d[1] * step : d[0] * step, d[1] * step, ratio, src.w, src.h) : I.moveRect(rect, d[0] * step, d[1] * step, src.w, src.h);
        paint();
      };
      paint();
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const o = await encode(draw(src.img, rect, rect.w, rect.h), sameFmt(src));
        if (alive(root)) show(root, body, [{ ...o, name: I.outName(src.name, "crop", o.ext) }]);
      }, "Cropping…");
    },
  });

  // ---------- convert ----------
  tool({
    id: "img-convert", title: "Convert", desc: "Turn an image into PNG, JPG or WebP", icon: "repeat", order: 30,
    sub: "Save any image as PNG, JPG or WebP.",
    setup(root, src, body) {
      let fmt = sameFmt(src) === "png" ? "jpg" : "png";
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="field"><span class="label">Save as</span>${seg("fmt", Object.entries(I.FORMATS).map(([k, f]) => [k, f.label]), fmt)}</div>
        <p class="note" id="jn" style="margin:0">JPG has no see-through parts, so transparent areas turn white.</p>
        <button class="btn btn-wide" id="go">${icon("repeat")}Convert</button></div>`;
      const note = () => ($("#jn", body).hidden = fmt !== "jpg");
      pickOne(body, "#fmt", (v) => { fmt = v; note(); }); note();
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const o = await encode(draw(src.img, whole(src), src.w, src.h), fmt);
        if (alive(root)) show(root, body, [{ ...o, name: I.outName(src.name, "", o.ext) }]);
      }, "Converting…");
    },
  });

  // ---------- compress ----------
  tool({
    id: "img-compress", title: "Compress", desc: "Make an image file smaller", icon: "file-down", order: 40,
    sub: "Shrink the file size. Lower quality gives a smaller file; check the preview before you save.",
    setup(root, src, body) {
      let fmt = src.type === "image/webp" ? "webp" : "jpg", q = I.QUALITY[1].q, n = 0, first = true;
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="field"><span class="label">Format</span>${seg("fmt", [["jpg", "JPG"], ["webp", "WebP"]], fmt)}</div>
        <div class="field"><span class="label">Quality</span>${seg("q", I.QUALITY.map((s) => [String(s.q), s.label]), String(q))}</div></div>`;
      const go = async () => {
        const mine = ++n;
        waiting(root);
        try {
          const o = await encode(draw(src.img, whole(src), src.w, src.h), fmt, q);
          if (!alive(root) || mine !== n) return;
          const pct = I.saved(src.size, o.blob.size), sizes = `${I.bytes(src.size)} → ${I.bytes(o.blob.size)}`;
          // The answer first: how much smaller (green) or bigger (red) the file got.
          const top = pct > 0 ? `<span class="big up">${pct}% smaller</span><p class="muted num">${sizes}</p>`
            : `<span class="big ${pct < 0 ? "down" : ""}">${pct < 0 ? `${-pct}% bigger` : "About the same"}</span><p class="muted"><span class="num">${sizes}</span>. Your original is already smaller: try a lower quality, or keep the original.</p>`;
          show(root, body, [{ ...o, name: I.outName(src.name, "small", o.ext) }], top, first);
          first = false;
        } catch (e) { if (alive(root)) { $("#imOut", root)?.classList.remove("im-wait"); toast(e.message, "err"); } }
      };
      pickOne(body, "#fmt", (v) => { fmt = v; go(); });
      pickOne(body, "#q", (v) => { q = Number(v); go(); });
      go();
    },
  });

  // ---------- round PFP ----------
  tool({
    id: "img-round", title: "Round PFP", desc: "Circle-crop a profile picture with see-through corners", icon: "smile", order: 50,
    sub: "Cuts a circle from the middle of your image and saves a PNG with see-through corners.",
    setup(root, src, body) {
      let size = 512;
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="field"><span class="label">Size</span>${seg("sz", [["400", "400 px"], ["512", "512 px"], ["1000", "1000 px"]], "512")}</div>
        <button class="btn btn-wide" id="go">${icon("smile")}Make round PFP</button></div>`;
      pickOne(body, "#sz", (v) => (size = Number(v)));
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const sq = draw(src.img, I.cover(src.w, src.h, 1, 1), size, size), [c, x] = canvas(size, size);
        x.beginPath(); x.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); x.closePath(); x.clip(); x.drawImage(sq, 0, 0);
        const o = await encode(c, "png");
        if (alive(root)) show(root, body, [{ ...o, name: I.outName(src.name, "round", o.ext) }]);
      }, "Cutting the circle…");
    },
  });

  // ---------- favicon set ----------
  tool({
    id: "img-favicon", title: "Favicon set", desc: "Site icons at 16, 32, 180, 192 and 512 px", icon: "globe", order: 60,
    sub: "Makes the five PNG icons a website needs from one image: 16, 32, 180, 192 and 512 px.",
    setup(root, src, body) {
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <p class="note" style="margin:0">${src.w === src.h ? "Your image is square, so nothing is cut off." : "Your image isn't square, so the icons use a square from its middle."}</p>
        <button class="btn btn-wide" id="go">${icon("globe")}Make favicons</button></div>`;
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const r = I.cover(src.w, src.h, 1, 1), items = [];
        for (const f of I.FAVICONS) items.push({ ...(await encode(draw(src.img, r, f.size, f.size), "png")), name: f.name });
        if (alive(root)) show(root, body, items, `<p class="note" style="margin:0">Put them in your site's root folder. 180 is for iPhone home screens, 192 and 512 for Android.</p>`);
      }, "Making 5 icons…");
    },
  });

  // ---------- remove metadata ----------
  tool({
    id: "img-strip", title: "Remove metadata", desc: "Strip GPS location, camera and other hidden data", icon: "shield-off", order: 70,
    sub: "Photos can carry hidden data, like where and when they were taken. This saves a clean copy with only the pixels.",
    async setup(root, src, body) {
      body.innerHTML = `<div class="card">${B.skeleton(1)}</div>`;
      let found = [];
      try { found = I.metaScan(new Uint8Array(await src.file.arrayBuffer())); } catch { /* unreadable: still offer a clean copy */ }
      if (!alive(root)) return;
      const gps = found.includes("GPS location");
      body.innerHTML = `<div class="card im-body" style="margin:0">
        ${!found.length ? notice("ok", "check", "No hidden data found in this file. You can still save a clean copy.")
          : notice(gps ? "warn" : "info", gps ? "circle-alert" : "info", `Found in this file: ${esc(found.join(", "))}.${gps ? " <b>Anyone with the file can see where the photo was taken.</b>" : ""}`)}
        <p class="note" style="margin:0">The copy keeps only the pixels: no EXIF (camera, date, GPS location), XMP, IPTC, comments or text notes. Colours can shift slightly on wide-colour photos.</p>
        <button class="btn btn-wide" id="go">${icon("shield-off")}Save clean copy</button></div>`;
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const o = await encode(draw(src.img, whole(src), src.w, src.h), sameFmt(src), 0.95);
        const left = I.metaScan(new Uint8Array(await o.blob.arrayBuffer()));
        if (!alive(root)) return;
        // Chrome's JPG and WebP encoder writes its own standard colour profile into every copy; it holds nothing personal.
        const personal = left.filter((t) => t !== "Colour profile");
        show(root, body, [{ ...o, name: I.outName(src.name, "clean", o.ext) }],
          personal.length ? notice("err", "circle-alert", `Still found: ${esc(personal.join(", "))}. Try saving as PNG with the Convert tool.`)
            : notice("ok", "check", left.length ? "Checked: nothing personal is left. Your browser added its standard colour profile, which says nothing about you or the photo." : "Checked: the new file has no metadata."));
      }, "Saving a clean copy…");
    },
  });

  // ---------- colour palette ----------
  tool({
    id: "img-palette", title: "Colour palette", desc: "The main colours in an image, as hex codes", icon: "palette", order: 80,
    sub: "Finds the six main colours in an image. Tap a colour to copy its hex code.",
    setup(root, src, body) {
      let list;
      try {
        const k = Math.min(1, 160 / Math.max(src.w, src.h)), w = Math.max(1, Math.round(src.w * k)), h = Math.max(1, Math.round(src.h * k));
        list = I.palette(draw(src.img, whole(src), w, h).getContext("2d").getImageData(0, 0, w, h).data, 6);
      } catch { body.innerHTML = notice("err", "circle-alert", "Couldn't read the colours in this image. Convert it to PNG and try again."); return; }
      // Each row is one tap target that copies its hex code (the app's [data-copy] handler).
      body.innerHTML = `<div class="card" id="imOut">${list.length ? `<div class="card-h"><h3>Main colours</h3><button class="btn btn-ghost btn-sm" data-copy="${esc(list.map((c) => c.hex).join(", "))}">${icon("copy")}Copy all</button></div>
        <div class="rows">${list.map((c) => `<button class="row im-sw" data-copy="${c.hex}" aria-label="Copy ${c.hex}"><i style="background:${c.hex}"></i><span class="row-main mono">${c.hex}</span><span class="num muted">${Math.max(1, Math.round(c.share * 100))}%</span>${icon("copy")}</button>`).join("")}</div>` : `<div class="empty">This image is fully see-through, so it has no colours to show.</div>`}</div>`;
    },
  });

  // ---------- rotate / flip ----------
  tool({
    id: "img-rotate", title: "Rotate and flip", desc: "Turn an image 90° or mirror it", icon: "rotate-cw", order: 90,
    sub: "Turn an image a quarter at a time or mirror it, then save.",
    setup(root, src, body) {
      let deg = 0, fx = false, fy = false, n = 0, first = true;
      body.innerHTML = `<div class="card im-body" style="margin:0"><div class="field"><span class="label">Turn and flip</span><div class="im-bar"><button class="btn btn-ghost btn-sm" data-a="l">${icon("rotate-cw", "")}Left</button><button class="btn btn-ghost btn-sm" data-a="r">${icon("rotate-cw")}Right</button><button class="btn btn-ghost btn-sm" data-a="h">${icon("flip-horizontal")}Flip sideways</button><button class="btn btn-ghost btn-sm" data-a="v">${icon("flip-horizontal")}Flip upside down</button><button class="btn btn-ghost btn-sm" data-a="0">Reset</button></div></div></div>`;
      const [l, , , v] = body.querySelectorAll("[data-a] .i");
      l.style.transform = "scaleX(-1)"; v.style.transform = "rotate(90deg)";
      const go = async () => {
        const mine = ++n, d = I.rotatedSize(src.w, src.h, deg), [c, x] = canvas(d.w, d.h);
        x.translate(d.w / 2, d.h / 2); x.rotate((deg * Math.PI) / 180); x.scale(fx ? -1 : 1, fy ? -1 : 1);
        x.drawImage(src.img, -src.w / 2, -src.h / 2, src.w, src.h);
        waiting(root);
        try {
          const o = await encode(c, sameFmt(src));
          if (alive(root) && mine === n) { show(root, body, [{ ...o, name: I.outName(src.name, "turned", o.ext) }], "", first); first = false; }
        } catch (e) { if (alive(root)) { $("#imOut", root)?.classList.remove("im-wait"); toast(e.message, "err"); } }
      };
      body.querySelectorAll("[data-a]").forEach((b) => (b.onclick = () => {
        const a = b.dataset.a;
        // Flips act on the picture as it looks now, so a turned image flips the way the eye expects.
        const sideways = deg % 180 !== 0;
        if (a === "l") deg = (deg + 270) % 360; else if (a === "r") deg = (deg + 90) % 360;
        else if (a === "h") sideways ? (fy = !fy) : (fx = !fx); else if (a === "v") sideways ? (fx = !fx) : (fy = !fy);
        else { deg = 0; fx = fy = false; }
        go();
      }));
      go();
    },
  });

  // ---------- border / background ----------
  tool({
    id: "img-border", title: "Border and background", desc: "Add a border or fill see-through areas with a colour", icon: "frame", order: 100,
    sub: "Add a coloured border around an image, or fill its see-through parts with a solid colour.",
    setup(root, src, body) {
      let pct = 5, color = "#ffffff", fill = true;
      const COLORS = [["#ffffff", "White"], ["#000000", "Black"]];
      body.innerHTML = `<div class="card im-body" style="margin:0">
        <div class="field"><span class="label">Border</span>${seg("bw", [["0", "None"], ["2", "Thin"], ["5", "Medium"], ["10", "Thick"]], "5")}</div>
        <div class="field"><span class="label">Colour</span><div class="input-row"><div class="chips" id="col">${COLORS.map(([v, l]) => `<button class="chip ${v === color ? "on" : ""}" data-v="${v}">${l}</button>`).join("")}</div><input type="color" class="im-color" id="cc" value="${color}" aria-label="Pick any colour"></div></div>
        <label class="check"><input type="checkbox" id="fill" checked><span>Fill see-through areas with the colour too</span></label>
        <button class="btn btn-wide" id="go">${icon("frame")}<span id="goL">Add border</span></button></div>`;
      // No border and no fill would change nothing: keep the button off until one is on.
      const ready = () => { $("#go", body).disabled = !pct && !fill; };
      pickOne(body, "#bw", (v) => { pct = Number(v); const l = $("#goL", body); if (l) l.textContent = pct ? "Add border" : "Fill background"; ready(); });
      pickOne(body, "#col", (v) => { color = v; $("#cc", body).value = v; });
      $("#cc", body).oninput = (e) => { color = e.target.value; body.querySelectorAll("#col [data-v]").forEach((x) => x.classList.toggle("on", x.dataset.v === color)); };
      $("#fill", body).onchange = (e) => { fill = e.target.checked; ready(); };
      $("#go", body).onclick = (e) => run(root, e.currentTarget, async () => {
        const b = Math.round((Math.max(src.w, src.h) * pct) / 100), d = I.borderSize(src.w, src.h, b);
        if (d.w !== src.w + 2 * b || d.h !== src.h + 2 * b) throw new Error(`With this border the image would pass ${I.MAX_SIDE} px. Pick a thinner border or resize first.`);
        if (!b && !fill) throw new Error("Pick a border, or turn on the fill.");
        const [c, x] = canvas(d.w, d.h);
        x.fillStyle = color; x.fillRect(0, 0, d.w, d.h);
        if (!fill) x.clearRect(b, b, src.w, src.h);
        x.drawImage(src.img, b, b, src.w, src.h);
        const o = await encode(c, fill && sameFmt(src) === "jpg" ? "jpg" : "png");
        if (alive(root)) show(root, body, [{ ...o, name: I.outName(src.name, "border", o.ext) }]);
      }, "Adding it…");
    },
  });
})();
