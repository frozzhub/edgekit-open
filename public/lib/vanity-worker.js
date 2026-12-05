// Vanity address grinder. Runs as a Web Worker (keys made with WebCrypto Ed25519, never leave the browser) and is
// also loaded as a plain script / Node module for the shared pattern checks (window.BV, test/dev.test.js).
(() => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const MAX_LEN = 8; // prefix + suffix; past this the wait is years

  function b58(bytes) {
    let n = 0n, s = "";
    for (const b of bytes) n = n * 256n + BigInt(b);
    while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
    for (const b of bytes) { if (b) break; s = "1" + s; }
    return s;
  }
  // Characters of one pattern that no address can hold (0, O, I, l when case-sensitive).
  function badChars(p, caseSensitive) {
    const bad = [];
    for (const c of p) {
      const ok = caseSensitive ? A.includes(c) : A.includes(c) || A.includes(c.toLowerCase()) || A.includes(c.toUpperCase());
      if (!ok && !bad.includes(c)) bad.push(c);
    }
    return bad;
  }
  // → null if fine, else a message the user can act on.
  function validate(prefix, suffix, caseSensitive) {
    prefix = String(prefix || ""); suffix = String(suffix || "");
    if (!prefix && !suffix) return "Enter a prefix, a suffix or both.";
    const bad = [...new Set([...badChars(prefix, caseSensitive), ...badChars(suffix, caseSensitive)])];
    if (bad.length) return `Solana addresses can't contain ${bad.map((c) => `"${c}"`).join(", ")}. They never use 0, O, I or l.`;
    if (prefix.length + suffix.length > MAX_LEN) return `Keep it to ${MAX_LEN} characters in total. Each extra character makes it about 58 times slower.`;
    return null;
  }
  // Rough expected tries: 1 / product of each character's chance. Ignores the first-character skew of base58.
  function expectedTries(prefix, suffix, caseSensitive) {
    let t = 1;
    for (const c of String(prefix || "") + String(suffix || "")) {
      const hits = caseSensitive ? 1 : new Set([c, c.toLowerCase(), c.toUpperCase()].filter((x) => A.includes(x))).size;
      t *= 58 / hits;
    }
    return t;
  }
  function matcher(prefix, suffix, caseSensitive) {
    const p = caseSensitive ? prefix : prefix.toLowerCase(), s = caseSensitive ? suffix : suffix.toLowerCase();
    return (addr) => { const a = caseSensitive ? addr : addr.toLowerCase(); return a.startsWith(p) && a.endsWith(s); };
  }
  // 64-byte Solana secret key (32 seed + 32 public) from a WebCrypto Ed25519 pair, as the Wallet maker does.
  async function secretOf(kp, pub) {
    const pk8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    if (pk8.length !== 48 || pub.length !== 32) throw new Error("bad key size");
    const secret = new Uint8Array(64); secret.set(pk8.slice(16)); secret.set(pub, 32);
    return secret;
  }

  const api = { A, MAX_LEN, b58, validate, expectedTries, matcher, secretOf };
  const isWorker = typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope;
  if (isWorker) {
    // {prefix, suffix, caseSensitive} → posts {tries} every ~500 ms, then {found: {address, secret: number[]}}.
    self.onmessage = async (e) => {
      const { prefix = "", suffix = "", caseSensitive = true } = e.data || {};
      if (validate(prefix, suffix, caseSensitive)) return self.postMessage({ error: "bad pattern" });
      const hit = matcher(prefix, suffix, caseSensitive);
      let tries = 0, last = Date.now();
      try {
        for (;;) {
          const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
          const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
          tries++;
          const addr = b58(pub);
          if (hit(addr)) { self.postMessage({ tries, found: { address: addr, secret: Array.from(await secretOf(kp, pub)) } }); tries = 0; return; }
          if (Date.now() - last > 500) { self.postMessage({ tries }); tries = 0; last = Date.now(); }
        }
      } catch { self.postMessage({ error: "no ed25519" }); }
    };
  } else {
    if (typeof window !== "undefined") window.BV = api;
    if (typeof module !== "undefined") module.exports = api;
  }
})();
