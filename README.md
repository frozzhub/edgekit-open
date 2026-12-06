# edgekit

Solana tools in one web app: swap, buy a basket of coins in one approval, launch on pump.fun, Raydium LaunchLab or Meteora, check a token or a website, clean up a wallet, make PnL cards, and more than 80 others.

It is non-custodial. The server builds or fetches a transaction and your wallet signs it. The server never holds user funds or user keys.

It runs as one Cloudflare Worker with static files, a D1 database, R2 for images and Workers AI for the writing and image tools. There is no build step and no frontend framework.

## What's in it

| Group | Tools |
|---|---|
| Discover | Trending, new and live coins, coin pages |
| Trade | Swap (Jupiter), Basket, Portfolio, OTC |
| Launch | pump.fun, Raydium LaunchLab / LetsBonk, Meteora DAMM v2, Meteora DBC, fee claims for each |
| Token | Token check, Can I sell?, Domain check, Reclaim rent, Burn |
| Create | One-prompt website builder, logo, meme, banner and CA card makers |
| Data | Holder snapshot, dev history, transaction decoder, priority fees, who's buying, staking yields, tokenized stocks |
| Privacy | Private balance, private send and pay links on Helius Privacy Rings, proof cards (prove PnL without showing the wallet), privacy check, Rings activity |
| Wallets | PnL card (one per coin), Solana Wrapped, address poisoning check, NFT check, payment request (Solana Pay), watchlist, multisend, wallet maker |
| Write, Dev, Calculators | Post tools, converters, vanity addresses, currency converter, impermanent loss, if-I-had-bought and other trading maths |

## Run it locally

You need Node 20 or later and a Solana RPC URL. A free Helius key works. The public mainnet RPC refuses requests from Workers.

```
npm install
cp .dev.vars.example .dev.vars   # then fill in SOLANA_RPC_URL
npm run dev
```

Open http://localhost:5262.

## Test

```
npm test        # node:test, no network
npm run check   # syntax check of the Worker and every browser file
npm run gate    # check, test, then a dry-run build
```

## Deploy your own

1. `npx wrangler d1 create edgekit` and put the id in `wrangler.jsonc`.
2. `npx wrangler d1 execute edgekit --remote --file migrations/0100_sites.sql`, then the same for `0101_pay_claims.sql`, `0102_proof_cards.sql` and `0103_proof_cards_private.sql`.
3. `npx wrangler r2 bucket create edgekit-media`.
4. `npx wrangler secret put SOLANA_RPC_URL` and `npx wrangler secret put PROOF_SALT` (and `JUP_API_KEY`, `PAYDAY_API_KEY` if you use them).
5. `npm run deploy`.

Settings in `wrangler.jsonc`:

- `SWAP_FEE_BPS` and `JUP_REFERRAL_ACCOUNT` set a swap fee through Jupiter's referral program. With no referral account, swaps carry no fee.
- `BLOCKED_COUNTRIES` lists countries refused for anything that sends a transaction. Set your own.
- `RINGSCAN_URL` points the Privacy check at a RingScan indexer. Leave it empty and the Rings part shows as not checked.
- `RINGS_CLUSTER=devnet` switches the Privacy Rings tools to devnet for testing.

## Layout

- `src/` is the Worker: one module per area (`swap.js`, `launch.js`, `launchlab.js`, `meteora.js`, `dbc.js`, `sites.js`, `pay.js`, ...), routed in `src/index.js`.
- `web/rings.js` is the browser side of Privacy Rings. `npm run rings` bundles it with the Helius SDK into `public/lib/rings.js`.
- `public/` is the app: `app.js` holds the tool registry and shared helpers, and each file in `public/tools/` registers its tools with `B.tool({...})`.
- `test/` has a test file per module. The `test/review*` folders hold tests written during security reviews of the money paths. Each one checks that a bug found in review stays fixed.

## Before you use it with real money

The money paths (swaps, launches, claims, OTC, payment confirmation) have been reviewed and tested, but no review catches everything. Read the code that builds a transaction before you sign with a wallet that holds much. The Privacy Rings tools (private balance, private send, pay links) have been reviewed and unit-tested but have not yet been run against the live ring: test them on devnet first. This software comes with no warranty: see `LICENSE`.

## License

MIT
