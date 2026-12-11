// Launch helpers shared by the browser and node --test: base58, a tiny Solana wire-format reader, and the
// mint-key signature step (the mint keypair is made with WebCrypto Ed25519 and never leaves the browser).
(function () {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function b58(bytes) {
    let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
    let s = ""; while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
    for (const b of bytes) { if (b) break; s = "1" + s; }
    return s;
  }
  function compactU16(bytes, at) {
    let v = 0, i = 0;
    for (;;) { const b = bytes[at + i]; if (b === undefined || i > 2) throw new Error("Bad transaction bytes."); v |= (b & 0x7f) << (7 * i); i++; if (!(b & 0x80)) break; }
    return [v, i];
  }
  // Wire format: compact-u16 signature count, 64-byte signatures, then the message
  // (legacy, or v0 with a 0x80 version prefix): header (3 bytes), compact-u16 key count, 32-byte keys.
  function parse(bytes) {
    const [numSigs, l1] = compactU16(bytes, 0);
    const msgStart = l1 + 64 * numSigs;
    let p = msgStart;
    if (bytes[p] & 0x80) { if ((bytes[p] & 0x7f) !== 0) throw new Error("Unsupported transaction version."); p++; }
    const numRequired = bytes[p];
    p += 3;
    const [numKeys, l2] = compactU16(bytes, p); p += l2;
    if (numRequired !== numSigs || numKeys < numRequired || p + 32 * numKeys > bytes.length) throw new Error("Bad transaction bytes.");
    const keys = [];
    for (let i = 0; i < numKeys; i++) keys.push(b58(bytes.subarray(p + 32 * i, p + 32 * i + 32)));
    return { numSigs, sigStart: l1, msgStart, numRequired, keys, signers: keys.slice(0, numRequired) };
  }
  function signerIndex(bytes, pubkey) {
    const i = parse(bytes).signers.indexOf(pubkey);
    if (i < 0) throw new Error("This transaction doesn't ask the coin address to sign.");
    return i;
  }
  // Returns a copy of bytes with sig (64 bytes) placed in pubkey's signature slot.
  function insertSig(bytes, pubkey, sig) {
    if (sig.length !== 64) throw new Error("Bad signature.");
    const { sigStart } = parse(bytes), out = new Uint8Array(bytes);
    out.set(sig, sigStart + 64 * signerIndex(bytes, pubkey));
    return out;
  }
  async function signWith(bytes, pubkey, privateKey) {
    const { msgStart } = parse(bytes);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, bytes.subarray(msgStart)));
    return insertSig(bytes, pubkey, sig);
  }
  // A fresh mint keypair. Throws if the browser has no Ed25519 in WebCrypto.
  async function newMint() {
    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign"]); // private key not extractable; the public key always is
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    return { pubkey: b58(pub), privateKey: kp.privateKey };
  }
  // "12.5" (percent) -> 1250 bps; up to 2 decimals, truncates, null if invalid or not > 0.
  function pctToBps(text) {
    const t = String(text ?? "").trim();
    if (!/^\d{1,3}(\.\d{0,2})?$/.test(t)) return null;
    const [w, f = ""] = t.split(".");
    const bps = Number(w) * 100 + Number((f + "00").slice(0, 2));
    return bps > 0 && bps <= 10000 ? bps : null;
  }
  // "12.5" of a token with `decimals` -> raw integer string. Blank or zero -> "0"; null if not a plain number.
  // Extra digits are cut off, never rounded up.
  function toUnits(text, decimals) {
    const t = String(text ?? "").trim().replace(/,/g, "");
    if (t === "" || /^0*\.?0*$/.test(t)) return "0";
    if (!/^\d*\.?\d*$/.test(t)) return null;
    const [w, f = ""] = t.split(".");
    const raw = BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
    return raw === 0n ? null : raw.toString(); // smaller than the token's smallest unit: not a number this token can hold
  }
  // The pair chips to show: a search looks across every pair (exact ticker first, then prefix), otherwise the
  // tab's group (stocks or the rest). The selected pair always stays visible.
  function filterQuotes(list, { tab = "coins", q = "", selected = null, limit = 12 } = {}) {
    const raw = String(q).trim(), t = raw.toLowerCase();
    let rows = (list || []).filter((r) => (t ? r.mint === raw || (r.symbol || "").toLowerCase().includes(t) || (r.name || "").toLowerCase().includes(t) : tab === "stocks" ? r.stock : !r.stock));
    if (t) { const rank = (r) => ((r.symbol || "").toLowerCase() === t ? 0 : (r.symbol || "").toLowerCase().startsWith(t) ? 1 : 2); rows = rows.map((r, i) => [r, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]); }
    const more = Math.max(0, rows.length - limit);
    rows = rows.slice(0, limit);
    if (selected && !rows.some((r) => r.mint === selected.mint)) rows.unshift(selected);
    return { rows, more };
  }
  const api = { b58, compactU16, parse, signerIndex, insertSig, signWith, newMint, pctToBps, toUnits, filterQuotes };
  if (typeof window !== "undefined") window.LaunchLib = api;
  if (typeof module !== "undefined") module.exports = api;
})();
