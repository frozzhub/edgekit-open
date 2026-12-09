// Coin launches and creator-fee claims: pump.fun, Raydium LaunchLab, Meteora DAMM v2 pools, Meteora Dynamic Bonding Curve.
// The coin image upload (/api/launch/media, multipart only) is the native upload_image tool in ../native.js.
// Left out: /m/* (serves the saved image and metadata JSON; it is a file host, not a tool).
// The launch_pumpfun_metadata step is shared: LaunchLab, Meteora and DBC launches also take its `uri`.
import { SOL, wallet, mint, raw, bps, text, signedTx, obj } from "./common.js";

const KEYPAIR = "a new keypair you generate for this launch. If the create failed or its outcome is unknown, retry this launch with the same keypair, so only one coin can land at that address; use a new one only for a different launch";
const feeShares = {
  type: "array", minItems: 2, maxItems: 10,
  description: "Optional fee split for creator fees: 2 to 10 wallets, shares in basis points that add up to exactly 10000. Normal wallets only (no program accounts), each once. It is locked for good once set, so it can't be changed later. Leave out to keep all creator fees.",
  items: obj({ address: wallet("Wallet that gets this share"), bps: { ...bps("Share in basis points (100 = 1%)", 10000), minimum: 1 } }, ["address", "bps"]),
};
const quoteMints = { type: "array", maxItems: 20, items: mint("A pair token mint"), description: "Pair tokens (other than SOL) you launched coins against. Only needed for pairs the app can't find by itself, such as another pump.fun coin." };
const checkIn = (extra = {}, extraReq = []) => obj({ wallet: wallet("The wallet that signs"), ...extra, transaction: signedTx("The transaction to test-run, base64, signed or not") }, ["wallet", ...extraReq, "transaction"]);

const LL_PLATFORMS = ["4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4", "FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1"];
const llProps = {
  platform: { type: "string", enum: LL_PLATFORMS, description: "Platform id: 4Bu96X... is Raydium, FfYek5... is LetsBonk. Both move the coin to a Raydium CPMM pool when the curve fills. Get fees and limits from launchlab_options." },
  quoteMint: mint("Pair token the curve raises in. SOL (default) or USD1 are the listed ones; check others with launchlab_pair_check"),
  supply: raw("Total supply, raw units (6 decimals). Default 1000000000000000 (1 billion coins)"),
  totalSellA: raw("Amount sold on the curve, raw units. Default 793100000000000"),
  raise: raw("Raise target in the pair token's raw units. Default 85000000000 for SOL (85 SOL), 12500000000 for USD1"),
  totalLocked: raw("Coins locked for the creator on a vesting schedule, raw units. Default 0"),
  cliff: raw("Seconds before the locked coins start to unlock (max 10 years). Needs totalLocked above 0"),
  unlock: raw("Seconds the locked coins unlock over (max 10 years). Required when totalLocked is above 0"),
  creatorFeeOn: { type: "integer", minimum: 0, maximum: 1, description: "Creator fee in 0 = the pair token only, 1 = both tokens. Default 0" },
  token2022: { type: "boolean", description: "Make the coin a Token-2022 token (default false: plain SPL token with Metaplex metadata)" },
  transferFeeBps: { type: "integer", minimum: 1, maximum: 500, description: "Token-2022 only: fee on every transfer in basis points, 1 to 500 (5% max). Needs transferFeeMax" },
  transferFeeMax: raw("Token-2022 transfer fee cap per transfer, raw units, above 0. Needed with transferFeeBps"),
  slippageBps: bps("Slippage floor on the dev buy in basis points (default 100 = 1%)", 5000),
  devBuy: raw("Dev buy: how much of the pair token to spend, raw units (lamports for SOL, max 50 SOL on a build). \"0\" or leave out for none"),
};
const llOpts = (withBuild) => obj({
  ...(withBuild ? { wallet: wallet("The wallet that creates the coin, signs and pays"), mint: mint(`Public key of the new coin's mint: ${KEYPAIR}. It must sign the create transaction`), name: text("Coin name, 1 to 32 characters. Must match the name saved in the metadata exactly", 32), symbol: { type: "string", pattern: "^\\S{1,10}$", patternHint: "1 to 10 characters with no spaces", description: "Ticker, 1 to 10 characters, no spaces. Must match the metadata exactly" }, uri: { type: "string", maxLength: 200, description: "The uri returned by launch_pumpfun_metadata" } } : {}),
  ...llProps,
}, withBuild ? ["wallet", "mint", "name", "symbol", "uri", "platform"] : ["platform"]);

