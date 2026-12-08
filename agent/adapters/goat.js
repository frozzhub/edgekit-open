// edgekit plugin for GOAT SDK (@goat-sdk/core 0.5.0, @goat-sdk/wallet-solana 0.3.1, @solana/web3.js 3.x).
// Plugin shape: a PluginBase subclass; getTools(walletClient) returns tools made with createTool({ name, description, parameters: zod }, execute).
// GOAT's core uses zod 3: pass the `z` from a zod 3 install.
//
//   import { getTools } from "@goat-sdk/core";
//   import { solana } from "@goat-sdk/wallet-solana";
//   import { z } from "zod";
//   import { keypairSigner } from "./edgekit.js";
//   import { edgekit } from "./adapters/goat.js";
//   const plugin = await edgekit({ baseUrl: "https://<your edgekit site>", z, sign: keypairSigner(web3, keypair) });
//   const tools = await getTools({ wallet: solana({ keypair, connection }), plugins: [plugin] });
//
// LIMIT: GOAT's Solana wallet client keeps its key private and has no "sign this transaction" method (only
// sendTransaction from instructions and sendRawTransaction, which signs AND sends through the wallet's own RPC).
// So the closest correct thing: pass `sign` (e.g. keypairSigner) to sign and relay through edgekit's send_transaction.
// Without `sign`, plain transaction tools fall back to wallet.sendRawTransaction (same key, sent via your RPC);
// swap_build needs `sign` because swap_execute wants the signed transaction.
import { PluginBase, createTool } from "@goat-sdk/core";
import { Edgekit } from "../edgekit.js";
import { schemaToZod } from "./schema-to-zod.js";

// Build, then sign and send. Single `transaction` or `transactions[]`; tools that need extra signers are returned unsigned.
async function run(ek, tool, args, wallet, sign) {
  const r = await ek.call(tool.name, args);
  if (tool.kind !== "transaction" || tool.name === "send_transaction" || tool.name === "swap_execute") return r;
  const send = async (b64) => {
    if (sign) return ek.signAndSend(b64, sign);
    if (typeof wallet.sendRawTransaction !== "function") throw new Error("Pass { sign } to edgekit(): this wallet client can't sign on its own.");
    return { signature: (await wallet.sendRawTransaction(b64)).hash, status: "confirmed" };
  };
  if (tool.name === "swap_build" && typeof r.transaction === "string") {
    if (!sign) throw new Error("swap_build needs { sign } (swap_execute takes the signed transaction).");
    return ek.call("swap_execute", { signedTransaction: await sign(r.transaction), requestId: r.requestId, wallet: args.taker });
  }
  if (typeof r.transaction === "string") return { ...r, transaction: undefined, sent: await send(r.transaction) };
  if (Array.isArray(r.transactions) && r.transactions.every((t) => typeof t === "string")) {
    const sent = [];
    for (const t of r.transactions) sent.push(await send(t));
    return { ...r, transactions: undefined, sent };
  }
  return { ...r, note: "Not sent: this tool needs extra signers or manual steps. Follow the tool's `next` guidance yourself." };
}

export class EdgekitPlugin extends PluginBase {
  constructor(ek, tools, z, sign) {
    super("edgekit", []);
    Object.assign(this, { ek, catalog: tools, z, sign });
  }
  supportsChain(chain) { return chain.type === "solana"; }
  getTools(wallet) {
    return this.catalog.map((t) => createTool(
      { name: t.name, description: `${t.description}${t.next ? ` Next: ${t.next}` : ""}`, parameters: schemaToZod(this.z, t.inputSchema) },
      (args) => run(this.ek, t, args, wallet, this.sign),
    ));
  }
}

export async function edgekit({ baseUrl, z, sign, fetch }) {
  if (!z) throw new Error("Pass { z } from your zod install.");
  const ek = new Edgekit({ baseUrl, fetch });
  return new EdgekitPlugin(ek, await ek.tools(), z, sign);
}
