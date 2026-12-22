/**
 * Central Public Tariff DTO and Whitelist Mapper for puresim.net
 *
 * ============================================================================
 * FELDINVENTUR (CLIENT-KOMPONENTEN & ÖFFENTLICHE AUSGABEN)
 * ============================================================================
 *
 * 1. Tarifliste & Suche/Filter (TariffsPageClient.tsx):
 *    - tariff.tariff_type: Unterscheidung Travel vs. Unlimited (Eco / Pro)
 *    - tariff.country_code: Exakter ISO-Ländercode für Alias-Suche (DE, US, etc.)
 *    - tariff.country_name: Textabgleich bei Freitextsuche
 *    - tariff.region: Regionen-Filter (EU, Asia, etc.)
 *    - tariff.name: Freitextsuche im Titel
 *    - tariff.package_code: Direktsuche nach Paket-Code (z.B. CKH077)
 *    - tariff.location_codes: Abdeckungssuche bei Einzelländern
 *    - tariff.sale_price_eur: Sortierung nach günstigstem Preis
 *    - isPremiumTariff (abgeleitet): Zählung & Filter für "Travel Premium"
 *
 * 2. Tarifkarte (TariffCard.tsx):
 *    - tariff.country_code: CountryFlag Rendering
 *    - tariff.country_name, tariff.location_codes, tariff.region: displayCountryName & coverageLabel
 *    - tariff.tariff_type: Typ-Badge, Farbstreifen, Unlimited-Indikator, Drosselungs-Hinweis
 *    - tariff.data_gb: Datenvolumen Anzeige (formatGb)
 *    - tariff.validity_days: Gültigkeitsdauer in Tagen
 *    - tariff.sale_price_eur: Verkaufspreis via <Price eur={...} />
 *    - tariff.label: Promo-Tag ("Bestseller", etc.)
 *    - tariff.name: Bereinigter Name (cleanTariffName)
 *    - tariff.id, tariff.slug: Key & Detailansicht
 *    - Abgeleitet aus raw_data: operators, breakoutIp, isPremium, isNonHkIp, bestNetworkType
 *
 * 3. Details-Fenster/Modal (TariffDetailModal.tsx):
 *    - Alle Felder der Tarifkarte, plus:
 *    - tariff.description: Ausführliche Tarifbeschreibung
 *    - tariff.id: Für PriceChart Historie & Warenkorb / Checkout
 *    - Abgeleitet: isTurkey, reloadInfo (Aufladbarkeit), operators
 *
 * 4. Tarifdetailseite (/tariffs/[slug], page.tsx & TariffDetailPageClient.tsx):
 *    - tariff.slug, tariff.name, tariff.description: SEO-Metadaten & Canonical Link
 *    - tariff.sale_price_eur, tariff.validity_days: JSON-LD Structured Data Schema.org
 *    - Gleiche Felder wie TariffDetailModal zur Darstellung & Buchung
 *    - Berechneter Tagespreis: sale_price_eur / validity_days
 *
 * 5. Unlimited Configurator (UnlimitedConfigurator.tsx):
 *    - tariff.country_code, tariff.country_name, tariff.flag_emoji, tariff.location_codes
 *    - tariff.tariff_type, tariff.data_gb, tariff.validity_days, tariff.sale_price_eur
 *    - tariff.id, tariff.package_code, tariff.name: Erzeugung synthetischer Tarife für Tagesslider
 *    - Abgeleitet: operators, specialFeatures
 *
 * 6. Warenkorb (CartProvider.tsx, CartDrawer.tsx, /cart/page.tsx):
 *    - tariff.id: Eindeutige Tariff-ID
 *    - tariff.package_code: Für CartItem.packageCode & Fallback-Identifikation
 *    - tariff.name, tariff.country_name, tariff.country_code, tariff.flag_emoji
 *    - tariff.data_gb, tariff.validity_days, tariff.sale_price_eur, tariff.tariff_type
 *    - tariff.location_codes, tariff.region
 *
 * 7. Checkout (CheckoutModal.tsx):
 *    - tariff.id, tariff.name, tariff.country_name, tariff.data_gb, tariff.validity_days, tariff.sale_price_eur, tariff.tariff_type
 *
 * 8. Top-Up (/topup/page.tsx & /api/topup/packages):
 *    - id, package_code, name, data_gb, validity_days, sale_price_eur, flag_emoji, country_name, country_code, description, tariff_type, speed_kbps, is_unlimited
 *
 * 9. JSON-LD / Google Rich Snippets & generateMetadata:
 *    - name, description, country_name, country_code, data_gb, validity_days, sale_price_eur, slug
 *
 * 10. Sitemap (/sitemap.ts):
 *    - slug, updated_at (nur für XML lastmod verwendet, verlässt den Server nur als XML-Datum)
 *
 * 11. /ai & llms.txt:
 *    - Statische Dokumentation (keine dynamische Tariftabellen-Ausgabe)
 *
 * ============================================================================
 * VERBOTENE FELDER (STRIKT AUSGESCHLOSSEN - KEIN CLIENT-ZUGRIFF):
 * ============================================================================
 * - ek_price_usd, alle ek_price* (Einkaufspreis)
 * - usd_eur_rate (Interner Wechselkurs)
 * - raw_data (Lieferanten-Rohdaten)
 * - raw_data.price (Lieferanten-Einkaufspreis)
 * - raw_data.retailPrice (Lieferanten-Preisempfehlung)
 * - raw_data.saleNote (Klauseln wie "Resellers must ensure...", "minimum retail price")
 * - raw_data.discountRuleCode
 * - raw_data.operatorList, raw_data.locationNetworkList (Roh-Netzwerkstrukturen)
 * - raw_data.unusedValidTime, raw_data.supportTopUpType, raw_data.activeType
 * - raw_data.dataType, raw_data.durationType, raw_data.smsStatus, raw_data.ipExport
 * - packageCode (camelCase aus Lieferanten-Rohdaten)
 * - last_synced_at, created_at, updated_at, ai_sync_flag
 * - is_active (inaktive Tarife werden serverseitig gefiltert und gar nicht erst ausgeliefert)
 */

