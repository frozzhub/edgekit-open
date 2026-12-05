// Dev group (T13): token manager (revoke mint/freeze), vanity grinder, sign/verify message, launch checklist.
// Revokes are built unsigned by src/dev.js and signed here; vanity keys and signatures never leave the browser.
(() => {
  const { $, esc, icon, fmt, api, post, alive, skeleton, copyBtn } = B;

  if (!document.getElementById("dv-css")) document.head.insertAdjacentHTML("beforeend", `<style id="dv-css">
    .dv-stack{display:flex;flex-direction:column;gap:14px}
    .dv-kv .num,.dv-kv .mono{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dv-acts{display:flex;flex-direction:column;gap:10px}
    .dv-item{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)} .dv-item:last-child{border-bottom:0}
    .dv-item .i{flex:none;margin-top:2px} .dv-item b{font-weight:500} .dv-item .note{margin-top:3px}
    .dv-ok{color:var(--up)} .dv-no{color:var(--down)} .dv-info{color:var(--muted)}
    .dv-addr{word-break:break-all;font-size:13px}
    .dv-live{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:14px 0}
    .dv-live span{display:block} .dv-live .label{font-size:12px;color:var(--muted)}
    .dv-ta{min-height:110px;resize:vertical}
  </style>`);

  const page = (root, title, sub) => { root.innerHTML = `<div class="tool-narrow"><h1 class="page-h">${esc(title)}</h1><p class="page-sub">${esc(sub)}</p><div id="dv"></div></div>`; return $("#dv", root); };
  const errBox = (msg) => `<div class="notice">${icon("circle-alert")}<div>${esc(msg)}</div></div>`;
  const isAddr = (v) => window.BU.isAddress(v);
  const kv = (k, v, mono) => `<div class="kv dv-kv"><span>${esc(k)}</span><span class="${mono ? "mono" : "num"}" title="${esc(v)}">${esc(v)}</span></div>`;
  const addrKv = (k, a) => `<div class="kv dv-kv"><span>${esc(k)}</span><span>${a ? copyBtn(a) : `<span class="muted">None</span>`}</span></div>`;
  function onWallet(root, fn) { window.removeEventListener("wallet", root.dvWallet); const h = (root.dvWallet = () => (alive(root) ? fn() : window.removeEventListener("wallet", h))); window.addEventListener("wallet", h); }
  // Address box that routes to #/<id>/<mint>.
  function askMint(el, id, label) {
    el.innerHTML = `<div class="card"><div class="field"><label for="dvq">Coin address</label><div class="input-row"><input class="input mono" id="dvq" placeholder="Mint address" autocomplete="off" spellcheck="false"><button class="btn" id="dvgo">${icon("search")}${esc(label)}</button></div></div><div id="dvmsg"></div></div>`;
    const go = () => { const v = $("#dvq", el).value.trim(); if (isAddr(v)) location.hash = `#/${id}/${v}`; else $("#dvmsg", el).innerHTML = `<p class="note" style="margin:8px 0 0">That isn't a coin address. Paste the mint address (32 to 44 letters and numbers).</p>`; };
    $("#dvgo", el).onclick = go; $("#dvq", el).onkeydown = (e) => { if (e.key === "Enter") go(); }; $("#dvq", el).focus();
  }
  const download = (name, text) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

  // ---------- token manager ----------
  B.tool({
    id: "token-manager", group: "Dev", title: "Token manager", desc: "See and revoke a coin's mint and freeze authority", icon: "key", order: 10,
    async render(root, arg) {
      const el = page(root, "Token manager", "A coin's authorities and metadata, read from the chain. If your wallet holds an authority, you can revoke it here.");
      if (!isAddr(arg)) return askMint(el, "token-manager", "Look up");
      onWallet(root, () => this.render(root, arg));
      el.innerHTML = `<div class="card">${skeleton(5)}</div>`;
      let t;
      try { [t] = await Promise.all([api(`/api/dev/token/${arg}`), B.config()]); }
      catch (e) { if (alive(root)) el.innerHTML = errBox(e.message) + `<p style="margin-top:12px"><a class="muted" href="#/token-manager">Try another coin</a></p>`; return; }
      if (!alive(root)) return;
      const md = t.metadata, w = window.wallet.address;
      el.innerHTML = `<div class="dv-stack">
        <div class="card"><div class="card-h"><h3>${esc(md?.name || "Unknown coin")} <span class="muted" style="font-weight:500">${esc(md?.symbol || "")}</span></h3></div>
          ${addrKv("Coin", t.mint)}${kv("Program", t.program)}${kv("Decimals", String(t.decimals))}${kv("Supply", fmt.units(t.supply, t.decimals, t.decimals))}
          ${addrKv("Mint authority", t.mintAuthority)}${addrKv("Freeze authority", t.freezeAuthority)}
          <div class="sep"></div>
          ${md ? `${kv("Metadata", md.source)}${addrKv("Update authority", md.updateAuthority)}${kv("Metadata can change", md.mutable == null ? "Unknown" : md.mutable ? "Yes" : "No")}${md.uri ? kv("Metadata link", md.uri, true) : ""}`
            : `<p class="note" style="margin:0">No metadata found for this coin, so wallets may show it without a name or picture.</p>`}
        </div>
        <div class="card" id="dvact"></div>
        <div class="links"><a class="btn btn-ghost btn-sm" href="#/launch-check/${esc(t.mint)}">${icon("list-checks")}Launch checklist</a><a class="btn btn-ghost btn-sm" href="#/token-manager">Another coin</a></div></div>`;
      const act = $("#dvact", el);
      if (!t.mintAuthority && !t.freezeAuthority) { act.innerHTML = `<p class="muted" style="margin:0">Both authorities are revoked. No one can make more of this coin or freeze holders.</p>`; return; }
      if (B.cfg.blocked) { act.innerHTML = B.blockedNotice(); return; }
      if (!w) { B.needWallet(act, "revoke an authority you hold"); return; }
      const mine = [["mint", t.mintAuthority, "Revoke mint authority", "No one, you included, will ever be able to make more of this coin."], ["freeze", t.freezeAuthority, "Revoke freeze authority", "No one, you included, will ever be able to freeze holders' coins."]].filter(([, a]) => a === w);
      if (!mine.length) { act.innerHTML = `<p class="muted" style="margin:0">Your connected wallet (<span class="mono">${esc(fmt.short(w))}</span>) doesn't hold an authority on this coin. Connect the wallet shown above to revoke it.</p>`; return; }
      act.innerHTML = `<div class="dv-acts">${mine.map(([k, , label, why]) => `<div><button class="btn btn-wide" data-rv="${k}">${icon("shield-off")}${esc(label)}</button><p class="note" style="margin:6px 0 0">${esc(why)} This is permanent.</p></div>`).join("")}</div>`;
      act.querySelectorAll("[data-rv]").forEach((b) => (b.onclick = (ev) => B.busy(ev.currentTarget, async (step) => {
        const which = b.dataset.rv, name = which === "mint" ? "mint authority" : "freeze authority";
        try {
          step("Building…");
          const r = await post("/api/dev/revoke", { wallet: w, mint: t.mint, which });
          if (!alive(root)) return;
          const ok = await B.confirm({ title: `Revoke the ${name}?`, typed: "REVOKE", ok: "Revoke",
            body: `This can't be undone. ${which === "mint" ? "The supply stays at " + esc(fmt.units(t.supply, t.decimals, t.decimals)) + " for good." : "No account of this coin can be frozen again, and accounts frozen now stay frozen for good."}<br><br>Network fee: about ${esc(fmt.sol(r.summary.fee, 9))} SOL. Your wallet shows the transaction before you approve it.` });
          if (!ok) return;
          step("Approve in your wallet…");
          const [signed] = await window.wallet.signAll([r.tx]);
          const sig = await B.sendSigned(signed, step);
          B.toast(`The ${name} is revoked.`, "ok", { href: B.solscan(sig), text: "View" });
          if (alive(root)) this.render(root, arg);
        } catch (e) { B.fail(e); }
      })));
    },
  });

  // ---------- vanity grinder ----------
  let bvP;
  const bv = () => window.BV ? Promise.resolve(window.BV) : (bvP ||= new Promise((ok, no) => {
    const s = document.createElement("script"); s.src = "/lib/vanity-worker.js";
    s.onload = () => ok(window.BV); s.onerror = () => { bvP = null; no(new Error("Couldn't load this tool. Reload the page.")); };
    document.head.append(s);
  }));
  const dur = (s) => !isFinite(s) ? "–" : s < 60 ? `${Math.max(1, Math.round(s))} seconds` : s < 3600 ? `${Math.round(s / 60)} minutes` : s < 86400 ? `${(s / 3600).toFixed(1).replace(/\.0$/, "")} hours` : s < 86400 * 365 ? `${Math.round(s / 86400)} days` : "over a year";
  B.tool({
    id: "vanity", group: "Dev", title: "Vanity address", desc: "Grind a wallet address that starts or ends how you want", icon: "fingerprint", order: 20,
    async render(root) {
      const el = page(root, "Vanity address", "Find a wallet address with your own start or end, like a coin's name. Runs in your browser. Nothing is uploaded, and the key is never sent anywhere.");
      const V = await bv().catch((e) => { el.innerHTML = errBox(e.message); return null; }); if (!V || !alive(root)) return;
      el.innerHTML = `<div class="card">
        <div class="grid2"><div class="field"><label for="pre">Starts with</label><input class="input mono" id="pre" autocomplete="off" spellcheck="false" maxlength="8"></div>
        <div class="field"><label for="suf">Ends with</label><input class="input mono" id="suf" autocomplete="off" spellcheck="false" maxlength="8"></div></div>
        <label class="check" style="margin:4px 0 12px"><input type="checkbox" id="cs" checked><span>Match upper and lower case exactly (slower)</span></label>
        <p class="note" id="est" style="margin:0 0 14px">Each character makes it about 58 times slower. 4 characters takes seconds to minutes; 6 can take hours.</p>
        <button class="btn btn-wide" id="go">${icon("fingerprint")}Start</button><div id="out"></div></div>`;
      const pre = $("#pre", el), suf = $("#suf", el), cs = $("#cs", el), est = $("#est", el), go = $("#go", el), out = $("#out", el);
      let workers = [], timer = null, total = 0, started = 0, rate = 0, expected = 0;
      const stop = () => { workers.forEach((w) => w.terminate()); workers = []; clearInterval(timer); timer = null; go.innerHTML = `${icon("fingerprint")}Start`; go.classList.remove("btn-ghost"); };
      const estimate = () => {
        const msg = V.validate(pre.value, suf.value, cs.checked);
        if (msg && (pre.value || suf.value)) { est.textContent = msg; est.classList.add("dv-no"); return; }
        est.classList.remove("dv-no");
        if (!pre.value && !suf.value) return;
        expected = V.expectedTries(pre.value, suf.value, cs.checked);
        est.textContent = `About ${fmt.num(expected)} tries on average${rate ? `, around ${dur(expected / rate)} at this speed` : ""}. It can take much longer or much less.`;
      };
      [pre, suf, cs].forEach((x) => (x.oninput = x.onchange = estimate));
      const paint = () => {
        if (!alive(root)) return stop();
        const secs = (Date.now() - started) / 1000; rate = secs > 0 ? total / secs : 0;
        out.innerHTML = `<div class="dv-live"><div><span class="label">Tried</span><span class="num">${fmt.num(total)}</span></div><div><span class="label">Per second</span><span class="num">${fmt.num(rate)}</span></div><div><span class="label">Expected</span><span class="num">${rate ? dur(Math.max(0, expected - total) / rate) : "–"}</span></div></div><p class="note" style="margin:0">Using ${workers.length} worker${workers.length > 1 ? "s" : ""}. Keep this tab open.</p>`;
      };
      const found = (f) => {
        stop();
        const secret = Uint8Array.from(f.secret); f.secret = null;
        out.innerHTML = `<div class="sep"></div>
          <div class="notice">${icon("circle-alert")}<div>Whoever has this key controls the wallet and anything in it. Save the file somewhere safe now: we don't keep a copy, and leaving this page clears it.</div></div>
          <div class="row" style="margin-top:12px"><div class="row-main"><div class="row-name mono dv-addr">${esc(f.address)}</div><div class="row-sub">Found after ${fmt.num(total)} tries</div></div><div class="row-r">${copyBtn(f.address, "Copy")}</div></div>
          <div class="input-row" style="margin:14px 0;flex-wrap:wrap"><button class="btn" id="dl">${icon("download")}Download keypair JSON</button></div>
          <p class="note" style="margin:0">The file is the 64-byte key as a number array, the format the Solana CLI uses (solana-keygen, solana config set --keypair).</p>`;
        $("#dl", out).onclick = () => download(`${f.address}.json`, JSON.stringify(Array.from(secret)));
      };
      go.onclick = () => {
        if (workers.length) { stop(); return; }
        const msg = V.validate(pre.value, suf.value, cs.checked);
        if (msg) return B.toast(msg, "err");
        expected = V.expectedTries(pre.value, suf.value, cs.checked);
        const n = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4));
        total = 0; started = Date.now(); rate = 0;
        const job = { prefix: pre.value, suffix: suf.value, caseSensitive: cs.checked };
        try {
          for (let i = 0; i < n; i++) {
            const w = new Worker("/lib/vanity-worker.js");
            w.onmessage = (e) => {
              const d = e.data || {};
              if (d.tries) total += d.tries;
              if (d.found && workers.length) found(d.found);
              else if (d.error) { stop(); B.toast("This browser can't make keys safely. Update it (Chrome 113+, Safari 17+ or Firefox 129+) and try again.", "err"); }
            };
            w.onerror = () => { stop(); B.toast("The grinder stopped with an error. Reload and try again.", "err"); };
            w.postMessage(job); workers.push(w);
          }
        } catch { stop(); return B.toast("This browser can't run background workers.", "err"); }
        go.innerHTML = `${icon("x")}Stop`; go.classList.add("btn-ghost");
        paint(); timer = setInterval(paint, 500);
      };
    },
  });

  // ---------- sign / verify message ----------
  const enc = (s) => new TextEncoder().encode(s);
  async function verify(address, message, sigB58) {
    const pub = window.BU.b58decode(address), sig = window.BU.b58decode(sigB58);
    if (!pub || pub.length !== 32) throw new Error("That isn't a valid wallet address.");
    if (!sig || sig.length !== 64) throw new Error("That isn't a valid signature. Paste the base58 signature (about 88 characters).");
    let key;
    try { key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]); }
    catch { throw new Error("This browser can't check signatures. Update it (Chrome 113+, Safari 17+ or Firefox 129+)."); }
    return crypto.subtle.verify({ name: "Ed25519" }, key, sig, enc(message));
  }
  B.tool({
    id: "sign-message", group: "Dev", title: "Sign / verify message", desc: "Prove you own a wallet, or check someone's signed message", icon: "signature", order: 30,
    render(root, arg) {
      const el = page(root, "Sign / verify message", "Sign a message with your wallet to prove you own it, or check a signed message from anyone. Checks run in your browser.");
      const mode = arg === "verify" ? "verify" : "sign";
      el.innerHTML = `<div class="seg" style="margin-bottom:14px"><button data-m="sign" class="${mode === "sign" ? "on" : ""}">Sign</button><button data-m="verify" class="${mode === "verify" ? "on" : ""}">Verify</button></div><div id="dvm"></div>`;
      el.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => { location.hash = `#/sign-message/${b.dataset.m}`; }));
      const box = $("#dvm", el);
      if (mode === "verify") {
        box.innerHTML = `<div class="card">
          <div class="field"><label for="va">Wallet address</label><input class="input mono" id="va" autocomplete="off" spellcheck="false"></div>
          <div class="field"><label for="vm">Message, exactly as signed</label><textarea class="input dv-ta" id="vm" spellcheck="false"></textarea></div>
          <div class="field"><label for="vs">Signature (base58)</label><input class="input mono" id="vs" autocomplete="off" spellcheck="false"></div>
          <button class="btn btn-wide" id="vgo">${icon("badge-check")}Verify</button><div id="vout"></div></div>`;
        $("#vgo", box).onclick = async () => {
          const o = $("#vout", box);
          try {
            const ok = await verify($("#va", box).value.trim(), $("#vm", box).value, $("#vs", box).value.trim());
            o.innerHTML = `<div class="sep"></div><p class="${ok ? "dv-ok" : "dv-no"}" style="margin:0">${icon(ok ? "check" : "x")} ${ok ? "Valid. This wallet signed this exact message." : "Not valid. The message, the signature or the address doesn't match. A single changed character or space makes it fail."}</p>`;
          } catch (e) { o.innerHTML = `<div class="sep"></div>${errBox(e.message)}`; }
        };
        return;
      }
      onWallet(root, () => this.render(root, arg));
      const w = B.needWallet(box, "sign a message"); if (!w) return;
      box.innerHTML = `<div class="card">
        <div class="field"><label for="sm">Message</label><textarea class="input dv-ta" id="sm" spellcheck="false" placeholder="I own this wallet. ${esc(new Date().toISOString().slice(0, 10))}"></textarea></div>
        <p class="note" style="margin:0 0 14px">Signing a message doesn't send a transaction or move coins, but it does prove you own this wallet to whoever has it. Only sign text you wrote or fully understand.</p>
        <button class="btn btn-wide" id="sgo">${icon("signature")}Sign with ${esc(fmt.short(w))}</button><div id="sout"></div></div>`;
      $("#sgo", box).onclick = (ev) => B.busy(ev.currentTarget, async (step) => {
        const msg = $("#sm", box).value;
        if (!msg.trim()) return B.toast("Write a message to sign.", "err");
        try {
          step("Approve in your wallet…");
          const sig = window.BU.b58encode(await window.wallet.signMessage(enc(msg)));
          const ok = await verify(w, msg, sig).catch(() => null);
          if (!alive(root)) return;
          $("#sout", box).innerHTML = `<div class="sep"></div>
            ${ok === false ? errBox("The wallet's signature didn't check out against your address. Don't share it.") : ""}
            <div class="field"><label>Signature (base58)</label><div class="mono dv-addr">${esc(sig)}</div></div>
            <div class="links">${copyBtn(sig, "Copy signature")}${copyBtn(JSON.stringify({ address: w, message: msg, signature: sig }), "Copy all as JSON")}</div>
            <p class="note" style="margin:12px 0 0">Anyone can check it with the Verify tab using your address, this exact message and the signature.</p>`;
        } catch (e) { B.fail(e); }
      });
    },
  });

  // ---------- launch checklist ----------
  const MARK = { ok: ["check", "dv-ok"], no: ["x", "dv-no"], info: ["info", "dv-info"] };
  // Facts from the three reads → [{state, title, why, fix?}].
  function checklist(chk, tok, coin) {
    const L = [], add = (state, title, why, fix) => L.push({ state, title, why, fix });
    add(chk.mintAuthority ? "no" : "ok", "Mint authority revoked", chk.mintAuthority ? "Someone can still make more coins. Buyers see this as a risk." : "No one can make more coins.", chk.mintAuthority);
    add(chk.freezeAuthority ? "no" : "ok", "Freeze authority revoked", chk.freezeAuthority ? "Someone can still freeze holders' coins. Most scanners flag this." : "No one can freeze holders' coins.", chk.freezeAuthority);
    const md = tok?.metadata;
    add(md?.name && md?.uri ? "ok" : "no", "Metadata present", md?.name ? `${md.name}${md.symbol ? " (" + md.symbol + ")" : ""}${md.uri ? "" : ", but no image or link set"}.${md.mutable ? " The update authority can still change it." : md.mutable === false ? " Locked: it can't be changed." : ""}` : "No name or picture on chain. Wallets will show it as unknown.");
    if (chk.holders) {
      const top = chk.holders.filter((h) => !["curve", "pool", "burn", "program"].includes(h.kind));
      const pct = Math.round(top.reduce((s, h) => s + h.pct, 0) * 100) / 100;
      add(pct <= 30 ? "ok" : "no", "Top 10 holder share", `Wallets in the top 10 hold ${pct}% together. Pools, the bonding curve and burns aren't counted.${pct > 30 ? " Over 30% in a few wallets puts buyers off." : ""}`);
    } else add("info", "Top 10 holder share", "Couldn't read the holders right now. Refresh in a minute.");
    if (chk.pump === "curve") add("ok", "Liquidity", "Trading on pump.fun's bonding curve, so anyone can buy and sell.");
    else if (chk.pump === "graduated") add("ok", "Liquidity", "Graduated from pump.fun to a pool.");
    else add("info", "Liquidity", "Not a pump.fun coin. Check its pool on the coin page.");
    const risky = (chk.lines || []).filter((l) => l.level === "risk" && !/authority/i.test(l.label || ""));
    add(risky.length ? "no" : "ok", "No risky token settings", risky.length ? `Flagged: ${risky.map((l) => l.label).join(", ")}. Buyers and scanners treat these as red flags.` : "No permanent delegate, pause, frozen-by-default accounts, transfer hook or high transfer fee.");
    const socials = [["X", coin?.twitter], ["Telegram", coin?.telegram], ["Website", coin?.website]].filter(([, v]) => v).map(([k]) => k);
    add(socials.length ? "ok" : "no", "Socials set", socials.length ? `Found: ${socials.join(", ")}.` : "No X, Telegram or website found in the coin's listing.");
    return L;
  }
  B.tool({
    id: "launch-check", group: "Dev", title: "Launch checklist", desc: "Tick off what buyers check before they ape", icon: "list-checks", order: 40,
    async render(root, arg) {
      const el = page(root, "Launch checklist", "The basics buyers and scanners look at, read live from the chain for your coin.");
      if (!isAddr(arg)) return askMint(el, "launch-check", "Check");
      el.innerHTML = `<div class="card">${skeleton(6)}</div>`;
      const [chk, tok, coin] = await Promise.allSettled([api(`/api/tools/check/${arg}`), api(`/api/dev/token/${arg}`), api(`/api/coin/${arg}`)]);
      if (!alive(root)) return;
      if (chk.status !== "fulfilled") { el.innerHTML = errBox(chk.reason?.message || "Couldn't read this coin.") + `<p style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="rt">Try again</button> <a class="muted" href="#/launch-check">Another coin</a></p>`; $("#rt", el).onclick = () => this.render(root, arg); return; }
      const c = chk.value, list = checklist(c, tok.value, coin.value);
      const done = list.filter((x) => x.state === "ok").length, scored = list.filter((x) => x.state !== "info").length;
      el.innerHTML = `<div class="dv-stack"><div class="card">
        <div class="card-h"><h3>${esc(c.coin?.name || tok.value?.metadata?.name || "Unknown coin")}</h3><span class="num muted">${done} of ${scored}</span></div>
        ${list.map((x) => `<div class="dv-item">${icon(MARK[x.state][0], MARK[x.state][1])}<div style="min-width:0"><b>${esc(x.title)}</b><div class="note">${esc(x.why)}</div>${x.fix ? `<a class="btn btn-ghost btn-sm" style="margin-top:8px" href="#/token-manager/${esc(c.mint)}">${icon("shield-off")}Fix in Token manager</a>` : ""}</div></div>`).join("")}
        </div>
        <p class="note">A reading of the chain right now, not advice.</p>
        <div class="links"><button class="btn btn-ghost btn-sm" id="rf">${icon("refresh-cw")}Refresh</button><a class="btn btn-ghost btn-sm" href="#/check/${esc(c.mint)}">${icon("shield-check")}Full token check</a><a class="btn btn-ghost btn-sm" href="#/launch-check">Another coin</a></div></div>`;
      $("#rf", el).onclick = () => this.render(root, arg);
    },
  });

})();
