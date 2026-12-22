/**
 * Server-side data service, cache, rate limiter, and strict whitelist mapper
 * for `GET /api/calculator/offers`.
 *
 * Security & privacy guarantees:
 * - Reads strictly from the same tariff source, visibility rules, and classification as country pages.
 * - Returns ONLY whitelisted public offer fields.
 * - Never exposes wholesale prices, factors, discount rules, raw supplier payloads, internal IDs, or hidden reasons.
 * - Cache keys include `dest`, `days`, `locale`, and `priceVersion` and never exceed promotion boundaries.
 */

import { query } from '@/lib/db';
import { getDayPassPrice } from '@/lib/pricing';
import {
  calculatePromoPriceCents,
  getActivePromotions,
  type Promotion,
} from '@/lib/pricing-service';
import { getNow } from '@/lib/time';
import { extractRawOperators, extractServerReloadability } from '@/lib/tariffs';
import { bestNetworkType, displayCountryName } from '@/lib/tariff-display';
import { ACTIVE_DESTINATION_CODES, countryCodeToSlug } from '@/lib/destinations-shared';
import { getTariffCanonicalPath } from '@/lib/url';
import { getServerT } from '@/lib/i18n/server';
import type { LocaleCode } from '@/lib/i18n/config';
import { MAX_DAYS, MB_PER_GB, MIN_DAYS } from './usage-catalog';
import type {
  CalculatorOffer,
  CalculatorTravelOffer,
  CalculatorUnlimitedOffer,
} from './recommend';

export interface CalculatorOffersPayload {
  dest: string;
  currency: 'EUR';
  offers: CalculatorOffer[];
}

const MAX_PLAUSIBLE_DAILY_MB = 500_000; // Filter out provider data errors (~999 GB / 1024000 MB JP Eco)

export interface CalculatorOffersResponse {
  payload: CalculatorOffersPayload;
  sMaxAge: number;
  staleWhileRevalidate: number;
}

// ── Rate Limiter (60 requests / minute / IP) ────────────────────────────────
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const rateLimitBuckets = new Map<string, number[]>();
let lastRateLimitPrune = Date.now();

function pruneRateLimitBuckets(now: number): void {
  if (now - lastRateLimitPrune < 60_000 && rateLimitBuckets.size < 5000) return;
  lastRateLimitPrune = now;
  rateLimitBuckets.forEach((timestamps, ip) => {
    const fresh = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (fresh.length === 0) {
      rateLimitBuckets.delete(ip);
    } else {
      rateLimitBuckets.set(ip, fresh);
    }
  });
}

export function checkCalculatorRateLimit(ip: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  pruneRateLimitBuckets(now);

  const raw = (ip || '').split(',')[0].trim();
  const key = raw || '__unknown_ip_bucket__';
  const prev = rateLimitBuckets.get(key) ?? [];
  const fresh = prev.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);

  if (fresh.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = fresh[0];
    const retryAfter = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    rateLimitBuckets.set(key, fresh);
    return { allowed: false, retryAfter };
  }

  fresh.push(now);
  rateLimitBuckets.set(key, fresh);
  return { allowed: true };
}

export function resetCalculatorRateLimitForTest(): void {
  rateLimitBuckets.clear();
}

// ── Versioned In-Memory Cache & Promotion Boundary Tracking ─────────────────
interface CachedOffersEntry {
  payload: CalculatorOffersPayload;
  expiresAtMs: number;
}

const DEFAULT_S_MAXAGE_SEC = 300;
const DEFAULT_SWR_SEC = 600;
const MAX_CACHE_ENTRIES = 2000;

import {
  getCalculatorCacheGeneration,
  invalidateCalculatorOffersCache,
  onCalculatorCacheInvalidated,
} from './cache-version';

export { invalidateCalculatorOffersCache };

const offersCache = new Map<string, CachedOffersEntry>();
onCalculatorCacheInvalidated(() => {
  offersCache.clear();
});

interface PromotionWindowMeta {
  activePromo: Promotion | null;
  promoVersionKey: string;
  nextBoundaryMs: number | null;
}

