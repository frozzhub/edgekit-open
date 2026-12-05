// T9 Images: resize sizes, crop boxes, quality maths, palette, metadata scan. Pure logic only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = { module: { exports: {} } };
vm.runInNewContext(readFileSync(new URL("../public/lib/images.js", import.meta.url), "utf8"), ctx);
const I = ctx.module.exports;
const plain = (x) => JSON.parse(JSON.stringify(x));

test("dims keeps ratio from either side, exact size otherwise, refuses bad input", () => {
  assert.deepEqual(plain(I.dims(2000, 1000, 500, 0, true)), { w: 500, h: 250 });
  assert.deepEqual(plain(I.dims(2000, 1000, 0, 100, true)), { w: 200, h: 100 });
  assert.deepEqual(plain(I.dims(2000, 1000, 400, 400, false)), { w: 400, h: 400 });
  assert.equal(I.dims(2000, 1000, 400, 0, false), null);
  assert.equal(I.dims(2000, 1000, 0, 0, true), null);
  assert.equal(I.dims(0, 1000, 10, 10, false), null);
  assert.equal(I.dims(100, 100, -5, 10, false), null);
  assert.deepEqual(plain(I.dims(100, 100, 99999, 0, true)), { w: I.MAX_SIDE, h: I.MAX_SIDE });
  assert.deepEqual(plain(I.dims(3000, 1, 10, 0, true)), { w: 10, h: 1 }); // never 0
});

test("aspectRect / cover: largest centred box inside the image", () => {
  assert.deepEqual(plain(I.aspectRect(1000, 500, 1)), { x: 250, y: 0, w: 500, h: 500 });
  assert.deepEqual(plain(I.aspectRect(1000, 1000, 3)), { x: 0, y: 333, w: 1000, h: 333 });
  assert.deepEqual(plain(I.aspectRect(640, 480, null)), { x: 0, y: 0, w: 640, h: 480 });
  const r = I.cover(1000, 1000, 1500, 500);
  assert.ok(r.w <= 1000 && r.h <= 1000 && Math.abs(r.w / r.h - 3) < 0.01);
  for (const [sw, sh] of [[7, 3], [1, 1], [4000, 31], [31, 4000]]) for (const a of I.ASPECTS) {
    const b = I.aspectRect(sw, sh, a.r);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= sw && b.y + b.h <= sh && b.w >= 1 && b.h >= 1, `${sw}x${sh} ${a.label}`);
  }
});

test("moveRect stays inside; resizeRect keeps ratio, minimum and bounds", () => {
  const r = { x: 10, y: 10, w: 100, h: 100 };
  assert.deepEqual(plain(I.moveRect(r, -50, 5000, 500, 300)), { x: 0, y: 200, w: 100, h: 100 });
  const big = I.resizeRect(r, 1000, 0, 1, 500, 300);
  assert.deepEqual(plain(big), { x: 10, y: 10, w: 290, h: 290 }); // limited by height
  const small = I.resizeRect(r, -1000, -1000, 16 / 9, 500, 300);
  assert.ok(small.h >= 16 && Math.abs(small.w / small.h - 16 / 9) < 0.1);
  assert.deepEqual(plain(I.resizeRect(r, 20, -500, null, 500, 300)), { x: 10, y: 10, w: 120, h: 16 });
});

test("rotate, border, sizes, names", () => {
  assert.deepEqual(plain(I.rotatedSize(300, 100, 90)), { w: 100, h: 300 });
  assert.deepEqual(plain(I.rotatedSize(300, 100, -90)), { w: 100, h: 300 });
  assert.deepEqual(plain(I.rotatedSize(300, 100, 180)), { w: 300, h: 100 });
  assert.deepEqual(plain(I.borderSize(100, 50, 10)), { w: 120, h: 70 });
  assert.equal(I.bytes(512), "512 B");
  assert.equal(I.bytes(2048), "2.0 KB");
  assert.equal(I.bytes(3 * 1024 * 1024), "3.00 MB");
  assert.equal(I.saved(1000, 250), 75);
  assert.equal(I.saved(1000, 1500), -50);
  assert.equal(I.saved(0, 5), 0);
  assert.equal(I.outName("my photo.JPEG", "512", "png"), "my-photo-512.png");
  assert.equal(I.outName("", "", "jpg"), "image.jpg");
  assert.deepEqual(plain(I.FAVICONS.map((f) => f.size)), [16, 32, 180, 192, 512]);
  assert.ok(I.QUALITY.every((s, i, a) => s.q > 0 && s.q <= 1 && (i === 0 || s.q < a[i - 1].q)));
});

