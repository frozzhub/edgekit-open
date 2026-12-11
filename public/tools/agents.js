// AI agents: how to plug an agent into edgekit (MCP, JSON API, OpenAPI) and the live list of callable tools.
// Read-only page; the catalog comes from /api/agent/tools (src/agent).
(() => {
  const { $, esc, icon, api, skeleton, copyBtn } = B;

  document.head.insertAdjacentHTML("beforeend", `<style>
    .ag-urls .kv{align-items:center}
    .ag-urls .kv>span:first-child{flex:none}
    .ag-urls .kv{gap:12px;min-width:0}
    .ag-urls .addr{min-width:0;max-width:100%;overflow:hidden;white-space:nowrap}
    .ag-urls .addr svg{flex:none}
    [data-tabs]{flex-wrap:wrap;max-width:100%}
    [data-tabs] button{white-space:nowrap;flex:none}
    @media (max-width:560px){.ag-urls .kv{flex-direction:column;align-items:flex-start;gap:4px}[data-tabs]{display:flex}[data-tabs] button{flex:1 1 auto}}
    .ag-code{position:relative;margin-top:12px}
    .ag-code pre{margin:0;padding:12px 14px;padding-right:44px;border-radius:8px;background:var(--bg);box-shadow:0 0 0 1px var(--line);font:12.5px/1.6 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;color:var(--soft)}
    .ag-code .icon-btn{position:absolute;top:6px;right:6px}
    .ag-note{margin:10px 0 0}
    .ag-tools .row{align-items:flex-start;cursor:default}
    .ag-tools .row-name{font-family:var(--mono);font-size:13px}
    .ag-tools .row-sub{white-space:normal}
    .ag-tools .row-r{padding-top:2px}
    .ag-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
    .ag-bar .input{flex:1;min-width:180px}
  </style>`);

  const SNIPPETS = (o) => ({
    "Claude Code": { code: `claude mcp add --transport http edgekit ${o}/mcp`, note: "Run it in a terminal. Then ask Claude to use edgekit's tools." },
    "Cursor / Windsurf": { code: JSON.stringify({ mcpServers: { edgekit: { url: `${o}/mcp` } } }, null, 2), note: "Add this to your MCP settings file (Cursor: ~/.cursor/mcp.json)." },
    "Claude app": { code: `${o}/mcp`, note: "Settings, Connectors, Add custom connector, then paste this link." },
    "HTTP": { code: `curl -s ${o}/api/agent/tools/swap_quote \\\n  -H 'content-type: application/json' \\\n  -d '{"inputMint":"So11111111111111111111111111111111111111112","outputMint":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","amount":"100000000"}'`, note: "Every tool is a POST with its arguments as JSON. The reply is {\"ok\":true,\"result\":…}." },
    "JavaScript": { code: `import { Edgekit, keypairSigner } from "./edgekit.js"; // agent/edgekit.js in the repo\nconst ek = new Edgekit({ baseUrl: "${o}" });\nconst quote = await ek.call("swap_quote", { inputMint, outputMint, amount: "100000000" });\n// Transaction tools: you sign, edgekit never sees the key\nawait ek.swap({ inputMint, outputMint, amount: "100000000", taker }, keypairSigner(web3, keypair));`, note: "No dependencies. Adapters for Solana Agent Kit, GOAT and ElizaOS are in agent/adapters." },
  });

  B.tool({
    id: "agents", group: "Dev", title: "AI agents", desc: "Use every edgekit tool from your AI agent over MCP or the API", icon: "bot", order: 5,
    async render(root) {
      const o = location.origin, snips = SNIPPETS(o), names = Object.keys(snips);
      root.innerHTML = `<h1 class="page-h">AI agents</h1>
        <p class="page-sub">Your agent can use edgekit's tools the way you do here. Read tools return data. Transaction tools return an unsigned transaction that your agent signs with its own wallet, so edgekit never holds a key. No API key needed.</p>
        <div class="card ag-urls"><div class="card-h"><h2>Connect</h2></div>
          <div class="kv"><span>MCP server</span>${copyBtn(`${o}/mcp`, `${o}/mcp`)}</div>
          <div class="kv"><span>Tools (JSON)</span>${copyBtn(`${o}/api/agent/tools`, `${o}/api/agent/tools`)}</div>
          <div class="kv"><span>OpenAPI</span>${copyBtn(`${o}/openapi.json`, `${o}/openapi.json`)}</div>
          <div class="kv"><span>llms.txt</span>${copyBtn(`${o}/llms.txt`, `${o}/llms.txt`)}</div>
        </div>
        <div class="card"><div class="card-h"><h2>Set it up</h2></div>
          <div class="seg" role="tablist" aria-label="Agent" data-tabs>${names.map((n, i) => `<button role="tab" data-n="${esc(n)}" class="${i ? "" : "on"}" aria-selected="${!i}">${esc(n)}</button>`).join("")}</div>
          <div data-snip></div>
        </div>
        <div class="card"><div class="card-h"><h2>How a transaction works</h2></div>
          <ol class="steps"><li>Your agent calls a build tool, like swap_build or launch_pumpfun_build, naming its wallet.</li>
          <li>edgekit returns the transaction unsigned. simulate_transaction shows what it would do.</li>
          <li>Your agent signs it with its own key and sends it with send_transaction (swaps: swap_execute). transaction_status says when it lands.</li></ol>
        </div>
        <div class="card ag-tools"><div class="card-h"><h2 data-count>Tools</h2></div><div data-list>${skeleton(6)}</div></div>`;

      const snipEl = $("[data-snip]", root);
      const paintSnip = (n) => {
        const s = snips[n];
        snipEl.innerHTML = `<div class="ag-code"><pre>${esc(s.code)}</pre><button class="icon-btn" data-copy="${esc(s.code)}" aria-label="Copy" title="Copy">${icon("copy")}</button></div><p class="note ag-note">${esc(s.note)}</p>`;
      };
      root.querySelectorAll("[data-tabs] button").forEach((b) => (b.onclick = () => {
        root.querySelectorAll("[data-tabs] button").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
        paintSnip(b.dataset.n);
      }));
      paintSnip(names[0]);

      const list = $("[data-list]", root);
      let tools;
      try { tools = (await api("/api/agent/tools")).tools; }
      catch (e) { list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
      if (!root.isConnected) return;
      $("[data-count]", root).textContent = `${tools.length} tools`;
      list.innerHTML = `<div class="ag-bar"><input class="input" type="search" placeholder="Search tools" aria-label="Search tools" data-q></div><div class="rows" data-rows></div>`;
      const rows = $("[data-rows]", list);
      const paint = (q) => {
        const ql = q.trim().toLowerCase();
        const shown = tools.filter((t) => !ql || `${t.name} ${t.title} ${t.group} ${t.description}`.toLowerCase().includes(ql));
        rows.innerHTML = shown.length ? shown.map((t) => `<div class="row"><div class="row-main"><div class="row-name">${esc(t.name)}</div><div class="row-sub">${esc(t.description)}</div></div>
          <div class="row-r">${t.kind === "transaction" ? `<span class="tag info">Transaction</span>` : `<span class="tag">${esc(t.group)}</span>`}</div></div>`).join("") : `<div class="empty">No tool matches "${esc(q)}".</div>`;
      };
      $("[data-q]", list).oninput = (e) => paint(e.target.value);
      paint("");
    },
  });
})();
