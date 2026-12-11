// Wallet tools: history and PnL, safety scans, close/burn/multisend, revoke, payment requests, and OTC (Payday's locker).
// Left out: nothing from these routes. Market-price OTC offers and a smallest-fill are left out of otc_list_build because
// /api/otc/list refuses both (503) until the locker fields can be checked.
import { mint, wallet, raw, text, obj, RAW, ADDR } from "./common.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FIATS = ["USD", "EUR", "GBP", "THB", "JPY", "AUD", "CAD", "CHF", "SGD", "INR", "PHP", "IDR", "VND", "KRW", "BRL", "MXN", "AED", "TRY", "NGN"];
const DEC = "^(\\d+(\\.\\d*)?|\\.\\d+)$";
const address = (what) => wallet(`The ${what} address`);
const offer = (d = "Offer address (the `listing` / `id` field of an OTC offer)") => ({ type: "string", pattern: ADDR, patternHint: "an offer address", description: d });
const sendOne = "Sign `tx` with `wallet` (it is the fee payer and only signer), then call send_transaction with the signed transaction within about a minute.";
const otcSend = `${sendOne} Afterwards call otc_confirm with the signature so the offer list catches up (optional, read-only). If \`problem\` is set instead of \`tx\`, nothing was built: read it and stop or fix the cause.`;