test("palette finds the main colours, merges near ones, skips see-through pixels", () => {
  const px = (list) => Uint8ClampedArray.from(list.flatMap(([r, g, b, a = 255, n = 1]) => Array.from({ length: n }, () => [r, g, b, a]).flat()));
  const data = px([[255, 0, 0, 255, 60], [250, 4, 2, 255, 10], [0, 0, 255, 255, 30], [0, 255, 0, 0, 500]]);
  const p = I.palette(data, 6);
  assert.equal(p.length, 2);
  assert.equal(p[0].hex.slice(0, 3), "#fe"); // red, merged with near red
  assert.equal(p[1].hex, "#0000ff");
  assert.ok(Math.abs(p[0].share - 0.7) < 1e-9);
  assert.deepEqual(plain(I.palette(px([[1, 2, 3, 0, 10]]))), []);
  assert.equal(I.hex(255, 15.6, 0), "#ff1000");
});

test("metaScan reads JPEG, PNG and WebP metadata and survives junk", () => {
  const enc = (s) => [...s].map((c) => c.charCodeAt(0));
  // TIFF (II) with IFD0: Make, DateTime, GPS pointer
  const tiff = [...enc("II"), 42, 0, 8, 0, 0, 0, 3, 0,
    0x0f, 0x01, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    0x32, 0x01, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    0x25, 0x88, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seg = (m, payload) => [0xff, m, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
  const jpg = Uint8Array.from([0xff, 0xd8, ...seg(0xe1, [...enc("Exif\0\0"), ...tiff]), ...seg(0xe2, enc("ICC_PROFILE\0")), ...seg(0xfe, enc("hi")), 0xff, 0xda, 0, 2]);
  assert.deepEqual(plain(I.metaScan(jpg).sort()), ["Camera make and model", "Colour profile", "Comment", "Date", "EXIF", "GPS location"]);
  // Big-endian TIFF with only a GPS pointer
  const mm = [...enc("MM"), 0, 42, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0];
  assert.ok(I.metaScan(Uint8Array.from([0xff, 0xd8, ...seg(0xe1, [...enc("Exif\0\0"), ...mm])])).includes("GPS location"));

  const chunk = (type, data) => [0, 0, data.length >> 8, data.length & 255, ...enc(type), ...data, 0, 0, 0, 0];
  const png = Uint8Array.from([...enc("\x89PNG\r\n\x1a\n"), ...chunk("IHDR", new Array(13).fill(0)), ...chunk("tEXt", enc("Author\0me")), ...chunk("iTXt", enc("XML:com.adobe.xmp\0")), ...chunk("IEND", [])]);
  assert.deepEqual(plain(I.metaScan(png).sort()), ["Text notes", "XMP"]);
  const clean = Uint8Array.from([...enc("\x89PNG\r\n\x1a\n"), ...chunk("IHDR", new Array(13).fill(0)), ...chunk("IEND", [])]);
  assert.deepEqual(plain(I.metaScan(clean)), []);

  const wchunk = (type, data) => [...enc(type), data.length & 255, 0, 0, 0, ...data, ...(data.length & 1 ? [0] : [])];
  const webp = Uint8Array.from([...enc("RIFF"), 0, 0, 0, 0, ...enc("WEBP"), ...wchunk("VP8X", new Array(10).fill(0)), ...wchunk("EXIF", [1, 2, 3]), ...wchunk("XMP ", [1])]);
  assert.deepEqual(plain(I.metaScan(webp).sort()), ["EXIF", "XMP"]);

  assert.deepEqual(plain(I.metaScan(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))), []);
  assert.deepEqual(plain(I.metaScan(new Uint8Array(0))), []);
  assert.deepEqual(plain(I.metaScan(Uint8Array.from([1, 2, 3]))), []);
});