async function getPromotionWindowMeta(now: Date): Promise<PromotionWindowMeta> {
  const nowMs = now.getTime();
  const activePromos = await getActivePromotions();
  const activePromo =
    activePromos.find(
      (p) => (p.scope === 'new_esim' || p.scope === 'all') && p.discount_basis_points > 0
    ) ?? null;

  let nextBoundaryMs: number | null = null;

  // 1. Active promotion ends_at boundary
  for (const p of activePromos) {
    const endMs = new Date(p.ends_at).getTime();
    if (Number.isFinite(endMs) && endMs > nowMs) {
      if (nextBoundaryMs === null || endMs < nextBoundaryMs) {
        nextBoundaryMs = endMs;
      }
    }
  }

  // 2. Nearest upcoming scheduled promotion starts_at boundary
  try {
    const nowIso = now.toISOString();
    const res = await query(
      `SELECT starts_at FROM public.promotions
       WHERE status IN ('active', 'scheduled')
         AND starts_at > $1
       ORDER BY starts_at ASC
       LIMIT 1`,
      [nowIso]
    );
    const nextStartRaw = res?.rows?.[0]?.starts_at;
    if (nextStartRaw) {
      const startMs = new Date(nextStartRaw).getTime();
      if (Number.isFinite(startMs) && startMs > nowMs) {
        if (nextBoundaryMs === null || startMs < nextBoundaryMs) {
          nextBoundaryMs = startMs;
        }
      }
    }
  } catch {
    // Non-fatal: standalone or minimal DB without scheduled promotions
  }

  const promoVersionKey = activePromo
    ? `${activePromo.id.slice(0, 8)}v${activePromo.version ?? 1}b${activePromo.discount_basis_points}`
    : 'std';

  return {
    activePromo,
    promoVersionKey,
    nextBoundaryMs,
  };
}

function computeCacheTtls(nowMs: number, nextBoundaryMs: number | null): {
  sMaxAge: number;
  staleWhileRevalidate: number;
} {
  if (nextBoundaryMs === null) {
    return { sMaxAge: DEFAULT_S_MAXAGE_SEC, staleWhileRevalidate: DEFAULT_SWR_SEC };
  }
  const secondsRemaining = Math.max(0, Math.floor((nextBoundaryMs - nowMs) / 1000));
  const sMaxAge = Math.min(DEFAULT_S_MAXAGE_SEC, secondsRemaining);
  const remainingForSwr = Math.max(0, secondsRemaining - sMaxAge);
  const staleWhileRevalidate = Math.min(DEFAULT_SWR_SEC, remainingForSwr);
  return { sMaxAge, staleWhileRevalidate };
}

