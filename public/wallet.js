// Wallet: connect and sign through Wallet Standard (Phantom, Solflare, Backpack...), with the legacy
// window provider as a fallback. No sign-in, no session: the address lives in this tab only.
(() => {
  const toB64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const wallets = [];
  // Declared before app-ready: a wallet may register (and refresh listeners) during that dispatch.
  const solana = () => wallets.filter((w) => w.features?.["solana:signTransaction"] && w.features?.["standard:connect"]);
  let current = null, account = null;
  const listeners = new Set();
  function refreshListeners() { for (const f of listeners) try { f(state()); } catch {} }
  const state = () => ({ address: account?.address || null, name: current?.name || null, available: solana().map((w) => ({ name: w.name, icon: w.icon })) });
  const registry = { register: (...ws) => { for (const w of ws) if (!wallets.includes(w)) wallets.push(w); refreshListeners(); return () => {}; } };
  window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail(registry); } catch {} });
  try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: registry })); } catch {}

  async function connect(name) {
    const list = solana();
    const w = (name && list.find((x) => x.name === name)) || list[0];
    if (!w) throw new Error("No Solana wallet found. Install Phantom, Solflare or Backpack, then reload.");
    const r = await w.features["standard:connect"].connect();
    const acc = (r?.accounts || w.accounts)[0];
    if (!acc) throw new Error("The wallet didn't share an account.");
    current = w; account = acc;
    try { sessionStorage.setItem("wallet", w.name); } catch {}
    w.features["standard:events"]?.on?.("change", ({ accounts }) => { if (accounts) { account = accounts[0] || null; if (!account) current = null; refreshListeners(); } });
    refreshListeners();
    return account.address;
  }
  async function disconnect() {
    try { await current?.features["standard:disconnect"]?.disconnect(); } catch {}
    current = null; account = null;
    try { sessionStorage.removeItem("wallet"); } catch {}
    refreshListeners();
  }
  // Reconnect silently if this tab connected before.
  async function restore() {
    let name; try { name = sessionStorage.getItem("wallet"); } catch {}
    if (!name) return;
    for (let i = 0; i < 10 && !solana().some((w) => w.name === name); i++) await new Promise((r) => setTimeout(r, 150));
    const w = solana().find((x) => x.name === name);
    if (!w) return;
    try { const r = await w.features["standard:connect"].connect({ silent: true }); const acc = (r?.accounts || w.accounts)[0]; if (acc) { current = w; account = acc; refreshListeners(); } } catch {}
  }

  // Signs one or more base64 transactions in a single wallet prompt where the wallet supports it.
  // Returns base64 signed transactions in the same order.
  async function signAll(b64s, chain = "solana:mainnet") {
    if (!current || !account) throw new Error("Connect your wallet first.");
    const f = current.features["solana:signTransaction"];
    const inputs = b64s.map((b) => ({ account, chain, transaction: fromB64(b) }));
    let outs;
    try { outs = await f.signTransaction(...inputs); }
    catch (e) {
      // Some wallets only take one at a time: fall back to one prompt per transaction.
      if (inputs.length > 1 && !/reject|cancel|denied/i.test(e?.message || "")) { outs = []; for (const inp of inputs) outs.push(...(await f.signTransaction(inp))); }
      else throw e;
    }
    if (outs.length !== b64s.length) throw new Error("The wallet returned the wrong number of transactions.");
    return outs.map((o) => toB64(o.signedTransaction));
  }

  // Signs raw message bytes with solana:signMessage. Returns the 64-byte signature.
  async function signMessage(bytes) {
    if (!current || !account) throw new Error("Connect your wallet first.");
    const f = current.features["solana:signMessage"];
    if (!f) throw new Error("This wallet can't sign messages. Try Phantom, Solflare or Backpack.");
    const [out] = await f.signMessage({ account, message: bytes });
    if (!out?.signature || out.signature.length !== 64) throw new Error("The wallet didn't return a signature.");
    return new Uint8Array(out.signature);
  }

  const cancelled = (e) => /reject|cancel|denied|declined/i.test(e?.message || "");
  window.wallet = { connect, disconnect, restore, signAll, signMessage, cancelled, toB64, fromB64, get address() { return account?.address || null; }, get name() { return current?.name || null; }, state, on: (f) => (listeners.add(f), () => listeners.delete(f)) };
})();
