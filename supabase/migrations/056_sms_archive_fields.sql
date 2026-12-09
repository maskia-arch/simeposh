-- Migration 056: Persist archived SMS text and audit metadata in esim_sms_notifications
-- Enables per-customer SMS archive alongside the E-Mail archive in the Admin Dashboard.

ALTER TABLE public.esim_sms_notifications
  ADD COLUMN IF NOT EXISTS message_text TEXT,
  ADD COLUMN IF NOT EXISTS template_id TEXT,
  ADD COLUMN IF NOT EXISTS septets INTEGER,
  ADD COLUMN IF NOT EXISTS trigger_source TEXT;

CREATE INDEX IF NOT EXISTS idx_esim_sms_notifications_order_created
  ON public.esim_sms_notifications (order_id, created_at DESC);