// ── Volume & Localized Chip Helpers ─────────────────────────────────────────
function extractDailyMbFromRow(row: any, type: 'unlimited_eco' | 'unlimited_pro'): number {
  const numericGb = row.data_gb !== null && row.data_gb !== undefined ? Number(row.data_gb) : 0;
  if (Number.isFinite(numericGb) && numericGb > 0) {
    return Math.round(numericGb * MB_PER_GB);
  }
  const name = String(row.name ?? '');
  const gbMatch = name.match(/(\d+(?:[.,]\d+)?)\s*GB/i);
  if (gbMatch) {
    const val = parseFloat(gbMatch[1].replace(',', '.'));
    if (Number.isFinite(val) && val > 0) {
      return Math.round(val * MB_PER_GB);
    }
  }
  const mbMatch = name.match(/(\d+)\s*MB/i);
  if (mbMatch) {
    const val = parseInt(mbMatch[1], 10);
    if (Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return type === 'unlimited_pro' ? 2 * MB_PER_GB : MB_PER_GB;
}

const MULTI_NET_UNIT: Record<LocaleCode, string> = {
  de: 'Netze',
  en: 'Networks',
  fr: 'Réseaux',
  es: 'Redes',
  it: 'Reti',
  nl: 'Netwerken',
  pl: 'Sieci',
  pt: 'Redes',
  tr: 'Ağ',
  sv: 'Nätverk',
  da: 'Netværk',
  fi: 'Verkkoa',
  cs: 'Sítě',
  ro: 'Rețele',
  hu: 'Hálózat',
};

const IP_INSTEAD_OF: Record<LocaleCode, string> = {
  de: 'statt',
  en: 'instead of',
  fr: 'au lieu de',
  es: 'en lugar de',
  it: 'invece di',
  nl: 'in plaats van',
  pl: 'zamiast',
  pt: 'em vez de',
  tr: 'yerine',
  sv: 'istället för',
  da: 'i stedet for',
  fi: 'sijaan',
  cs: 'místo',
  ro: 'în loc de',
  hu: 'helyett',
};

/**
 * Localizes a tariff's public difference chip into the requested locale.
 * Never returns raw German words for non-German locales.
 */
function buildLocalizedOfferChip(
  row: any,
  offerType: 'travel_standard' | 'travel_premium' | 'unlimited_eco' | 'unlimited_pro',
  locale: LocaleCode
): string | null {
  const t = getServerT(locale);

  if (offerType === 'travel_premium') {
    const rawChip = typeof row.premium_diff_chip === 'string' ? row.premium_diff_chip.trim() : '';
    const countryLabel = displayCountryName(
      {
        country_code: row.country_code,
        country_name: row.country_name,
        location_codes: row.location_codes ?? null,
        region: row.region ?? null,
      },
      locale
    );

    if (rawChip) {
      // Multi-network chip (e.g. "2 Netze: Telekom, Vodafone" or "Dual 5G Netz (...)")
      const netCountMatch = rawChip.match(/^(\d+)\s+Netze\b/i);
      if (netCountMatch) {
        const count = parseInt(netCountMatch[1], 10);
        return `${count} ${MULTI_NET_UNIT[locale] || MULTI_NET_UNIT.en}`;
      }
      if (/\bdual\b/i.test(rawChip) && /(netz|network)/i.test(rawChip)) {
        return `2 ${MULTI_NET_UNIT[locale] || MULTI_NET_UNIT.en}`;
      }

      // Local IP chip
      if (/^lokale\s+ip/i.test(rawChip) || /^local\s+ip/i.test(rawChip)) {
        const localIpLabel = t('feat_prem_adv_local_ip' as any, { country: countryLabel });
        return localIpLabel && localIpLabel !== 'feat_prem_adv_local_ip'
          ? localIpLabel
          : `IP: ${row.country_code}`;
      }

      // IP routing difference chip (e.g. "IP: DE statt HK" or "NL IP")
      const ipDiffMatch =
        rawChip.match(/^(?:IP:\s*)?([A-Z]{2})(?:\s+statt\s+([A-Z]{2}))?$/i) ||
        rawChip.match(/^([A-Z]{2})\s+IP$/i);
      if (ipDiffMatch) {
        const premIp = ipDiffMatch[1].toUpperCase();
        const stdIp = (ipDiffMatch[2] || 'HK').toUpperCase();
        return `IP: ${premIp} ${IP_INSTEAD_OF[locale] || IP_INSTEAD_OF.en} ${stdIp}`;
      }
    }

    // Fallback for travel_premium if operators count > 1
    const ops = extractRawOperators(row, 8);
    if (ops.length > 1) {
      return `${ops.length} ${MULTI_NET_UNIT[locale] || MULTI_NET_UNIT.en}`;
    }
    return null;
  }

  // Non-premium offers: optional universal 5G badge if network supports 5G
  const ops = extractRawOperators(row, 8);
  if (bestNetworkType(ops) === '5G') {
    return '5G';
  }
  return null;
}

/**
 * Resolve strictly active destination code.
 */
export function isValidActiveDestCode(code: string): boolean {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z0-9_]{2,20}$/.test(upper)) return false;
  return ACTIVE_DESTINATION_CODES.has(upper);
}

/**
 * Fetch and build strictly whitelisted calculator offers for a destination, duration, and locale.
 */
