# edgekit for agents

edgekit puts every Solana tool behind one agent API: prices, swaps, token launches, wallet reads, sends. Read tools return data. Transaction tools return an **unsigned** base64 transaction. Your agent signs it with its own key and sends it. edgekit never sees a key.

Base URL below is a placeholder: use your edgekit site, `https://<your edgekit site>`.

## Four ways in

**1. MCP (any MCP client).** `POST https://<your edgekit site>/mcp` (Streamable HTTP).

Claude Code:
```
claude mcp add --transport http edgekit https://<your edgekit site>/mcp
```
Claude Desktop (`claude_desktop_config.json`, via the `mcp-remote` bridge):
```json
{ "mcpServers": { "edgekit": { "command": "npx", "args": ["-y", "mcp-remote", "https://<your edgekit site>/mcp"] } } }
```
Cursor (`.cursor/mcp.json`):
```json
{ "mcpServers": { "edgekit": { "url": "https://<your edgekit site>/mcp" } } }
```
ElizaOS can connect with `@elizaos/plugin-mcp` (add the plugin, then in character settings):
```json
{ "settings": { "mcp": { "servers": { "edgekit": { "type": "streamable-http", "url": "https://<your edgekit site>/mcp" } } } } }
```
GOAT has no remote-MCP client that we found (its MCP package serves GOAT tools to MCP clients, the other direction): use the GOAT adapter below.

With MCP the client does the signing step itself: take the transaction a tool returns, sign it with your wallet, call `send_transaction`.

**2. JSON API.** `GET /api/agent/tools` lists every tool (name, title, group, kind `read` or `transaction`, description, `inputSchema`, `next`). `POST /api/agent/tools/<name>` with the arguments replies `{ "ok": true, "result": ... }` or `{ "ok": false, "error", "status" }`. `agent/edgekit.js` is a dependency-free client for it.

**3. OpenAPI.** `GET /openapi.json` for GPT actions, LangChain and other OpenAPI toolkits. `GET /llms.txt` is a plain-text guide for an agent reading the site cold.

**4. Adapters** in `agent/adapters/`. Each builds its tools from the live catalog at startup, so new edgekit tools appear with no code change.

| Framework | File | Use |
|---|---|---|
| Solana Agent Kit v2 | `solana-agent-kit.js` | `agent.use(await edgekitPlugin({ baseUrl, z }))` |
| GOAT SDK | `goat.js` | `getTools({ wallet, plugins: [await edgekit({ baseUrl, z, sign })] })` |
| ElizaOS | `elizaos.js` | `plugins: [await edgekitPlugin({ baseUrl })]` |

`z` is your own `zod` import (the converter in `schema-to-zod.js` has no dependency). The header comment in each file has a full example and the package versions it was written against (solana-agent-kit 2.0.10, @goat-sdk/core 0.5.0 with wallet-solana 0.3.1, @elizaos/core 2.0.5, @solana/web3.js 1.98 for the first two).

- **Solana Agent Kit:** signs with `agent.wallet`.
- **GOAT:** its Solana wallet client cannot sign a ready-made transaction, so pass `sign` (for example `keypairSigner(web3, keypair)` from `edgekit.js`). Without it, single-transaction tools fall back to `wallet.sendRawTransaction` (same key, sent through your own RPC).
- **ElizaOS:** reads `SOLANA_PRIVATE_KEY` (or `WALLET_PRIVATE_KEY`) from runtime settings, base58 or base64, like the official Solana plugin. Never logged or returned.

## Sign and send

1. Call a transaction tool (for example `swap_build`) with the agent's own wallet address as the payer (`taker`, `wallet` or similar).
2. Optional but recommended: `simulate_transaction` with the returned transaction.
3. Sign with the agent's key.
4. Call `send_transaction { signedTransaction }`, then `transaction_status { signatures }` until `confirmed`. For `swap_build` results call `swap_execute { signedTransaction, requestId, wallet }` instead.

The adapters do steps 3 and 4 for tools that return a single `transaction` (or a `transactions` list) needing only the agent's wallet. Tools that need extra keys, such as a new mint keypair in the launch tools, are returned unsigned with a note: follow the tool's `next` text and sign them yourself with `signAndSend` in `edgekit.js`.

```js
import { Edgekit, keypairSigner } from "./edgekit.js";
const ek = new Edgekit({ baseUrl: "https://<your edgekit site>" });
await ek.swap({ inputMint, outputMint, amount: "100000000", taker: keypair.publicKey.toBase58() }, keypairSigner(web3, keypair));
```
`keypairSigner` calls `tx.sign` without `await`: fine on @solana/web3.js 1.x, but 3.x signs asynchronously, so add `await` there.

## Safety

- Keys never leave the agent. edgekit only receives signed transactions.
- Run `simulate_transaction` before signing anything you are unsure of. Check the fee payer and the amounts.
- Amounts are raw integers in the token's smallest unit, as strings (1 SOL = `"1000000000"`). Never pass decimals.
- Never send the same signed transaction twice. If a send times out, check `transaction_status` first.
- The adapters refuse to sign a transaction whose fee payer is not the agent's own wallet.
- Give an autonomous agent a small, dedicated wallet.