const mtFee = obj({
  startBps: { type: "integer", minimum: 1, maximum: 9900, description: "Starting trading fee in basis points (100 = 1%), 1 to 9900" },
  scheduler: { type: "string", enum: ["none", "time", "mcap"], description: "How the fee falls: none = flat at startBps (default), time = steps over time, mcap = steps as the price rises" },
  curve: { type: "string", enum: ["linear", "exponential"], description: "Shape of the fee drop (default linear)" },
  endBps: { type: "integer", minimum: 1, maximum: 9899, description: "Ending fee, below startBps. Needed unless scheduler is none" },
  periods: { type: "integer", minimum: 1, maximum: 1000, description: "Number of fee steps (1 to 1000). Needed unless scheduler is none" },
  periodLength: { type: "integer", minimum: 1, description: "time scheduler: length of each step in seconds (or slots if activation.type is slot), at most 31 days each" },
  priceMultiple: { type: "number", description: "mcap scheduler: price multiple at the last step, above 1, at most 10000" },
  expiration: { type: "integer", minimum: 1, description: "mcap scheduler: seconds after opening when the schedule ends (at most a year)" },
  dynamic: { type: "boolean", description: "Add a dynamic fee that rises when the price swings" },
  maxPriceChangeBps: { type: "integer", minimum: 1, maximum: 1500, description: "Dynamic fee's price move in basis points (default 1500)" },
  compoundingBps: bps("Compounding pools only (collectFeeMode 2): share of fees added back to the pool, basis points", 10000),
}, ["startBps"]);
const mtPool = {
  quoteMint: mint("Quote token of the pool: SOL (default) or USDC (EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v)"),
  collectFeeMode: { type: "integer", minimum: 0, maximum: 2, description: "Fees collected in 0 = both tokens, 1 = quote token only (default), 2 = compounding (full range only, needs both amounts)" },
  pricing: { type: "string", enum: ["price", "amounts"], description: "price (default): you set the start price and baseAmount; amounts: you set baseAmount and quoteAmount and the price follows" },
  baseAmount: raw("Coins to put in the pool, raw units of the coin"),
  quoteAmount: raw("Quote tokens to put in, raw units. Needed when pricing is amounts"),
  price: { type: "string", description: "Start price as a plain decimal string, quote tokens per 1 coin as wallets show them (like \"0.000012\"). Needed when pricing is price" },
  range: obj({ full: { type: "boolean", description: "false to set your own range (default is the full range)" }, min: { type: "string", description: "Range bottom price, plain decimal string" }, max: { type: "string", description: "Range top price, plain decimal string" } }),
  oneSided: { type: "boolean", description: "With pricing price: the range starts at the start price, so the pool holds only the coin" },
  decimals: { type: "integer", minimum: 0, maximum: 9, description: "New coin only: decimals (default 6). For maths in meteora_pool_quote of a coin that doesn't exist yet" },
  token2022: { type: "boolean", description: "New coin only: make it a Token-2022 token (default false)" },
};
const mtFresh = {
  mint: mint(`New coin only: public key of the new coin's mint, ${KEYPAIR}. It must sign the token transaction`),
  name: text("New coin only: name, 1 to 32 characters, must match the metadata", 32),
  symbol: { type: "string", pattern: "^\\S{1,10}$", patternHint: "1 to 10 characters with no spaces", description: "New coin only: ticker, 1 to 10 characters, no spaces, must match the metadata" },
  uri: text("New coin only: the uri returned by launch_pumpfun_metadata", 200),
  supply: raw("New coin only: total supply minted to your wallet, raw units. The pool takes baseAmount of it"),
  revokeMint: { type: "boolean", description: "New coin only: revoke the mint authority after minting so no more can ever be made (default true)" },
  mutable: { type: "boolean", description: "New coin only: keep the metadata editable (default false)" },
};

