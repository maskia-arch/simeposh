'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/lib/i18n';
import { UsageSmsToggle } from '@/components/UsageSmsToggle';

export interface PublicUsageData {
  orderId: string;
  iccidMasked: string;
  plan: string;
  country: string;
  countryCode: string;
  countrySlug: string | null;
  status: 'active' | 'not_installed' | 'depleted' | 'expired';
  totalBytes: number | null;
  usedBytes: number | null;
  remainingBytes: number | null;
  expiresAt: string | null;
  totalDuration: number | null;
  durationUnit: string | null;
  renewable: boolean;
  supportTopUpType: number | null;
  checkedAt: string | null;
  isUnlimited: boolean;
  tariffType: string;
  dailyHighspeedBytes?: number | null;
  stale?: boolean;
  apiError?: boolean;
  refreshLockedUntil?: string | null;
  usageSmsEnabled?: boolean;
  canToggleSms?: boolean;
}

export interface EsimUsageCardProps {
  orderId: string;
  /** Optional custom usage endpoint URL (defaults to /api/esims/{orderId}/usage). */
  usageUrl?: string;
  /** Optional pre-supplied usage data (e.g. for Storybook/mocked state testing). */
  initialData?: PublicUsageData | null;
  /** Fallback header info while loading. */
  fallbackPlan?: string;
  fallbackCountry?: string;
  fallbackIccidMasked?: string;
  /** Show SMS toggle & "Datenwarnung aus" badge (Dashboard context, never /t/ token context). */
  showSmsControls?: boolean;
  /** Primary button click callback (e.g. on /topup to scroll/open packages below). If omitted, links to /topup?orderId=... */
  onTopUpClick?: (data: PublicUsageData) => void;
  /** Callback fired once usage data is loaded (used by Dashboard warning banner). */
  onDataLoaded?: (data: PublicUsageData) => void;
  /** Optional extra actions slot (e.g. Install / Details links on Dashboard). */
  extraActions?: React.ReactNode;
  /** Optional external storefront base URL (e.g. "https://puresim.net" when rendered on esim.puresim.net). */
  shopBaseUrl?: string;
  /** Optional explicit top-up href override (used on esim.puresim.net standalone setup page). */
  topUpHref?: string;
}

const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatBinaryVolume(bytes: number, locale: string): string {
  const safe = Math.max(0, bytes);
  if (safe < BYTES_PER_GB) {
    const mb = Math.round(safe / BYTES_PER_MB);
    const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(mb);
    return `${num} MB`;
  }
  const gb = safe / BYTES_PER_GB;
  const num = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(gb);
  return `${num} GB`;
}

function formatLocalDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
}

function extractThrottleFromShopText(raw: string): string | null {
  if (!raw || raw.startsWith('card_speed_') || raw.startsWith('cfg_after_limit_')) return null;
  const idx = raw.indexOf(':');
  if (idx >= 0) {
    const after = raw.slice(idx + 1).trim();
    return after || null;
  }
  return raw.trim() || null;
}

/**
 * Reusable Usage & Validity Card used identically on /topup and /dashboard (Teil A).
 * - Card radius 20px, inner boxes/buttons 12px, border #e2e8f0
 * - Text strictly #0f172a / #334155 / #475569 (never #94a3b8)
 * - Accessible role="progressbar", >= 44px tap targets, aria-live="polite", aria-busy skeleton
 * - Handles all 8 states cleanly without ever faking 0% or 100% on API error
 */
