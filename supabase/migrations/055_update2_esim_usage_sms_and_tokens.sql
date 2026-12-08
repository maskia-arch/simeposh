-- Migration 055: Update 2 — eSIM metadata (esimTranNo primary key), usage cache, short-link tokens, SMS alerts, and webhook idempotency
-- Safe & idempotent (IF NOT EXISTS / DO blocks)

-- 1. Extend public.orders with provider metadata, usage cache, and per-eSIM SMS alert flag
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS esim_tran_no TEXT,
  ADD COLUMN IF NOT EXISTS provider_order_no TEXT,
  ADD COLUMN IF NOT EXISTS esim_activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_duration INTEGER,
  ADD COLUMN IF NOT EXISTS duration_unit TEXT,
  ADD COLUMN IF NOT EXISTS data_type SMALLINT,
  ADD COLUMN IF NOT EXISTS support_top_up_type SMALLINT,
  ADD COLUMN IF NOT EXISTS sms_status SMALLINT,
  ADD COLUMN IF NOT EXISTS esim_country_code TEXT,
  ADD COLUMN IF NOT EXISTS esim_tariff_type TEXT,
  ADD COLUMN IF NOT EXISTS data_used_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS daily_highspeed_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS esim_provider_status TEXT,
  ADD COLUMN IF NOT EXISTS usage_sms_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS usage_cycle INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS usage_last_refresh_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_esim_tran_no_unique
  ON public.orders (esim_tran_no)
  WHERE esim_tran_no IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_esim_usage_active
  ON public.orders (order_type, status, esim_tran_no)
  WHERE order_type = 'new_esim' AND status = 'completed';

-- Backfill country_code and tariff_type from tariffs on existing orders where missing
UPDATE public.orders o
SET
  esim_country_code = COALESCE(o.esim_country_code, t.country_code),
  esim_tariff_type  = COALESCE(o.esim_tariff_type, t.tariff_type),
  support_top_up_type = COALESCE(o.support_top_up_type, t.support_top_up_type)
FROM public.tariffs t
WHERE o.tariff_id = t.id
  AND (o.esim_country_code IS NULL OR o.esim_tariff_type IS NULL OR o.support_top_up_type IS NULL);

-- 2. Primary eSIM profile table keyed by esim_tran_no (never ICCID, because ICCIDs may be recycled)
CREATE TABLE IF NOT EXISTS public.esim_profiles (
  esim_tran_no TEXT PRIMARY KEY,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  provider_order_no TEXT,
  iccid TEXT,
  esim_status TEXT,
  smdp_status TEXT,
  expired_time TIMESTAMPTZ,
  activate_time TIMESTAMPTZ,
  total_duration INTEGER,
  duration_unit TEXT,
  data_type SMALLINT,
  support_top_up_type SMALLINT,
  sms_status SMALLINT,
  country_code TEXT,
  tariff_type TEXT,
  total_volume_bytes BIGINT,
  data_used_bytes BIGINT,
  data_remaining_bytes BIGINT,
  daily_highspeed_bytes BIGINT,
  last_update_time TIMESTAMPTZ,
  usage_cached_at TIMESTAMPTZ,
  usage_last_refresh_at TIMESTAMPTZ,
  usage_sms_enabled BOOLEAN NOT NULL DEFAULT true,
  usage_cycle INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_esim_profiles_order_id ON public.esim_profiles (order_id);
CREATE INDEX IF NOT EXISTS idx_esim_profiles_iccid ON public.esim_profiles (iccid);
CREATE INDEX IF NOT EXISTS idx_esim_profiles_status ON public.esim_profiles (esim_status);
CREATE INDEX IF NOT EXISTS idx_esim_profiles_expired_time ON public.esim_profiles (expired_time);

-- 3. Short-link usage access tokens (/t/{token}) — stored as SHA-256 hash + encrypted value, bound to one esim_tran_no
CREATE TABLE IF NOT EXISTS public.esim_usage_tokens (
  token_hash TEXT PRIMARY KEY,
  esim_tran_no TEXT NOT NULL,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  token_ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_esim_usage_tokens_order_id ON public.esim_usage_tokens (order_id);
CREATE INDEX IF NOT EXISTS idx_esim_usage_tokens_esim_tran_no ON public.esim_usage_tokens (esim_tran_no);

-- 4. Sent/skipped SMS alert notifications — strictly at-most-once per (esim_tran_no, threshold_key, usage_cycle)
CREATE TABLE IF NOT EXISTS public.esim_sms_notifications (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  esim_tran_no TEXT NOT NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  threshold_key TEXT NOT NULL,
  usage_cycle INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  message_lang TEXT,
  error_detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_esim_sms_threshold_cycle UNIQUE (esim_tran_no, threshold_key, usage_cycle)
);

CREATE INDEX IF NOT EXISTS idx_esim_sms_notifications_tran_cycle
  ON public.esim_sms_notifications (esim_tran_no, usage_cycle);

-- 5. Idempotent webhook events table
CREATE TABLE IF NOT EXISTS public.esim_webhook_events (
  event_key TEXT PRIMARY KEY,
  notify_type TEXT NOT NULL,
  esim_tran_no TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Distributed job locks against parallel cron runs
CREATE TABLE IF NOT EXISTS public.job_locks (
  job_name TEXT PRIMARY KEY,
  locked_until TIMESTAMPTZ NOT NULL,
  owner TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
