-- 058_real_unlimited_tariffs.sql
-- Classify Japan No-Throttling-Unlimited (dataType = 1, fixed duration 3..31d) as 'unlimited_real'
-- and separate Japan Unlimited-10Mbps (dataType = 1, fixed duration 3..10d) into 'unlimited_pro' (10 Mbps cap).
-- Neither are DayPass multipliers, so discount_rule_code is cleared to prevent unintended per-day scaling.

BEGIN;

-- 1. Reclassify No-Throttling-Unlimited packages as 'unlimited_real'
UPDATE public.tariffs
SET tariff_type = 'unlimited_real',
    speed_kbps = NULL,
    discount_rule_code = NULL,
    is_premium = FALSE,
    premium_diff_chip = NULL,
    needs_difference_review = FALSE,
    hidden_reason = NULL,
    updated_at = NOW()
WHERE (
  name ILIKE '%no-throttling%'
  OR name ILIKE '%no throttling%'
  OR name ILIKE '%unthrottled%'
)
  AND name NOT ILIKE '%10mbps%'
  AND tariff_type <> 'unlimited_real';

-- 2. Reclassify active fixed-duration Unlimited-10Mbps packages as 'unlimited_pro' with explicit 10000 kbps speed
UPDATE public.tariffs
SET tariff_type = 'unlimited_pro',
    speed_kbps = 10000,
    discount_rule_code = NULL,
    is_premium = FALSE,
    premium_diff_chip = NULL,
    needs_difference_review = FALSE,
    hidden_reason = NULL,
    updated_at = NOW()
WHERE name ILIKE '%unlimited%'
  AND name ILIKE '%10mbps%'
  AND name NOT ILIKE '%no-throttling%'
  AND name NOT ILIKE '%no throttling%'
  AND COALESCE(raw_data->>'dataType', '') = '1'
  AND is_active = TRUE;

COMMIT;
