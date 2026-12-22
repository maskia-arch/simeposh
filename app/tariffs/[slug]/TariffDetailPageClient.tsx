'use client';

import { useState } from 'react';
import Link from 'next/link';
import { formatGb } from '@/lib/utils';
import { formatCurrencyEuro } from '@/lib/currency';
import type { PublicTariff } from '@/lib/tariffs';
import { CountryFlag } from '@/components/CountryFlag';
import { Price } from '@/components/Price';
import { CheckoutModal } from '@/components/CheckoutModal';
import { useCart } from '@/components/CartProvider';
import { useTranslation } from '@/lib/i18n';
import type { TranslationKeys } from '@/lib/i18n';
import { displayCountryName, coverageLabel, getTariffOperators, isoName, getReloadabilityInfo, isPremiumTariff, getTariffBreakoutIp, formatIpFullList, isTurkeyTariff, getTariffActivationNoticeKey, getTariffSpeedDesc, formatLocalizedTariffName, getTariffSpecialFeatures, isRealUnlimitedTariff, isFixedDurationUnlimitedTariff, isDayPassTariff } from '@/lib/tariff-display';
import { PlaneIcon, InfinityIcon, RealUnlimitedIcon, EcoIcon, BoltIcon, GlobeIcon, TagIcon, NoPhoneIcon, ShieldIcon, InfoIcon, NetworkIcon, TravelGlobeIcon, TravelPremiumGlobeIcon } from '@/components/Icons';
import { useThemeDemo } from '@/lib/theme-demo-context';
import { calculatePromoPriceCents } from '@/lib/promo-calculator';

type Tariff = PublicTariff;

const NETWORK_COLORS: Record<string, string> = {
  '5G':  'bg-violet-100 text-violet-700 border-violet-200',
  '4G':  'bg-blue-100 text-blue-700 border-blue-200',
  'LTE': 'bg-blue-100 text-blue-700 border-blue-200',
  '3G':  'bg-slate-100 text-slate-600 border-slate-200',
  '2G':  'bg-slate-100 text-slate-500 border-slate-200',
};

const TYPE_INFO: Record<string, { icon: React.ReactNode; color: string; labelKey: TranslationKeys; descKey: TranslationKeys }> = {
  travel:          { icon: <TravelGlobeIcon size={14} className="currentColor" />, color: 'bg-sky-50 text-sky-700 border-sky-200',            labelKey: 'badge_travel', descKey: 'tp_travel_desc' },
  travel_standard: { icon: <TravelGlobeIcon size={14} className="currentColor" />, color: 'bg-sky-50 text-sky-700 border-sky-200',            labelKey: 'badge_travel', descKey: 'tp_travel_desc' },
  travel_premium:  { icon: <TravelPremiumGlobeIcon size={14} className="text-amber-800" />, color: 'bg-amber-50 text-amber-900 border-amber-300', labelKey: 'badge_travel_premium', descKey: 'tp_travel_desc' },
  unlimited_eco:   { icon: <EcoIcon size={14} />, color: 'bg-emerald-50 text-emerald-700 border-emerald-200', labelKey: 'cfg_eco',      descKey: 'tp_eco_desc' },
  unlimited_pro:   { icon: <BoltIcon size={14} className="currentColor" />, color: 'bg-violet-50 text-violet-700 border-violet-200',    labelKey: 'cfg_pro',      descKey: 'tp_pro_desc' },
  unlimited_real:  { icon: <RealUnlimitedIcon size={14} className="text-amber-300" />, color: 'bg-gradient-to-r from-slate-900 to-indigo-900 text-amber-200 border-amber-400/60', labelKey: 'cfg_real', descKey: 'tp_real_desc' },
};

