// Swaps through Jupiter (the same /api/swap routes the Swap page uses, our referral fee included).
import { mint, wallet, raw, bps, signedTx, obj, SOL } from "./common.js";

const swapIn = (withTaker) => obj({
  inputMint: mint(`Token to sell. SOL is ${SOL}`),
  outputMint: mint(`Token to buy. SOL is ${SOL}`),
  amount: raw("How much of inputMint to sell, raw integer in its smallest unit (1 SOL = 1000000000)"),
  ...(withTaker ? { taker: wallet("The wallet that will sign and pay") } : {}),
  slippageBps: bps("Max slippage in basis points (100 = 1%). Leave out for Jupiter's automatic slippage", 5000),
}, withTaker ? ["inputMint", "outputMint", "amount", "taker"] : ["inputMint", "outputMint", "amount"]);

export default [
  {
    name: "swap_quote", title: "Swap quote", group: "Trade", kind: "read",
    description: "Price any Solana token swap through Jupiter: how much you'd get (outAmount, raw), the minimum after slippage (otherAmountThreshold), price impact (%) and the route. No wallet needed.",
    input: swapIn(false),
    route: { method: "GET", path: "/api/swap/order" },
    shape: ({ transaction, requestId, ...q }) => q,
  },
  {
    name: "swap_build", title: "Build a swap", group: "Trade", kind: "transaction",
    description: "Build a Jupiter swap for a wallet to sign: sell amount of inputMint for outputMint. Returns transaction (base64, unsigned) and requestId plus the quote. If the wallet can't cover it, transaction is null and problem says why.",
    input: swapIn(true),
    route: { method: "GET", path: "/api/swap/order" },
    next: "Sign `transaction` with the taker wallet, then call swap_execute with { signedTransaction, requestId, wallet } within about a minute. Don't use send_transaction for these.",
  },
  {
    name: "swap_execute", title: "Execute a signed swap", group: "Trade", kind: "transaction", destructive: true,
    description: "Send a swap from swap_build after the taker signed it. Jupiter lands it and answers with the signature. If the result is unknown (HTTP 504, signature included), check transaction_status before building another swap, so you never buy twice. Unknown is final only after the swap's blockhash expired, about 2 minutes after swap_build.",
    input: obj({ signedTransaction: signedTx(), requestId: { type: "string", minLength: 1, maxLength: 200, description: "requestId from swap_build" }, wallet: wallet("The taker wallet (checked against the signature)") }, ["signedTransaction", "requestId", "wallet"]),
    route: { method: "POST", path: "/api/swap/execute" },
  },
];
