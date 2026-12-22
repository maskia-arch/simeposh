'use client';

import { useState } from 'react';
import Link from 'next/link';
import { formatGb } from '@/lib/utils';
import { formatDaysWithUnit, formatCountriesWithUnit, getPerDayAriaUnit } from '@/lib/i18n/plural';
import { formatCurrencyEuro } from '@/lib/currency';
import { getTariffCanonicalPath } from '@/lib/url';
import type { PublicTariff } from '@/lib/tariffs';
import { useTranslation } from '@/lib/i18n';
import { CountryFlag } from '@/components/CountryFlag';
import { Price } from '@/components/Price';
import { useCart } from '@/components/CartProvider';
import { displayCountryName, coverageLabel, getTariffOperators, bestNetworkType, isoName, cleanTariffName, getTariffSpecialFeatures, isPremiumTariff, isNonHkIpTariff, getTariffBreakoutIp, formatIpChipLabel, formatIpFullList, isTurkeyTariff, getReloadabilityInfo, isRealUnlimitedTariff, isFixedDurationUnlimitedTariff, isDayPassTariff, type TariffSpecialFeature } from '@/lib/tariff-display';
import { PlaneIcon, InfinityIcon, RealUnlimitedIcon, EcoIcon, BoltIcon, NetworkIcon, TagIcon, InfoIcon, TravelGlobeIcon, TravelPremiumGlobeIcon, ShieldIcon, GlobeIcon } from '@/components/Icons';
import { useThemeDemo } from '@/lib/theme-demo-context';
import { calculatePromoPriceCents } from '@/lib/promo-calculator';

type Tariff = PublicTariff;

const NET_COLOR: Record<string, string> = {
  '5G': 'bg-violet-100 text-violet-700',
  '4G': 'bg-blue-100 text-blue-700',
  '3G': 'bg-slate-100 text-slate-600',
};

