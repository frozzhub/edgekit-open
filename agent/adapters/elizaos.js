// edgekit plugin for ElizaOS (@elizaos/core 2.0.5). Plugin = { name, description, actions }; Action = { name, description, parameters: ActionParameter[], validate, handler }.
// ElizaOS actions take JSON Schema parameters directly, so no zod is needed here.
//
//   import { edgekitPlugin } from "./adapters/elizaos.js";
//   export const character = { name: "Agent", plugins: [await edgekitPlugin({ baseUrl: "https://<your edgekit site>" })], settings: {...} };
//
// Signing: like the official Solana plugin, the key comes from runtime settings SOLANA_PRIVATE_KEY (or WALLET_PRIVATE_KEY),
// base58 or base64. It is read per call, used to sign, and never logged or returned. Without it, read tools still work
// and transaction tools return an error. Transaction tools build, sign and send through edgekit's send_transaction.
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { Edgekit } from "../edgekit.js";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error("not base58"); n = n * 58n + BigInt(i); }
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}
async function loadKeypair(runtime) {
  const k = runtime.getSetting("SOLANA_PRIVATE_KEY") ?? runtime.getSetting("WALLET_PRIVATE_KEY");
  if (!k) throw new Error("No SOLANA_PRIVATE_KEY in the agent's settings, so it can't sign.");
  for (const dec of [b58decode, (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]) {
    try { return await Keypair.fromSecretKey(dec(String(k))); } catch { /* try the next format */ }
  }
  throw new Error("SOLANA_PRIVATE_KEY is not a valid base58 or base64 secret key."); // never echo the value
}
const signer = (keypair) => async (b64) => {
  const tx = VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  if (!tx.message.staticAccountKeys[0].equals(keypair.publicKey)) throw new Error("This transaction was built for a different wallet than the agent's. Use the agent's own address.");
  await tx.sign([keypair]);
  let s = ""; for (const b of tx.serialize()) s += String.fromCharCode(b);
  return btoa(s);
};

// Build, then sign and send. Single `transaction` or `transactions[]`; tools that need extra signers are returned unsigned.
async function run(ek, tool, args, runtime) {
  const r = await ek.call(tool.name, args);
  if (tool.kind !== "transaction" || tool.name === "send_transaction" || tool.name === "swap_execute") return r;
  const sign = signer(await loadKeypair(runtime));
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

export async function edgekitPlugin({ baseUrl, fetch }) {
  const ek = new Edgekit({ baseUrl, fetch });
  const tools = await ek.tools();
  return {
    name: "edgekit",
    description: "Every Solana tool from edgekit: prices, swaps, launches, wallets, sends. Transaction tools sign with the agent's own key.",
    actions: tools.map((t) => ({
      name: `EDGEKIT_${t.name.toUpperCase()}`,
      description: `${t.description}${t.next ? ` Next: ${t.next}` : ""}`,
      similes: [t.name, t.title],
      examples: [],
      parameters: Object.entries(t.inputSchema.properties || {}).map(([name, schema]) => ({
        name, description: schema.description || name, required: (t.inputSchema.required || []).includes(name), schema,
      })),
      validate: async () => true,
      handler: async (runtime, _message, _state, options, callback) => {
        try {
          const result = await run(ek, t, options?.parameters || {}, runtime);
          const text = JSON.stringify(result);
          await callback?.({ text, actions: [`EDGEKIT_${t.name.toUpperCase()}`] });
          return { success: true, text, data: { result } };
        } catch (e) {
          const text = `${t.name} failed: ${e.message}`;
          await callback?.({ text });
          return { success: false, text, error: e.message };
        }
      },
    })),
  };
}