export function EsimUsageCard({
  orderId,
  usageUrl,
  initialData = null,
  fallbackPlan = '',
  fallbackCountry = '',
  fallbackIccidMasked = '',
  showSmsControls = false,
  onTopUpClick,
  onDataLoaded,
  extraActions,
  shopBaseUrl,
  topUpHref,
}: EsimUsageCardProps) {
  const { locale, t } = useTranslation();
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const endpoint = usageUrl || `/api/esims/${encodeURIComponent(orderId)}/usage`;

  const [data, setData] = useState<PublicUsageData | null>(initialData);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<boolean>(false);
  const [lockUntilMs, setLockUntilMs] = useState<number>(() =>
    initialData?.refreshLockedUntil ? new Date(initialData.refreshLockedUntil).getTime() : 0
  );
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [liveMessage, setLiveMessage] = useState<string>('');
  const [smsEnabled, setSmsEnabled] = useState<boolean>(initialData?.usageSmsEnabled !== false);

  const loadUsage = useCallback(
    async (manualRefresh = false) => {
      if (manualRefresh) setRefreshing(true);
      else setLoading(true);
      setFetchError(false);

      try {
        const url = manualRefresh ? `${endpoint}${endpoint.includes('?') ? '&' : '?'}refresh=1` : endpoint;
        const res = await fetch(url, { cache: 'no-store' });

        if (res.status === 429) {
          const body = await res.json().catch(() => ({}));
          if (body?.refreshLockedUntil) {
            setLockUntilMs(new Date(body.refreshLockedUntil).getTime());
          } else if (body?.retryAfterSeconds) {
            setLockUntilMs(Date.now() + Number(body.retryAfterSeconds) * 1000);
          }
          setLiveMessage(t('usage_refresh_locked_announce' as any));
          return;
        }

        if (!res.ok) {
          setFetchError(true);
          return;
        }

        const json = (await res.json()) as PublicUsageData;
        setData(json);
        if (typeof json.usageSmsEnabled === 'boolean') {
          setSmsEnabled(json.usageSmsEnabled);
        }
        if (json.refreshLockedUntil) {
          setLockUntilMs(new Date(json.refreshLockedUntil).getTime());
        } else if (manualRefresh) {
          setLockUntilMs(Date.now() + 5 * 60 * 1000);
        }
        onDataLoaded?.(json);
        if (manualRefresh) {
          setLiveMessage(t('usage_refreshed_announce' as any));
        }
      } catch {
        setFetchError(true);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [endpoint, onDataLoaded, t]
  );

  useEffect(() => {
    if (!initialData) {
      void loadUsage(false);
    }
  }, [initialData, loadUsage]);

  // Countdown tick while manual refresh is locked (5 min cooldown)
  const lockRemainingSec = Math.max(0, Math.ceil((lockUntilMs - nowTick) / 1000));
  useEffect(() => {
    if (lockRemainingSec <= 0) return;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lockRemainingSec]);

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  // Loading Skeleton (aria-busy, respects prefers-reduced-motion)
  if (loading && !data) {
    return (
      <div
        data-esim-usage-card="true"
        aria-busy="true"
        className="rounded-[20px] border border-[#e2e8f0] bg-white p-5 sm:p-6 shadow-xs"
      >
        <div className="animate-pulse motion-reduce:animate-none space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-2">
              <div className="h-5 w-40 rounded bg-slate-200" />
              <div className="h-4 w-28 rounded bg-slate-100" />
            </div>
            <div className="h-6 w-24 rounded-full bg-slate-200" />
          </div>
          <div className="h-3 w-full rounded-full bg-slate-200" />
          <div className="h-4 w-56 rounded bg-slate-100" />
          <div className="h-12 w-full rounded-xl bg-slate-200" />
        </div>
      </div>
    );
  }

  const isApiError = fetchError || Boolean(data?.apiError);
  const effectiveStatus = data?.status ?? 'active';
  const isNotInstalled = !isApiError && effectiveStatus === 'not_installed';
  const isDepleted = !isApiError && effectiveStatus === 'depleted';
  const isExpired = !isApiError && effectiveStatus === 'expired';
  const isStale = !isApiError && Boolean(data?.stale);
  const isUnlimited = Boolean(data?.isUnlimited);
  const renewable = data ? data.renewable : true;

  const countryLabel = data?.country || fallbackCountry;
  const planLabel = data?.plan || fallbackPlan;
  const iccidLabel = data?.iccidMasked || fallbackIccidMasked;
  const base = (shopBaseUrl || '').replace(/\/$/, '');
  const countryHref = `${base}${data?.countrySlug ? `${prefix}/esim/${data.countrySlug}` : `${prefix}/tariffs`}`;
  const resolvedTopUpHref = topUpHref || `${base}${prefix}/topup?orderId=${encodeURIComponent(orderId)}`;

  // Volume calculation (only for non-error, installed, non-unlimited plans with valid bytes)
  const hasVolumeNumbers =
    !isApiError &&
    !isNotInstalled &&
    !isExpired &&
    !isUnlimited &&
    data !== null &&
    data.totalBytes !== null &&
    data.totalBytes > 0 &&
    data.usedBytes !== null &&
    data.remainingBytes !== null;

  const usedPct = hasVolumeNumbers
    ? Math.min(100, Math.max(0, Math.round((data!.usedBytes! / data!.totalBytes!) * 100)))
    : 0;

  // Warning stage for volume (NEVER derived when data is stale > 24h)
  const volumeStage: 'green' | 'amber' | 'red' = isStale
    ? 'green'
    : isDepleted || usedPct >= 95
      ? 'red'
      : usedPct >= 75
        ? 'amber'
        : 'green';

  // Time calculation
  const nowMs = Date.now();
  const expiresAtMs = data?.expiresAt ? new Date(data.expiresAt).getTime() : null;
  const remainingDays =
    expiresAtMs && !Number.isNaN(expiresAtMs) && expiresAtMs > nowMs
      ? Math.max(0, Math.ceil((expiresAtMs - nowMs) / DAY_MS))
      : null;

  let timeElapsedPct: number | null = null;
  if (
    expiresAtMs &&
    !Number.isNaN(expiresAtMs) &&
    data?.totalDuration &&
    data.totalDuration > 0 &&
    (data.durationUnit || 'DAY').toUpperCase() === 'DAY'
  ) {
    const durMs = data.totalDuration * DAY_MS;
    const startMs = expiresAtMs - durMs;
    if (nowMs >= startMs) {
      timeElapsedPct = Math.min(100, Math.max(0, ((nowMs - startMs) / durMs) * 100));
    }
  }

  const timeStage: 'normal' | 'amber' | 'red' =
    isExpired || isNotInstalled
      ? 'normal'
      : (timeElapsedPct !== null && timeElapsedPct >= 99) ||
          (expiresAtMs !== null && expiresAtMs > nowMs && expiresAtMs - nowMs < DAY_MS)
        ? 'red'
        : timeElapsedPct !== null && timeElapsedPct >= 90
          ? 'amber'
          : 'normal';

  const isRedOverall = !isExpired && (volumeStage === 'red' || timeStage === 'red' || isDepleted);

  // Shop throttle text (strictly from existing shop keys, zero hardcoded numbers)
  const shopSpeedKey = data?.tariffType === 'unlimited_pro' ? 'card_speed_pro' : 'card_speed_eco';
  const throttleSpeed = extractThrottleFromShopText(t(shopSpeedKey as any));

  const statusChipMap: Record<
    PublicUsageData['status'],
    { label: string; cls: string; icon: string }
  > = {
    active: {
      label: t('usage_status_active' as any),
      cls: 'bg-[#ecfdf5] text-[#047857] border-[#047857]/20',
      icon: '●',
    },
    not_installed: {
      label: t('usage_status_not_installed' as any),
      cls: 'bg-slate-100 text-[#334155] border-[#e2e8f0]',
      icon: '○',
    },
    depleted: {
      label: t('usage_status_depleted' as any),
      cls: 'bg-[#fef2f2] text-[#991b1b] border-[#b91c1c]/25',
      icon: '!',
    },
    expired: {
      label: t('usage_status_expired' as any),
      cls: 'bg-slate-100 text-[#475569] border-[#e2e8f0]',
      icon: '×',
    },
  };
  const statusChip = statusChipMap[effectiveStatus];

  const expiresFormatted = formatLocalDateTime(data?.expiresAt, locale);
  const checkedFormatted = formatLocalDateTime(data?.checkedAt, locale);

  return (
    <article
      data-esim-usage-card="true"
      data-usage-status={isApiError ? 'api_error' : effectiveStatus}
      aria-busy={refreshing}
      className="rounded-[20px] border border-[#e2e8f0] bg-white p-5 sm:p-6 shadow-xs space-y-4"
    >
      {/* 1. Header: Country, Plan, Masked ICCID, Status Chip (+ optional "Datenwarnung aus" badge) */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base sm:text-lg font-bold text-[#0f172a] leading-snug break-words">
              {countryLabel || planLabel}
            </h3>
            {planLabel && countryLabel && planLabel !== countryLabel && (
              <span className="text-sm font-medium text-[#334155] break-words">
                · {planLabel}
              </span>
            )}
          </div>
          {iccidLabel && (
            <p className="text-xs font-mono font-medium text-[#475569]">
              ICCID {iccidLabel}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!isApiError && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${statusChip.cls}`}
            >
              <span aria-hidden="true">{statusChip.icon}</span>
              <span>{statusChip.label}</span>
            </span>
          )}
          {showSmsControls && smsEnabled === false && (
            <span
              data-sms-badge-off="true"
              className="inline-flex items-center rounded-full border border-[#e2e8f0] bg-slate-100 px-2.5 py-1 text-xs font-semibold text-[#475569]"
            >
              {t('sms_alert_badge_off' as any)}
            </span>
          )}
        </div>
      </div>

      {/* 2. Main State Area */}
      {isApiError ? (
        /* API Error / Timeout — NEVER shows 0% or 100%, NO progress bar */
        <div
          role="status"
          data-usage-api-error="true"
          className="rounded-xl border border-[#e2e8f0] bg-slate-50 p-4 space-y-2"
        >
          <p className="text-sm font-semibold text-[#0f172a]">
            {t('usage_api_error' as any)}
          </p>
          <button
            type="button"
            onClick={() => void loadUsage(true)}
            disabled={refreshing || lockRemainingSec > 0}
            className="min-h-[44px] inline-flex items-center justify-center rounded-xl border border-[#e2e8f0] bg-white px-4 py-2 text-sm font-semibold text-[#0f172a] hover:border-[#2563eb] disabled:opacity-50 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
          >
            {t('usage_retry' as any)}
          </button>
        </div>
      ) : isExpired ? (
        /* Expired State */
        <div className="rounded-xl border border-[#e2e8f0] bg-slate-50 p-4">
          <p className="text-sm font-semibold text-[#334155]">
            {t('usage_expired_notice' as any, { date: expiresFormatted || '—' })}
          </p>
        </div>
      ) : isNotInstalled ? (
        /* Not Installed State — NO progress bar */
        <div className="rounded-xl border border-[#e2e8f0] bg-slate-50 p-4">
          <p className="text-sm font-medium text-[#334155]">
            {t('usage_not_installed_hint' as any)}
          </p>
        </div>
      ) : isUnlimited ? (
        /* Unlimited / Day Pass State (dataType 2..4) */
        <div className="space-y-2.5">
          {data?.dailyHighspeedBytes && data.dailyHighspeedBytes > 0 && data.remainingBytes !== null && (
            <div className="rounded-xl border border-[#e2e8f0] bg-slate-50 p-3.5 text-sm font-medium text-[#0f172a]">
              {throttleSpeed
                ? t('usage_unlimited_daily_with_speed' as any, {
                    rem: formatBinaryVolume(data.remainingBytes, locale),
                    total: formatBinaryVolume(data.dailyHighspeedBytes, locale),
                    speed: throttleSpeed,
                  })
                : t('usage_unlimited_daily_no_speed' as any, {
                    rem: formatBinaryVolume(data.remainingBytes, locale),
                    total: formatBinaryVolume(data.dailyHighspeedBytes, locale),
                  })}
            </div>
          )}
        </div>
      ) : (
        /* Travel Fixed Volume State (dataType 1) */
        <div className="space-y-2.5">
          {isDepleted && (
            <div className="rounded-xl border border-[#b91c1c]/25 bg-[#fef2f2] px-3.5 py-2.5 text-sm font-semibold text-[#991b1b] flex items-center gap-2">
              <span aria-hidden="true">⚠</span>
              <span>
                {t('usage_depleted_notice' as any, { date: expiresFormatted || '—' })}
              </span>
            </div>
          )}

          {hasVolumeNumbers && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-base sm:text-lg font-bold text-[#0f172a]">
                  {t('usage_remaining_of' as any, {
                    rem: formatBinaryVolume(data!.remainingBytes!, locale),
                    total: formatBinaryVolume(data!.totalBytes!, locale),
                  })}
                </p>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-[#334155]">
                    {t('usage_percent_used' as any, { pct: String(usedPct) })}
                  </span>
                  {volumeStage === 'amber' && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-xs font-bold text-[#92400e]">
                      <span aria-hidden="true">▲</span>
                      <span>{t('usage_stage_warn' as any)}</span>
                    </span>
                  )}
                  {volumeStage === 'red' && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#fef2f2] px-2.5 py-0.5 text-xs font-bold text-[#991b1b]">
                      <span aria-hidden="true">!</span>
                      <span>{t('usage_stage_critical' as any)}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Accessible progressbar with track #e2e8f0 and white markers at 75% and 95% */}
              <div
                role="progressbar"
                aria-valuenow={usedPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t('usage_progressbar_label' as any, { pct: String(usedPct) })}
                className="relative h-3 w-full overflow-hidden rounded-full bg-[#e2e8f0]"
              >
                <div
                  className="h-full rounded-full transition-all duration-300 motion-reduce:transition-none"
                  style={{
                    width: `${usedPct}%`,
                    backgroundColor:
                      volumeStage === 'red'
                        ? '#b91c1c'
                        : volumeStage === 'amber'
                          ? '#b45309'
                          : '#15803d',
                  }}
                />
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 w-0.5 bg-white"
                  style={{ left: '75%' }}
                />
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 w-0.5 bg-white"
                  style={{ left: '95%' }}
                />
              </div>

              {/* Threshold notice boxes */}
              {volumeStage === 'amber' && (
                <p className="rounded-xl bg-[#fef3c7] px-3.5 py-2 text-xs font-semibold text-[#92400e]">
                  {t('usage_warn_75_box' as any)}
                </p>
              )}
              {volumeStage === 'red' && !isDepleted && (
                <p className="rounded-xl bg-[#fef2f2] px-3.5 py-2 text-xs font-semibold text-[#991b1b]">
                  {t('usage_warn_95_box' as any)}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Stale data (> 24h) grey notice */}
      {isStale && checkedFormatted && (
        <p
          data-usage-stale="true"
          className="rounded-xl border border-[#e2e8f0] bg-slate-100 px-3.5 py-2 text-xs font-medium text-[#475569]"
        >
          {t('usage_stale_notice' as any, { date: checkedFormatted })}
        </p>
      )}

      {/* 3. Validity Line */}
      {!isExpired && !isNotInstalled && expiresFormatted && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[#334155]">
          <p className="font-medium">
            {remainingDays !== null
              ? t('usage_valid_until_days' as any, {
                  date: expiresFormatted,
                  days: String(remainingDays),
                })
              : t('usage_valid_until' as any, { date: expiresFormatted })}
          </p>
          {timeStage === 'amber' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-xs font-bold text-[#92400e]">
              <span aria-hidden="true">▲</span>
              <span>{t('usage_expiring_soon' as any)}</span>
            </span>
          )}
          {timeStage === 'red' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#fef2f2] px-2.5 py-0.5 text-xs font-bold text-[#991b1b]">
              <span aria-hidden="true">!</span>
              <span>{t('usage_expiring_very_soon' as any)}</span>
            </span>
          )}
        </div>
      )}

      {/* 4 & 5. Top-up deadline + Primary CTA OR Non-renewable / Expired Action */}
      <div className="space-y-2.5 pt-1">
        {isExpired ? (
          <Link
            href={countryHref}
            className="w-full min-h-[48px] rounded-xl border-2 border-[#2563eb] bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-[#2563eb] hover:bg-[#eff6ff] inline-flex items-center justify-center text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
          >
            {t('usage_view_new_plan' as any, { country: countryLabel || '' })}
          </Link>
        ) : !renewable ? (
          <div className="rounded-xl border border-[#e2e8f0] bg-slate-50 p-3.5 space-y-2">
            <p className="text-sm font-medium text-[#334155]">
              {t('usage_not_renewable' as any)}
            </p>
            <Link
              href={countryHref}
              className="min-h-[44px] inline-flex items-center text-sm font-semibold text-[#2563eb] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded-lg"
            >
              {t('usage_view_new_plan' as any, { country: countryLabel || '' })} →
            </Link>
          </div>
        ) : (
          <>
            {expiresFormatted && (
              <p className="text-xs font-medium text-[#475569]">
                {t('usage_topup_until' as any, { date: expiresFormatted })}
              </p>
            )}
            {onTopUpClick ? (
              <button
                type="button"
                onClick={() => data && onTopUpClick(data)}
                className={`w-full min-h-[48px] rounded-xl bg-[#2563eb] px-5 py-3 text-base font-semibold text-white hover:bg-[#1d4ed8] inline-flex items-center justify-center transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-2 ${
                  isRedOverall ? 'ring-[3px] ring-[#b91c1c]/40' : ''
                }`}
              >
                {t('usage_topup_cta' as any)}
              </button>
            ) : (
              <Link
                href={resolvedTopUpHref}
                className={`w-full min-h-[48px] rounded-xl bg-[#2563eb] px-5 py-3 text-base font-semibold text-white hover:bg-[#1d4ed8] inline-flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-2 ${
                  isRedOverall ? 'ring-[3px] ring-[#b91c1c]/40' : ''
                }`}
              >
                {t('usage_topup_cta' as any)}
              </Link>
            )}
          </>
        )}
      </div>

      {/* Optional SMS Toggle inside Dashboard card (only for logged-in owner) */}
      {showSmsControls && data && typeof data.usageSmsEnabled === 'boolean' && (
        <div className="border-t border-[#e2e8f0] pt-3">
          <UsageSmsToggle
            targetId={orderId}
            mode="single"
            enabled={smsEnabled}
            disabled={!data.canToggleSms || isExpired}
            onChanged={(next) => setSmsEnabled(next)}
          />
        </div>
      )}

      {/* Optional extra actions (Dashboard Install / Details / Review links) */}
      {extraActions && (
        <div className="border-t border-[#e2e8f0] pt-3 flex flex-wrap items-center gap-2">
          {extraActions}
        </div>
      )}

      {/* 6. Footer: Last updated + delay disclaimer + Refresh button (44px) with 5-min lock */}
      <div className="border-t border-[#e2e8f0] pt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-[#475569] leading-relaxed">
          {checkedFormatted
            ? t('usage_footer_checked' as any, { date: checkedFormatted })
            : t('usage_footer_delay_only' as any)}
        </p>

        <button
          type="button"
          onClick={() => void loadUsage(true)}
          disabled={refreshing || lockRemainingSec > 0}
          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-white px-3.5 py-2 text-xs font-semibold text-[#334155] hover:border-[#2563eb] hover:text-[#0f172a] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] shrink-0"
        >
          <span>
            {refreshing
              ? t('usage_refreshing' as any)
              : lockRemainingSec > 0
                ? t('usage_refresh_locked' as any, { time: formatCountdown(lockRemainingSec) })
                : t('usage_refresh' as any)}
          </span>
        </button>
      </div>

      {/* Polite aria-live announcements */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>
    </article>
  );
}
