'use client';

import { useState, useEffect, useRef } from 'react';
import { formatGb } from '@/lib/utils';
import { formatCurrencyEuro } from '@/lib/currency';
import type { PublicTariff } from '@/lib/tariffs';
import { CountryFlag } from '@/components/CountryFlag';
import { Price } from '@/components/Price';
import { CheckoutModal } from '@/components/CheckoutModal';
import { useCart } from '@/components/CartProvider';
import { useTranslation } from '@/lib/i18n';
import type { TranslationKeys } from '@/lib/i18n';
import { displayCountryName, coverageLabel, getTariffOperators, isoName, cleanTariffName, formatLocalizedTariffName, getTariffSpecialFeatures, getReloadabilityInfo, isPremiumTariff, getTariffBreakoutIp, formatIpFullList, isTurkeyTariff, getTariffActivationNoticeKey, getTariffSpeedDesc, isRealUnlimitedTariff, isFixedDurationUnlimitedTariff, isDayPassTariff } from '@/lib/tariff-display';
import { PlaneIcon, InfinityIcon, RealUnlimitedIcon, EcoIcon, BoltIcon, GlobeIcon, TagIcon, NoPhoneIcon, ShieldIcon, InfoIcon, TravelGlobeIcon, TravelPremiumGlobeIcon } from '@/components/Icons';
import { PriceChart } from '@/components/PriceChart';
import { useHideChatBubble } from '@/lib/useHideChatBubble';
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
  travel:        { icon: <TravelGlobeIcon size={14} className="currentColor" />, color: 'bg-sky-50 text-sky-700 border-sky-200',            labelKey: 'badge_travel', descKey: 'tp_travel_desc' },
  travel_standard: { icon: <TravelGlobeIcon size={14} className="currentColor" />, color: 'bg-sky-50 text-sky-700 border-sky-200', labelKey: 'badge_travel', descKey: 'tp_travel_desc' },
  unlimited_eco: { icon: <EcoIcon size={14} />, color: 'bg-emerald-50 text-emerald-700 border-emerald-200', labelKey: 'cfg_eco',      descKey: 'tp_eco_desc' },
  unlimited_pro: { icon: <BoltIcon size={14} className="currentColor" />, color: 'bg-violet-50 text-violet-700 border-violet-200',    labelKey: 'cfg_pro',      descKey: 'tp_pro_desc' },
  unlimited_real: { icon: <RealUnlimitedIcon size={14} className="text-amber-300" />, color: 'bg-gradient-to-r from-slate-900 to-indigo-900 text-amber-200 border-amber-400/60', labelKey: 'cfg_real', descKey: 'tp_real_desc' },
};

interface Props {
  tariff:  Tariff;
  onClose: () => void;
}

