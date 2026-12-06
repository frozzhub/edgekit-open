-- Money review 5 fixes for proof cards. B1: coins are opt-in (listed), cost and exact figures are no longer published
-- (old rows are coarsened on read, and their coins hidden since listed defaults to 0). S2: the signer's X handle.
-- S3: what the card left out (held, unmatched, skipped) and which card from this wallet it is (an HMAC of the wallet).
ALTER TABLE proof_cards ADD COLUMN label TEXT;
ALTER TABLE proof_cards ADD COLUMN wallet_key TEXT;
ALTER TABLE proof_cards ADD COLUMN nth INTEGER NOT NULL DEFAULT 1;
ALTER TABLE proof_cards ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proof_cards ADD COLUMN held INTEGER;
ALTER TABLE proof_cards ADD COLUMN unmatched INTEGER;
ALTER TABLE proof_cards ADD COLUMN skipped INTEGER;
CREATE INDEX IF NOT EXISTS proof_cards_wallet ON proof_cards (wallet_key);