export default function TariffDetailPageClient({ tariff }: { tariff: Tariff }) {
  const { activeTheme, activePromo } = useThemeDemo();
  const [showCheckout, setShowCheckout] = useState(false);
  const [added, setAdded] = useState(false);
  const [showCountryList, setShowCountryList] = useState(false);
  const { locale, t } = useTranslation();
  const { addItem } = useCart();
  const specialFeatures = getTariffSpecialFeatures(tariff, locale);
  const diffFeature = specialFeatures.find((f) => f.id === 'travel_premium');

  const isPremium   = tariff.is_premium || tariff.tariff_type === 'travel_premium' || isPremiumTariff(tariff);
  const breakoutIp  = getTariffBreakoutIp(tariff);
  const ipFullList  = formatIpFullList(tariff.ip_countries, breakoutIp, locale);
  const ops         = getTariffOperators(tariff, 8);
  const typeInfo    = tariff.tariff_type ? TYPE_INFO[tariff.tariff_type] : null;
  const isTravel    = !tariff.tariff_type || tariff.tariff_type === 'travel_standard' || tariff.tariff_type === 'travel_premium';
  const isUnlimited = tariff.tariff_type?.startsWith('unlimited') || tariff.data_gb === 0;
  const isReal      = isRealUnlimitedTariff(tariff);
  const isFixedUnl  = isFixedDurationUnlimitedTariff(tariff);
  const isDayPass   = isDayPassTariff(tariff);
  const is10Mbps    = !isReal && isFixedUnl && ((tariff.speed_kbps ?? 0) >= 10000 || (tariff.name ?? '').toLowerCase().includes('10mbps'));
  const countryLabel = displayCountryName(tariff, locale);
  const coverage     = coverageLabel(tariff, locale);
  const reloadInfo   = getReloadabilityInfo(tariff);

  let displayPriceEur = tariff.customer_price_eur ?? tariff.sale_price_eur;
  let promoBadge = tariff.promo_badge;
  let refPriceEur = tariff.reference_price_eur;
  const baseRegPrice = (tariff as any).regular_price_eur ?? tariff.customer_price_eur ?? tariff.sale_price_eur;

  if (activePromo) {
    const regCents = Math.round(baseRegPrice * 100);
    const promoCalc = calculatePromoPriceCents(regCents, activePromo.discount_basis_points, activePromo.rounding_strategy);
    if (promoCalc.applied) {
      displayPriceEur = promoCalc.promoCents / 100;
      promoBadge = activePromo.badge_texts?.[locale] || activePromo.badge_texts?.['de'] || `−${Math.round(activePromo.discount_basis_points / 100)} %`;
      refPriceEur = activePromo.show_reference_price ? baseRegPrice : null;
    }
  }

  const effectiveTariff: Tariff = {
    ...tariff,
    customer_price_eur: displayPriceEur,
    reference_price_eur: refPriceEur,
    promo_badge: promoBadge,
    regular_price_eur: baseRegPrice,
  };

  let dataLabel = formatGb(tariff.data_gb);
  if (isReal) {
    dataLabel = 'Real Unlimited';
  } else if (is10Mbps) {
    dataLabel = 'Unlimited Pro · 10 Mbps';
  } else if (isUnlimited) {
    const localizedFullName = formatLocalizedTariffName(tariff.name, countryLabel, tariff.country_name, locale);
    if (localizedFullName.includes(' · ')) {
      dataLabel = localizedFullName.split(' · ').slice(1).join(' · ');
    } else {
      dataLabel = 'Unlimited';
    }
  }

  const h1Title = `${t('esim_for_country' as any, { country: countryLabel }) || countryLabel} – ${dataLabel}`;

  if (showCheckout) {
    return <CheckoutModal tariff={effectiveTariff} orderType="new_esim" onClose={() => setShowCheckout(false)} />;
  }

  return (
    <div
      lang={locale}
      style={{
        backgroundColor: activeTheme?.isDark ? (activeTheme.pageBgColor || '#0a0a0a') : undefined,
        color: activeTheme?.isDark ? (activeTheme.pageTextColor || '#f4f4f5') : undefined,
      }}
      className="relative min-h-screen bg-slate-50/50 py-12 px-4 sm:px-6 lg:px-8 transition-colors"
    >
      {/* Background decoration */}
      <div className="absolute inset-0 -z-10 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[500px] h-[500px] bg-brand-500/5 rounded-full blur-3xl" />
        <div className="absolute bottom-20 right-1/4 w-[500px] h-[500px] bg-indigo-500/5 rounded-full blur-3xl" />
      </div>

      <div className="mx-auto max-w-5xl">
        {/* Breadcrumb */}
        <nav aria-label={t('aria_breadcrumb' as any) || 'Breadcrumb'} className="mb-8 flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-500">
          <Link href={locale === 'de' ? '/' : `/${locale}`} className="hover:text-brand-600 transition-colors">
            {t('nav_home')}
          </Link>
          <span>/</span>
          <Link
            href={locale === 'de' ? '/tariffs' : `/${locale}/tariffs`}
            data-testid="breadcrumb-tariffs-link"
            className="hover:text-brand-600 transition-colors"
          >
            {t('nav_tariffs')}
          </Link>
          <span>/</span>
          <span aria-current="page" className="text-slate-800 font-bold">{countryLabel}</span>
        </nav>

        {/* Two-Column Grid */}
        <div className="grid gap-8 lg:grid-cols-3 items-start">
          
          {/* Left Column: Product Info & Carrier specs */}
          <div className="lg:col-span-2 space-y-6">
            
            {/* Header Card */}
            <div className="rounded-3xl border border-slate-200/80 bg-white/70 backdrop-blur-md p-8 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <CountryFlag countryCode={tariff.country_code} countryName={countryLabel} size={64} className="shadow-sm rounded-lg" />
                  <div>
                    <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">{h1Title}</h1>
                    {coverage && (
                      <div className="relative flex items-center gap-1.5 text-sm text-slate-400 mt-1">
                        <GlobeIcon size={14} className="text-slate-400 animate-pulse" />
                        <span>{coverage}</span>
                        <button
                          type="button"
                          onClick={() => setShowCountryList(!showCountryList)}
                          className="inline-flex items-center justify-center rounded-full p-0.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors focus:outline-none"
                        >
                          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </button>

                        {showCountryList && (
                          <div className="absolute left-0 top-full mt-2 z-30 w-64 max-h-60 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl scrollbar-thin cursor-default animate-in fade-in slide-in-from-top-1 duration-100">
                            <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2">
                              <span className="text-xs font-extrabold text-slate-800">{t('det_coverage_list')}</span>
                              <button
                                type="button"
                                onClick={() => setShowCountryList(false)}
                                className="text-slate-400 hover:text-slate-600 text-xs font-bold w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors"
                              >
                                ✕
                              </button>
                            </div>
                            <div className="grid grid-cols-1 gap-1">
                              {tariff.location_codes?.map((code) => {
                                const name = isoName(code, locale);
                                return (
                                  <div key={code} className="flex items-center gap-2 text-xs text-slate-600 hover:bg-slate-50 py-1 px-1.5 rounded-lg transition-colors animate-in fade-in duration-75">
                                    <CountryFlag countryCode={code} countryName={name} size={16} className="shrink-0 rounded-sm" />
                                    <span className="shrink-0 font-mono text-[10px] font-semibold text-slate-400 uppercase w-5">{code}</span>
                                    <span className="truncate">{name}</span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {isPremium && isTravel ? (
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-sm font-bold text-amber-900 shadow-2xs">
                      <TravelPremiumGlobeIcon size={16} className="text-amber-800" /> {t('badge_travel_premium' as any)}
                    </span>
                    {diffFeature && (
                      <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${diffFeature.cls}`}>
                        <TravelPremiumGlobeIcon size={13} className="text-amber-950" />
                        <span>{diffFeature.vars?.chipText || t(diffFeature.badgeKey as any, diffFeature.vars)}</span>
                      </span>
                    )}
                  </div>
                ) : typeInfo ? (
                  <div>
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${typeInfo.color}`}>
                      {typeInfo.icon} {t(typeInfo.labelKey)}
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="mt-6 border-t border-slate-100 pt-6">
                <p className="text-lg font-bold text-slate-800 mb-2">{formatLocalizedTariffName(tariff.name, countryLabel, tariff.country_name, locale)}</p>
                {tariff.label && (
                  <div className="mt-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 border border-amber-300 px-3 py-1 text-sm font-semibold text-amber-800">
                      <TagIcon size={14} className="text-amber-800" />
                      {tariff.label}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Carrier specs / operators */}
            {ops.length > 0 && (
              <div className="rounded-3xl border border-slate-200/80 bg-white/70 backdrop-blur-md p-8 shadow-sm">
                <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                  <h2 className={`text-sm font-bold tracking-wider text-slate-400 ${locale === 'tr' ? '' : 'uppercase'}`}>{t('det_operators')}</h2>
                  <div className="flex items-center gap-1.5">
                    {ops.length > 1 && (
                      <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                        {`${ops.length} ${ops.length === 1 ? t('network_singular') : t('networks_plural')}`}
                      </span>
                    )}
                    {ipFullList && (
                      <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-xs font-bold text-slate-700 font-mono">
                        {`${t('ip_origin') || 'IP-Herkunft'}: ${ipFullList}`}
                      </span>
                    )}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {ops.map((op, i) => (
                    <div key={i} className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-brand-300 transition-colors">
                      <div className="flex items-center gap-2.5">
                        <div className="bg-brand-50 p-2 rounded-xl text-brand-600">
                          <NetworkIcon size={18} />
                        </div>
                        <span className="font-semibold text-slate-700">{op.name}</span>
                      </div>
                      {op.networkType && (
                        <span className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${
                          NETWORK_COLORS[op.networkType.toUpperCase()] ?? NETWORK_COLORS['3G']
                        }`}>
                          {op.networkType}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Turkey Legal Notice in Main Content */}
            {isTurkeyTariff(tariff) && (
              <div className="rounded-3xl border border-amber-200/90 bg-amber-50/80 p-6 text-xs text-amber-950 shadow-sm flex items-start gap-3">
                <span className="text-xl shrink-0 mt-0.5" aria-hidden="true">ℹ️</span>
                <div className="leading-relaxed">
                  <h3 className="font-bold text-sm text-amber-950 mb-1">{locale === 'de' ? 'Rechtlicher Hinweis für die Türkei' : 'Legal Notice for Turkey'}</h3>
                  <p>{locale === 'de'
                    ? 'Gemäß den Bestimmungen der türkischen Regulierungsbehörde (BTK) können ausländische Mobilfunkgeräte bis zu 120 Tage ohne IMEI-Registrierung genutzt werden. Unsere eSIM-Tarife sind reine Datentarife und erfordern keine persönliche IMEI-Registrierung für Urlaubs- und Geschäftsreisen.'
                    : 'In accordance with Turkish regulatory authority (BTK) guidelines, foreign devices can be used for up to 120 days without IMEI registration. PureSim eSIMs are data-only and require no registration for holiday and business travel.'}</p>
                </div>
              </div>
            )}

            {/* Activation Guide */}
            <div className="rounded-3xl border border-slate-200/80 bg-white/70 backdrop-blur-md p-8 shadow-sm">
              <h2 className={`text-sm font-bold tracking-wider text-slate-400 mb-4 ${locale === 'tr' ? '' : 'uppercase'}`}>{t('det_activation')}</h2>
              <ol className="space-y-3 text-sm text-slate-600 list-decimal list-inside">
                <li className="leading-relaxed"><strong className="text-slate-800">{t('det_act_1')}</strong></li>
                <li className="leading-relaxed" dangerouslySetInnerHTML={{ __html: t('det_act_2') }} />
                <li className="leading-relaxed" dangerouslySetInnerHTML={{ __html: t('det_act_3') }} />
                <li className="leading-relaxed"><strong className="text-slate-800">{t(getTariffActivationNoticeKey(tariff))}</strong></li>
                <li className="leading-relaxed">{t('det_act_5')}</li>
              </ol>
            </div>
          </div>

          {/* Right Column: Checkout Pricing Widget */}
          <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-md space-y-6 lg:sticky lg:top-8">
            <h2 className="text-xl font-extrabold text-slate-900 border-b border-slate-100 pb-4">
              {t('card_details')}
            </h2>

            {/* Specs Summary Grid */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl bg-brand-50 p-4 border border-brand-100 text-center shadow-sm">
                <p className="text-2xl font-extrabold text-brand-700 leading-tight">
                  {isUnlimited ? '∞' : formatGb(tariff.data_gb)}
                </p>
                <p className="text-xs font-medium text-slate-500 mt-1">{t('card_data')}</p>
                {isReal ? (
                  <p className="text-[11px] font-semibold text-indigo-700 mt-0.5">{t('card_speed_real')}</p>
                ) : is10Mbps ? (
                  <p className="text-[11px] font-semibold text-violet-700 mt-0.5">{t('card_speed_10mbps')}</p>
                ) : isDayPass && tariff.data_gb && Number(tariff.data_gb) > 0 && Number(tariff.data_gb) < 999 ? (
                  <p className="text-[10px] font-semibold text-brand-500 mt-0.5">{formatGb(tariff.data_gb)}/{t('cfg_day')}</p>
                ) : null}
              </div>
              
              <div className="rounded-2xl bg-slate-50 p-4 border border-slate-200/60 text-center shadow-sm">
                <p className="text-2xl font-extrabold text-slate-700 leading-tight">
                  {tariff.validity_days}
                </p>
                <p className="text-xs font-medium text-slate-500 mt-1">{t('card_validity')} ({t('card_days')})</p>
              </div>
            </div>

            {/* Price section */}
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/60 flex items-center justify-between">
              <div>
                <p className={`text-xs text-slate-500 font-semibold ${locale === 'tr' ? '' : 'uppercase'}`}>{t('det_price')}</p>
                {refPriceEur && refPriceEur > displayPriceEur && (
                  <p className="text-xs text-slate-400 line-through font-medium">
                    statt {formatCurrencyEuro(refPriceEur, locale)}
                  </p>
                )}
                <p className="text-xs text-slate-400 mt-0.5">~ {formatCurrencyEuro(perDayEur({ ...tariff, sale_price_eur: displayPriceEur }), locale)} {t('unit_per_day')}</p>
              </div>
              <div className="flex items-center gap-2">
                <Price eur={displayPriceEur} className="text-3xl font-black text-slate-900" />
                {promoBadge && (
                  <span className="rounded-md bg-rose-600 px-2 py-1 text-xs font-black text-white shadow-sm">
                    {promoBadge}
                  </span>
                )}
              </div>
            </div>

            {/* Unlimited notes */}
            {typeInfo && (tariff.tariff_type === 'unlimited_eco' || tariff.tariff_type === 'unlimited_pro' || tariff.tariff_type === 'unlimited_real') && (
              <div className={`rounded-2xl border px-4 py-3 text-xs ${typeInfo.color} space-y-1 shadow-sm`}>
                <p className="font-bold flex items-center gap-1">
                  {typeInfo.icon} {getTariffSpeedDesc(tariff, t)}
                </p>
                {isFixedUnl && tariff.hotspot_gb && (
                  <p className="font-semibold opacity-95">
                    📶 {t('cfg_hotspot_total', { gb: tariff.hotspot_gb })}
                  </p>
                )}
                <p className="opacity-85">{isFixedUnl ? t('det_real_note') : t('det_renew_note')}</p>
              </div>
            )}

            {/* Warnings / Badges */}
            <div className="space-y-3 pt-2 text-xs text-slate-500">
              <div className="flex items-center gap-2.5">
                <NoPhoneIcon size={16} className="text-red-500 shrink-0" />
                <span>{t('det_no_number')}</span>
              </div>
              <div className="flex items-center gap-2">
                <ShieldIcon size={16} className={reloadInfo.isReloadable ? "text-emerald-500 shrink-0" : "text-slate-400 shrink-0"} />
                <span>{t(reloadInfo.labelKey as any)}</span>
              </div>
            </div>

            {/* CTAs */}
            <div className="space-y-3 pt-4 border-t border-slate-100">
              <button
                onClick={() => { addItem(effectiveTariff); setAdded(true); setTimeout(() => setAdded(false), 1500); }}
                className="w-full flex items-center justify-center gap-2 rounded-2xl border-2 border-brand-200 bg-brand-50 py-3.5 text-base font-bold text-brand-700 hover:bg-brand-100 active:scale-[0.98] transition-all cursor-pointer"
              >
                {added ? t('det_added') : t('det_add_cart')}
              </button>
              
              <button
                onClick={() => setShowCheckout(true)}
                className="w-full rounded-2xl bg-brand-600 py-3.5 text-base font-bold text-white hover:bg-brand-700 active:scale-[0.98] transition-all shadow-md hover:shadow-lg cursor-pointer"
              >
                {t('det_buy_now')}
              </button>
            </div>

          </div>

        </div>

      </div>
    </div>
  );
}

function perDayEur(t: Tariff): number {
  const price = t.customer_price_eur ?? t.sale_price_eur;
  return price / (t.validity_days || 1);
}