const dbcSpec = obj({
  quoteMint: mint("Pair token (default SOL). Check it with dbc_pair_check"),
  tokenType: { type: "integer", enum: [0, 1], description: "0 = SPL token (default), 1 = Token-2022" },
  decimals: { type: "integer", enum: [6, 7, 8, 9], description: "Coin decimals (default 6)" },
  supply: { type: "integer", minimum: 1, maximum: 1e15, description: "Total supply in whole coins (default 1000000000)" },
  leftover: { type: "integer", minimum: 0, description: "Whole coins kept back for rounding (default 0). The SDK may ask for a few" },
  authority: { type: "integer", enum: [0, 1, 2], description: "Who can update the coin's details: 0 creator, 1 nobody (default), 2 partner" },
  activation: { type: "integer", enum: [0, 1], description: "Clock for fee schedules and vesting: 0 slots, 1 seconds (default)" },
  poolCreationFee: { type: "string", pattern: "^[0-9]{1,20}$", patternHint: "lamports as a whole number string", description: "Extra fee charged on pool creation, lamports: \"0\" (default) or 1000000 to 100000000000" },
  curve: obj({
    kind: { type: "string", enum: ["mcap", "threshold", "two", "mid", "weights"], description: "Curve shape: mcap (default, simplest), threshold, two (two segments), mid (two segments with a middle price), weights (16 liquidity weights)" },
    initialMcap: { type: "number", description: "Starting market cap in the pair token (SOL if paired with SOL). Not for threshold" },
    migrationMcap: { type: "number", description: "Graduation market cap in the pair token, above initialMcap. Not for threshold" },
    pctOnMigration: { type: "number", maximum: 100, description: "Percent of supply sold on the curve. For threshold, two and mid" },
    threshold: { type: "number", description: "Graduation amount in whole pair tokens. For threshold" },
    midPrice: { type: "number", description: "Middle price, pair token per coin. For mid" },
    weights: { type: "array", minItems: 16, maxItems: 16, items: { type: "number" }, description: "16 liquidity weights. For weights" },
  }),
  fee: obj({
    startBps: { type: "integer", minimum: 25, maximum: 9900, description: "Starting trading fee, basis points (default 100)" },
    endBps: { type: "integer", minimum: 25, maximum: 9900, description: "Ending fee, basis points (default same as start)" },
    mode: { type: "integer", enum: [0, 1], description: "Fee drop: 0 linear (default), 1 exponential" },
    periods: { type: "integer", minimum: 1, maximum: 65535, description: "Fee steps. Needed when start and end differ" },
    duration: { type: "integer", minimum: 1, description: "Schedule length in the clock's unit. Needed when start and end differ" },
    collect: { type: "integer", enum: [0, 1], description: "Fees paid in 0 = pair token (default), 1 = both tokens" },
    creatorPct: { type: "integer", minimum: 0, maximum: 100, description: "Creator's share of trading fees, percent (default 0)" },
    dynamic: { type: "boolean", description: "Add a dynamic fee when the price swings" },
    firstSwapMinFee: { type: "boolean", description: "First buy (the dev buy) at the minimum fee" },
  }),
  migration: obj({
    feeOption: { type: "integer", minimum: 0, maximum: 6, description: "Graduated pool fee: 0 0.25%, 1 0.3%, 2 1% (default), 3 2%, 4 4%, 5 6%, 6 custom (set pool)" },
    feePct: { type: "integer", minimum: 0, maximum: 99, description: "Graduation fee, percent of the raise (default 0)" },
    creatorFeePct: { type: "integer", minimum: 0, maximum: 100, description: "Creator's share of the graduation fee, percent (default 0)" },
    pool: obj({
      poolFeeBps: { type: "integer", minimum: 10, maximum: 1000, description: "Custom pool fee, basis points (default 100)" },
      collectFeeMode: { type: "integer", enum: [0, 1, 2], description: "Graduated fees paid in 0 = pair token, 1 = both, 2 = compounding" },
      compoundingFeeBps: bps("Compounding share, basis points", 10000),
      dynamicFee: { type: "integer", enum: [0, 1], description: "Graduated dynamic fee: 0 off, 1 on" },
      baseFeeMode: { type: "integer", enum: [0, 1, 3, 4], description: "0 fixed, 1 time exponential, 3 market-cap linear, 4 market-cap exponential" },
      endBps: { type: "integer", minimum: 10, maximum: 1000, description: "Market-cap schedule (3, 4): ending fee, basis points" },
      periods: { type: "integer", minimum: 1, maximum: 65535, description: "Market-cap schedule: steps" },
      priceMultiple: { type: "number", description: "Market-cap schedule: price multiple at the last step, above 1" },
      expiry: { type: "integer", minimum: 1, description: "Market-cap schedule: length in seconds" },
    }),
  }),
  lp: obj({
    partnerLocked: { type: "integer", minimum: 0, maximum: 100, description: "Partner locked LP %, default 0" },
    partner: { type: "integer", minimum: 0, maximum: 100, description: "Partner unlocked LP %, default 0" },
    creatorLocked: { type: "integer", minimum: 0, maximum: 100, description: "Creator locked LP %, default 100" },
    creator: { type: "integer", minimum: 0, maximum: 100, description: "Creator unlocked LP %, default 0" },
    partnerVesting: obj({ vestingPercentage: { type: "integer" }, bpsPerPeriod: { type: "integer" }, numberOfPeriods: { type: "integer" }, cliffDurationFromMigrationTime: { type: "integer" }, totalDuration: { type: "integer" } }, ["vestingPercentage", "bpsPerPeriod", "numberOfPeriods", "cliffDurationFromMigrationTime", "totalDuration"]),
    creatorVesting: obj({ vestingPercentage: { type: "integer" }, bpsPerPeriod: { type: "integer" }, numberOfPeriods: { type: "integer" }, cliffDurationFromMigrationTime: { type: "integer" }, totalDuration: { type: "integer" } }, ["vestingPercentage", "bpsPerPeriod", "numberOfPeriods", "cliffDurationFromMigrationTime", "totalDuration"]),
  }),
  vesting: obj({
    amount: { type: "integer", minimum: 0, description: "Whole coins locked for the creator, unlocking after graduation (default 0)" },
    cliffAmount: { type: "integer", minimum: 0, description: "Whole coins unlocked at the cliff" },
    cliff: { type: "integer", minimum: 0, description: "Cliff in seconds after graduation" },
    periods: { type: "integer", minimum: 0, maximum: 65535, description: "Unlock periods" },
    duration: { type: "integer", minimum: 0, description: "Total unlock length in seconds" },
  }),
  transferFee: obj({
    bps: { type: "integer", minimum: 0, maximum: 1000, description: "Transfer fee in basis points. Token-2022 only" },
    withheld: { type: "integer", enum: [0, 1], description: "Fees withheld for 0 partner, 1 creator (default)" },
    after: { type: "integer", enum: [0, 1, 2, 3], description: "After graduation: 0 fixed forever (default), 1 removed, 2 creator can change, 3 partner can change" },
  }, ["bps"]),
}, ["curve"]);
dbcSpec.description = "Your own curve settings. Only curve is required: curve.kind mcap with initialMcap and migrationMcap is the simple case. Every other field has the default shown. Your wallet becomes both the partner and the creator, so it earns the trading fees.";

