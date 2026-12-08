'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/lib/i18n';
import { useCart } from '@/components/CartProvider';
import { useThemeDemo } from '@/lib/theme-demo-context';
import { CountryFlag } from '@/components/CountryFlag';
import { displayCountryName } from '@/lib/tariff-display';
import { ACTIVE_DESTINATION_CODES, countryCodeToSlug } from '@/lib/destinations-shared';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { getClientDestinations } from '@/lib/client-destinations';
import type { Destination } from '@/components/HeroSearch';
import {
  DAY_PRESETS,
  DEFAULT_DAYS,
  EXTRA_KEYS,
  MAX_DAYS,
  MIN_DAYS,
  MB_PER_GB,
  type ExtraUsageKey,
  type UsageProfile,
  type VideoQuality,
} from '@/lib/calculator/usage-catalog';
import {
  clampCalculatorDays,
  getOfferTotalPriceCents,
  isTravelOffer,
  isUnlimitedOffer,
  recommendTariff,
  type CalculatorOffer,
} from '@/lib/calculator/recommend';
import {
  formatCalcNumber,
  formatCalcPercent,
  formatDataMbAsDisplay,
  formatPriceCentsEur,
} from '@/lib/calculator/format';

export interface CalculatorIslandProps {
  initialDest?: string | null;
  isStandalonePage?: boolean;
  pendingAction?: string | null;
  onReady?: () => void;
}

const STORAGE_LAST_DEST_KEY = 'puresim_calc_dest';
const POPULAR_DEST_CODES = [
  'DE', 'TR', 'US', 'ES', 'IT', 'FR', 'GB', 'CH', 'JP', 'TH', 'GR', 'EG', 'AE', 'EUROPE', 'ASIA', 'GLOB',
];

const EXTRA_KEY_TO_I18N: Record<ExtraUsageKey, string> = {
  video: 'calc_extra_video',
  videocalls: 'calc_extra_videocalls',
  social: 'calc_extra_social',
  navigation: 'calc_extra_navigation',
  music: 'calc_extra_music',
};

const OFFER_TYPE_PROPER_NAME: Record<CalculatorOffer['type'], string> = {
  travel_standard: 'Travel Standard',
  travel_premium: 'Travel Premium',
  unlimited_eco: 'Unlimited Eco',
  unlimited_pro: 'Unlimited Pro',
};

function parseProfileParam(raw: string | null): UsageProfile | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'low' || v === 'wenig') return 'low';
  if (v === 'mid' || v === 'normal') return 'mid';
  if (v === 'high' || v === 'viel') return 'high';
  return null;
}

function parseExtrasParam(raw: string | null): ExtraUsageKey[] {
  if (!raw) return [];
  const validSet = new Set<string>(EXTRA_KEYS);
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is ExtraUsageKey => validSet.has(s));
}

function parseQualityParam(raw: string | null): VideoQuality | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'low' || v === 'auto' || v === 'high') return v;
  return null;
}