import {
  isPremiumTariff,
  isNonHkIpTariff,
  bestNetworkType,
  cleanTariffName,
  type TariffOperator,
} from './tariff-display';
import { getTopUpEligibility } from '@/lib/topup';

export interface PublicTariff {
  id:                   string;
  slug:                 string;
  package_code:         string;
  name:                 string;
  description:          string | null;
  country_code:         string;
  country_name:         string;
  region:               string | null;
  flag_emoji:           string | null;
  location_codes:       string[] | null;
  data_gb:              number | null;
  validity_days:        number;
  sale_price_eur:       number;
  customer_price_eur?:  number;
  regular_price_eur?:   number;
  tariff_type:          'travel_standard' | 'travel_premium' | 'unlimited_eco' | 'unlimited_pro' | 'unlimited_real' | string | null;
  speed_kbps:           number | null;
  label:                string | null;
  is_top_up_eligible:   boolean | null;
  /** True for standalone fixed-duration unlimited plans (dataType=1, e.g. Real Unlimited & 10Mbps) */
  is_fixed_unlimited?:  boolean;
  /** Total hotspot data quota in GB for the entire plan duration (from descriptionList, when specified) */
  hotspot_gb?:          number | null;

  // Serverseitig sauber aufbereitete Felder (ersetzen raw_data vollständig, einheitlich snake_case):
  operators:            TariffOperator[];
  breakout_ip?: string | null;
  ip_countries?: string[] | null;
  best_network_type:    string | null;
  is_premium:           boolean;
  is_non_hk_ip:         boolean;
  is_reloadable:        boolean;
  reloadability_type:   'days' | 'data' | 'none';
  throttle_speed:       string | null; // Drosselungsgeschwindigkeit (ehemals fupPolicy/fup_policy)
  network_speed:        string | null;
  activates_on_arrival: boolean;       // steuert das Badge Activation on Arrival (activeType === 2)
  premium_diff_chip?:   string | null;
  promo_discount_percent?: number | null;
  promo_badge?:         string | null;
  reference_price_eur?: number | null;
}