export function TariffDetailModal({ tariff, onClose }: Props) {
  const [showCheckout, setShowCheckout] = useState(false);
  const [added, setAdded] = useState(false);
  const [showCountryList, setShowCountryList] = useState(false);
  const { locale, t } = useTranslation();
  const { addItem, open } = useCart();
  const demo = useThemeDemo();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useHideChatBubble(true);

  // Focus restoration & Escape / Focus trap
  useEffect(() => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    const focusTimer = setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 50);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusable = modalRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      triggerRef.current?.focus();
    };
  }, [onClose]);

  const isPremium    = isPremiumTariff(tariff);
  const breakoutIp   = getTariffBreakoutIp(tariff);
  const ipFullList   = formatIpFullList(tariff.ip_countries, breakoutIp, locale);
  const ops          = getTariffOperators(tariff, 8);
  const typeInfo     = tariff.tariff_type ? TYPE_INFO[tariff.tariff_type] : null;
  const isUnlimited  = tariff.tariff_type?.startsWith('unlimited') || tariff.data_gb === 0;
  const isReal       = isRealUnlimitedTariff(tariff);
  const isFixedUnl   = isFixedDurationUnlimitedTariff(tariff);
  const isDayPass    = isDayPassTariff(tariff);
  const is10Mbps     = !isReal && isFixedUnl && ((tariff.speed_kbps ?? 0) >= 10000 || (tariff.name ?? '').toLowerCase().includes('10mbps'));
  const isTravel     = !isUnlimited;
  const countryLabel = displayCountryName(tariff, locale);
  const coverage     = coverageLabel(tariff, locale);
  const features     = getTariffSpecialFeatures(tariff, locale);
  const reloadInfo   = getReloadabilityInfo(tariff);
  const cleanedTitle = formatLocalizedTariffName(tariff.name, countryLabel, tariff.country_name, locale);

  let displayPriceEur = tariff.customer_price_eur ?? tariff.sale_price_eur;
  let promoBadge = tariff.promo_badge;
  let refPriceEur = tariff.reference_price_eur;
  const baseRegPrice = (tariff as any).regular_price_eur ?? tariff.customer_price_eur ?? tariff.sale_price_eur;

  if (demo?.activePromo) {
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

  if (showCheckout) {
    return <CheckoutModal tariff={effectiveTariff} orderType="new_esim" onClose={onClose} />;
  }

  const closeLabel = t('btn_close' as any) || (locale === 'de' ? 'Schließen' : 'Close');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tariff-detail-title"
        className="relative flex flex-col w-full max-w-lg max-h-[90vh] rounded-3xl bg-white shadow-2xl overflow-hidden border border-slate-100 animate-in fade-in zoom-in-95 duration-150"
      >

        {/* ── Top Gradient Accent Bar ── */}
        <div className={`h-2.5 w-full shrink-0 ${
          isReal ? 'bg-gradient-to-r from-slate-900 via-indigo-600 to-amber-400' :
          tariff.tariff_type === 'unlimited_pro' ? 'bg-gradient-to-r from-violet-500 via-purple-500 to-indigo-500' :
          tariff.tariff_type === 'unlimited_eco' ? 'bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500' :
          isPremium ? 'bg-gradient-to-r from-amber-500 via-orange-400 to-amber-600' :
          'bg-gradient-to-r from-brand-500 via-blue-500 to-indigo-600'
        }`} />

        {/* ── Fixed Header ── */}
        <div className="relative shrink-0 p-5 sm:p-6 border-b border-slate-100 bg-white">
          <button
            ref={closeButtonRef}
            onClick={onClose}
            aria-label={closeLabel}
            className="absolute right-4 top-4 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 transition-colors z-10 cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
              <path d="M18 6L6 18M6 6l12 12"/>
            </svg>
          </button>

          <div className="flex items-center gap-4">
            <CountryFlag countryCode={tariff.country_code} countryName={countryLabel} size={52} className="shrink-0 rounded-xl shadow-xs" />
            <div className="min-w-0 pr-10">
              <h2 id="tariff-detail-title" className="text-xl sm:text-2xl font-extrabold text-slate-900 truncate">{countryLabel}</h2>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                {coverage && (
                  <div className="relative inline-flex items-center gap-1 text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-0.5 rounded-full">
                    <GlobeIcon size={12} className="text-slate-400 shrink-0" />
                    <span>{coverage}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowCountryList(!showCountryList);
                      }}
                      className="inline-flex items-center justify-center rounded-full p-0.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors focus:outline-none ml-0.5"
                      title={t('det_show_countries')}
                    >
                      <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    </button>
                    {showCountryList && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute left-0 top-full mt-2 z-30 w-64 max-h-60 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl scrollbar-thin cursor-default animate-in fade-in slide-in-from-top-1 duration-100"
                      >
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2">
                          <span className="text-xs font-extrabold text-slate-800">{t('det_coverage_list')}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowCountryList(false);
                            }}
                            className="text-slate-400 hover:text-slate-600 text-xs font-bold w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors"
                          >
                            ✕
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-1">
                          {tariff.location_codes?.map((code) => {
                            const name = isoName(code, locale);
                            return (
                              <div key={code} className="flex items-center gap-2 text-xs text-slate-600 hover:bg-slate-50 py-1 px-1.5 rounded-lg transition-colors">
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
                {isPremium && isTravel ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900 shadow-2xs">
                    <TravelPremiumGlobeIcon size={14} className="text-amber-800" /> {t('badge_travel_premium' as any)}
                  </span>
                ) : typeInfo ? (
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${typeInfo.color}`}>
                    {typeInfo.icon} {t(typeInfo.labelKey)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          <p className="mt-2 text-xs font-medium text-slate-500 leading-snug">{cleanedTitle}</p>
        </div>

        {/* ── Scrollable Body ── */}
        <div tabIndex={0} aria-label={t('card_details')} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 scrollbar-thin focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">

          {/* ── Key Specs Hero Bar ── */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-brand-50/70 p-3 text-center border border-brand-100 shadow-2xs">
              <p className="text-lg sm:text-xl font-extrabold text-brand-700 leading-tight">
                {isUnlimited ? '∞' : formatGb(tariff.data_gb)}
              </p>
              <p className="text-[11px] font-bold text-slate-500 mt-0.5">{t('card_data')}</p>
              {isReal ? (
                <p className="text-[10px] font-semibold text-indigo-700 mt-0.5">{t('card_speed_real')}</p>
              ) : is10Mbps ? (
                <p className="text-[10px] font-semibold text-violet-700 mt-0.5">{t('card_speed_10mbps')}</p>
              ) : isDayPass && tariff.data_gb && Number(tariff.data_gb) > 0 && Number(tariff.data_gb) < 999 ? (
                <p className="text-[9px] font-semibold text-brand-600 mt-0.5">{formatGb(tariff.data_gb)}/{t('cfg_day')}</p>
              ) : null}
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center border border-slate-200/80 shadow-2xs">
              <p className="text-lg sm:text-xl font-extrabold text-slate-800 leading-tight">{tariff.validity_days}{t('card_days')}</p>
              <p className="text-[11px] font-bold text-slate-500 mt-0.5">{t('card_validity')}</p>
            </div>
            <div className="rounded-2xl bg-emerald-50/80 p-3 text-center border border-emerald-100 shadow-2xs">
              {refPriceEur && refPriceEur > displayPriceEur && (
                <p className="text-[10px] text-slate-400 line-through font-medium leading-none mb-0.5">
                  statt {formatCurrencyEuro(refPriceEur, locale)}
                </p>
              )}
              <div className="flex items-center justify-center gap-1">
                <Price eur={displayPriceEur} className="text-lg sm:text-xl font-extrabold text-emerald-700 leading-tight" />
                {promoBadge && (
                  <span className="rounded-md bg-rose-600 px-1 py-0.2 text-[10px] font-black text-white shadow-2xs">
                    {promoBadge}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-bold text-slate-500 mt-0.5">{t('det_price')}</p>
            </div>
          </div>

          {/* ── Special Features Callout Section ── */}
          {features.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{t('det_special_features')}</p>
              <div className="space-y-2">
                {features.map((feat) => (
                  <div key={feat.id} className="rounded-2xl border border-indigo-200/80 bg-indigo-50/60 p-3.5 text-xs text-indigo-950 shadow-2xs">
                    <div className="flex items-center gap-1.5 font-extrabold text-indigo-900 mb-1">
                      <span className="text-sm">
                        {feat.id === 'travel_premium' ? <TravelPremiumGlobeIcon size={16} className="text-amber-800" /> : feat.icon}
                      </span>
                      <span>{feat.vars?.chipText || t(feat.titleKey as any, feat.vars)}</span>
                    </div>
                    <p className="leading-relaxed text-indigo-900/90 text-[11px]">{t(feat.descKey as any, feat.vars)}</p>
                    {feat.priceNoteKey && (
                      <p className="mt-2 text-[10px] text-indigo-900 font-semibold bg-indigo-100/80 rounded-xl p-2 leading-tight">
                        💡 {t(feat.priceNoteKey as any)}
                      </p>
                    )}
                    {feat.extra && (
                      <p className="mt-1 font-mono text-[10px] text-indigo-700 font-semibold">{feat.extra}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Promo Tag Label ── */}
          {tariff.label && (
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 border border-amber-300 px-3 py-1 text-xs font-bold text-amber-800">
                <TagIcon size={14} className="text-amber-800" />
                {tariff.label}
              </span>
            </div>
          )}

          {/* ── Unlimited Speed Info Note ── */}
          {typeInfo && (tariff.tariff_type === 'unlimited_eco' || tariff.tariff_type === 'unlimited_pro' || tariff.tariff_type === 'unlimited_real') && (
            <div className={`rounded-2xl border px-4 py-3 text-xs ${typeInfo.color}`}>
              <p className="font-bold flex items-center gap-1.5">{typeInfo.icon} {getTariffSpeedDesc(tariff, t)}</p>
              {isFixedUnl && tariff.hotspot_gb && (
                <p className="mt-1.5 text-[11px] font-semibold opacity-95">
                  📶 {t('cfg_hotspot_total', { gb: tariff.hotspot_gb })}
                </p>
              )}
              <p className="mt-1 text-[11px] opacity-85 leading-relaxed">
                {isFixedUnl ? t('det_real_note') : t('det_renew_note')}
              </p>
            </div>
          )}

          {/* ── Price Chart ── */}
          <div>
            <PriceChart tariffId={tariff.id} currentPrice={Number(tariff.sale_price_eur)} />
          </div>

          {/* ── Covered Network Operators & IP Routing ── */}
          {(ops.length > 0 || ipFullList) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{t('det_operators')}</p>
                {ipFullList && (
                  <span className="rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700 font-mono">
                    {t('ip_origin') || 'IP-Herkunft'}: {ipFullList}
                  </span>
                )}
              </div>
              {ops.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {ops.map((op, i) => (
                    <div key={i} className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                      <span className="text-xs font-semibold text-slate-700">{op.name}</span>
                      {op.networkType && (
                        <span className={`rounded-md border px-1.5 py-0.5 text-[9px] font-extrabold ${
                          NETWORK_COLORS[op.networkType.toUpperCase()] ?? NETWORK_COLORS['3G']
                        }`}>
                          {op.networkType}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Data-only & Reloadability Badges ── */}
          <div className="space-y-2 bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <NoPhoneIcon size={14} className="text-red-500 shrink-0" />
              <span className="font-semibold">{t('det_no_number')}</span>
            </div>
            <div className="flex items-center gap-2">
              <ShieldIcon size={14} className={reloadInfo.isReloadable ? "text-emerald-600 shrink-0" : "text-slate-400 shrink-0"} />
              <span className="font-semibold">{t(reloadInfo.labelKey as any)}</span>
            </div>
          </div>

          {/* ── Activation & Setup Guide ── */}
          <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{t('det_activation')}</p>
            <ol className="space-y-1.5 text-xs text-slate-600 list-decimal list-inside leading-relaxed font-medium">
              <li>{t('det_act_1')}</li>
              <li dangerouslySetInnerHTML={{ __html: t('det_act_2') }} />
              <li dangerouslySetInnerHTML={{ __html: t('det_act_3') }} />
              <li>{t(getTariffActivationNoticeKey(tariff))}</li>
              <li>{t('det_act_5')}</li>
            </ol>
          </div>
        </div>

        {/* ── Fixed Footer CTA Bar ── */}
        <div className="shrink-0 p-4 sm:p-5 border-t border-slate-100 bg-white shadow-md space-y-2">
          <div className="flex gap-2.5">
            <button
              onClick={() => { addItem(effectiveTariff); setAdded(true); setTimeout(() => setAdded(false), 1500); }}
              className="flex-1 inline-flex h-12 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-brand-200 bg-brand-50 text-xs sm:text-sm font-semibold text-brand-700 hover:bg-brand-100 hover:border-brand-300 active:scale-[0.98] transition-all cursor-pointer"
            >
              {added ? t('det_added') : t('det_add_cart')}
            </button>
            <button
              onClick={() => {
                addItem(effectiveTariff);
                open();
                onClose();
              }}
              className="flex-1 btn-primary !h-12 !text-xs sm:!text-sm active:scale-[0.98] shadow-md"
            >
              {t('det_buy_now')}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
