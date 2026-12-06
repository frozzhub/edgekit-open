-- T28 proof cards: a wallet-signed PnL card with no wallet address stored. owner_key is an HMAC of the wallet and the
-- trade window under the server's PROOF_SALT, so one wallet gets one card per window and the address can't be read back.
-- Amounts are rounded to 0.001 SOL and dates to the UTC day, so a card is harder to match to a wallet on chain.
CREATE TABLE IF NOT EXISTS proof_cards (
  id TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL UNIQUE,
  realised TEXT NOT NULL,
  cost TEXT NOT NULL,
  pct REAL,
  wins INTEGER NOT NULL,
  closed INTEGER NOT NULL CHECK (closed > 0),
  win_rate INTEGER,
  coins TEXT NOT NULL,
  period_from INTEGER,
  period_to INTEGER,
  swaps INTEGER NOT NULL,
  created INTEGER NOT NULL
);
-- Signed-message nonces already used (kept 10 minutes; a message is only accepted for 5).
CREATE TABLE IF NOT EXISTS proof_nonces (
  nonce TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