export async function getCalculatorOffers(params: {
  dest: string;
  days: number;
  locale: LocaleCode;
}): Promise<CalculatorOffersResponse | null> {
  const dest = params.dest.trim().toUpperCase();
  const days = params.days;
  const locale = params.locale;

  if (!isValidActiveDestCode(dest) || !Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
    return null;
  }

  const now = getNow();
  const nowMs = now.getTime();
  const promoMeta = await getPromotionWindowMeta(now);
  const ttls = computeCacheTtls(nowMs, promoMeta.nextBoundaryMs);

  // Query active visible tariffs for this destination from the exact same table & visibility rules as country pages.
  // Uses `FROM public.tariffs` so both Postgres and testenv standaloneStore work identically.
  const { rows: rawRows } = await query(
    `SELECT package_code, slug, name, country_code, country_name, region,
            location_codes, data_gb, validity_days, sale_price_eur, tariff_type,
            speed_kbps, is_top_up_eligible, is_premium, breakout_ip, ip_countries,
            active_type, support_top_up_type, premium_diff_chip, discount_rule_code,
            updated_at, is_active, hidden_reason,
            COALESCE(raw_data->'operatorList', '[]'::jsonb) AS operator_list
     FROM public.tariffs
     WHERE is_active = true AND country_code = $1 AND hidden_reason IS NULL
     ORDER BY sale_price_eur ASC`,
    [dest]
  );

  // Defensive filter for standaloneStore (which matches country_code only)
  const visibleRows = (rawRows || []).filter(
    (r: any) =>
      r &&
      r.is_active !== false &&
      (r.hidden_reason === null || r.hidden_reason === undefined || r.hidden_reason === '') &&
      String(r.country_code || '').toUpperCase().trim() === dest
  );

  // Build deterministic priceVersion reflecting sync generation, latest tariff update, and active promotion
  let latestUpdateTs = 0;
  for (const r of visibleRows) {
    if (r.updated_at) {
      const ts = new Date(r.updated_at).getTime();
      if (Number.isFinite(ts) && ts > latestUpdateTs) {
        latestUpdateTs = ts;
      }
    }
  }
  const priceVersion = `g${getCalculatorCacheGeneration()}-${latestUpdateTs || 0}-${promoMeta.promoVersionKey}`;
  const cacheKey = `${dest}:${days}:${locale}:${priceVersion}`;

  const cached = offersCache.get(cacheKey);
  if (cached && nowMs < cached.expiresAtMs) {
    return {
      payload: cached.payload,
      sMaxAge: ttls.sMaxAge,
      staleWhileRevalidate: ttls.staleWhileRevalidate,
    };
  }

  const prefix = locale === 'de' ? '' : `/${locale}`;
  const activePromo = promoMeta.activePromo;

  const offers: CalculatorOffer[] = [];

  for (const row of visibleRows) {
    const packageCode = String(row.package_code ?? '').trim();
    if (!packageCode) continue;

    const rawType = String(row.tariff_type ?? '').trim().toLowerCase();
    const rawDataType = String(row.raw_data?.dataType ?? '');
    const numericGb = row.data_gb !== null && row.data_gb !== undefined ? Number(row.data_gb) : null;
    const isFixedDurationUnlimited =
      rawType === 'unlimited_real' ||
      (rawType.startsWith('unlimited') && (rawDataType === '1' || (numericGb !== null && numericGb >= 999)));

    // Skip fixed-duration unlimited plans (e.g. Real Unlimited / 10Mbps) from DayPass multiplier pricing
    if (isFixedDurationUnlimited) continue;

    const isUnlimited =
      rawType === 'unlimited_eco' ||
      rawType === 'unlimited_pro' ||
      rawType.startsWith('unlimited') ||
      (row.data_gb !== null && row.data_gb !== undefined && Number(row.data_gb) === 0);

    const reloadable = extractServerReloadability(row).isReloadable;
    const destSlug = countryCodeToSlug(dest, row.country_name || dest);

    if (isUnlimited) {
      // Unlimited is NEVER premium: strictly unlimited_eco or unlimited_pro
      const unlimitedType: 'unlimited_eco' | 'unlimited_pro' =
        rawType === 'unlimited_pro' ? 'unlimited_pro' : 'unlimited_eco';

      const baseEur = Number(row.sale_price_eur);
      if (!Number.isFinite(baseEur) || baseEur <= 0) continue;

      // Authoritative server duration price via the exact same function as tariff/configurator pages
      const regularTotalEur = await getDayPassPrice(
        {
          sale_price_eur: baseEur,
          validity_days: Math.max(1, Number(row.validity_days) || 1),
          discount_rule_code: row.discount_rule_code ?? null,
        },
        days,
        now
      );

      let totalPriceCents = Math.round(regularTotalEur * 100);
      if (activePromo && activePromo.discount_basis_points > 0) {
        const promoCalc = calculatePromoPriceCents(
          totalPriceCents,
          activePromo.discount_basis_points,
          activePromo.rounding_strategy
        );
        if (promoCalc.applied) {
          totalPriceCents = promoCalc.promoCents;
        }
      }

      const dailyMb = extractDailyMbFromRow(row, unlimitedType);
      // Treat implausible dailyMb (~999 GB provider data errors) as invalid so never recommended
      if (!Number.isFinite(dailyMb) || dailyMb <= 0 || dailyMb >= MAX_PLAUSIBLE_DAILY_MB) {
        continue;
      }
      const chip = buildLocalizedOfferChip(row, unlimitedType, locale);

      // Strictly whitelisted Unlimited offer fields
      const unlimitedOffer: CalculatorUnlimitedOffer = {
        packageCode,
        type: unlimitedType,
        dailyMb,
        days,
        totalPriceCents,
        chip,
        reloadable,
        url: `${prefix}/unlimited/${destSlug}`,
      };
      offers.push(unlimitedOffer);
    } else {
      const dataGb = Number(row.data_gb);
      const validityDays = Math.max(1, Math.round(Number(row.validity_days) || 1));
      const baseEur = Number(row.sale_price_eur);

      if (!Number.isFinite(dataGb) || dataGb <= 0 || !Number.isFinite(baseEur) || baseEur <= 0) {
        continue;
      }

      // Preserve existing classification strictly (no re-classification)
      const travelType: 'travel_standard' | 'travel_premium' =
        rawType === 'travel_premium' || row.is_premium === true
          ? 'travel_premium'
          : 'travel_standard';

      let priceCents = Math.round(baseEur * 100);
      if (activePromo && activePromo.discount_basis_points > 0) {
        const promoCalc = calculatePromoPriceCents(
          priceCents,
          activePromo.discount_basis_points,
          activePromo.rounding_strategy
        );
        if (promoCalc.applied) {
          priceCents = promoCalc.promoCents;
        }
      }

      const dataMb = Math.round(dataGb * MB_PER_GB);
      const chip = buildLocalizedOfferChip(row, travelType, locale);

      // Strictly whitelisted Travel offer fields
      const travelOffer: CalculatorTravelOffer = {
        packageCode,
        type: travelType,
        dataMb,
        validityDays,
        priceCents,
        chip,
        reloadable,
        url: getTariffCanonicalPath(packageCode, locale),
      };
      offers.push(travelOffer);
    }
  }

  const payload: CalculatorOffersPayload = {
    dest,
    currency: 'EUR',
    offers,
  };

  if (ttls.sMaxAge > 0) {
    if (offersCache.size >= MAX_CACHE_ENTRIES) {
      const firstKey = offersCache.keys().next().value;
      if (firstKey) offersCache.delete(firstKey);
    }
    offersCache.set(cacheKey, {
      payload,
      expiresAtMs: nowMs + ttls.sMaxAge * 1000,
    });
  }

  return {
    payload,
    sMaxAge: ttls.sMaxAge,
    staleWhileRevalidate: ttls.staleWhileRevalidate,
  };
}
