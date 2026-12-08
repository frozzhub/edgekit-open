// edgekit plugin for Solana Agent Kit v2 (solana-agent-kit 2.0.10, @solana/web3.js 3.x, zod 4 / 3).
// Plugin shape: { name, methods, actions: Action[], initialize(agent) }; Action = { name, similes, description, examples, schema, handler(agent, input) }.
//
//   import { SolanaAgentKit, KeypairWallet } from "solana-agent-kit";
//   import { z } from "zod";
//   import { edgekitPlugin } from "./adapters/solana-agent-kit.js";
//   const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(await edgekitPlugin({ baseUrl: "https://<your edgekit site>", z }));
//
// One Action per tool in the live catalog. Transaction tools build, sign with agent.wallet (the agent's own key, which
// never leaves it) and send through edgekit's send_transaction; they return the signature. Read tools return the result.
import { VersionedTransaction } from "@solana/web3.js";
import { Edgekit } from "../edgekit.js";
import { schemaToZod } from "./schema-to-zod.js";

const b64ToBytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const bytesToB64 = (u) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s); };

// Sign with the agent's wallet. Refuses a transaction whose fee payer is not this wallet (the model named another address).
const walletSigner = (wallet) => async (b64) => {
  const tx = VersionedTransaction.deserialize(b64ToBytes(b64));
  if (!tx.message.staticAccountKeys[0].equals(wallet.publicKey)) throw new Error("This transaction was built for a different wallet than the agent's. Pass the agent's own address.");
  return bytesToB64((await wallet.signTransaction(tx)).serialize());
};

// Build, then sign and send. Single `transaction` or `transactions[]` (wallet-only signing). Anything needing extra keys
// (e.g. a new mint keypair in launch tools) is returned unsigned: those need a custom flow.
async function run(ek, tool, args, sign) {
  const r = await ek.call(tool.name, args);
  if (tool.kind !== "transaction" || tool.name === "send_transaction" || tool.name === "swap_execute") return r;
  if (tool.name === "swap_build" && typeof r.transaction === "string") {
    return ek.call("swap_execute", { signedTransaction: await sign(r.transaction), requestId: r.requestId, wallet: args.taker });
  }
  if (typeof r.transaction === "string") return { ...r, transaction: undefined, sent: await ek.signAndSend(r.transaction, sign) };
  if (Array.isArray(r.transactions) && r.transactions.every((t) => typeof t === "string")) {
    const sent = [];
    for (const t of r.transactions) sent.push(await ek.signAndSend(t, sign));
    return { ...r, transactions: undefined, sent };
  }
  return { ...r, note: "Not sent: this tool needs extra signers or manual steps. Follow the tool's `next` guidance yourself." };
}

export async function edgekitPlugin({ baseUrl, z, fetch }) {
  if (!z) throw new Error("Pass { z } from your zod install.");
  const ek = new Edgekit({ baseUrl, fetch });
  const tools = await ek.tools();
  return {
    name: "edgekit",
    methods: {},
    initialize() {},
    actions: tools.map((t) => ({
      name: t.name.toUpperCase(),
      similes: [t.title, t.name],
      description: `${t.description}${t.next ? ` Next: ${t.next}` : ""}`,
      examples: [],
      schema: schemaToZod(z, t.inputSchema),
      handler: async (agent, input) => {
        try { return { status: "success", result: await run(ek, t, input, walletSigner(agent.wallet)) }; }
        catch (e) { return { status: "error", message: e.message, code: e.status }; }
      },
    })),
  };
}