export default function CalculatorIsland({
  initialDest = null,
  isStandalonePage = false,
  pendingAction = null,
  onReady,
}: CalculatorIslandProps) {
  const { t, locale } = useTranslation();
  const { addItem } = useCart();
  const { activeTheme } = useThemeDemo();
  const prefix = locale === 'de' ? '' : `/${locale}`;

  const accentColor = activeTheme?.accentColor || '#2563eb';
  const isDark = Boolean(activeTheme?.isDark);

  // ── Core Calculator State ─────────────────────────────────────────────────
  const [destCode, setDestCode] = useState<string>('');
  const [days, setDays] = useState<number>(DEFAULT_DAYS);
  const [customDaysOpen, setCustomDaysOpen] = useState<boolean>(false);
  const [customDaysText, setCustomDaysText] = useState<string>(String(DEFAULT_DAYS));
  const [profile, setProfile] = useState<UsageProfile>('mid');
  const [extras, setExtras] = useState<ExtraUsageKey[]>([]);
  const [videoQuality, setVideoQuality] = useState<VideoQuality>('auto');
  const [moreOpen, setMoreOpen] = useState<boolean>(false);

  // ── Destination Selector State ────────────────────────────────────────────
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [destOpen, setDestOpen] = useState<boolean>(false);
  const [destQuery, setDestQuery] = useState<string>('');
  const [destActiveIdx, setDestActiveIdx] = useState<number>(0);
  const destBoxRef = useRef<HTMLDivElement | null>(null);
  const destSearchInputRef = useRef<HTMLInputElement | null>(null);
  const destTriggerRef = useRef<HTMLButtonElement | null>(null);

  // ── Offers & Cart State ───────────────────────────────────────────────────
  const [offers, setOffers] = useState<CalculatorOffer[]>([]);
  const [offersLoading, setOffersLoading] = useState<boolean>(false);
  const [offersError, setOffersError] = useState<boolean>(false);
  const [addedCodes, setAddedCodes] = useState<Record<string, boolean>>({});
  const [addingCode, setAddingCode] = useState<string | null>(null);
  const [altOpen, setAltOpen] = useState<boolean>(false);
  const [howOpen, setHowOpen] = useState<boolean>(false);
  const [fadeKey, setFadeKey] = useState<number>(0);

  const hasInteractedRef = useRef<boolean>(false);
  const initializedRef = useRef<boolean>(false);
  const howCloseRef = useRef<HTMLButtonElement | null>(null);
  const howTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  // ── Load destinations from shared client cache (/api/destinations) ────────
  useEffect(() => {
    let active = true;
    getClientDestinations().then((list) => {
      if (active && list.length > 0) {
        setDestinations(list);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // ── Initialize state from URL params, initialDest, localStorage, and pending click ──
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;

    // 1. Destination: URL `land` -> initialDest prop (never preselect a country when none specified)
    let resolvedDest = '';
    const landParam = params?.get('land')?.trim().toUpperCase();
    if (landParam && ACTIVE_DESTINATION_CODES.has(landParam)) {
      resolvedDest = landParam;
    } else if (initialDest && ACTIVE_DESTINATION_CODES.has(initialDest.toUpperCase())) {
      resolvedDest = initialDest.toUpperCase();
    }
    if (resolvedDest) setDestCode(resolvedDest);

    // 2. Days
    const tageParam = params?.get('tage');
    if (tageParam && /^\d+$/.test(tageParam.trim())) {
      const parsedDays = clampCalculatorDays(Number.parseInt(tageParam.trim(), 10));
      setDays(parsedDays);
      setCustomDaysText(String(parsedDays));
      if (!(DAY_PRESETS as readonly number[]).includes(parsedDays)) {
        setCustomDaysOpen(true);
      }
    }

    // 3. Profile
    const typParam = parseProfileParam(params?.get('typ') ?? null);
    if (typParam) setProfile(typParam);

    // 4. Extras & streaming quality
    const extraParam = parseExtrasParam(params?.get('extra') ?? null);
    if (extraParam.length > 0) {
      setExtras(extraParam);
      setMoreOpen(true);
    }
    const qParam = parseQualityParam(params?.get('q') ?? null);
    if (qParam) setVideoQuality(qParam);

    // 5. Replay pre-load user click on teaser
    if (pendingAction) {
      hasInteractedRef.current = true;
      if (pendingAction === 'focus-dest') {
        setDestOpen(true);
      } else if (pendingAction === 'toggle-more') {
        setMoreOpen(true);
      } else if (pendingAction === 'days:other') {
        setCustomDaysOpen(true);
      } else if (pendingAction.startsWith('days:')) {
        const d = Number.parseInt(pendingAction.slice(5), 10);
        if (Number.isInteger(d) && d >= MIN_DAYS && d <= MAX_DAYS) {
          setDays(d);
          setCustomDaysText(String(d));
          setCustomDaysOpen(false);
        }
      } else if (pendingAction.startsWith('profile:')) {
        const p = parseProfileParam(pendingAction.slice(8));
        if (p) setProfile(p);
      }
    }
  }, [initialDest, pendingAction]);

  // ── Sync URL parameters (land, tage, typ, extra) after interaction ────────
  useEffect(() => {
    if (!hasInteractedRef.current || typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (destCode) url.searchParams.set('land', destCode);
      else url.searchParams.delete('land');

      url.searchParams.set('tage', String(days));
      url.searchParams.set('typ', profile);

      if (extras.length > 0) url.searchParams.set('extra', extras.join(','));
      else url.searchParams.delete('extra');

      if (videoQuality !== 'auto' && (profile === 'high' || extras.includes('video'))) {
        url.searchParams.set('q', videoQuality);
      } else {
        url.searchParams.delete('q');
      }

      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch {
      // ignore history errors
    }
  }, [destCode, days, profile, extras, videoQuality]);

  // ── Fetch authoritative server offers whenever dest, days, or locale changes ──
  useEffect(() => {
    if (!destCode) {
      setOffers([]);
      setOffersLoading(false);
      setOffersError(false);
      return;
    }

    const controller = new AbortController();
    setOffersLoading(true);
    setOffersError(false);
    setAddedCodes({});

    fetch(
      `/api/calculator/offers?dest=${encodeURIComponent(destCode)}&days=${days}&locale=${encodeURIComponent(locale)}`,
      { signal: controller.signal }
    )
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setOffers(Array.isArray(data?.offers) ? data.offers : []);
          setOffersLoading(false);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setOffers([]);
          setOffersError(true);
          setOffersLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [destCode, days, locale]);

  // ── Close destination dropdown on outside click ───────────────────────────
  useEffect(() => {
    if (!destOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (destBoxRef.current && !destBoxRef.current.contains(e.target as Node)) {
        setDestOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [destOpen]);

  useEffect(() => {
    if (destOpen) {
      setTimeout(() => destSearchInputRef.current?.focus(), 20);
    }
  }, [destOpen]);

  // ── Escape handler & focus management for "How we calculate" dialog ───────
  useEffect(() => {
    if (!howOpen) return;
    howCloseRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setHowOpen(false);
        howTriggerRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [howOpen]);

  // ── Synchronous recommendation calculation ────────────────────────────────
  const recommendation = useMemo(
    () => recommendTariff({ days, profile, extras, videoQuality }, offers),
    [days, profile, extras, videoQuality, offers]
  );

  const {
    estimate,
    recommended,
    isSaverTip,
    recommendationReason,
    highQualityExceedsDaily,
    alternativeItems,
  } = recommendation;

  // Resolve public throttle speed strictly from existing shop texts (card_speed_eco / card_speed_pro), never hardcoded numbers
  const getThrottleSpeed = useCallback(
    (offerType: 'unlimited_eco' | 'unlimited_pro'): string | null => {
      const primaryKey = offerType === 'unlimited_pro' ? 'card_speed_pro' : 'card_speed_eco';
      const fallbackKey = offerType === 'unlimited_pro' ? 'cfg_after_limit_pro' : 'cfg_after_limit_eco';
      const primary = t(primaryKey as any);
      const raw = primary && primary !== primaryKey ? primary : t(fallbackKey as any);
      if (!raw || raw === primaryKey || raw === fallbackKey) return null;
      const colonIdx = raw.indexOf(':');
      const extracted = (colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw).trim();
      return extracted || null;
    },
    [t]
  );

  const ecoThrottleSpeed = useMemo(() => getThrottleSpeed('unlimited_eco'), [getThrottleSpeed]);

  // Trigger subtle fade when displayed number changes
  const displaySignature = `${estimate.displayTotal.value}-${estimate.displayTotal.unit}`;
  useEffect(() => {
    setFadeKey((k) => k + 1);
  }, [displaySignature]);

  // ── Localized destination helpers ─────────────────────────────────────────
  const getDestLabel = useCallback(
    (d: { code: string; name: string }) =>
      displayCountryName(
        { country_code: d.code, country_name: d.name, location_codes: null, region: null },
        locale
      ),
    [locale]
  );

  const selectedDestination = useMemo(() => {
    if (!destCode) return null;
    const found = destinations.find((d) => d.code.toUpperCase() === destCode);
    if (found) return found;
    return {
      code: destCode,
      name: destCode,
      flag: null,
      isRegion: false,
      count: 0,
    };
  }, [destCode, destinations]);

  const selectedDestLabel = selectedDestination ? getDestLabel(selectedDestination) : '';
  const selectedDestSlug = selectedDestination
    ? countryCodeToSlug(selectedDestination.code, selectedDestination.name)
    : '';

  const filteredDestinations = useMemo(() => {
    const q = destQuery.trim().toLowerCase();
    if (!q) {
      const byCode = new Map(destinations.map((d) => [d.code.toUpperCase(), d]));
      const popular = POPULAR_DEST_CODES.map((c) => byCode.get(c)).filter(
        (d): d is Destination => Boolean(d)
      );
      if (popular.length >= 8) return popular.slice(0, 12);
      const rest = destinations.filter((d) => !popular.includes(d)).slice(0, 12 - popular.length);
      return [...popular, ...rest];
    }

    const scored: Array<{ d: Destination; score: number }> = [];
    for (const d of destinations) {
      const lbl = getDestLabel(d).toLowerCase();
      const eng = d.name.toLowerCase();
      const code = d.code.toLowerCase();
      let score = 0;
      if (code === q || lbl === q || eng === q) score = 100;
      else if (lbl.startsWith(q) || eng.startsWith(q)) score = 75;
      else if (lbl.includes(q) || eng.includes(q) || code.includes(q)) score = 45;
      if (score > 0) scored.push({ d, score });
    }
    scored.sort((a, b) => b.score - a.score || getDestLabel(a.d).localeCompare(getDestLabel(b.d), locale));
    return scored.slice(0, 10).map((x) => x.d);
  }, [destQuery, destinations, getDestLabel, locale]);

  // ── Interaction Handlers ──────────────────────────────────────────────────
  const selectDestination = (code: string) => {
    hasInteractedRef.current = true;
    const upper = code.toUpperCase();
    setDestCode(upper);
    setDestOpen(false);
    setDestQuery('');
    setAltOpen(false);
    try {
      window.localStorage.setItem(STORAGE_LAST_DEST_KEY, upper);
    } catch {
      // ignore storage errors
    }
    destTriggerRef.current?.focus();
  };

  const clearDestination = (e: React.MouseEvent) => {
    e.stopPropagation();
    hasInteractedRef.current = true;
    setDestCode('');
    setAltOpen(false);
    try {
      window.localStorage.removeItem(STORAGE_LAST_DEST_KEY);
    } catch {
      // ignore storage errors
    }
  };

  const handleSelectDayPreset = (d: number) => {
    hasInteractedRef.current = true;
    setDays(d);
    setCustomDaysText(String(d));
    setCustomDaysOpen(false);
  };

  const handleStepCustomDays = (delta: number) => {
    hasInteractedRef.current = true;
    const next = clampCalculatorDays(days + delta);
    setDays(next);
    setCustomDaysText(String(next));
  };

  const handleCustomDaysInput = (raw: string) => {
    hasInteractedRef.current = true;
    setCustomDaysText(raw);
    if (/^\d+$/.test(raw.trim())) {
      const parsed = Number.parseInt(raw.trim(), 10);
      if (parsed >= MIN_DAYS && parsed <= MAX_DAYS) {
        setDays(parsed);
      }
    }
  };

  const handleCustomDaysBlur = () => {
    const parsed = Number.parseInt(customDaysText.trim(), 10);
    const clamped = Number.isNaN(parsed) ? days : clampCalculatorDays(parsed);
    setDays(clamped);
    setCustomDaysText(String(clamped));
  };

  const handleSelectProfile = (p: UsageProfile) => {
    hasInteractedRef.current = true;
    setProfile(p);
  };

  const handleToggleExtra = (key: ExtraUsageKey) => {
    hasInteractedRef.current = true;
    setExtras((prev) => {
      const next = prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key];
      if (typeof window !== 'undefined') {
        try {
          const url = new URL(window.location.href);
          if (next.length > 0) url.searchParams.set('extra', next.join(','));
          else url.searchParams.delete('extra');
          window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        } catch {
          // ignore history errors
        }
      }
      return next;
    });
  };

  /** Standard WAI-ARIA radiogroup arrow-key navigation + focus movement. */
  const handleRadioKeyDown = <T,>(
    e: React.KeyboardEvent<HTMLButtonElement>,
    options: readonly T[],
    currentIndex: number,
    onSelect: (opt: T) => void
  ) => {
    let nextIndex = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % options.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + options.length) % options.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = options.length - 1;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    onSelect(options[nextIndex]);
    const group = e.currentTarget.closest('[role="radiogroup"]');
    const radios = group?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios?.[nextIndex]?.focus();
  };

  const handleSelectVideoQuality = (q: VideoQuality) => {
    hasInteractedRef.current = true;
    setVideoQuality(q);
  };

  /**
   * Add offer to cart strictly via packageCode (+ days for Unlimited).
   * Re-verifies authoritative server price before storing in CartProvider,
   * never trusting a client-supplied price.
   */
  const handleAddToCart = async (offer: CalculatorOffer) => {
    if (!destCode || addingCode) return;
    setAddingCode(offer.packageCode);

    try {
      let authoritativeOffer: CalculatorOffer = offer;
      try {
        const res = await fetch(
          `/api/calculator/offers?dest=${encodeURIComponent(destCode)}&days=${days}&locale=${encodeURIComponent(locale)}`,
          { cache: 'no-store' }
        );
        if (res.ok) {
          const freshData = await res.json();
          if (Array.isArray(freshData?.offers)) {
            setOffers(freshData.offers);
            const matched = freshData.offers.find(
              (o: CalculatorOffer) => o.packageCode === offer.packageCode
            );
            if (matched) {
              authoritativeOffer = matched;
            }
          }
        }
      } catch {
        // Fallback to already server-fetched offer if network hiccups
      }

      const isUnl = isUnlimitedOffer(authoritativeOffer);
      const priceCents = getOfferTotalPriceCents(authoritativeOffer);
      const priceEur = priceCents / 100;
      const dataGb = isUnlimitedOffer(authoritativeOffer)
        ? Math.round((authoritativeOffer.dailyMb / MB_PER_GB) * 10) / 10
        : Math.round((authoritativeOffer.dataMb / MB_PER_GB) * 1000) / 1000;
      const validityDays = isUnlimitedOffer(authoritativeOffer)
        ? authoritativeOffer.days
        : authoritativeOffer.validityDays;
      const periodDaysForCart = isUnlimitedOffer(authoritativeOffer)
        ? authoritativeOffer.days
        : undefined;
      const typeName = OFFER_TYPE_PROPER_NAME[authoritativeOffer.type];

      // Pass packageCode as id so checkout & cart never depend on internal DB UUIDs
      addItem(
        {
          id: authoritativeOffer.packageCode,
          slug: authoritativeOffer.packageCode.toLowerCase(),
          package_code: authoritativeOffer.packageCode,
          name: `${selectedDestination?.name || destCode} ${typeName}`,
          description: null,
          country_code: destCode,
          country_name: selectedDestination?.name || destCode,
          region: null,
          flag_emoji: selectedDestination?.flag ?? null,
          location_codes: [destCode],
          data_gb: dataGb,
          validity_days: validityDays,
          sale_price_eur: priceEur,
          customer_price_eur: priceEur,
          regular_price_eur: priceEur,
          tariff_type: authoritativeOffer.type,
          speed_kbps: null,
          label: null,
          is_top_up_eligible: authoritativeOffer.reloadable,
          operators: [],
          best_network_type: authoritativeOffer.chip === '5G' ? '5G' : null,
          is_premium: authoritativeOffer.type === 'travel_premium',
          is_non_hk_ip: false,
          is_reloadable: authoritativeOffer.reloadable,
          reloadability_type: authoritativeOffer.reloadable ? (isUnl ? 'days' : 'data') : 'none',
          throttle_speed: isUnlimitedOffer(authoritativeOffer)
            ? getThrottleSpeed(authoritativeOffer.type)
            : null,
          network_speed: null,
          activates_on_arrival: true,
          premium_diff_chip: authoritativeOffer.type === 'travel_premium' ? authoritativeOffer.chip : null,
        },
        1,
        {
          periodDays: periodDaysForCart,
          openDrawer: false,
        }
      );

      setAddedCodes((prev) => ({ ...prev, [authoritativeOffer.packageCode]: true }));
    } finally {
      setAddingCode(null);
    }
  };

  // ── Formatted Display Strings ─────────────────────────────────────────────
  const formattedDays = formatDaysWithUnit(estimate.days, locale);
  // Finnish uses genitive ("7 päivän") before postposition "ajalle"
  const formattedDaysForPhrase =
    locale === 'fi' ? `${estimate.days} päivän` : formattedDays;
  const formattedPct = formatCalcPercent(20, locale);
  const formattedTotalVolume =
    estimate.displayTotal.unit === 'MB'
      ? t('calc_result_mb' as any, {
          mb: formatCalcNumber(estimate.displayTotal.value, locale, 0),
        })
      : t('calc_result' as any, {
          gb: formatCalcNumber(estimate.displayTotal.value, locale, 1),
        });

  const showStreamingQuality = profile === 'high' || extras.includes('video');

  // Single-sentence aria-live announcement (no double announcements)
  const ariaLiveSentence = useMemo(() => {
    if (!destCode) {
      return t('calc_aria_live_no_dest' as any, {
        amount: formattedTotalVolume,
        days: formattedDaysForPhrase,
      });
    }
    if (offersLoading) return '';
    if (!recommended) {
      return t('calc_aria_live_no_offer' as any, {
        amount: formattedTotalVolume,
        days: formattedDaysForPhrase,
        country: selectedDestLabel,
      });
    }
    const tariffLabel = `${selectedDestLabel} ${OFFER_TYPE_PROPER_NAME[recommended.type]}`;
    const priceLabel = formatPriceCentsEur(getOfferTotalPriceCents(recommended), locale);
    return t('calc_aria_live_with_offer' as any, {
      amount: formattedTotalVolume,
      days: formattedDaysForPhrase,
      tariff: tariffLabel,
      price: priceLabel,
    });
  }, [destCode, offersLoading, recommended, formattedTotalVolume, formattedDaysForPhrase, selectedDestLabel, locale, t]);

  // ── Helper to render offer volume summary ─────────────────────────────────
  const renderOfferSpecs = (offer: CalculatorOffer) => {
    if (isTravelOffer(offer)) {
      return `${formatDataMbAsDisplay(offer.dataMb, locale)} · ${formatDaysWithUnit(offer.validityDays, locale)}`;
    }
    return `${formatDataMbAsDisplay(offer.dailyMb, locale)} · ${formatDaysWithUnit(offer.days, locale)}`;
  };

  const renderUnlimitedSpeedRows = (offer: CalculatorOffer) => {
    if (!isUnlimitedOffer(offer)) return null;
    const throttleSpeed = getThrottleSpeed(offer.type);
    const fullVol = formatDataMbAsDisplay(offer.dailyMb, locale);
    return (
      <div className="mt-2.5 space-y-1.5" data-calc-speed-rows="true">
        <p className="text-sm font-medium text-[#334155] flex items-start gap-2 leading-snug">
          <svg className="h-4 w-4 shrink-0 mt-0.5 text-[#2563eb]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <span>{t('calc_speed_full' as any, { volume: fullVol })}</span>
        </p>
        {throttleSpeed && (
          <p className="text-sm font-medium text-[#334155] flex items-start gap-2 leading-snug" data-calc-throttle-row="true">
            <svg className="h-4 w-4 shrink-0 mt-0.5 text-[#475569]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z" />
            </svg>
            <span>{t('calc_speed_after' as any, { speed: throttleSpeed })}</span>
          </p>
        )}
      </div>
    );
  };

  const renderReasonLine = () => {
    if (!recommendationReason) {
      return <div aria-hidden="true" className="mt-2.5 min-h-[2.5rem]" />;
    }
    if (recommendationReason === 'eco_throttle') {
      const hasSocial = extras.includes('social');
      return (
        <p data-calc-reason="eco_throttle" className="mt-2.5 min-h-[2.5rem] text-xs font-medium text-[#475569] leading-relaxed">
          {t((hasSocial ? 'calc_reason_eco_social' : 'calc_reason_eco') as any)}
        </p>
      );
    }
    if (recommendationReason === 'pro_throttle') {
      return (
        <p data-calc-reason="pro_throttle" className="mt-2.5 min-h-[2.5rem] text-xs font-medium text-[#475569] leading-relaxed">
          {t('calc_reason_pro' as any)}
        </p>
      );
    }
    if (recommendationReason === 'pro_high_quality') {
      return (
        <p
          data-calc-reason="pro_high_quality"
          className={`mt-2.5 min-h-[2.5rem] text-xs font-medium leading-relaxed ${
            highQualityExceedsDaily
              ? 'rounded-lg bg-[#fef3c7] text-[#92400e] px-2.5 py-1.5'
              : 'text-[#475569]'
          }`}
        >
          {t(
            (highQualityExceedsDaily ? 'calc_reason_pro_hq_exceeds' : 'calc_reason_pro_hq') as any
          )}
        </p>
      );
    }
    if (recommendationReason === 'eco_fallback_warning') {
      return (
        <p
          data-calc-reason="eco_fallback_warning"
          className="mt-2.5 min-h-[2.5rem] rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-xs font-medium text-[#92400e] leading-relaxed"
        >
          {t('calc_reason_eco_fallback' as any, { speed: ecoThrottleSpeed || '' })}
        </p>
      );
    }
    return <div aria-hidden="true" className="mt-2.5 min-h-[2.5rem]" />;
  };

  const cardSurfaceStyle: React.CSSProperties = {
    backgroundColor: activeTheme?.cardBgColor || undefined,
    borderColor: activeTheme?.cardBorderColor || undefined,
    color: activeTheme?.cardTextColor || undefined,
  };

  // Resting CTA color strictly #2563eb (Teil C #7)
  const btnPrimaryStyle: React.CSSProperties = {
    backgroundColor: '#2563eb',
    color: '#ffffff',
  };

  return (
    <div
      data-calculator-island="true"
      style={cardSurfaceStyle}
      className="rounded-[20px] border border-[#e2e8f0] bg-white p-5 sm:p-6 md:p-8 shadow-sm min-h-[760px] lg:min-h-[540px]"
    >
      {/* Header */}
      <div className="mb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold text-[#0f172a] leading-tight">
            {t('calc_title' as any)}
          </h2>
          <p className="mt-1 text-sm text-[#475569]">{t('calc_sub' as any)}</p>
        </div>
        {!isStandalonePage && (
          <Link
            href={`${prefix}/data-calculator`}
            prefetch={false}
            style={{ color: accentColor }}
            className="inline-flex items-center gap-1 text-sm font-medium text-[#2563eb] hover:underline min-h-[44px] shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded-lg px-1"
          >
            <span>{t('calc_page_link' as any)}</span>
            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </Link>
        )}
      </div>

      {/* Two-column layout: Left Inputs, Right Result */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* ── LEFT COLUMN: 3 INPUT GROUPS + COLLAPSED EXTRAS ── */}
        <div className="lg:col-span-7 space-y-5">
          {/* 1. Destination Field */}
          <div ref={destBoxRef} className="relative">
            <label
              htmlFor="calc-dest-trigger"
              className="block text-sm font-semibold text-[#0f172a] mb-2"
            >
              {t('calc_dest' as any)}
            </label>
            <div className="relative flex items-center">
              <button
                ref={destTriggerRef}
                id="calc-dest-trigger"
                type="button"
                aria-haspopup="listbox"
                aria-expanded={destOpen}
                aria-controls="calc-dest-listbox"
                onClick={() => {
                  setDestOpen((v) => !v);
                  setDestActiveIdx(0);
                }}
                className={`w-full min-h-[48px] rounded-xl border bg-white px-4 py-2 flex items-center justify-between gap-2 text-left text-sm transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] ${
                  destCode
                    ? 'border-[#2563eb]/50 text-[#0f172a] font-semibold pr-12'
                    : 'border-[#e2e8f0] text-[#475569] hover:border-[#2563eb]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {selectedDestination ? (
                    <>
                      <CountryFlag
                        countryCode={selectedDestination.code}
                        countryName={selectedDestLabel}
                        size={24}
                        className="shrink-0"
                      />
                      <span className="break-words">{selectedDestLabel}</span>
                    </>
                  ) : (
                    <>
                      <svg className="h-5 w-5 text-[#475569] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 100-18 9 9 0 000 18z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 010 18M12 3a13.5 13.5 0 000 18" />
                      </svg>
                      <span>{t('calc_dest_placeholder' as any)}</span>
                    </>
                  )}
                </span>
                {!destCode && (
                  <svg
                    className={`h-4 w-4 text-[#475569] shrink-0 transition-transform motion-reduce:transition-none ${destOpen ? 'rotate-180' : ''}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                )}
              </button>
              {destCode && (
                <button
                  type="button"
                  onClick={clearDestination}
                  aria-label={t('btn_close' as any)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-[#475569] hover:text-[#0f172a] hover:bg-slate-100 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>

            {destOpen && (
              <div
                id="calc-dest-listbox"
                role="listbox"
                aria-label={t('calc_dest' as any)}
                className="absolute left-0 right-0 z-30 mt-2 rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-xl max-h-80 overflow-y-auto"
              >
                <input
                  ref={destSearchInputRef}
                  type="text"
                  value={destQuery}
                  onChange={(e) => {
                    setDestQuery(e.target.value);
                    setDestActiveIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setDestActiveIdx((i) => Math.min(filteredDestinations.length - 1, i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setDestActiveIdx((i) => Math.max(0, i - 1));
                    } else if (e.key === 'Enter' && filteredDestinations[destActiveIdx]) {
                      e.preventDefault();
                      selectDestination(filteredDestinations[destActiveIdx].code);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setDestOpen(false);
                      destTriggerRef.current?.focus();
                    }
                  }}
                  placeholder={t('calc_dest_placeholder' as any)}
                  aria-label={t('calc_dest' as any)}
                  className="w-full h-11 rounded-xl border border-[#e2e8f0] px-3 text-sm text-[#0f172a] placeholder:text-[#475569] focus:outline-none focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/20 mb-2"
                />

                {filteredDestinations.length === 0 ? (
                  <p className="py-4 text-center text-sm text-[#475569]">
                    {t('calc_dest_empty' as any)}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {filteredDestinations.map((d, idx) => {
                      const lbl = getDestLabel(d);
                      const isSelected = d.code.toUpperCase() === destCode;
                      return (
                        <li key={d.code} role="option" aria-selected={isSelected}>
                          <button
                            type="button"
                            onMouseEnter={() => setDestActiveIdx(idx)}
                            onClick={() => selectDestination(d.code)}
                            className={`w-full min-h-[44px] rounded-xl px-3 py-2 flex items-center gap-2.5 text-left text-sm transition-colors cursor-pointer ${
                              idx === destActiveIdx || isSelected
                                ? 'bg-[#eff6ff] text-[#0f172a] font-semibold'
                                : 'text-[#334155] hover:bg-slate-50'
                            }`}
                          >
                            <CountryFlag countryCode={d.code} countryName={lbl} size={22} className="shrink-0" />
                            <span className="flex-1 break-words">{lbl}</span>
                            {isSelected && (
                              <svg className="h-4 w-4 text-[#2563eb] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* 2. Duration Radiogroup */}
          <fieldset>
            <legend className="text-sm font-semibold text-[#0f172a] mb-2">
              {t('calc_days' as any)}
            </legend>
            <div role="radiogroup" aria-label={t('calc_days' as any)} className="flex flex-wrap gap-2">
              {(() => {
                const dayRadioOptions = [...DAY_PRESETS, 'other' as const];
                return dayRadioOptions.map((opt, idx) => {
                  const isOther = opt === 'other';
                  const isChecked = isOther ? customDaysOpen : !customDaysOpen && days === opt;
                  return (
                    <button
                      key={String(opt)}
                      type="button"
                      role="radio"
                      aria-checked={isChecked}
                      tabIndex={isChecked ? 0 : -1}
                      onKeyDown={(e) =>
                        handleRadioKeyDown(e, dayRadioOptions, idx, (sel) => {
                          if (sel === 'other') {
                            hasInteractedRef.current = true;
                            setCustomDaysOpen(true);
                            setCustomDaysText(String(days));
                          } else {
                            handleSelectDayPreset(sel);
                          }
                        })
                      }
                      onClick={() => {
                        if (isOther) {
                          hasInteractedRef.current = true;
                          setCustomDaysOpen(true);
                          setCustomDaysText(String(days));
                        } else {
                          handleSelectDayPreset(opt);
                        }
                      }}
                      style={isChecked ? { borderColor: accentColor } : undefined}
                      className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-1 ${
                        isChecked
                          ? 'border-2 border-[#2563eb] bg-[#eff6ff] text-[#0f172a]'
                          : 'border border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2563eb]'
                      }`}
                    >
                      {isChecked && (
                        <svg className="h-4 w-4 shrink-0" style={{ color: accentColor }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                      <span>{isOther ? t('calc_days_other' as any) : formatDaysWithUnit(opt, locale)}</span>
                    </button>
                  );
                });
              })()}
            </div>

            {customDaysOpen && (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStepCustomDays(-1)}
                  disabled={days <= MIN_DAYS}
                  aria-label={t('calc_days_dec' as any)}
                  className="min-w-[44px] min-h-[44px] rounded-xl border border-[#e2e8f0] bg-white text-lg font-bold text-[#0f172a] hover:border-[#2563eb] disabled:opacity-40 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
                >
                  −
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={MIN_DAYS}
                  max={MAX_DAYS}
                  step={1}
                  value={customDaysText}
                  onChange={(e) => handleCustomDaysInput(e.target.value)}
                  onBlur={handleCustomDaysBlur}
                  aria-label={t('calc_days_custom_label' as any)}
                  className="w-20 h-11 rounded-xl border border-[#e2e8f0] bg-white text-center text-base font-bold text-[#0f172a] focus:outline-none focus:border-[#2563eb] focus:ring-2 focus:ring-[#2563eb]/20 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <button
                  type="button"
                  onClick={() => handleStepCustomDays(1)}
                  disabled={days >= MAX_DAYS}
                  aria-label={t('calc_days_inc' as any)}
                  className="min-w-[44px] min-h-[44px] rounded-xl border border-[#e2e8f0] bg-white text-lg font-bold text-[#0f172a] hover:border-[#2563eb] disabled:opacity-40 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
                >
                  +
                </button>
                <span className="text-sm font-medium text-[#475569]">
                  {formatDaysWithUnit(days, locale)} ({MIN_DAYS}–{MAX_DAYS})
                </span>
              </div>
            )}
          </fieldset>

          {/* 3. Usage Profile Radiogroup */}
          <fieldset>
            <legend className="text-sm font-semibold text-[#0f172a] mb-2">
              {t('calc_profile' as any)}
            </legend>
            <div
              role="radiogroup"
              aria-label={t('calc_profile' as any)}
              className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-stretch"
            >
              {(
                [
                  { id: 'low' as const, label: t('calc_low' as any), desc: t('calc_low_desc' as any) },
                  { id: 'mid' as const, label: t('calc_mid' as any), desc: t('calc_mid_desc' as any) },
                  { id: 'high' as const, label: t('calc_high' as any), desc: t('calc_high_desc' as any) },
                ] as const
              ).map((opt, idx, arr) => {
                const isSelected = profile === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    data-calc-profile-opt={opt.id}
                    onKeyDown={(e) => handleRadioKeyDown(e, arr, idx, (sel) => handleSelectProfile(sel.id))}
                    onClick={() => handleSelectProfile(opt.id)}
                    style={isSelected ? { borderColor: accentColor } : undefined}
                    className={`min-h-[68px] sm:min-h-0 h-full rounded-xl p-3.5 text-left transition-colors flex sm:flex-col items-center sm:items-start gap-2.5 sm:gap-1.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-1 ${
                      isSelected
                        ? 'border-2 border-[#2563eb] bg-[#eff6ff]'
                        : 'border border-[#e2e8f0] bg-white hover:border-[#2563eb]'
                    }`}
                  >
                    <span className="flex items-center gap-2 shrink-0 sm:w-full">
                      <span
                        aria-hidden="true"
                        style={isSelected ? { borderColor: accentColor } : undefined}
                        className={`h-4 w-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          isSelected ? 'border-[#2563eb]' : 'border-slate-300'
                        }`}
                      >
                        {isSelected && (
                          <span
                            style={{ backgroundColor: accentColor }}
                            className="h-2 w-2 rounded-full bg-[#2563eb]"
                          />
                        )}
                      </span>
                      <span className="text-sm font-bold text-[#0f172a] break-words">
                        {opt.label}
                      </span>
                    </span>
                    <span className="text-xs text-[#475569] leading-snug break-words">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* 4. Collapsed Extra Usage Section */}
          <div className="pt-2 border-t border-[#e2e8f0]">
            <button
              type="button"
              aria-expanded={moreOpen}
              aria-controls="calc-more-panel"
              onClick={() => setMoreOpen((v) => !v)}
              className="min-h-[44px] w-full flex items-center justify-between gap-2 text-left text-sm font-semibold text-[#334155] hover:text-[#0f172a] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded-lg px-1"
            >
              <span>{t('calc_more' as any)}</span>
              <svg
                className={`h-4 w-4 text-[#475569] shrink-0 transition-transform motion-reduce:transition-none ${moreOpen ? 'rotate-180' : ''}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {moreOpen && (
              <div id="calc-more-panel" className="mt-3 space-y-4">
                <div className="flex flex-wrap gap-2">
                  {EXTRA_KEYS.map((extraKey) => {
                    const isPressed = extras.includes(extraKey);
                    return (
                      <button
                        key={extraKey}
                        type="button"
                        aria-pressed={isPressed}
                        onClick={() => handleToggleExtra(extraKey)}
                        style={isPressed ? { borderColor: accentColor } : undefined}
                        className={`min-h-[44px] rounded-xl px-3.5 py-2 text-sm font-medium transition-colors inline-flex items-center gap-1.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] ${
                          isPressed
                            ? 'border-2 border-[#2563eb] bg-[#eff6ff] text-[#0f172a] font-semibold'
                            : 'border border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2563eb]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={isPressed ? { borderColor: accentColor, backgroundColor: accentColor } : undefined}
                          className={`h-4 w-4 rounded border flex items-center justify-center shrink-0 ${
                            isPressed ? 'border-[#2563eb] bg-[#2563eb] text-white' : 'border-slate-300 bg-white'
                          }`}
                        >
                          {isPressed && (
                            <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </span>
                        <span>{t(EXTRA_KEY_TO_I18N[extraKey] as any)}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="min-h-[76px] pt-2 transition-opacity duration-150 motion-reduce:transition-none">
                  {showStreamingQuality && (
                    <fieldset>
                      <legend className="text-xs font-semibold text-[#475569] mb-2">
                        {t('calc_video_quality' as any)}
                      </legend>
                      <div
                        role="radiogroup"
                        aria-label={t('calc_video_quality' as any)}
                        className="flex flex-wrap gap-2"
                      >
                        {(
                          [
                            { id: 'low' as const, key: 'calc_video_low' },
                            { id: 'auto' as const, key: 'calc_video_auto' },
                            { id: 'high' as const, key: 'calc_video_high' },
                          ] as const
                        ).map((q, idx, arr) => {
                          const isChecked = videoQuality === q.id;
                          return (
                            <button
                              key={q.id}
                              type="button"
                              role="radio"
                              aria-checked={isChecked}
                              tabIndex={isChecked ? 0 : -1}
                              onKeyDown={(e) => handleRadioKeyDown(e, arr, idx, (sel) => handleSelectVideoQuality(sel.id))}
                              onClick={() => handleSelectVideoQuality(q.id)}
                              style={isChecked ? { borderColor: accentColor } : undefined}
                              className={`min-h-[44px] rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] ${
                                isChecked
                                  ? 'border-2 border-[#2563eb] bg-[#eff6ff] text-[#0f172a]'
                                  : 'border border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2563eb]'
                              }`}
                            >
                              {isChecked && (
                                <svg className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                </svg>
                              )}
                              <span>{t(q.key as any)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── RIGHT COLUMN: LIVE RESULT & SINGLE RECOMMENDATION ── */}
        <div
          className={`lg:col-span-5 lg:sticky lg:top-24 rounded-2xl border border-[#e2e8f0] p-5 min-h-[380px] flex flex-col justify-between ${
            isDark ? 'bg-zinc-900/60' : 'bg-[#eff6ff]/40'
          }`}
        >
          {/* Single polite screenreader status */}
          <div className="sr-only" aria-live="polite" aria-atomic="true">
            {ariaLiveSentence}
          </div>

          <div>
            {/* Big Estimate Number */}
            <div className="flex flex-wrap items-baseline gap-2.5">
              <p
                key={fadeKey}
                data-calc-estimate-value="true"
                className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#0f172a] whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none"
              >
                {formattedTotalVolume}
              </p>
              <span
                data-calc-estimate-badge="true"
                className="inline-flex items-center rounded-full bg-[#fef3c7] border border-[#f59e0b]/30 px-2.5 py-0.5 text-xs font-semibold text-[#92400e]"
              >
                {t('calc_estimate' as any)}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[#475569]">
              {t('calc_result_note' as any, { days: formattedDaysForPhrase, pct: formattedPct })}
            </p>

            {/* Recommended Tariff Card Slot (reserved min-height prevents layout jump) */}
            <div className="mt-4 min-h-[208px]">
              {!destCode ? (
                <div className="min-h-[208px] rounded-2xl border-2 border-dashed border-[#e2e8f0] bg-white p-5 flex flex-col items-center justify-center text-center gap-3">
                  <p className="text-sm font-medium text-[#475569] max-w-xs">
                    {t('calc_no_dest' as any)}
                  </p>
                  <button
                    type="button"
                    onClick={() => setDestOpen(true)}
                    style={{ color: accentColor, borderColor: accentColor }}
                    className="min-h-[44px] rounded-xl border px-4 py-2 text-sm font-semibold hover:bg-[#eff6ff] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
                  >
                    {t('calc_dest_placeholder' as any)}
                  </button>
                </div>
              ) : offersLoading ? (
                <div
                  aria-busy="true"
                  className="min-h-[208px] rounded-2xl border-2 border-[#e2e8f0] bg-white p-5 animate-pulse motion-reduce:animate-none flex flex-col justify-between"
                >
                  <div className="space-y-2.5">
                    <div className="h-5 w-32 rounded-full bg-slate-200" />
                    <div className="h-6 w-48 rounded bg-slate-200" />
                    <div className="h-4 w-40 rounded bg-slate-100" />
                  </div>
                  <div className="h-12 w-full rounded-xl bg-slate-200 mt-4" />
                </div>
              ) : !recommended || offersError ? (
                <div className="min-h-[208px] rounded-2xl border border-[#e2e8f0] bg-white p-5 flex flex-col items-start justify-center gap-3">
                  <p className="text-sm font-semibold text-[#0f172a] leading-snug">
                    {t('calc_no_offer' as any, {
                      days: formattedDaysForPhrase,
                      country: selectedDestLabel,
                    })}
                  </p>
                  {selectedDestSlug && (
                    <Link
                      href={`${prefix}/esim/${selectedDestSlug}`}
                      style={{ color: accentColor }}
                      className="min-h-[44px] inline-flex items-center gap-1 text-sm font-semibold text-[#2563eb] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded-lg"
                    >
                      <span>{t('calc_view_country_plans' as any, { country: selectedDestLabel })}</span>
                      <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </Link>
                  )}
                </div>
              ) : (
                <div
                  data-calc-recommended-card="true"
                  data-offer-code={recommended.packageCode}
                  data-offer-type={recommended.type}
                  style={{ borderColor: accentColor }}
                  className="rounded-2xl border-2 border-[#2563eb] bg-white overflow-hidden shadow-xs"
                >
                  <div className="h-1.5 w-full" style={{ backgroundColor: accentColor }} />
                  <div className="p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          style={{ backgroundColor: accentColor }}
                          className="inline-flex items-center rounded-full bg-[#2563eb] px-2.5 py-0.5 text-xs font-bold text-white"
                        >
                          {t('calc_rec_badge' as any)}
                        </span>
                        {isSaverTip && (
                          <span
                            data-calc-saver-tip="true"
                            title={
                              recommended.type === 'unlimited_pro'
                                ? t('calc_saver_tip_streaming_tooltip' as any)
                                : undefined
                            }
                            className="inline-flex items-center rounded-full bg-[#ecfdf5] border border-[#047857]/25 px-2.5 py-0.5 text-xs font-bold text-[#047857]"
                          >
                            {t(
                              (recommended.type === 'unlimited_pro'
                                ? 'calc_saver_tip_streaming'
                                : 'calc_saver_tip') as any
                            )}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {recommended.chip && (
                          <span className="inline-flex items-center rounded-full border border-[#e2e8f0] bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-[#334155]">
                            {recommended.chip}
                          </span>
                        )}
                        {recommended.reloadable && (
                          <span
                            data-calc-reloadable-chip="true"
                            className="inline-flex items-center rounded-full border border-[#e2e8f0] bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-[#334155]"
                          >
                            {t('calc_chip_reloadable' as any)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <CountryFlag
                            countryCode={destCode}
                            countryName={selectedDestLabel}
                            size={24}
                            className="shrink-0"
                          />
                          <h3 className="text-base font-bold text-[#0f172a] leading-snug break-words">
                            {selectedDestLabel} · {OFFER_TYPE_PROPER_NAME[recommended.type]}
                          </h3>
                        </div>
                        {isTravelOffer(recommended) ? (
                          <p className="mt-1 text-sm font-medium text-[#334155]">
                            {renderOfferSpecs(recommended)}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs font-medium text-[#475569]">
                            {formatDaysWithUnit(recommended.days, locale)}
                          </p>
                        )}
                      </div>
                      <p
                        data-calc-offer-price="true"
                        className="text-xl font-extrabold text-[#0f172a] whitespace-nowrap shrink-0"
                      >
                        {formatPriceCentsEur(getOfferTotalPriceCents(recommended), locale)}
                      </p>
                    </div>

                    {renderUnlimitedSpeedRows(recommended)}
                    {renderReasonLine()}

                    {/* CTA Button (48px tall, 12px radius, single-line) */}
                    <div className="mt-4">
                      {addedCodes[recommended.packageCode] ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 min-h-[48px] py-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-800">
                            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                            <span>{t('calc_added' as any)}</span>
                          </span>
                          <Link
                            href={`${prefix}/cart`}
                            style={{ color: accentColor }}
                            className="min-h-[44px] inline-flex items-center text-sm font-bold text-[#2563eb] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded"
                          >
                            {t('calc_to_cart' as any)} →
                          </Link>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={addingCode === recommended.packageCode}
                          onClick={() => handleAddToCart(recommended)}
                          style={btnPrimaryStyle}
                          className="w-full h-12 rounded-xl px-5 text-base font-semibold text-white whitespace-nowrap inline-flex items-center justify-center transition-opacity hover:opacity-95 disabled:opacity-60 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] focus-visible:ring-offset-2"
                        >
                          {t('calc_cta' as any)}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Secondary Text Links: "Other options" + "How we calculate" */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              {destCode && alternativeItems.length > 0 && (
                <button
                  type="button"
                  aria-expanded={altOpen}
                  aria-controls="calc-alternatives-list"
                  onClick={() => setAltOpen((v) => !v)}
                  style={{ color: accentColor }}
                  className="min-h-[44px] inline-flex items-center gap-1 text-sm font-semibold text-[#2563eb] hover:underline text-left leading-snug cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded"
                >
                  <span>{t('calc_alt' as any)}</span>
                  <svg
                    className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${altOpen ? 'rotate-180' : ''}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              )}

              <button
                ref={howTriggerRef}
                type="button"
                onClick={() => setHowOpen(true)}
                className="min-h-[44px] inline-flex items-center text-sm font-medium text-[#475569] hover:text-[#0f172a] underline underline-offset-2 text-left leading-snug cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded"
              >
                {t('calc_how' as any)}
              </button>
            </div>

            {/* Expandable Alternatives (closed by default) */}
            {altOpen && alternativeItems.length > 0 && (
              <div id="calc-alternatives-list" className="mt-3 space-y-2.5">
                {alternativeItems.map(({ offer: alt, hint }) => {
                  const altThrottle = isUnlimitedOffer(alt) ? getThrottleSpeed(alt.type) : null;
                  return (
                    <div
                      key={alt.packageCode}
                      data-calc-alternative-card="true"
                      data-offer-code={alt.packageCode}
                      data-offer-type={alt.type}
                      data-alt-hint={hint || ''}
                      className="rounded-xl border border-[#e2e8f0] bg-white p-3.5"
                    >
                      {hint === 'more_highspeed' && (
                        <div className="mb-1.5">
                          <span className="inline-flex items-center rounded-full border border-[#2563eb]/25 bg-[#eff6ff] px-2 py-0.5 text-xs font-semibold text-[#2563eb]">
                            {t('calc_alt_more_highspeed' as any)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-bold text-[#0f172a]">
                              {OFFER_TYPE_PROPER_NAME[alt.type]}
                            </span>
                            {alt.chip && (
                              <span
                                className={
                                  alt.chip === '5G' || alt.type !== 'travel_premium'
                                    ? 'inline-flex items-center rounded-full border border-[#e2e8f0] bg-slate-100 px-2 py-0.5 text-xs font-semibold text-[#334155]'
                                    : 'inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900'
                                }
                              >
                                {alt.chip}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-[#475569]">
                            {renderOfferSpecs(alt)}
                            {altThrottle && hint !== 'eco_video_warning'
                              ? ` · ${t('calc_speed_after' as any, { speed: altThrottle })}`
                              : ''}
                          </p>
                        </div>
                        <p className="text-base font-extrabold text-[#0f172a] whitespace-nowrap shrink-0">
                          {formatPriceCentsEur(getOfferTotalPriceCents(alt), locale)}
                        </p>
                      </div>
                      {hint === 'eco_video_warning' && ecoThrottleSpeed && (
                        <p className="mt-2 rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-xs font-medium text-[#92400e] leading-snug">
                          {t('calc_alt_eco_video_warn' as any, { speed: ecoThrottleSpeed })}
                        </p>
                      )}
                      <div className="mt-2.5 flex items-center justify-end">
                        {addedCodes[alt.packageCode] ? (
                          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 min-h-[44px] py-1.5 text-xs font-bold text-emerald-800 w-full sm:w-auto">
                            <span>✓ {t('calc_added' as any)}</span>
                            <Link href={`${prefix}/cart`} style={{ color: '#2563eb' }} className="hover:underline">
                              {t('calc_to_cart' as any)} →
                            </Link>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={addingCode === alt.packageCode}
                            onClick={() => handleAddToCart(alt)}
                            className="min-h-[44px] w-auto rounded-xl border-[1.5px] border-[#2563eb] bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-[#2563eb] whitespace-nowrap hover:bg-[#eff6ff] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
                          >
                            {t('calc_cta' as any)}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Disclaimer */}
          <div className="mt-4 pt-3 border-t border-[#e2e8f0]">
            <p className="text-xs text-[#475569] leading-relaxed">
              {t('calc_disclaimer' as any)}
            </p>
          </div>
        </div>
      </div>

      {/* Accessible "How we calculate" Dialog */}
      {howOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="calc-how-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setHowOpen(false);
              howTriggerRef.current?.focus();
            }
          }}
        >
          <div className="w-full max-w-lg rounded-[20px] border border-[#e2e8f0] bg-white p-6 shadow-2xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-3">
              <h3 id="calc-how-dialog-title" className="text-lg font-bold text-[#0f172a]">
                {t('calc_how' as any)}
              </h3>
              <button
                ref={howCloseRef}
                type="button"
                onClick={() => {
                  setHowOpen(false);
                  howTriggerRef.current?.focus();
                }}
                aria-label={t('btn_close' as any)}
                className="min-w-[44px] min-h-[44px] -mt-2 -mr-2 inline-flex items-center justify-center rounded-xl text-[#475569] hover:text-[#0f172a] hover:bg-slate-100 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]"
              >
                ✕
              </button>
            </div>

            <p className="text-sm text-[#334155] leading-relaxed mb-3">
              {t('calc_how_body' as any, { pct: formattedPct })}
            </p>
            <p className="text-xs text-[#475569] leading-relaxed mb-4">
              {t('calc_page_sources' as any)}
            </p>

            {!isStandalonePage && (
              <Link
                href={`${prefix}/data-calculator`}
                onClick={() => setHowOpen(false)}
                style={{ color: accentColor }}
                className="min-h-[44px] inline-flex items-center gap-1 text-sm font-semibold text-[#2563eb] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded"
              >
                <span>{t('calc_page_link' as any)}</span>
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