const MORE = "Fee, vesting and graduation limits are checked by the route and by Meteora's SDK; a refusal comes back in plain words.";

export default [
  // ---------- pump.fun ----------
  {
    name: "launch_pumpfun_metadata", title: "Save pump.fun coin details", group: "Launch", kind: "read",
    description: "Save a coin's name, ticker, description and links, and get back the uri the launch build tools need (also used by LaunchLab, Meteora and DBC launches). The image must already be uploaded to edgekit: it has to be one of our /m/ links, see next.",
    input: obj({
      name: text("Coin name, 1 to 32 characters", 32),
      symbol: { type: "string", pattern: "^\\S{1,10}$", patternHint: "1 to 10 characters with no spaces", description: "Ticker, 1 to 10 characters, no spaces" },
      description: text("What the coin is, up to 500 characters", 500),
      image: { type: "string", maxLength: 200, description: "The image link from the upload step: https://<this site>/m/<16 characters>" },
      twitter: text("X link, https:// only, up to 200 characters", 200),
      telegram: text("Telegram link, https:// only, up to 200 characters", 200),
      website: text("Website, https:// only, up to 200 characters", 200),
    }, ["name", "symbol", "image"]),
    route: { method: "POST", path: "/api/launch/metadata" },
    next: "Needs the image first: call upload_image (an https imageUrl or base64) and pass its `image` link here. The reply's `uri` goes into the build tool of your launch (name and symbol there must match exactly what you saved here).",
  },
  {
    name: "launch_pumpfun_pairs", title: "pump.fun pair tokens", group: "Launch", kind: "read",
    description: "List the tokens a new pump.fun coin can be paired with (SOL first, then USDC, listed tokens and stocks), with decimals, token program and wallet scale. Cached for a few minutes.",
    input: obj({}),
    route: { method: "GET", path: "/api/launch/quotes" },
  },
  {
    name: "launch_pumpfun_pair_check", title: "Check a pump.fun pair token", group: "Launch", kind: "read",
    description: "Check if any token mint (or another pump.fun coin) can be the pair for a new pump.fun coin. Answers {ok: true, symbol, decimals, program, source...} or {ok: false, reason}.",
    input: obj({ mint: mint("The token mint to check as a pair") }, ["mint"]),
    route: { method: "GET", path: "/api/launch/quote-mint" },
  },
  {
    name: "launch_pumpfun_devbuy_quote", title: "pump.fun dev buy quote", group: "Launch", kind: "read",
    description: "How many tokens a dev buy gets on a brand-new pump.fun curve. For a SOL pair give lamports; for a token pair give quoteMint and amount. Returns tokens (raw, 6 decimals), the spending cap (capLamports or capAmount: the buy adds 1% on top of what you type) and the total supply.",
    input: obj({
      lamports: raw("SOL pair: dev buy in lamports (1 SOL = 1000000000), at most 50 SOL"),
      quoteMint: mint("Token pair: the pair token mint (leave out for SOL)"),
      amount: raw("Token pair: dev buy in the pair token's raw units"),
    }),
    route: { method: "GET", path: "/api/launch/quote" },
  },
  {
    name: "launch_pumpfun_build", title: "Build a pump.fun launch", group: "Launch", kind: "transaction", destructive: true,
    description: "Build the transactions that create a new pump.fun coin with an optional dev buy and optional fee split, for your wallet to sign. Returns createTx, buyTx (only for some token-paired launches: the dev buy as a second transaction), feeShareTx (only if you set feeShares), problem and a summary. Launching is permanent. If problem is not null, do not sign: it says why (for example not enough SOL).",
    input: obj({
      wallet: wallet("The creator wallet that signs and pays"),
      mint: mint(`Public key of the new coin's mint: ${KEYPAIR}. It must be a real ed25519 public key and differ from wallet`),
      name: text("Coin name, 1 to 32 characters. Must match the name saved with launch_pumpfun_metadata", 32),
      symbol: { type: "string", pattern: "^\\S{1,10}$", patternHint: "1 to 10 characters with no spaces", description: "Ticker, 1 to 10 characters, no spaces. Must match the saved metadata" },
      uri: text("The uri returned by launch_pumpfun_metadata", 300),
      quoteMint: mint(`Pair token mint. Leave out (or ${SOL}) to pair with SOL`),
      devBuy: raw("Dev buy: for a SOL pair, lamports (at most 50 SOL); for a token pair, the pair token's raw units. \"0\" for no dev buy"),
      feeShares,
    }, ["wallet", "mint", "name", "symbol", "uri", "devBuy"]),
    route: { method: "POST", path: "/api/launch/build" },
    map: ({ devBuy, ...a }) => ({ body: { ...a, ...(!a.quoteMint || a.quoteMint === SOL ? { devBuyLamports: devBuy } : { devBuyAmount: devBuy }) } }),
    next: "Steps in order. 1) Sign `createTx` with TWO keypairs: your wallet and the new mint keypair (the one whose public key you passed as mint); sign it with the mint key and the wallet key both, then send_transaction and wait until transaction_status says confirmed. 2) If `buyTx` is set: after the create lands, call launch_pumpfun_check with {wallet, transaction: buyTx}, then sign it with your wallet only and send it. 3) If `feeShareTx` is set: after the create lands, sign with your wallet only and send it (if it fails later, retry with launch_pumpfun_feeshare_build; a split that already landed can't be redone). If the buy fails or expires, the coin is live without it: buy later with swap_build, only once the first buy is settled. Resending the same signed transaction is safe (it can land only once). Never build a new one while the first could still land: an unknown status is final only after its blockhash expired, about 2 minutes after building.",
  },
  {
    name: "launch_pumpfun_check", title: "Test-run a pump.fun transaction", group: "Launch", kind: "read",
    description: "Test-run the buyTx or feeShareTx from a pump.fun build, after the create landed. It first checks the transaction is one of ours for your wallet, then simulates it. Returns {problem}: null means it would go through.",
    input: checkIn(),
    route: { method: "POST", path: "/api/launch/check" },
  },
  {
    name: "launch_pumpfun_feeshare_build", title: "Build a pump.fun fee split", group: "Launch", kind: "transaction", destructive: true,
    description: "Build the transaction that sets the creator-fee split for a pump.fun coin you already created, when the split didn't land with the launch. Only the coin's creator can do it, only while the coin is on the curve, and a split that is already set can't be changed. Returns feeShareTx and problem.",
    input: obj({ wallet: wallet("The coin's creator wallet"), mint: mint("The coin's mint"), feeShares: { ...feeShares, description: "The fee split: 2 to 10 wallets, shares in basis points that add up to exactly 10000. Normal wallets only, each once. Locked for good once set." } }, ["wallet", "mint", "feeShares"]),
    route: { method: "POST", path: "/api/launch/feeshare" },
    next: "If problem is null, sign `feeShareTx` with the creator wallet only, then send_transaction. The split is locked once it lands.",
  },
  {
    name: "pumpfun_creator_fees", title: "pump.fun creator fees owed", group: "Token", kind: "read",
    description: "How much creator fee a wallet has waiting on pump.fun: SOL (pumpLamports, ammLamports, totalLamports, raw lamports) and any pair-token fees (tokens, raw units with their decimals). No transaction.",
    input: obj({ wallet: wallet("The creator wallet"), quoteMints }, ["wallet"]),
    route: { method: "POST", path: "/api/launch/claim" },
  },
  {
    name: "pumpfun_claim_fees_build", title: "Build a pump.fun fee claim", group: "Token", kind: "transaction", destructive: true,
    description: "Build the claim of every creator fee waiting for a wallet on pump.fun (SOL and pair tokens). Returns the amounts, transactions (an array of unsigned base64, usually one) and problem.",
    input: obj({ wallet: wallet("The creator wallet that receives the fees"), quoteMints }, ["wallet"]),
    route: { method: "POST", path: "/api/launch/claim" },
    map: (a) => ({ body: { ...a, build: true } }),
    next: "If problem is null, sign each entry of `transactions` with the wallet only (no other key) and send each with send_transaction, one at a time, waiting for it to confirm. Never send one twice.",
  },

  // ---------- Raydium LaunchLab ----------
  {
    name: "launchlab_options", title: "LaunchLab options", group: "Launch", kind: "read",
    description: "What LaunchLab offers now: the two platforms (Raydium, LetsBonk) with their fee rates (millionths: 10000 = 1%) and whether each is restricted, the listed pair tokens with their limits, and the default curve (supply, amount sold, decimals 6).",
    input: obj({}),
    route: { method: "GET", path: "/api/launchlab/options" },
  },
  {
    name: "launchlab_pair_check", title: "Check a LaunchLab pair token", group: "Launch", kind: "read",
    description: "Check if a token can be the pair of a LaunchLab curve (LaunchLab needs its own curve config for it). Answers {ok: true, symbol, decimals, config limits, transferFee...} or {ok: false, reason}.",
    input: obj({ mint: mint("The token mint to check") }, ["mint"]),
    route: { method: "GET", path: "/api/launchlab/quote-mint" },
  },
  {
    name: "launchlab_devbuy_quote", title: "LaunchLab dev buy quote", group: "Launch", kind: "read",
    description: "How many coins a dev buy gets on a fresh LaunchLab curve with these options, and the minimum after slippage. Returns tokens, minTokens, tradeFee (all raw), supply and totalSellA. It also validates the options, so it tells you early if the curve can't work.",
    input: llOpts(false),
    route: { method: "POST", path: "/api/launchlab/quote" },
  },
  {
    name: "launchlab_launch_build", title: "Build a LaunchLab launch", group: "Launch", kind: "transaction", destructive: true,
    description: "Build the transaction that creates a new coin on a Raydium LaunchLab curve (Raydium or LetsBonk platform), with optional locked supply and an optional dev buy in the same transaction. Returns createTx, problem and a summary. Launching is permanent. If problem is not null, do not sign.",
    input: llOpts(true),
    route: { method: "POST", path: "/api/launchlab/build" },
    next: "Save the details first with launch_pumpfun_metadata and use its uri. Then sign `createTx` with TWO keypairs: your wallet and the new mint keypair (its public key is what you passed as mint), then send_transaction and watch transaction_status. Resending the same signed transaction is safe (it can land only once). Never build a new one while the first could still land: an unknown status is final only after its blockhash expired, about 2 minutes after building.",
  },
  {
    name: "launchlab_creator_fees", title: "LaunchLab creator fees owed", group: "Token", kind: "read",
    description: "Creator fees a wallet has waiting on LaunchLab curves, per pair token (SOL, USD1 and any quoteMints you give): mint, symbol, decimals and amount (raw units). No transaction.",
    input: obj({ wallet: wallet("The creator wallet"), quoteMints }, ["wallet"]),
    route: { method: "POST", path: "/api/launchlab/claim" },
  },
  {
    name: "launchlab_claim_fees_build", title: "Build a LaunchLab fee claim", group: "Token", kind: "transaction", destructive: true,
    description: "Build the claims of every creator fee waiting for a wallet on LaunchLab, one transaction per pair token. Returns fees, transactions (unsigned base64) and problem.",
    input: obj({ wallet: wallet("The creator wallet that receives the fees"), quoteMints }, ["wallet"]),
    route: { method: "POST", path: "/api/launchlab/claim" },
    map: (a) => ({ body: { ...a, build: true } }),
    next: "If problem is null, sign each entry of `transactions` with the wallet only and send each with send_transaction, one at a time, waiting for it to confirm. Some may already have landed if you retry: re-run launchlab_creator_fees first.",
  },

  // ---------- Meteora DAMM v2 pools ----------
  {
    name: "meteora_options", title: "Meteora pool limits", group: "Launch", kind: "read",
    description: "Limits for Meteora DAMM v2 pools (fee range, steps, price move, supply, decimals), the quote tokens offered (SOL, USDC) and the program address.",
    input: obj({}),
    route: { method: "GET", path: "/api/meteora/options" },
  },
  {
    name: "meteora_token_check", title: "Check a token for a Meteora pool", group: "Launch", kind: "read",
    description: "Read a token's decimals, program, wallet scale, symbol and authorities fresh from chain, and say if it can go in a Meteora pool (Token-2022 tokens with transfer fees or hooks can't). Answers {ok: true, ...} or {ok: false, reason}.",
    input: obj({ mint: mint("The token mint to check") }, ["mint"]),
    route: { method: "GET", path: "/api/meteora/token" },
  },
  {
    name: "meteora_pool_quote", title: "Preview a Meteora pool", group: "Launch", kind: "read",
    description: "Price a Meteora DAMM v2 pool before building it: the exact amounts the pool takes (tokenA coin, tokenB quote, raw), liquidity, start price and range. Give baseMint for a coin you hold, or leave it out to price a new coin. No wallet needed.",
    input: obj({ baseMint: mint("The coin for an existing token; leave out for a new coin"), ...mtPool }, ["baseAmount"]),
    route: { method: "POST", path: "/api/meteora/quote" },
  },
  {
    name: "meteora_pool_build", title: "Build a Meteora pool", group: "Launch", kind: "transaction", destructive: true,
    description: `Build a Meteora DAMM v2 customizable pool, with the fee schedule, price range, optional permanent liquidity lock and opening time you set. Either a pool for a coin your wallet already holds (give baseMint) or a brand-new coin made in the same flow (give mint, name, symbol, uri, supply). Returns tokenTx (new coin only), poolTx, problem and a summary. Each token pair gets one pool. Permanent. ${MORE}`,
    input: obj({
      wallet: wallet("The wallet that pays, signs and owns the pool position"),
      positionNft: mint(`Public key of the pool position's NFT: ${KEYPAIR}. It must sign poolTx`),
      baseMint: mint("Existing coin to pool (leave out to make a new coin)"),
      ...mtPool, ...mtFresh,
      fee: mtFee,
      activation: obj({ type: { type: "string", enum: ["timestamp", "slot"], description: "Opening by time (default) or by slot" }, at: { type: "integer", description: "Opening time (unix seconds) or slot, in the future and within 31 days. Leave out to open when the pool lands" } }),
      lock: { type: "boolean", description: "Permanently lock the pool liquidity so it can never be removed (fees can still be claimed). Irreversible" },
    }, ["wallet", "positionNft", "baseAmount", "fee"]),
    route: { method: "POST", path: "/api/meteora/build" },
    next: "Existing coin: sign `poolTx` with TWO keypairs, your wallet and the positionNft keypair, then send_transaction. New coin: 1) sign `tokenTx` with your wallet AND the new mint keypair, send_transaction, wait for confirmed in transaction_status. 2) Only then call meteora_pool_check with {wallet, positionNft, transaction: poolTx} (it can't be test-run before the coin exists). 3) If problem is null, sign `poolTx` with your wallet AND the positionNft keypair, and send_transaction. If step 2 fails after step 1 landed, the coin exists and all of its supply sits in your wallet: you can retry the pool with meteora_pool_build using baseMint. Resending the same signed transaction is safe (it can land only once). Never build a new one while the first could still land: an unknown status is final only after its blockhash expired, about 2 minutes after building.",
  },
  {
    name: "meteora_pool_check", title: "Test-run a Meteora pool transaction", group: "Launch", kind: "read",
    description: "Test-run a poolTx from meteora_pool_build once a new coin exists. It checks the transaction is ours for your wallet and position key, then simulates it. Returns {problem}: null means it would go through.",
    input: checkIn({ positionNft: mint("The same positionNft public key you used in the build") }, ["positionNft"]),
    route: { method: "POST", path: "/api/meteora/check" },
  },
  {
    name: "meteora_positions", title: "Meteora positions and unclaimed fees", group: "Token", kind: "read",
    description: "A wallet's Meteora DAMM v2 positions (up to 50) with each pool, the two token mints, unclaimed fees (feeA, feeB raw; feeAShown, feeBShown as wallets show them), and whether liquidity is locked.",
    input: obj({ wallet: wallet("The position owner") }, ["wallet"]),
    route: { method: "POST", path: "/api/meteora/positions" },
  },
  {
    name: "meteora_claim_fees_build", title: "Build a Meteora fee claim", group: "Token", kind: "transaction", destructive: true,
    description: "Build fee claims for chosen Meteora DAMM v2 positions (1 to 10; only those with fees waiting). Returns transactions as [{position, transaction}] (one per position, unsigned base64) and problem.",
    input: obj({ wallet: wallet("The position owner, who receives the fees"), positions: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", patternHint: "a position address" }, description: "Position addresses (the `position` field from meteora_positions)" } }, ["wallet", "positions"]),
    route: { method: "POST", path: "/api/meteora/positions" },
    map: (a) => ({ body: { ...a, build: true } }),
    shape: ({ transactions, problem }) => ({ transactions, problem }),
    next: "If problem is null, sign each `transaction` with the wallet only and send each with send_transaction, one at a time, waiting for it to confirm.",
  },

  // ---------- Meteora Dynamic Bonding Curve ----------
  {
    name: "dbc_pair_check", title: "Check a DBC pair token", group: "Launch", kind: "read",
    description: "Check a token for use as the pair of your own Meteora Dynamic Bonding Curve: decimals, program, wallet scale, name. Answers {ok: true, ...} or {ok: false, reason}.",
    input: obj({ mint: mint("The token mint to check") }, ["mint"]),
    route: { method: "GET", path: "/api/dbc/quote-mint" },
  },
  {
    name: "dbc_config_read", title: "Read a DBC config", group: "Launch", kind: "read",
    description: "Read an existing Meteora DBC config (someone's curve settings that new coins can launch on): starting and graduation market cap, fees, vesting, LP split, leftover, partner and pair token. Optionally estimates a dev buy. Answers {ok: true, config, quote, buy} or {ok: false, reason}.",
    input: obj({ address: mint("The config account address"), amount: raw("Optional dev buy in the config's pair token, raw units, to estimate tokens and fee") }, ["address"]),
    route: { method: "GET", path: "/api/dbc/config" },
  },
  {
    name: "dbc_curve_preview", title: "Preview your own DBC curve", group: "Launch", kind: "read",
    description: "Check your own DBC curve settings and see what they make (starting and graduation market cap, fees, vesting, LP split), plus an optional dev buy estimate. No transaction, no signing. Use it to fix settings before dbc_launch_build.",
    input: obj({ spec: dbcSpec, amount: raw("Optional dev buy in the pair token's raw units, to estimate tokens and fee"), wallet: wallet("Optional: your wallet, for the leftover checks") }, ["spec"]),
    route: { method: "POST", path: "/api/dbc/preview" },
  },
  {
    name: "dbc_launch_build", title: "Build a Meteora DBC launch", group: "Launch", kind: "transaction", destructive: true,
    description: `Build a coin launch on Meteora's Dynamic Bonding Curve with an optional dev buy: either on an existing config (mode config) or on your own curve made in the same flow (mode own, with configKey and spec). Returns transactions (one or two, each {tx, sign}), problem, summary, and refused (set when the config would send 20% or more of the supply to someone else: then there is nothing to sign). Permanent. ${MORE}`,
    input: obj({
      wallet: wallet("The wallet that creates the coin, signs and pays"),
      mint: mint(`Public key of the new coin's mint: ${KEYPAIR}`),
      mode: { type: "string", enum: ["config", "own"], description: "config = launch on an existing config; own = make your own curve from spec" },
      config: mint("mode config: the existing config account address (see dbc_config_read)"),
      configKey: mint(`mode own: public key of the new config account: ${KEYPAIR}. Different from mint`),
      spec: dbcSpec,
      name: text("Coin name, 1 to 32 characters, must match the saved metadata", 32),
      symbol: { type: "string", pattern: "^\\S{1,10}$", patternHint: "1 to 10 characters with no spaces", description: "Ticker, 1 to 10 characters, no spaces, must match the saved metadata" },
      uri: text("The uri returned by launch_pumpfun_metadata", 300),
      devBuy: raw("Dev buy in the pair token's raw units (lamports for SOL). \"0\" (default) for none"),
      slippageBps: bps("Slippage floor on the dev buy, basis points (default 100 = 1%)", 5000),
    }, ["wallet", "mint", "mode", "name", "symbol", "uri"]),
    route: { method: "POST", path: "/api/dbc/build" },
    next: "Save the details first with launch_pumpfun_metadata. Each entry of `transactions` lists in `sign` which new keypairs sign it besides your wallet (\"mint\" = the coin's mint keypair, \"config\" = the configKey keypair). One entry: sign it with your wallet and every key in `sign`, then send_transaction. Two entries (own curve): 1) sign transactions[0] (wallet + config key) and send it, wait for confirmed in transaction_status. 2) Call dbc_launch_check with {wallet, transaction: transactions[1].tx, mint, config: your configKey public key}. 3) If problem is null, sign transactions[1] (wallet + mint key) and send it. If step 2 or 3 fails after step 1 landed, launch again with mode config, config = your configKey public key, and the same mint key. Before signing anything, read summary.costLamports (SOL that leaves the wallet in the test run; with two transactions it covers step 1 only, and dbc_launch_check returns step 2's costLamports: read it before signing step 2), summary.settings.poolCreationFee (paid to the config's owner) and summary.devBuyFee, and stop if any is more than you meant to pay: someone else's config can charge up to 100 SOL to launch. Resending the same signed transaction is safe (it can land only once). Never build a new one while the first could still land: an unknown status is final only after its blockhash expired, about 2 minutes after building. If `refused` is set, stop.",
  },
  {
    name: "dbc_launch_check", title: "Test-run the second DBC transaction", group: "Launch", kind: "read",
    description: "Test-run the second transaction (pool plus first buy) of a two-step own-curve launch, once the config transaction landed. It checks the transaction is ours for your wallet, coin and config, then simulates it. Returns {problem, costLamports}: problem null means it would go through; costLamports is the SOL this step takes from the wallet (pool, dev buy and accounts). Check it before signing.",
    input: checkIn({ mint: mint("The new coin's mint public key"), config: mint("The config address (configKey public key)") }, ["mint", "config"]),
    route: { method: "POST", path: "/api/dbc/check" },
  },
  {
    name: "dbc_creator_fees", title: "DBC trading fees owed", group: "Token", kind: "read",
    description: "Meteora DBC trading fees waiting for a wallet as a pool's creator or as its config's partner: up to 10 pools with role, base amount, quote amount (raw) and the pair token. Fees after graduation are not here (use meteora_positions). Coins with a transfer hook can't be claimed and are counted in `skipped`.",
    input: obj({ wallet: wallet("The creator or partner wallet"), configs: { type: "array", maxItems: 50, items: mint("A config address you launched on"), description: "Config addresses you launched with, read first so they are never crowded out" } }, ["wallet"]),
    route: { method: "POST", path: "/api/dbc/claim" },
  },
  {
    name: "dbc_claim_fees_build", title: "Build a DBC fee claim", group: "Token", kind: "transaction", destructive: true,
    description: "Build claims for the Meteora DBC trading fees waiting for a wallet (up to 10 pools at a time). Each pool is built and test-run on its own. Returns pools (the ones included), transactions (unsigned base64, same order as pools), failed (pools that couldn't be built, with the reason) and problem.",
    input: obj({ wallet: wallet("The creator or partner wallet that receives the fees"), configs: { type: "array", maxItems: 50, items: mint("A config address you launched on"), description: "Config addresses you launched with" } }, ["wallet"]),
    route: { method: "POST", path: "/api/dbc/claim" },
    map: (a) => ({ body: { ...a, build: true } }),
    next: "Sign each entry of `transactions` with the wallet only and send each with send_transaction, one at a time, waiting for it to confirm. If transactions is empty, read problem and failed.",
  },
];