/**
 * Sanitizes FUP policy string so it only contains technical speed descriptions
 * and never any supplier clauses, notes, or contract text.
 */
function sanitizeFupPolicy(rawFup: unknown): string | null {
  if (typeof rawFup !== 'string') return null;
  const trimmed = rawFup.trim();
  if (!trimmed) return null;
  // If it contains contractual or pricing terms, drop it immediately
  if (/reseller|retail|ensure|price|usd|eur|contract|supplier/i.test(trimmed)) {
    return null;
  }
  // Allow speed patterns like "512 kbps", "1 Mbps", "384Kbps", "128kbps"
  if (/^\s*FUP\s*\d+/i.test(trimmed) || /\d+\s*(?:k|m)?bps/i.test(trimmed) || trimmed.length <= 40) {
    return trimmed;
  }
  return null;
}

/**
 * Sanitizes network speed string (e.g. "3G/4G/5G").
 */
function sanitizeNetworkSpeed(rawSpeed: unknown): string | null {
  if (typeof rawSpeed === 'number') {
    return `${rawSpeed} kbps`;
  }
  if (typeof rawSpeed !== 'string') return null;
  const trimmed = rawSpeed.trim();
  if (!trimmed || trimmed.length > 30) return null;
  if (/reseller|price|retail/i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Server-side helper: Extract operators from database row or supplier raw_data.
 */
export function extractRawOperators(row: any, max = 8): TariffOperator[] {
  let ops: any[] = [];
  if (Array.isArray(row.operators) && row.operators.length > 0) {
    ops = row.operators;
  } else if (Array.isArray(row.operator_list) && row.operator_list.length > 0) {
    ops = row.operator_list;
  } else {
    const rawData = (row.raw_data ?? row) as Record<string, unknown> | null | undefined;
    if (rawData) {
      if (Array.isArray(rawData.operatorList) && rawData.operatorList.length) {
        ops = rawData.operatorList;
      } else if (Array.isArray(rawData.networkList) && rawData.networkList.length) {
        ops = rawData.networkList;
      } else if (Array.isArray(rawData.locationNetworkList)) {
        ops = (rawData.locationNetworkList as any[]).flatMap((l) =>
          Array.isArray(l?.operatorList) ? l.operatorList : (l?.operatorName ? [l] : [])
        );
      }
    }
  }

  const seen = new Set<string>();
  const out: TariffOperator[] = [];
  for (const item of ops) {
    const name = String(item?.operatorName ?? item?.name ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      networkType: item?.networkType ? String(item.networkType) : undefined,
    });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Server-side helper: Extract breakout IP from database row or supplier raw_data.
 * Strictly normalizes to 2 uppercase letters (ISO alpha-2), or null.
 */
export function extractServerIpCountries(row: any): string[] {
  if (Array.isArray(row.ip_countries) && row.ip_countries.length > 0) {
    return row.ip_countries.map((c: any) => String(c).trim().toUpperCase()).filter((c: string) => /^[A-Z]{2}$/.test(c));
  }
  const rawExport = ((row.raw_data ?? {}) as Record<string, unknown>).ipExport ?? row.breakout_ip;
  if (typeof rawExport === 'string') {
    const parts = rawExport.split(/[\/,]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    const result: string[] = [];
    for (const p of parts) {
      if (p === 'EUROPE') result.push('EU');
      else if (/^[A-Z]{2}$/.test(p)) result.push(p);
    }
    return result;
  }
  return [];
}

export function extractServerBreakoutIp(row: any): string | null {
  const countries = extractServerIpCountries(row);
  if (countries.length > 0) {
    return countries.join(' / ');
  }
  if (row.breakout_ip && typeof row.breakout_ip === 'string') {
    return row.breakout_ip.trim();
  }
  return null;
}

/**
 * Server-side helper: Extract reloadability classification from database row or supplier raw_data.
 * Derived strictly from activeType and supportTopUpType via getTopUpEligibility.
 */
export function extractServerReloadability(row: any): { isReloadable: boolean; type: 'days' | 'data' | 'none' } {
  if (row.reloadability_type === 'days' || row.reloadability_type === 'data' || row.reloadability_type === 'none') {
    return {
      type: row.reloadability_type,
      isReloadable: row.reloadability_type !== 'none',
    };
  }

  const eligibility = getTopUpEligibility(null, row);
  const type: 'days' | 'data' | 'none' =
    eligibility.mode === 'validity_only'
      ? 'days'
      : eligibility.mode === 'data_and_validity'
      ? 'data'
      : 'none';

  return {
    type,
    isReloadable: eligibility.reason !== 'not_supported',
  };
}

/**
 * Server-side helper: Extract total hotspot data quota in GB from supplier descriptionList.
 * Example: "Hotspot data limited to 9 GB in total for the entire plan duration." -> 9
 */
function extractHotspotQuotaGb(row: any): number | null {
  const list = row?.raw_data?.descriptionList ?? row?.description_list;
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    const title = String(item?.title ?? '');
    const content = String(item?.content ?? '');
    if (/hotspot/i.test(title) || /hotspot data/i.test(content)) {
      const m = content.match(/(\d+(?:\.\d+)?)\s*gb/i);
      if (m) {
        const val = parseFloat(m[1]);
        if (Number.isFinite(val) && val > 0) return val;
      }
    }
  }
  return null;
}

/**
 * Maps a database row or supplier package to a strictly whitelisted PublicTariff.
 *
 * RULES:
 * - Creates a new object property-by-property.
 * - NO object spread (...row), NO omit.
 * - NO raw_data passthrough under any circumstances.
 * - NO ek_price_usd, usd_eur_rate, retailPrice, raw_data.price, saleNote.
 * - Unified snake_case fields, no duplicate camelCase fields.
 */
export function toPublicTariff(row: any): PublicTariff {
  if (!row) {
    throw new Error('[toPublicTariff] Invalid tariff row: null or undefined');
  }

  // Pre-calculate safe derived values from server-side raw_data
  const ops = extractRawOperators(row, 8);
  const bestNet = bestNetworkType(ops);
  const ipCountries = extractServerIpCountries(row);
  const breakout = extractServerBreakoutIp(row);
  const isPrem = typeof row.is_premium === 'boolean' ? row.is_premium : isPremiumTariff(row);
  const isNonHk = isNonHkIpTariff(row);
  const reload = extractServerReloadability(row);
  const safeThrottle = sanitizeFupPolicy(row.raw_data?.fupPolicy ?? row.throttle_speed ?? row.fup_policy ?? row.fupPolicy);
  const safeSpeed = sanitizeNetworkSpeed(row.raw_data?.speed ?? row.network_speed ?? row.networkSpeed);

  const locationCodes = Array.isArray(row.location_codes)
    ? row.location_codes.map((c: any) => String(c).toUpperCase().trim()).filter(Boolean)
    : (row.country_code ? [String(row.country_code).toUpperCase().trim()] : null);

  const cleanName = cleanTariffName(row.name);

  // Activates on Arrival: strictly activeType === 2 (from raw_data, database row, or existing PublicTariff)
  const rawActiveType = row.raw_data?.activeType ?? row.activeType;
  const activatesOnArrival = rawActiveType !== undefined && rawActiveType !== null
    ? String(rawActiveType) === '2'
    : row.activates_on_arrival === true;

  const normalizedType = row.tariff_type && row.tariff_type !== 'travel' ? String(row.tariff_type) : 'travel_standard';
  const rawDt = row.raw_data_type ?? row.raw_data?.dataType ?? row.dataType;
  const numericGb = row.data_gb !== null && row.data_gb !== undefined ? Number(row.data_gb) : null;
  const lowerName = String(row.name ?? '').toLowerCase();
  const isFixedUnlimited =
    normalizedType === 'unlimited_real' ||
    (normalizedType.startsWith('unlimited') && (
      String(rawDt ?? '') === '1' ||
      (numericGb !== null && Number.isFinite(numericGb) && numericGb >= 999) ||
      /no[-_\s]?throttl|unthrottled|\b10\s*mbps\b/.test(lowerName)
    ));
  const hotspotGb = extractHotspotQuotaGb(row);

  return {
    id:                   String(row.id ?? ''),
    slug:                 String(row.slug ?? (row.package_code ? String(row.package_code).toLowerCase() : '')),
    package_code:         String(row.package_code ?? row.packageCode ?? ''),
    name:                 cleanName || String(row.name ?? ''),
    description:          row.description ? cleanTariffName(String(row.description)) : null,
    country_code:         String(row.country_code ?? row.locationCode ?? 'XX').toUpperCase(),
    country_name:         String(row.country_name ?? row.locationCode ?? 'Global'),
    region:               row.region ? String(row.region) : null,
    flag_emoji:           row.flag_emoji ? String(row.flag_emoji) : null,
    location_codes:       locationCodes,
    data_gb:              numericGb,
    validity_days:        Math.max(1, Number(row.validity_days ?? row.duration ?? 1)),
    sale_price_eur:       Number(row.sale_price_eur ?? 0),
    customer_price_eur:   typeof row.customer_price_eur === 'number' ? row.customer_price_eur : undefined,
    tariff_type:          normalizedType,
    speed_kbps:           row.speed_kbps !== null && row.speed_kbps !== undefined ? Number(row.speed_kbps) : null,
    label:                row.label ? String(row.label) : null,
    is_top_up_eligible:   reload.isReloadable,
    is_fixed_unlimited:   isFixedUnlimited,
    hotspot_gb:           hotspotGb,

    // Derived whitelisted fields (strictly snake_case)
    operators:            ops,
    breakout_ip:          breakout,
    ip_countries:         ipCountries.length > 0 ? ipCountries : null,
    best_network_type:    bestNet,
    is_premium:           isPrem,
    is_non_hk_ip:         isNonHk,
    is_reloadable:        reload.isReloadable,
    reloadability_type:   reload.type,
    throttle_speed:       safeThrottle,
    network_speed:        safeSpeed,
    activates_on_arrival: activatesOnArrival,
    premium_diff_chip:    row.premium_diff_chip ? String(row.premium_diff_chip) : null,
    promo_discount_percent: typeof row.promo_discount_percent === 'number' ? row.promo_discount_percent : null,
    promo_badge:            row.promo_badge ? String(row.promo_badge) : null,
    reference_price_eur:    typeof row.reference_price_eur === 'number' ? row.reference_price_eur : null,
  };
}

let tariffsPageCache: { data: PublicTariff[]; timestamp: number } | null = null;
const TARIFFS_PAGE_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

export function getCachedTariffsPage(): PublicTariff[] | null {
  if (tariffsPageCache && Date.now() - tariffsPageCache.timestamp < TARIFFS_PAGE_CACHE_TTL) {
    return tariffsPageCache.data;
  }
  return null;
}

export function setCachedTariffsPage(tariffs: PublicTariff[]): void {
  tariffsPageCache = { data: tariffs, timestamp: Date.now() };
}

export function clearTariffsPageCache(): void {
  tariffsPageCache = null;
}

export { getTariffCanonicalPath } from '@/lib/url';
