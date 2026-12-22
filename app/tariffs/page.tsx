import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getPool } from '@/lib/db';
import { TariffsPageClient } from './TariffsPageClient';
import { toPublicTariff, getCachedTariffsPage, setCachedTariffsPage, type PublicTariff } from '@/lib/tariffs';
import { getTariffMinCustomerPrice } from '@/lib/pricing';
import { getActivePromotion, calculatePromoPriceCents } from '@/lib/pricing-service';
import { getDestinationBySlug } from '@/lib/destinations';
import { getServerLocale, getServerT } from '@/lib/i18n/server';
import { buildAlternates, getOgLocale, getOgLocaleAlternates } from '@/lib/seo';
import { formatLocalizedTariffName, displayCountryName } from '@/lib/tariff-display';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getServerLocale();
  const t = getServerT(locale);
  return {
    title: t('meta_tariffs_title' as any) || (locale === 'de' ? 'Tarife & eSIM Pakete' : 'Plans & eSIM Packages'),
    description: t('meta_tariffs_desc' as any) || (locale === 'de'
      ? 'Finde günstige eSIM-Tarife für 200+ Länder weltweit.'
      : 'Find affordable eSIM plans for 200+ destinations worldwide.'),
    alternates: buildAlternates(locale, { dePath: 'tariffs', enPath: 'tariffs' }),
    openGraph: {
      locale: getOgLocale(locale),
      alternateLocale: getOgLocaleAlternates(locale),
    },
  };
}

// Revalidate every 10 minutes so freshly-synced tariffs appear quickly
export const revalidate = 600;

let inFlightTariffsPromise: Promise<PublicTariff[]> | null = null;

async function getTariffs(): Promise<PublicTariff[]> {
  const cached = getCachedTariffsPage();
  if (cached) {
    return cached;
  }

  if (inFlightTariffsPromise) {
    return inFlightTariffsPromise;
  }

  inFlightTariffsPromise = (async () => {
    try {
      const pool = getPool();
      const { rows } = await pool.query(`
        SELECT id, package_code, slug, name, description, country_code, country_name, region,
               flag_emoji, location_codes, data_gb, validity_days, sale_price_eur, tariff_type,
               speed_kbps, label, is_top_up_eligible, is_premium, breakout_ip, ip_countries, active_type,
               support_top_up_type, premium_diff_chip,
               raw_data->>'dataType' AS raw_data_type,
               raw_data->'descriptionList' AS description_list,
               COALESCE(raw_data->'operatorList', '[]'::jsonb) AS operator_list
        FROM tariffs
        WHERE is_active = true AND hidden_reason IS NULL
        ORDER BY country_name ASC, sale_price_eur ASC, id ASC
      `);

      const activePromo = await getActivePromotion();
      const all: PublicTariff[] = [];
      for (const row of rows) {
        const t = toPublicTariff(row);
        const regularPriceEur = (!t.is_fixed_unlimited && (t.tariff_type?.startsWith('unlimited') || t.data_gb === 0))
          ? await getTariffMinCustomerPrice(row)
          : t.sale_price_eur;

        t.customer_price_eur = regularPriceEur;

        if (activePromo && activePromo.discount_basis_points > 0) {
          const regCents = Math.round(regularPriceEur * 100);
          const promoCalc = calculatePromoPriceCents(regCents, activePromo.discount_basis_points, activePromo.rounding_strategy);
          if (promoCalc.applied) {
            t.customer_price_eur = promoCalc.promoCents / 100;
            t.promo_discount_percent = Math.round(activePromo.discount_basis_points / 100);
            t.promo_badge = activePromo.badge_texts?.['de'] || `−${Math.round(activePromo.discount_basis_points / 100)} %`;
            if (activePromo.show_reference_price) {
              t.reference_price_eur = regularPriceEur;
            }
          }
        }
        all.push(t);
      }

      if (all.length > 0) {
        setCachedTariffsPage(all);
        return all;
      }
      return getCachedTariffsPage() ?? all;
    } catch (err) {
      console.error('[tariffs] Fetch error, returning stale cache if available:', err);
      return getCachedTariffsPage() ?? [];
    } finally {
      inFlightTariffsPromise = null;
    }
  })();

  return inFlightTariffsPromise;
}

export default async function TariffsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string; tab?: string }>;
}) {
  const locale = await getServerLocale();
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const params = await searchParams;
  const q = params.q?.trim();
  if (q) {
    const dest = await getDestinationBySlug(q);
    if (dest) {
      redirect(`${prefix}/esim/${dest.slug}`);
    }
  }

  const rawTariffs = await getTariffs();
  const tariffs: PublicTariff[] = rawTariffs.map((t) => {
    const countryLabel = displayCountryName(t, locale);
    const localizedName = formatLocalizedTariffName(t.name, countryLabel, t.country_name, locale);
    return {
      id: t.id,
      slug: t.slug,
      package_code: t.package_code,
      name: localizedName,
      description: null,
      country_code: t.country_code,
      country_name: t.country_name,
      region: t.region,
      flag_emoji: t.flag_emoji,
      location_codes: t.location_codes,
      data_gb: t.data_gb,
      validity_days: t.validity_days,
      sale_price_eur: t.sale_price_eur,
      customer_price_eur: t.customer_price_eur,
      tariff_type: t.tariff_type,
      speed_kbps: t.speed_kbps,
      label: t.label,
      is_top_up_eligible: t.is_top_up_eligible,
      operators: (t.operators || []).slice(0, 4),
            best_network_type: t.best_network_type,
      is_premium: t.is_premium,
      is_non_hk_ip: t.is_non_hk_ip,
      is_reloadable: t.is_reloadable,
      reloadability_type: t.reloadability_type,
      throttle_speed: t.throttle_speed,
      network_speed: t.network_speed,
      activates_on_arrival: t.activates_on_arrival,
      breakout_ip: t.breakout_ip ?? null,
      ip_countries: t.ip_countries ?? null,
      premium_diff_chip: t.premium_diff_chip ?? null,
      is_fixed_unlimited: t.is_fixed_unlimited,
      hotspot_gb: t.hotspot_gb ?? null,
    };
  });
  const initialCategory = params.category ?? (params.tab === 'unlimited' ? 'unlimited_eco' : params.tab);
  return (
    <TariffsPageClient
      tariffs={tariffs}
      initialQuery={params.q ?? ''}
      initialCategory={initialCategory}
    />
  );
}
