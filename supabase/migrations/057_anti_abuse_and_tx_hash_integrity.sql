-- 057_anti_abuse_and_tx_hash_integrity.sql
-- Gold-standard hardening against mass fake orders, email-quota exhaustion,
-- and duplicate/reused blockchain tx_hash payment receipts.

-- 1. Atomic distributed rate-limit buckets table (survives restarts & multi-worker)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key    TEXT PRIMARY KEY,
  attempts      INTEGER NOT NULL DEFAULT 1,
  window_start  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  blocked_until TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_window
  ON public.rate_limit_buckets (updated_at);

-- 2. Fast lookup indexes for pending-order / spam-cap enforcement
CREATE INDEX IF NOT EXISTS idx_crypto_sessions_email_status_created
  ON public.crypto_sessions (lower(customer_email), status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_email_status_created
  ON public.orders (lower(customer_email), status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_crypto_sessions_tx_hash
  ON public.crypto_sessions (tx_hash)
  WHERE tx_hash IS NOT NULL AND tx_hash <> '';

CREATE INDEX IF NOT EXISTS idx_crypto_sessions_wallet_status_expires
  ON public.crypto_sessions (wallet_address, coin, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_email_created
  ON public.support_tickets (lower(customer_email), created_at DESC);

-- 3. Database-level tamper-proof uniqueness for paid on-chain tx_hash claims
--    Scoped to sessions from 2026-12-01 onward so pre-existing historical Aug-Nov
--    duplicates do not break deployment while every new payment is strictly enforced.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_crypto_sessions_paid_tx_hash_v2
  ON public.crypto_sessions (tx_hash)
  WHERE status = 'paid'
    AND tx_hash IS NOT NULL
    AND tx_hash <> ''
    AND tx_hash NOT LIKE '%_check'
    AND created_at >= '2026-12-01T00:00:00Z';

-- 4. Also expire any stale pending krypto_checkout emails older than 2 hours
--    so expired 30-min payment links never burn future daily email quota.
UPDATE public.email_queue
SET status = 'failed',
    last_error = 'expired_checkout_link_cleanup',
    updated_at = NOW()
WHERE status = 'pending'
  AND email_type = 'krypto_checkout'
  AND created_at < NOW() - INTERVAL '2 hours';