const TYPE_BADGE: Record<string, { icon: React.ReactNode; labelKey: 'badge_travel'|'badge_eco'|'badge_pro'|'badge_real_unlimited'; cls: string; descKey: 'type_travel_desc'|'type_eco_desc'|'type_pro_desc'|'type_real_desc' }> = {
  travel:          { icon: <TravelGlobeIcon size={13} className="currentColor" />, labelKey: 'badge_travel', descKey: 'type_travel_desc', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  travel_standard: { icon: <TravelGlobeIcon size={13} className="currentColor" />, labelKey: 'badge_travel', descKey: 'type_travel_desc', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  unlimited_eco:   { icon: <EcoIcon size={12} />, labelKey: 'badge_eco',    descKey: 'type_eco_desc',    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  unlimited_pro:   { icon: <BoltIcon size={12} className="currentColor" />, labelKey: 'badge_pro',    descKey: 'type_pro_desc',    cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  unlimited_real:  { icon: <RealUnlimitedIcon size={13} className="text-amber-300" />, labelKey: 'badge_real_unlimited', descKey: 'type_real_desc', cls: 'bg-gradient-to-r from-slate-900 to-indigo-900 text-amber-300 border-amber-400/60 shadow-xs' },
};

interface TariffCardProps {
  tariff:         Tariff;
  onBuy:          (tariff: Tariff) => void;
  onDetail?:      (tariff: Tariff) => void;
  loading?:       boolean;
  isRecommended?: boolean;
}

export function TariffCard({ tariff, onBuy, onDetail, loading, isRecommended }: TariffCardProps) {
  const { t, locale } = useTranslation();
  const isDe = locale === 'de';
  const { addItem, open } = useCart();
  const demo = useThemeDemo();
  const [showCountryList, setShowCountryList] = useState(false);
  const [activeFeature, setActiveFeature] = useState<TariffSpecialFeature | null>(null);
  const [activeAbbr, setActiveAbbr] = useState<{ label: string; text: string } | null>(null);

  const isPremium   = isPremiumTariff(tariff);
  const breakoutIp  = getTariffBreakoutIp(tariff);
  const ipChipLabel = formatIpChipLabel(tariff.ip_countries, breakoutIp);
  const ipFullList  = formatIpFullList(tariff.ip_countries, breakoutIp);
  const isUnlimited = tariff.tariff_type?.startsWith('unlimited') || tariff.data_gb === 0;
  const isReal      = isRealUnlimitedTariff(tariff);
  const isFixedUnl  = isFixedDurationUnlimitedTariff(tariff);
  const isDayPass   = isDayPassTariff(tariff);
  const is10Mbps    = !isReal && isFixedUnl && ((tariff.speed_kbps ?? 0) >= 10000 || (tariff.name ?? '').toLowerCase().includes('10mbps'));
  const isTravel    = !isUnlimited;
  const badge       = tariff.tariff_type ? TYPE_BADGE[tariff.tariff_type] : null;
  const ops         = getTariffOperators(tariff, 4);
  const totalOpsCount = (tariff.operators && tariff.operators.length > 0) ? tariff.operators.length : ops.length;
  const network     = bestNetworkType(ops);
  const countryLabel = displayCountryName(tariff, locale);
  const coverage     = coverageLabel(tariff, locale);
  const features     = getTariffSpecialFeatures(tariff, locale);
  const hasNetworkChip = Boolean(isPremium && isTravel && ((tariff as any).premium_diff_chip?.includes('Netze') || features.some((f) => f.vars?.operators)));
  const cleanedTitle = cleanTariffName(tariff.name);
  const reloadInfo   = getReloadabilityInfo(tariff);

  let displayPriceEur = tariff.customer_price_eur ?? tariff.sale_price_eur;
  let promoBadge = tariff.promo_badge;
  let refPriceEur = tariff.reference_price_eur;
  const baseRegPrice = (tariff as any).regular_price_eur ?? tariff.customer_price_eur ?? tariff.sale_price_eur;

  if (demo.activePromo) {
    const regCents = Math.round(baseRegPrice * 100);
    const promoCalc = calculatePromoPriceCents(regCents, demo.activePromo.discount_basis_points, demo.activePromo.rounding_strategy);
    if (promoCalc.applied) {
      displayPriceEur = promoCalc.promoCents / 100;
      promoBadge = demo.activePromo.badge_texts?.[locale] || demo.activePromo.badge_texts?.['de'] || `−${Math.round(demo.activePromo.discount_basis_points / 100)} %`;
      refPriceEur = demo.activePromo.show_reference_price ? baseRegPrice : null;
    }
  }

  const effectiveTariff: Tariff = {
    ...tariff,
    customer_price_eur: displayPriceEur,
    reference_price_eur: refPriceEur,
    promo_badge: promoBadge,
    regular_price_eur: baseRegPrice,
  };

  const countryCount = (tariff.location_codes ?? []).length;
  const isMultiCountry = countryCount > 1;
  const cardTitle = isMultiCountry
    ? `${countryLabel} · ${formatCountriesWithUnit(countryCount, locale)}`
    : countryLabel;

  // Determine abbreviations
  const isNonHk = isNonHkIpTariff(tariff);
  const isDualNet = ops.length > 1;
  const isHk = breakoutIp === 'HK';

  // Limit badges shown directly on card face: exactly 1 for Travel Premium, at most 2 for others
  const visibleFeatures = isPremium && isTravel ? features.slice(0, 1) : features.slice(0, 2);
  const hiddenCount = features.length - visibleFeatures.length;

  return (
    <div
      data-tariff-id={tariff.id}
      data-tariff-card="true"
      style={{
        backgroundColor: demo?.activeTheme?.cardBgColor || undefined,
        borderColor: demo?.activeTheme?.isDark ? (demo?.activeTheme?.cardBorderColor || '#27272a') : undefined,
        color: demo?.activeTheme?.cardTextColor || undefined,
      }}
      className={`group relative flex flex-col rounded-2xl bg-white shadow-sm transition-all duration-200 hover:shadow-md overflow-hidden ${
        isRecommended
          ? 'border-2 border-brand-500 shadow-md ring-2 ring-brand-100/80 hover:border-brand-600'
          : isReal
            ? 'border-2 border-indigo-500/80 hover:border-amber-500 shadow-md ring-1 ring-amber-300/50'
            : isPremium && isTravel
              ? 'border-2 border-orange-400 hover:border-orange-500 shadow-sm'
              : 'border border-slate-200 hover:border-brand-300'
      }`}
    >
      {/* ── Type colour strip ── */}
      <div className={`h-1.5 w-full ${
        isRecommended ? 'bg-gradient-to-r from-brand-600 via-sky-500 to-brand-500' :
        isReal ? 'bg-gradient-to-r from-slate-900 via-indigo-600 to-amber-400' :
        tariff.tariff_type === 'unlimited_pro' ? 'bg-gradient-to-r from-violet-500 to-purple-400' :
        tariff.tariff_type === 'unlimited_eco' ? 'bg-gradient-to-r from-emerald-500 to-teal-400' :
        isPremium ? 'bg-gradient-to-r from-amber-500 via-orange-400 to-amber-600' :
        'bg-gradient-to-r from-brand-500 to-brand-400'
      }`} />

      <div className="p-5 flex flex-col flex-1">

        {/* ── Flag + Country + Badges ── */}
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0 max-w-full">
            <CountryFlag countryCode={tariff.country_code} countryName={countryLabel} size={40} />
            <div className="min-w-0">
              {isTravel ? (
                <>
                  <p style={{ color: demo?.activeTheme?.isDark ? '#a1a1aa' : undefined }} className="text-xs text-slate-500 font-medium leading-tight line-clamp-2 break-words" title={cardTitle}>
                    {cardTitle}
                  </p>
                  <p style={{ color: demo?.activeTheme?.isDark ? (demo.activeTheme.cardTextColor || '#f4f4f5') : undefined }} className="font-extrabold text-slate-900 leading-snug break-words text-base">
                    {formatGb(tariff.data_gb)} · {formatDaysWithUnit(tariff.validity_days, locale)}
                  </p>
                </>
              ) : (
                <>
                  <p style={{ color: demo?.activeTheme?.isDark ? (demo.activeTheme.cardTextColor || '#f4f4f5') : undefined }} className="font-bold text-slate-800 leading-tight break-words" title={cardTitle}>
                    {cardTitle}
                  </p>
                  <p style={{ color: demo?.activeTheme?.isDark ? '#a1a1aa' : undefined }} className="text-xs text-slate-500 font-medium leading-tight mt-0.5">
                    {isReal ? 'Real Unlimited' : is10Mbps ? 'Unlimited Pro · 10 Mbps' : tariff.tariff_type === 'unlimited_eco' ? 'Unlimited Eco' : tariff.tariff_type === 'unlimited_pro' ? 'Unlimited Pro' : 'Unlimited'}
                  </p>
                </>
              )}
              {coverage && (
                <div className="relative inline-flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                  <span className="inline-flex items-center"><GlobeIcon size={13} className="text-slate-400 shrink-0 mr-1" />{coverage}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowCountryList(true);
                    }}
                    className="inline-flex items-center justify-center rounded-full p-1 text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors focus:outline-none min-w-[44px] min-h-[44px] cursor-pointer"
                    title={t('det_show_countries')}
                    aria-label={t('det_show_countries')}
                  >
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Badges top-right: Recommended takes priority, or type badge */}
          <div className="flex items-center gap-1.5 shrink-0">
            {isRecommended && (
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-600 text-white px-2.5 py-0.5 text-xs font-bold shadow-xs">
                ★ {t('badge_recommended')}
              </span>
            )}
            {isPremium && isTravel ? (
              <span
                title={t('type_travel_premium_desc' as any)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-950 shadow-2xs"
              >
                <TravelPremiumGlobeIcon size={14} className="text-amber-900" /> {t('badge_travel_premium' as any)}
              </span>
            ) : badge ? (
              <span
                title={t(badge.descKey)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${badge.cls}`}
              >
                {badge.icon} {t(badge.labelKey)}
              </span>
            ) : null}

          </div>
        </div>

        {/* ── Special Feature Badges (At most 2 on card face, font-size at least 12px / text-xs) ── */}
        {visibleFeatures.length > 0 && (
          <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
            {visibleFeatures.map((feat) => {
              const isSelected = activeFeature?.id === feat.id;
              return (
                <button
                  key={feat.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveAbbr(null);
                    setActiveFeature(isSelected ? null : feat);
                  }}
                  className={`relative min-h-[44px] inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer after:absolute after:-inset-y-2 after:-inset-x-1 after:content-[''] ${feat.cls} ${
                    isSelected ? 'ring-2 ring-indigo-400 font-bold shadow-xs' : ''
                  }`}
                  title={`${t(feat.titleKey as any, feat.vars)} – ${t('card_details')}`}
                >
                  {feat.id === 'travel_premium' ? (
                    <TravelPremiumGlobeIcon size={13} className="text-amber-950" />
                  ) : (
                    <span>{feat.icon}</span>
                  )}
                  <span>{feat.vars?.chipText || t(feat.badgeKey as any, feat.vars)}</span>
                  <span className="opacity-60 text-xs">ⓘ</span>
                </button>
              );
            })}

          </div>
        )}

        {/* ── Interactive Expandable Feature Info Accordion Box ── */}
        {activeFeature && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="mb-2.5 rounded-xl border border-indigo-200 bg-indigo-50/90 p-3 text-xs text-indigo-950 animate-in fade-in slide-in-from-top-1 duration-150 relative cursor-default shadow-xs"
          >
            <div className="flex items-center justify-between border-b border-indigo-200/70 pb-1 mb-1">
              <span className="font-extrabold flex items-center gap-1 text-indigo-900 text-xs">
                {activeFeature.id === 'travel_premium' ? (
                  <TravelPremiumGlobeIcon size={14} className="text-amber-950" />
                ) : (
                  <span>{activeFeature.icon}</span>
                )}
                <span>{activeFeature.vars?.chipText || t(activeFeature.titleKey as any, activeFeature.vars)}</span>
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveFeature(null);
                }}
                aria-label={t('btn_close')}
                className="text-indigo-400 hover:text-indigo-700 text-xs font-bold w-6 h-6 flex items-center justify-center rounded-full hover:bg-indigo-100 transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="leading-relaxed text-xs font-medium">{t(activeFeature.descKey as any, activeFeature.vars)}</p>
            {activeFeature.priceNoteKey && (
              <p className="mt-1 text-xs text-indigo-800 bg-indigo-100/70 rounded-md p-1.5 font-semibold leading-tight">
                {t(activeFeature.priceNoteKey as any)}
              </p>
            )}
            {activeFeature.extra && (
              <p className="mt-0.5 text-xs font-mono text-indigo-600 font-semibold">{activeFeature.extra}</p>
            )}
          </div>
        )}

        {/* ── Interactive Abbreviation Explanations Popover (HK IP, Non-HK IP, Dual-Netz) ── */}
        {activeAbbr && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="mb-2.5 rounded-xl border border-slate-300 bg-slate-50 p-2.5 text-xs text-slate-800 animate-in fade-in slide-in-from-top-1 duration-150 relative shadow-sm"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-1 mb-1">
              <span className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <InfoIcon size={14} className="text-slate-600" /> {activeAbbr.label}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveAbbr(null);
                }}
                aria-label={t('btn_close')}
                className="text-slate-400 hover:text-slate-700 text-xs font-bold w-6 h-6 flex items-center justify-center rounded-full hover:bg-slate-200 transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="leading-relaxed text-xs font-medium text-slate-700">{activeAbbr.text}</p>
          </div>
        )}

        {/* ── Promo label ── */}
        {tariff.label && (
          <div className="mb-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
              <TagIcon size={12} className="text-amber-800" />
              {tariff.label}
            </span>
          </div>
        )}

        {/* ── Specs ── */}
        <div className="mb-3 grid grid-cols-2 gap-2">
          <div
            style={{
              backgroundColor: demo?.activeTheme?.accentBgColor || undefined,
            }}
            className="rounded-xl bg-brand-50 px-3 py-2.5 text-center"
          >
            <p
              style={{
                color: demo?.activeTheme?.accentTextColor || demo?.activeTheme?.accentColor || undefined,
              }}
              className="text-lg font-bold text-brand-700 leading-tight"
            >
              {isUnlimited ? '∞' : formatGb(tariff.data_gb)}
            </p>
            <p className="text-xs text-slate-600 font-medium mt-0.5">{t('card_data')}</p>
            {isReal ? (
              <p className="text-xs text-indigo-700 font-semibold">
                {t('card_speed_real')}
              </p>
            ) : is10Mbps ? (
              <p className="text-xs text-violet-700 font-semibold">
                {t('card_speed_10mbps')}
              </p>
            ) : isDayPass && tariff.data_gb && Number(tariff.data_gb) > 0 && Number(tariff.data_gb) < 999 ? (
              <p
                style={{
                  color: demo?.activeTheme?.accentTextColor || demo?.activeTheme?.accentColor || undefined,
                }}
                className="text-xs text-brand-700 font-medium"
              >
                {formatGb(tariff.data_gb)} {t('unit_per_day')}
              </p>
            ) : null}
          </div>
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-center">
            <p className="text-lg font-bold text-slate-700 leading-tight">
              {tariff.validity_days}<span className="text-sm">{t('card_days')}</span>
            </p>
            <p className="text-xs text-slate-600 font-medium mt-0.5">{t('card_validity')}</p>
          </div>
        </div>

        {/* ── Speed note ── */}
        {isReal && (
          <div className="mb-2 flex flex-col items-start gap-0.5 text-xs text-amber-200 bg-gradient-to-r from-slate-900 to-indigo-900 rounded-lg px-2.5 py-1.5 leading-snug font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <RealUnlimitedIcon size={14} className="text-amber-300 shrink-0" />
              <span>{t('cfg_after_limit_real')}</span>
            </span>
            {tariff.hotspot_gb && (
              <span className="text-[11px] font-medium text-indigo-100 pl-[20px]">
                {t('cfg_hotspot_total', { gb: tariff.hotspot_gb })}
              </span>
            )}
          </div>
        )}
        {!isReal && tariff.tariff_type === 'unlimited_eco' && (
          <p className="mb-2 flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 rounded-lg px-2.5 py-1 leading-tight">
            <EcoIcon size={14} />
            <span>{t('cfg_after_limit_eco' as any) || (isDe ? 'Nach Limit: 512 kbps' : 'After limit: 512 kbps')}</span>
          </p>
        )}
        {!isReal && tariff.tariff_type === 'unlimited_pro' && (
          <div className="mb-2 flex flex-col items-start gap-0.5 text-xs text-violet-700 bg-violet-50 rounded-lg px-2.5 py-1.5 leading-snug">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <BoltIcon size={12} className="text-violet-700 shrink-0" />
              <span>{is10Mbps ? t('card_speed_10mbps') : (t('cfg_after_limit_pro' as any) || (isDe ? 'Nach Limit: ≥ 1 Mbps' : 'After limit: ≥ 1 Mbps'))}</span>
            </span>
            {is10Mbps && tariff.hotspot_gb && (
              <span className="text-[11px] font-medium text-violet-600 pl-[18px]">
                {t('cfg_hotspot_total', { gb: tariff.hotspot_gb })}
              </span>
            )}
          </div>
        )}

        {/* ── Network operators & Routing Line (Differentiates same-price cards) ── */}
        <div className="my-2.5 flex flex-wrap items-center gap-1.5 min-h-[26px]">
          {network && (
            <span className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${NET_COLOR[network] ?? ''}`}>
              {network}
            </span>
          )}
          {ops.length > 0 ? (
            <span
              className="relative h-[22px] mr-2 inline-flex items-center gap-1 text-xs text-slate-700 truncate font-medium text-left"
            >
              <NetworkIcon size={13} className="text-slate-500 shrink-0" />
              <span className="truncate">{ops.map((o) => o.name).join(' · ')}</span>
              {!hasNetworkChip && totalOpsCount > 1 && (
                <span className="text-slate-600 font-normal">{t('card_network_count' as any, { count: totalOpsCount }) || `(${totalOpsCount})`}</span>
              )}
            </span>
          ) : (
            <span className="h-[22px] mr-2 inline-flex items-center gap-1 text-xs text-slate-600">
              <NetworkIcon size={13} className="text-slate-600" />
              <span>{t('card_best_network')}</span>
            </span>
          )}

          {/* Interactive Routing Pill (Only when IP is present in supplier data) */}
          {ipChipLabel ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveFeature(null);
                setActiveAbbr(activeAbbr?.label === ipChipLabel ? null : {
                  label: ipChipLabel,
                  text: ipFullList ? `${t('ip_origin') || 'IP-Herkunft'}: ${ipFullList}` : ipChipLabel,
                });
              }}
              className="min-h-[44px] inline-flex items-center rounded-md bg-slate-100 border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer transition-colors"
              title={ipFullList ? `${t('ip_origin') || 'IP-Herkunft'}: ${ipFullList}` : ipChipLabel}
            >
              {ipChipLabel}
            </button>
          ) : null}

          {/* Neutral reloadability badge */}
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium ${
              reloadInfo.isReloadable
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-slate-50 text-slate-600 border border-slate-200'
            }`}
            title={t(reloadInfo.titleKey as any)}
          >
            <ShieldIcon size={12} className={reloadInfo.isReloadable ? 'text-emerald-600 shrink-0' : 'text-slate-400 shrink-0'} />
            <span>{t(reloadInfo.badgeKey as any)}</span>
          </span>
        </div>

        {/* ── Price ── */}
        <div className="mt-auto flex items-center justify-between pt-3 border-t border-slate-100">
          <div
            className="flex flex-col"
            aria-label={
              isDayPass
                ? `${formatCurrencyEuro(displayPriceEur, locale)} ${getPerDayAriaUnit(locale)}`
                : undefined
            }
          >
            {refPriceEur && refPriceEur > displayPriceEur && (
              <span className="text-[11px] text-slate-400 line-through font-medium leading-none mb-1">
                statt {formatCurrencyEuro(refPriceEur, locale)}
              </span>
            )}
            <div className="flex items-baseline gap-1.5">
              <Price
                eur={displayPriceEur}
                className={`${isRecommended ? 'text-2xl font-black text-brand-700' : 'text-xl font-extrabold text-slate-900'}`}
              />
              {promoBadge && (
                <span className="rounded-md bg-rose-600 px-1.5 py-0.5 text-xs font-black text-white shadow-xs">
                  {promoBadge}
                </span>
              )}
              {isDayPass && (
                <span className="text-xs font-semibold text-slate-500">
                  {t('unit_per_day')}
                </span>
              )}
            </div>
            {isFixedUnl && tariff.validity_days > 0 && (
              <span className="text-[11px] text-slate-500 font-medium leading-none mt-0.5">
                ~ {formatCurrencyEuro(displayPriceEur / tariff.validity_days, locale)} {t('unit_per_day')}
              </span>
            )}
          </div>
          {onDetail && (
            <Link
              href={getTariffCanonicalPath(tariff.package_code, locale)}
              prefetch={false}
              onClick={(e) => {
                // If it's a standard left click without modifier keys, trigger modal for smooth UX
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
                  e.preventDefault();
                  e.stopPropagation();
                  onDetail(effectiveTariff);
                }
              }}
              className="relative h-11 min-w-[75px] px-3.5 inline-flex items-center justify-center text-xs font-semibold text-[#475569] hover:text-brand-600 transition-colors cursor-pointer rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 after:absolute after:inset-0 after:content-[''] after:z-10"
              title={t('card_details')}
              aria-label={t('card_details')}
            >
              <span className="relative z-20">{t('card_details')}</span> <span className="ml-1 opacity-70 relative z-20">ⓘ</span>
            </Link>
          )}
        </div>

        {/* ── CTAs: Add to cart + Buy now ── */}
        <div className="mt-3 flex gap-2 items-center">
          <button
            onClick={(e) => { e.stopPropagation(); addItem(effectiveTariff); open(); }}
            style={{
              borderColor: demo?.activeTheme?.isDark ? (demo.activeTheme.cardBorderColor || '#3f3f46') : undefined,
              backgroundColor: demo?.activeTheme?.accentBgColor || undefined,
              color: demo?.activeTheme?.accentTextColor || demo?.activeTheme?.accentColor || undefined,
            }}
            className="flex flex-1 h-12 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-brand-200 bg-brand-50 px-3 text-sm font-semibold text-brand-700 transition-colors hover:bg-brand-100 hover:border-brand-300 active:scale-95 cursor-pointer"
            title={t('det_add_cart')}
            aria-label={t('card_add_cart_aria')}
          >
            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c.51 0 .96-.343 1.087-.835l1.823-6.844a.75.75 0 00-.726-.94H6.106M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z" />
            </svg>
            <span className="hidden sm:inline">{t('card_add_cart')}</span>
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              addItem(effectiveTariff);
              open();
            }}
            style={{
              background: demo?.activeTheme?.btnPrimaryBg || undefined,
              color: demo?.activeTheme?.btnPrimaryText || undefined,
            }}
            className="flex-1 btn-primary !h-12 !text-sm !px-4 active:scale-95 text-center"
          >
            {t('card_buy_now')}
          </button>
        </div>
      </div>
      {showCountryList && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute inset-0 bg-white/95 backdrop-blur-sm z-30 p-5 flex flex-col animate-in fade-in zoom-in-95 duration-100 cursor-default"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-3">
            <span className="text-sm font-extrabold text-slate-800">{t('det_coverage_list')}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowCountryList(false);
              }}
              className="text-slate-500 hover:text-slate-700 text-xs font-bold w-8 h-8 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label={t('btn_close')}
            >
              ✕
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 overflow-y-auto flex-1 scrollbar-thin">
            {tariff.location_codes?.map((code) => {
              const name = isoName(code, locale);
              return (
                <div key={code} className="flex items-center gap-2 text-xs text-slate-600 hover:bg-slate-50 py-1 px-1.5 rounded-lg transition-colors">
                  <CountryFlag countryCode={code} countryName={name} size={16} className="shrink-0 rounded-sm" />
                  <span className="shrink-0 font-mono text-xs font-semibold text-slate-600 uppercase w-5">{code}</span>
                  <span className="truncate">{name}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
