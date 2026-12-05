// Shared by the Images tools and test/images.test.js: sizes, crop boxes, quality steps, palette, metadata scan.
(() => {
  const MAX_SIDE = 8192; // keeps canvases inside every browser's limit
  const MAX_BYTES = 30 * 1024 * 1024;
  const clampSide = (n) => Math.min(MAX_SIDE, Math.max(1, Math.round(n)));

  const PRESETS = [
    { id: "xpfp", label: "X PFP", w: 400, h: 400 },
    { id: "xhead", label: "X header", w: 1500, h: 500 },
    { id: "pump", label: "pump.fun icon", w: 1000, h: 1000 },
    { id: "tg", label: "Telegram", w: 512, h: 512 },
    { id: "og", label: "OG image", w: 1200, h: 630 },
    { id: "fav", label: "Favicon", w: 32, h: 32 },
  ];
  const FAVICONS = [
    { size: 16, name: "favicon-16x16.png" },
    { size: 32, name: "favicon-32x32.png" },
    { size: 180, name: "apple-touch-icon.png" },
    { size: 192, name: "android-chrome-192x192.png" },
    { size: 512, name: "android-chrome-512x512.png" },
  ];
  const QUALITY = [
    { label: "High", q: 0.9 }, { label: "Good", q: 0.8 }, { label: "Medium", q: 0.65 }, { label: "Small", q: 0.5 }, { label: "Tiny", q: 0.35 },
  ];
  const ASPECTS = [
    { label: "1:1", r: 1 }, { label: "3:1", r: 3 }, { label: "16:9", r: 16 / 9 }, { label: "4:5", r: 4 / 5 }, { label: "Free", r: null },
  ];
  const FORMATS = { png: { type: "image/png", ext: "png", label: "PNG" }, jpg: { type: "image/jpeg", ext: "jpg", label: "JPG" }, webp: { type: "image/webp", ext: "webp", label: "WebP" } };

  // Output size for a resize. keep: the blank side follows the source ratio. Returns null for bad input.
  function dims(sw, sh, w, h, keep) {
    w = Number(w) || 0; h = Number(h) || 0;
    if (!(sw > 0 && sh > 0) || w < 0 || h < 0) return null;
    if (keep) {
      if (w) return { w: clampSide(w), h: clampSide((w * sh) / sw) };
      if (h) return { w: clampSide((h * sw) / sh), h: clampSide(h) };
      return null;
    }
    if (!w || !h) return null;
    return { w: clampSide(w), h: clampSide(h) };
  }

  // Largest centred box of ratio r (w/h) inside sw x sh; null r means the whole image.
  function aspectRect(sw, sh, r) {
    if (!r) return { x: 0, y: 0, w: sw, h: sh };
    let w = sw, h = Math.max(1, Math.round(sw / r));
    if (h > sh) { h = sh; w = Math.max(1, Math.round(sh * r)); }
    w = Math.min(w, sw); h = Math.min(h, sh);
    return { x: Math.floor((sw - w) / 2), y: Math.floor((sh - h) / 2), w, h };
  }
  // Source box to draw so a tw x th output is filled with no stretching (centre crop).
  const cover = (sw, sh, tw, th) => aspectRect(sw, sh, tw / th);

  // Drag the box by dx, dy (source pixels), kept inside the image.
  function moveRect(r, dx, dy, sw, sh) {
    return { ...r, x: Math.round(Math.min(sw - r.w, Math.max(0, r.x + dx))), y: Math.round(Math.min(sh - r.h, Math.max(0, r.y + dy))) };
  }
  // Drag the bottom-right corner by dx, dy; keeps ratio r when set, stays inside the image, at least min px.
  function resizeRect(r, dx, dy, ratio, sw, sh, min = 16) {
    const maxW = sw - r.x, maxH = sh - r.y;
    let w = Math.min(maxW, Math.max(min, r.w + dx));
    let h;
    if (ratio) {
      h = w / ratio;
      if (h > maxH) { h = maxH; w = h * ratio; }
      if (h < min) { h = Math.min(min, maxH); w = Math.min(maxW, h * ratio); }
    } else h = Math.min(maxH, Math.max(min, r.h + dy));
    return { x: r.x, y: r.y, w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  }

  const rotatedSize = (w, h, deg) => (((deg % 360) + 360) % 180 === 90 ? { w: h, h: w } : { w, h });
  const borderSize = (w, h, b) => ({ w: clampSide(w + 2 * b), h: clampSide(h + 2 * b) });

  function bytes(n) {
    if (!(n >= 0)) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }
  // Percent smaller (positive) or bigger (negative), whole numbers.
  const saved = (before, after) => (before > 0 ? Math.round((1 - after / before) * 100) : 0);

  // "photo.jpeg" → "photo-512.png"
  function outName(name, suffix, ext) {
    const base = String(name || "image").replace(/\.[^./\\]+$/, "").replace(/[^\w.-]+/g, "-").slice(0, 60) || "image";
    return `${base}${suffix ? "-" + suffix : ""}.${ext}`;
  }

  const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

  // Top n colours from RGBA pixels: 4-bit buckets per channel, averaged, near-duplicates merged. Ignores see-through pixels.
  function palette(data, n = 6) {
    const bins = new Map();
    for (let i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      const b = bins.get(k) || [0, 0, 0, 0];
      b[0] += data[i]; b[1] += data[i + 1]; b[2] += data[i + 2]; b[3]++;
      bins.set(k, b);
    }
    const total = [...bins.values()].reduce((s, b) => s + b[3], 0);
    const sorted = [...bins.values()].sort((a, b) => b[3] - a[3]).map((b) => ({ r: b[0] / b[3], g: b[1] / b[3], b: b[2] / b[3], count: b[3] }));
    const out = [];
    for (const c of sorted) {
      const near = out.find((o) => (o.r - c.r) ** 2 + (o.g - c.g) ** 2 + (o.b - c.b) ** 2 < 32 * 32);
      if (near) { near.count += c.count; continue; }
      out.push({ ...c });
    }
    return out.sort((a, b) => b.count - a.count).slice(0, n).map((c) => ({ hex: hex(c.r, c.g, c.b), share: total ? c.count / total : 0 }));
  }

  // What metadata a JPEG, PNG or WebP file carries (names only). Never throws on junk.
  function metaScan(u8) {
    const found = new Set();
    const str = (o, n) => String.fromCharCode(...u8.subarray(o, o + n));
    try {
      if (u8[0] === 0xff && u8[1] === 0xd8) {
        let p = 2;
        while (p + 4 <= u8.length && u8[p] === 0xff) {
          const m = u8[p + 1];
          if (m === 0xd9 || m === 0xda) break;
          if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { p += 2; continue; }
          const len = (u8[p + 2] << 8) | u8[p + 3], d = p + 4;
          if (m === 0xe1 && str(d, 6) === "Exif\0\0") { found.add("EXIF"); exifTags(u8.subarray(d + 6, p + 2 + len)).forEach((t) => found.add(t)); }
          else if (m === 0xe1 && str(d, 28) === "http://ns.adobe.com/xap/1.0/") found.add("XMP");
          else if (m === 0xe2 && str(d, 11) === "ICC_PROFILE") found.add("Colour profile");
          else if (m === 0xed) found.add("IPTC");
          else if (m === 0xfe) found.add("Comment");
          p += 2 + len;
        }
      } else if (str(0, 8) === "\x89PNG\r\n\x1a\n") {
        let p = 8;
        while (p + 8 <= u8.length) {
          const len = ((u8[p] << 24) >>> 0) + (u8[p + 1] << 16) + (u8[p + 2] << 8) + u8[p + 3], type = str(p + 4, 4);
          if (type === "IEND") break;
          if (type === "eXIf") found.add("EXIF");
          else if (type === "iCCP") found.add("Colour profile");
          else if (type === "tIME") found.add("Date");
          else if (type === "tEXt" || type === "iTXt" || type === "zTXt") found.add(str(p + 8, 17) === "XML:com.adobe.xmp" ? "XMP" : "Text notes");
          p += 12 + len;
        }
      } else if (str(0, 4) === "RIFF" && str(8, 4) === "WEBP") {
        let p = 12;
        while (p + 8 <= u8.length) {
          const type = str(p, 4), len = u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | ((u8[p + 7] << 24) >>> 0);
          if (type === "EXIF") found.add("EXIF"); else if (type === "XMP ") found.add("XMP"); else if (type === "ICCP") found.add("Colour profile");
          p += 8 + len + (len & 1);
        }
      }
    } catch { /* junk file: report what we have */ }
    return [...found];
  }
  // Reads IFD0 of a TIFF block for camera, date and the GPS pointer.
  function exifTags(t) {
    const out = [];
    if (t.length < 8) return out;
    const le = t[0] === 0x49;
    const u16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
    const u32 = (o) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
    const ifd = u32(4);
    if (ifd + 2 > t.length) return out;
    const n = u16(ifd);
    for (let i = 0; i < n && ifd + 2 + i * 12 + 2 <= t.length; i++) {
      const tag = u16(ifd + 2 + i * 12);
      if (tag === 0x8825) out.push("GPS location");
      else if (tag === 0x010f || tag === 0x0110) out.push("Camera make and model");
      else if (tag === 0x0132) out.push("Date");
    }
    return out;
  }

  const BI = { MAX_SIDE, MAX_BYTES, PRESETS, FAVICONS, QUALITY, ASPECTS, FORMATS, dims, aspectRect, cover, moveRect, resizeRect, rotatedSize, borderSize, bytes, saved, outName, hex, palette, metaScan };
  if (typeof window !== "undefined") window.BI = BI;
  if (typeof module !== "undefined") module.exports = BI;
})();
