-- T26 payment request (MONEY-REVIEW-5 B1): the first request that a payment confirmed. One tx can carry several
-- references, so a signature confirms at most one request, on every device.
CREATE TABLE IF NOT EXISTS pay_claims (
  signature TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  at INTEGER NOT NULL
);