export default [
  {
    name: "get_wallet_swaps", title: "Wallet swaps and PnL", group: "Wallets", kind: "read",
    description: "A wallet's recent plain SOL-for-coin swaps (last 10 or 100 transactions of type swap) with realised profit and loss per coin, in lamports. Only sells matched by buys seen in this window count as realised; sells of coins bought earlier are marked unmatched. Amounts are raw integers: lamports for SOL, the coin's smallest unit for coins. Returns coins[], totals, and the 20 newest swaps.",
    input: obj({
      address: address("wallet"),
      n: { type: "integer", enum: [10, 100], default: 100, description: "How many recent swap transactions to read: 10 (fast) or 100" },
    }, ["address"]),
    route: { method: "GET", path: "/api/wallet/swaps" },
  },
  {
    name: "get_priced_coins", title: "Wallet coins with a market price", group: "Data", kind: "read",
    description: "The coins in a wallet that have a market price, with name, symbol, icon and decimals (no amounts: use get_portfolio for balances). Use it to tell real holdings from airdropped spam. Lists at most 200.",
    input: obj({ address: address("wallet") }, ["address"]),
    route: { method: "GET", path: "/api/wallet/priced" },
    shape: (d) => ({ address: d.address, total: d.coins.length, coins: d.coins.slice(0, 200) }),
  },
  {
    name: "scan_wallet_nfts", title: "NFT scam check", group: "Wallets", kind: "read",
    description: "Scan the NFTs in a wallet (up to 2000) for scam flags: links or 'claim/reward' words in the name or description, no verified collection, unverified compressed NFTs. Returns groups by collection with counts; items are listed only for flagged (scam) NFTs, up to 25 per group and 50 groups.",
    input: obj({ address: address("wallet") }, ["address"]),
    route: { method: "GET", path: "/api/walletscan/nfts" },
    shape: (d) => ({ ...d, groups: d.groups.slice(0, 50).map((g) => ({ ...g, items: g.items.filter((i) => i.scam).slice(0, 25) })), groupsOmitted: Math.max(0, d.groups.length - 50) }),
  },
  {
    name: "check_address_poisoning", title: "Address poisoning check", group: "Wallets", kind: "read",
    description: "Read a wallet's last 300 transactions and find look-alike addresses (same first and last 3 characters as an address the wallet really sent to or was really paid by; `paidYou` marks the second kind), the trick poisoners use to get you to copy the wrong address. Returns the addresses it really sent to (`sent`) and the `lookalikes` with the real address, the fake one, and whether the fake sent dust or zero-value transfers. Never send to a `fake` address. Can take up to 30 seconds.",
    input: obj({ address: address("wallet") }, ["address"]),
    route: { method: "GET", path: "/api/walletscan/poison" },
  },
  {
    name: "close_empty_accounts_build", title: "Close empty token accounts", group: "Token", kind: "transaction",
    description: "Build transactions that close a wallet's empty token accounts and send the rent (about 0.002 SOL each) back to the wallet. Closes up to 200 accounts per call, in as few transactions as fit. Returns txs[] (base64, unsigned) and a summary: count, lamports back, network fees (lamports), accounts still to do (`more`), accounts skipped and why.",
    input: obj({ wallet: wallet("The wallet whose empty token accounts to close; it signs and pays the fee") }, ["wallet"]),
    route: { method: "POST", path: "/api/tools/close" },
    shape: (d) => ({ ...d, summary: { ...d.summary, accounts: d.summary.accounts.slice(0, 20) } }),
    next: "Sign every entry of `txs` with `wallet` and send each one with send_transaction, all within about a minute of building (they share one blockhash and don't depend on each other). If summary.more > 0, call this tool again after they land. If txs is empty there is nothing to close. If one fails, call this tool again for a fresh list rather than resending an old one.",
  },
  {
    name: "burn_tokens_build", title: "Burn tokens", group: "Token", kind: "transaction", destructive: true,
    description: "Build a transaction that permanently destroys some or all of a wallet's balance of one coin, and optionally closes the emptied token account to get its rent back. Burned coins cannot be recovered. Refuses wrapped SOL, coins whose owner must approve burns, and frozen accounts. Provide `all: true` or a raw `amount`. Returns txs[] (one transaction) and a summary (amount and balance in the coin's raw units, decimals, whether the account closes, rentBack in lamports, fees in lamports, note).",
    input: obj({
      wallet: wallet("The wallet that holds the coin; it signs and pays the fee"),
      mint: mint("The coin to burn"),
      all: { type: "boolean", description: "true to burn the whole balance. Takes priority over amount" },
      amount: raw("How much to burn, raw integer in the coin's smallest unit. Needed unless all is true"),
      close: { type: "boolean", description: "true to also close the token account and reclaim its rent. Only happens when the whole balance is burned; otherwise the summary note says why it stayed open" },
    }, ["wallet", "mint"]),
    route: { method: "POST", path: "/api/tools/burn" },
    next: "Check summary.amount and summary.mint are what you meant to burn (this cannot be undone), sign txs[0] with `wallet`, then send it with send_transaction within about a minute.",
  },
  {
    name: "multisend_build", title: "Send SOL or a coin to many wallets", group: "Wallets", kind: "transaction", destructive: true,
    description: "Build the transactions that send SOL or one coin from a wallet to up to 200 recipients, packed into as few transactions as fit. Amounts are raw integers (lamports for SOL, the coin's smallest unit for coins). The wallet pays network fees and, for coins, rent for any recipient that has no account for the coin yet. Refuses duplicate recipients, your own address, token accounts, program addresses, non-transferable coins and coins with transfer hooks. Returns txs[] and a summary: total, fees and rent in lamports, newAccounts, txCount and `split` (how many rows each transaction covers, in row order).",
    input: obj({
      wallet: wallet("The sender; it signs and pays"),
      mint: { type: "string", pattern: `^(SOL|${ADDR.slice(1, -1)})$`, patternHint: "SOL or a coin mint address", description: "The string SOL to send native SOL, or the coin's mint address" },
      rows: { type: "array", minItems: 1, maxItems: 200, description: "The recipients, in order", items: obj({
        to: wallet("Recipient wallet address"),
        amount: raw("Amount for this recipient, raw integer in the smallest unit (lamports for SOL). Must be above 0"),
        line: { type: "integer", minimum: 1, maximum: 999999, description: "Optional label used in error messages (defaults to the row's position)" },
      }, ["to", "amount"]) },
    }, ["wallet", "mint", "rows"]),
    route: { method: "POST", path: "/api/tools/multisend" },
    next: "Sign every entry of `txs` with `wallet` and send each with send_transaction, all within about a minute of building (one shared blockhash; they are independent, so order doesn't matter). If any fail or time out, check each with transaction_status first: a row did not land only if its transaction failed, or is still unknown after its blockhash expired (about 2 minutes after building). Never rebuild and resend the whole list after a partial success: that pays the ones that landed twice. Use summary.split to see which rows each transaction covered and build a new call with only the rows that did not land.",
  },
  {
    name: "revoke_authority_build", title: "Revoke mint or freeze authority", group: "Dev", kind: "transaction", destructive: true,
    description: "Build a transaction that permanently removes a coin's mint authority (no more can ever be created) or freeze authority (no one can ever freeze holders). The wallet must currently hold that authority. This cannot be undone. Refused for coins whose new accounts start frozen. Returns tx (base64, unsigned) and a summary (which, mint, token program, fee in lamports).",
    input: obj({
      wallet: wallet("The wallet that holds the authority; it signs and pays the fee"),
      mint: mint("The coin"),
      which: { type: "string", enum: ["mint", "freeze"], description: "Which authority to revoke" },
    }, ["wallet", "mint", "which"]),
    route: { method: "POST", path: "/api/dev/revoke" },
    next: "Sign `tx` with `wallet`, then send it with send_transaction within about a minute.",
  },
  {
    name: "create_payment_request", title: "Create a payment request", group: "Wallets", kind: "read",
    description: "Make a Solana Pay request to get paid in SOL or USDC. Price it in the token (amount like \"0.5\") or in a fiat currency (set fiat; the rate is locked now and the token amount rounded up). Returns the `link` (solana: URL a payer's wallet opens), a `reference` address, and `raw` (the amount in the token's smallest unit). Nothing is signed or sent. Pass reference, raw and token to check_payment_status to see if it was paid.",
    input: obj({
      recipient: wallet("The wallet that gets paid (must be a normal wallet, not a token account)"),
      token: { type: "string", enum: ["SOL", "USDC"], description: "What the payer sends" },
      amount: { type: "string", pattern: DEC, patternHint: "a decimal number with a dot, like 0.5", maxLength: 30, description: "The price as plain decimal text. In token units (SOL up to 9 decimals, USDC up to 6) or, if fiat is set, in that currency (up to 2 decimals). No commas" },
      fiat: { type: "string", enum: FIATS, description: "Price in this currency instead of the token. Leave out to price in the token" },
      label: text("Shown to the payer, e.g. a shop name (up to 32 characters are kept)", 100),
      message: text("A note shown to the payer (up to 80 characters are kept)", 200),
    }, ["recipient", "token", "amount"]),
    route: { method: "POST", path: "/api/pay/request" },
    shape: ({ qr, ...r }) => r,
    next: "Give the payer `link`. Poll check_payment_status every few seconds with reference, recipient, raw (as amountRaw) and token until status is paid.",
  },
  {
    name: "check_payment_status", title: "Check a payment request", group: "Wallets", kind: "read",
    description: "Whether a payment request from create_payment_request was paid. Says paid only when a confirmed, successful transaction carrying the reference moved at least the amount of the right token into the recipient, and that transaction wasn't already counted for another request. Returns status waiting, paid (with signature and received, raw units) or mismatch (with a reason, e.g. too little or wrong token).",
    input: obj({
      reference: wallet("The `reference` address from create_payment_request"),
      recipient: wallet("The recipient wallet from the request"),
      amountRaw: raw("The request's `raw` amount: lamports for SOL, USDC units (6 decimals) for USDC"),
      token: { type: "string", enum: ["SOL", "USDC"], description: "The request's token" },
    }, ["reference", "recipient", "amountRaw", "token"]),
    route: { method: "GET", path: "/api/pay/status" },
    map: (a) => ({ query: { reference: a.reference, recipient: a.recipient, amount: a.amountRaw, mint: a.token === "USDC" ? USDC : undefined } }),
  },

  // ---------- OTC: Payday's on-chain locker (pump.fun coins only, priced in SOL) ----------
  {
    name: "otc_config", title: "OTC settings", group: "Trade", kind: "read",
    description: "The OTC locker's current settings: whether new offers and buys are paused, whether market-cap offers are on, expiry limits. Check `paused` before building a list or fill.",
    input: obj({}),
    route: { method: "GET", path: "/api/otc/config" },
  },
  {
    name: "otc_listings", title: "OTC offers for sale", group: "Trade", kind: "read",
    description: "Open OTC offers to buy (sellers' pump.fun coins at a set price), newest first, optionally for one coin. Each has an id (offer address), the coin, seller, remaining and total amounts (raw), expiry, ask market cap in USD and how far it is over or under the market. Skip ones whose status isn't open or partly, or that have ended. Lists at most 50.",
    input: obj({ mint: mint("Only offers for this coin") }),
    route: { method: "GET", path: "/api/otc/listings" },
    map: (a) => ({ query: { mint: a.mint } }),
    shape: (d) => (Array.isArray(d?.listings) ? { ...d, listings: d.listings.slice(0, 50) } : d),
  },
  {
    name: "otc_my_offers", title: "A wallet's OTC offers", group: "Trade", kind: "read",
    description: "Every OTC offer a wallet made, plus private offers made for it, with status (open, partly, sold, cancelled, expired) and what is left. An offer that has ended with coins left needs otc_return_build to get the coins back.",
    input: obj({ wallet: wallet("The wallet to look up") }, ["wallet"]),
    route: { method: "GET", path: "/api/otc/listings" },
    map: (a) => ({ query: { wallet: a.wallet, mine: "1" } }),
  },
  {
    name: "otc_listing", title: "One OTC offer", group: "Trade", kind: "read",
    description: "Details of one OTC offer by its address: coin (mint and decimals read from chain), seller, price, amount left, expiry, status, private-buyer wallet if any. Read it before otc_fill_build.",
    input: obj({ listing: offer() }, ["listing"]),
    route: { method: "GET", path: "/api/otc/listing/{listing}" },
    map: () => ({}),
  },
  {
    name: "otc_coin_check", title: "Can this coin be listed OTC", group: "Trade", kind: "read",
    description: "Whether a coin can be listed in the OTC locker (only pump.fun coins that can't be minted or frozen), with its decimals, total supply (raw), market cap and SOL's USD price read from chain. Add a wallet to get how much of it that wallet holds (`held`, raw). Use before otc_list_build.",
    input: obj({ mint: mint("The coin"), wallet: wallet("Also report this wallet's balance of the coin") }, ["mint"]),
    route: { method: "GET", path: "/api/otc/coin/{mint}" },
    map: (a) => ({ query: { wallet: a.wallet } }),
  },
  {
    name: "otc_holdings", title: "OTC-listable coins in a wallet", group: "Trade", kind: "read",
    description: "The pump.fun coins in a wallet that the OTC locker may take, with raw amounts. Pick the coin to list from here.",
    input: obj({ wallet: wallet("The wallet to look up") }, ["wallet"]),
    route: { method: "GET", path: "/api/otc/holdings/{wallet}" },
    map: () => ({}),
  },
  {
    name: "otc_history", title: "OTC history", group: "Trade", kind: "read",
    description: "A wallet's past OTC buys and sales: side, coin, amount, SOL paid or received, fee and signature.",
    input: obj({ wallet: wallet("The wallet to look up") }, ["wallet"]),
    route: { method: "GET", path: "/api/otc/history/{wallet}" },
    map: () => ({}),
  },
  {
    name: "otc_confirm", title: "Tell OTC an offer transaction landed", group: "Trade", kind: "read",
    description: "After your own OTC list, fill, cancel or return transaction confirmed, call this with its signature so the offer lists update sooner. Read-only for you and optional.",
    input: obj({ signature: { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{64,90}$", patternHint: "a transaction signature", description: "Signature of the confirmed transaction" } }, ["signature"]),
    route: { method: "GET", path: "/api/otc/confirm/{signature}" },
    map: () => ({}),
  },
  {
    name: "otc_list_build", title: "List coins for sale OTC", group: "Trade", kind: "transaction", destructive: true,
    description: "Build a transaction that puts coins into the OTC locker's vault as an offer at your price. The coins leave the wallet until they sell, you cancel, or the offer ends; the wallet also pays a refundable deposit of about 0.0033 SOL. You get 95% of each sale in SOL (Payday keeps 5%). Price it by market cap (mode usd, mcapUsd in dollars for the whole supply) or a fixed SOL total for this amount (mode fixed, totalLamports). The server test-runs it and refuses anything that costs more than the deposit and fees. Returns tx, the new offer address `listing`, costLamports (what leaves the wallet in the test run) and a summary, or `problem`.",
    input: obj({
      wallet: wallet("The seller; it signs and pays"),
      mint: mint("The coin to sell"),
      amountRaw: raw("How much to sell, raw integer in the coin's smallest unit; the wallet must hold it"),
      mode: { type: "string", enum: ["usd", "fixed"], description: "usd = price as a market cap in dollars (paid in SOL at the price when it sells); fixed = a fixed SOL total for this amount" },
      mcapUsd: { type: "string", pattern: "^\\d{1,15}(\\.\\d{1,6})?$", patternHint: "dollars like 250000", description: "Required for mode usd: the market cap in USD you sell at (whole supply), plain number, up to 6 decimals" },
      totalLamports: { type: "string", pattern: RAW, patternHint: "a whole number as a string in lamports", description: "Required for mode fixed: the total price for amountRaw in lamports (1 SOL = 1000000000)" },
      expiresIn: { type: "integer", minimum: 600, maximum: 7776000, description: "Seconds until the offer ends: 600 (10 minutes) to 7776000 (90 days)" },
      buyer: wallet("Optional: only this wallet may buy (a private offer). Not your own wallet"),
    }, ["wallet", "mint", "amountRaw", "mode", "expiresIn"]),
    route: { method: "POST", path: "/api/otc/list" },
    next: `Run otc_coin_check first to see the coin is allowed and what the wallet holds. ${otcSend} The offer's share link is <site>/#/otc/<listing>.`,
  },
  {
    name: "otc_fill_build", title: "Buy from an OTC offer", group: "Trade", kind: "transaction", destructive: true,
    description: "Build a transaction that buys amountRaw of an OTC offer with SOL. The reply shows what you pay in lamports: `pay` (price, includes Payday's 5% `fee`), `toSeller`, and `maxPay` (the most you can be charged if the price moves; the buy fails instead of going over it), plus `costLamports` (what leaves the wallet in the test run, with fees and any token account deposit). Returns tx, mint, decimals and those figures, or `problem`.",
    input: obj({
      wallet: wallet("The buyer; it signs and pays"),
      listing: offer(),
      amountRaw: raw("How much to buy, raw integer in the coin's smallest unit; at most what is left in the offer and at least its smallest fill"),
    }, ["wallet", "listing", "amountRaw"]),
    route: { method: "POST", path: "/api/otc/fill" },
    next: `Read the offer with otc_listing and check pay and costLamports against what you want to spend before signing. ${otcSend} If building fails because the price changed, build again. Never sign two fills for the same offer at once: both could land. If a fill's status is unknown, wait until its blockhash expired (about 2 minutes after building) before building another.`,
  },
  {
    name: "otc_cancel_build", title: "Cancel an OTC offer", group: "Trade", kind: "transaction",
    description: "Build a transaction that cancels your open OTC offer and returns the unsold coins and the deposit to the seller wallet. Free. Only the seller can do it. Returns tx and costLamports (network fee in the test run), or `problem`.",
    input: obj({ wallet: wallet("The seller; it signs and pays the fee"), listing: offer() }, ["wallet", "listing"]),
    route: { method: "POST", path: "/api/otc/cancel" },
    next: otcSend,
  },
  {
    name: "otc_return_build", title: "Return coins from an ended OTC offer", group: "Trade", kind: "transaction",
    description: "Build a transaction that returns the coins left in an OTC offer that has ended (expired) to the seller. Free. Only the seller can do it. Returns tx and costLamports, or `problem`. Use otc_my_offers to find ended offers that still hold coins.",
    input: obj({ wallet: wallet("The seller; it signs and pays the fee"), listing: offer() }, ["wallet", "listing"]),
    route: { method: "POST", path: "/api/otc/return" },
    next: otcSend,
  },
  {
    name: "token_check", title: "Token safety check", group: "Token", kind: "read",
    description: "The checks buyers run before buying a coin, read live from the chain: mint and freeze authority, Token-2022 extensions (permanent delegate, transfer fee, hooks), top holders with their share (%), the creator's share, and pump.fun curve state. `lines` is a plain-English reading with ok/warn/err levels.",
    input: obj({ mint: mint("The coin to check") }, ["mint"]),
    route: { method: "GET", path: "/api/tools/check/{mint}" },
    map: () => ({}),
  },
  {
    name: "get_token_info", title: "Token authorities and metadata", group: "Dev", kind: "read",
    description: "A coin's on-chain facts: token program, decimals, raw supply, mint and freeze authority (null if revoked), and metadata (name, symbol, uri, update authority, mutable). Use before revoke_authority_build to see what is still live.",
    input: obj({ mint: mint() }, ["mint"]),
    route: { method: "GET", path: "/api/dev/token/{mint}" },
    map: () => ({}),
  },
];
