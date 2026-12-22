'use client';

import { useState, useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import { useCart } from '@/components/CartProvider';
import { CountryFlag } from '@/components/CountryFlag';
import { formatGb } from '@/lib/utils';
import { Price } from '@/components/Price';
import { CryptoPaySelector } from '@/components/CryptoPaySelector';
import { CheckoutEmailField } from '@/components/CheckoutEmailField';
import { displayCountryName, coverageLabel, isPremiumTariff } from '@/lib/tariff-display';
import { useTranslation } from '@/lib/i18n';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { formatCurrencyEuro } from '@/lib/currency';
import { PlaneIcon, InfinityIcon, RealUnlimitedIcon, EcoIcon, BoltIcon, CartIcon, GlobeIcon, TrashIcon, TravelGlobeIcon, TravelPremiumGlobeIcon } from '@/components/Icons';

const TYPE_BADGE: Record<string, { icon: React.ReactNode; label: string }> = {
  travel:          { icon: <TravelGlobeIcon size={13} className="currentColor text-sky-600" />, label: 'Travel Standard' },
  travel_standard: { icon: <TravelGlobeIcon size={13} className="currentColor text-sky-600" />, label: 'Travel Standard' },
  travel_premium:  { icon: <TravelPremiumGlobeIcon size={13} className="text-amber-800" />, label: 'Travel Premium' },
  unlimited_eco:   { icon: <EcoIcon size={12} />, label: 'Unlimited Eco' },
  unlimited_pro:   { icon: <BoltIcon size={12} className="currentColor" />, label: 'Unlimited Pro' },
  unlimited_real:  { icon: <RealUnlimitedIcon size={13} className="text-amber-500" />, label: 'Real Unlimited' },
};

export function CartPageClient({
  initialCancelled = false,
  initialUser = null,
  initialEmail = '',
  initialBalance = 0,
}: {
  initialCancelled?: boolean;
  initialUser?: any;
  initialEmail?: string;
  initialBalance?: number;
}) {
  const { locale, t } = useTranslation();
  const { items, total, cashTotal, count, setQuantity, removeItem, clear } = useCart();
  const [mounted, setMounted] = useState(false);
  const [user,       setUser]       = useState<any>(initialUser);
  const [email, setEmail] = useState<string>(() => {
    if (initialEmail) return initialEmail;
    if (initialUser?.email) return initialUser.email;
    if (typeof window !== 'undefined') {
      try {
        return localStorage.getItem('esim_checkout_email') || '';
      } catch {}
    }
    return '';
  });
  const [emailError, setEmailError] = useState('');
  const [balance,    setBalance]    = useState<number>(initialBalance);
  const [totalSpend, setTotalSpend] = useState<number>(0);
  const [extraCashbackQueue, setExtraCashbackQueue] = useState<number>(0);
  const [paymentCancelled, setPaymentCancelled] = useState(initialCancelled);
  const supabase = createClient();

  useEffect(() => {
    setMounted(true);
  }, []);

  const prefix = locale === 'de' ? '' : `/${locale}`;
  const tariffsLink = `${prefix}/tariffs`;

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const isCancelledUrl = params.get('cancelled') === '1' || params.get('cancelled') === 'true';
      let isCancelledStorage = false;
      try {
        isCancelledStorage = sessionStorage.getItem('esim_checkout_cancelled') === '1';
        if (isCancelledStorage) {
          sessionStorage.removeItem('esim_checkout_cancelled');
        }
      } catch {}
      if (isCancelledUrl || isCancelledStorage) {
        setPaymentCancelled(true);
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && !user) {
      try {
        const savedEmail = localStorage.getItem('esim_checkout_email');
        if (savedEmail) {
          setEmail((prev: string) => prev || savedEmail);
        }
      } catch {}
    }
  }, [user]);

  const handleEmailChange = (val: string) => {
    setEmail(val);
    if (!user && typeof window !== 'undefined') {
      try {
        localStorage.setItem('esim_checkout_email', val);
      } catch {}
    }
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      const pageTitle = paymentCancelled
        ? (t('cart_cancelled_title' as any) || (locale === 'de' ? 'Zahlung abgebrochen' : 'Payment cancelled'))
        : (t('cart_title') || (locale === 'de' ? 'Warenkorb' : 'Cart'));
      document.title = `${pageTitle} | PureSim`;
    }
  }, [locale, t, paymentCancelled]);

  useEffect(() => {
    const syncCashAccount = () => {
      supabase.namedQuery('userCashAccount').then(({ data: acc }: any) => {
        if (acc) {
          setBalance(Number(acc.balance_eur) || 0);
          setTotalSpend(Number(acc.total_spend_eur) || 0);
          setExtraCashbackQueue(Number(acc.extra_cashback_queue) || 0);
        } else {
          setBalance(0);
          setTotalSpend(0);
          setExtraCashbackQueue(0);
        }
      });
    };

    supabase.auth.getUser().then(({ data }) => {
      setUser(data.user);
      if (data.user) {
        setEmail(data.user.email || '');
        if (typeof (data.user as any).cash_balance_eur === 'number') {
          setBalance((data.user as any).cash_balance_eur);
        }
        syncCashAccount();
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        const u = session?.user ?? null;
        setUser(u);
        if (u) {
          setEmail(u.email || '');
          if (typeof (u as any).cash_balance_eur === 'number') {
            setBalance((u as any).cash_balance_eur);
          }
          syncCashAccount();
        } else {
          setEmail('');
          setBalance(0);
          setTotalSpend(0);
          setExtraCashbackQueue(0);
        }
      }
    );
    return () => subscription.unsubscribe();
  }, []);

  const renderCancelledBanner = () => {
    if (!paymentCancelled) return null;
    return (
      <div
        data-testid="checkout-cancelled-notice"
        role="status"
        className="mb-8 rounded-2xl border border-amber-200 bg-amber-50/95 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-h-[110px] sm:min-h-[72px]"
      >
        <div className="flex items-center gap-2.5">
          <span className="text-xl shrink-0">⚠️</span>
          <span className="text-sm font-bold text-amber-950">
            {mounted && items.length > 0
              ? (t('checkout_cancelled_filled_banner' as any) || (locale === 'de' ? 'Zahlung abgebrochen. Dein Warenkorb ist noch da.' : 'Payment cancelled. Your cart is still here.'))
              : (t('checkout_cancelled_empty_banner' as any) || (locale === 'de' ? 'Zahlung abgebrochen.' : 'Payment cancelled.'))}
          </span>
        </div>
        {mounted && items.length > 0 && (
          <button
            type="button"
            data-testid="checkout-cancelled-again-btn"
            onClick={() => {
              const target = document.querySelector('input[type="email"]') || document.getElementById('checkout-email-input') || document.querySelector('form');
              if (target) {
                (target as HTMLElement).focus();
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            }}
            className="btn-primary min-h-[44px] px-5 py-2.5 text-xs font-bold shadow-sm whitespace-nowrap cursor-pointer shrink-0"
          >
            {t('btn_checkout_again' as any) || (locale === 'de' ? 'Erneut zur Kasse' : 'Checkout again')} →
          </button>
        )}
      </div>
    );
  };

  if (!mounted) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        {renderCancelledBanner()}
        <div className="mx-auto max-w-2xl px-4 py-16 text-center">
          <div className="flex justify-center mb-4">
            <CartIcon size={64} className="text-slate-200 animate-pulse" />
          </div>
          <h1 className="mb-2 text-2xl font-bold text-slate-900">
            {t('cart_title')}
          </h1>
          <div className="h-4 w-40 mx-auto rounded-md bg-slate-100 animate-pulse mt-3" />
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center">
        {renderCancelledBanner()}
        <div className="flex justify-center mb-4">
          <CartIcon size={64} className="text-slate-300" />
        </div>
        <h1 className="mb-2 text-2xl font-bold text-slate-900">
          {t('cart_empty_title')}
        </h1>
        <p className="mb-6 text-slate-500">{t('cart_empty_sub')}</p>
        <Link href={tariffsLink} className="rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white hover:bg-brand-700 transition-colors inline-block">
          {t('cart_discover')}
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-12">
      {renderCancelledBanner()}
      <h1 className="mb-6 text-3xl font-bold text-slate-900 flex items-center gap-2">
        <CartIcon size={28} className="text-slate-900" />
        <span>{t('cart_title')}</span>
      </h1>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        {/* Items */}
        <div className="space-y-3 min-w-0">
          {items.map((i) => {
            const isPremium = Boolean(i.isPremium || i.tariffType === 'travel_premium');
            const badge = isPremium && (!i.tariffType || i.tariffType === 'travel')
              ? { icon: <TravelPremiumGlobeIcon size={14} className="text-amber-800" />, label: 'Travel Premium' }
              : i.tariffType ? TYPE_BADGE[i.tariffType] : null;
            const isUnlimited = i.tariffType?.startsWith('unlimited') || i.dataGb === 0;
            const label = displayCountryName(
              { country_name: i.countryName, country_code: i.countryCode, location_codes: i.locationCodes, region: i.region },
              locale,
            );
            const coverage = coverageLabel(
              { country_name: i.countryName, country_code: i.countryCode, location_codes: i.locationCodes, region: i.region },
              locale,
            );
            return (
              <div key={i.key} className="flex gap-4 rounded-2xl border border-slate-200 bg-white p-4">
                <CountryFlag countryCode={i.countryCode} countryName={label} size={44} className="mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-slate-800 flex items-center gap-2">
                        <span>{label}</span>
                        {isPremium && (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
      <TravelPremiumGlobeIcon size={12} className="text-amber-800" /> Travel Premium
    </span>
  )}
  {isPremium && i.premiumDiffChip && (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-950">
      {i.premiumDiffChip}
    </span>
  )}
                      </p>
                      <p className="text-xs text-slate-500">
                        {badge && <span className="inline-flex items-center gap-1">{badge.icon} {badge.label} · </span>}
                        {isUnlimited ? '∞' : formatGb(i.dataGb)} · {formatDaysWithUnit(i.validityDays, locale)}
                        {coverage && (
                          <span className="inline-flex items-center gap-0.5 ml-1">
                            · <GlobeIcon size={12} className="text-slate-400" />
                            <span>{coverage}</span>
                          </span>
                        )}
                        {i.topUpIccid && (
                          <span className="inline-flex items-center gap-1 ml-2 rounded-md bg-brand-50 border border-brand-200 px-2 py-0.5 text-[10px] font-bold text-brand-700 font-mono">
                            🔄 Refill: {i.topUpIccid}
                          </span>
                        )}
                      </p>
                    </div>
                    <button
                      onClick={() => removeItem(i.key)}
                      className="flex items-center justify-center w-6 h-6 rounded-full bg-red-50 hover:bg-red-100 text-red-400 hover:text-red-600 transition-colors"
                      title={t('cart_clear')}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                        <line x1="1" y1="1" x2="11" y2="11" />
                        <line x1="11" y1="1" x2="1" y2="11" />
                      </svg>
                    </button>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <div className="flex items-center rounded-lg border border-slate-200">
                      <button onClick={() => setQuantity(i.key, i.quantity - 1)} className="px-3 py-1.5 text-slate-500 hover:bg-slate-50">−</button>
                      <span className="min-w-[2.5rem] text-center text-sm font-semibold tabular-nums">{i.quantity}</span>
                      <button onClick={() => setQuantity(i.key, i.quantity + 1)} className="px-3 py-1.5 text-slate-500 hover:bg-slate-50">+</button>
                    </div>
                    <div className="flex flex-col items-end">
                      {i.referencePriceEur && i.referencePriceEur > i.priceEur && (
                        <span className="text-xs text-slate-400 line-through font-medium leading-none mb-1">
                          statt {formatCurrencyEuro(i.referencePriceEur * i.quantity, locale)}
                        </span>
                      )}
                      <div className="flex items-center gap-1.5">
                        <Price eur={i.priceEur * i.quantity} className="font-bold text-slate-900 tabular-nums" />
                        {i.promoBadge && (
                          <span className="rounded-md bg-rose-600 px-1.5 py-0.5 text-xs font-black text-white">
                            {i.promoBadge}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          <button onClick={clear} className="text-sm text-slate-400 hover:text-red-500 transition-colors">{t('cart_clear')}</button>
        </div>

        {/* Summary */}
        <div className="lg:col-span-1">
          <div className="sticky top-24 rounded-2xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="font-bold text-slate-800">{t('cart_summary')}</h2>
            <div className="flex justify-between text-sm">
              <span className="text-slate-600">{count} {count === 1 ? t('cart_unit_one') : t('cart_unit_many')}</span>
              <Price eur={total} className="font-medium" />
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-3">
              <span className="font-semibold text-slate-800">{t('cart_total')}</span>
              <Price eur={total} className="text-xl font-extrabold text-slate-900" />
            </div>

            {/* Cashback Promo Banner */}
            <div className="rounded-xl p-3 bg-gradient-to-br from-amber-50 to-amber-100/50 border border-amber-200/60 shadow-sm min-h-[58px]">
              {user ? (
                <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5 leading-normal">
                  {t('checkout_cashback_earned' as any, { 
                    amount: (total * (
                      (totalSpend >= 1000 ? 0.10 : totalSpend >= 500 ? 0.08 : totalSpend >= 100 ? 0.06 : 0.05) + 
                      (extraCashbackQueue > 0 ? 0.05 : 0)
                    )).toFixed(2)
                  })}
                </p>
              ) : (
                <div className="text-xs text-amber-800 leading-normal font-medium">
                  <span className="font-bold block text-[13px] text-amber-900 mb-1">{t('checkout_cashback_guest_promo' as any)}</span>
                  <a
                    href={`/login?redirect=${encodeURIComponent(typeof window !== 'undefined' ? window.location.pathname + window.location.search : '')}`}
                    className="font-extrabold text-brand-700 underline hover:text-brand-900 transition-colors"
                  >
                    {t('checkout_cashback_guest_link' as any)}
                  </a>
                  <span>{t('checkout_cashback_guest_text' as any)}</span>
                </div>
              )}
            </div>

            <CheckoutEmailField
              email={email}
              onChange={handleEmailChange}
              error={emailError}
              onErrorChange={setEmailError}
              user={user}
            />

            {/* Crypto payment (own infrastructure, amount-based matching) */}
            <div className="border-t border-slate-100 pt-4">
              <CryptoPaySelector
                email={email}
                items={items.map((i) => ({ tariffId: i.tariffId, quantity: i.quantity, days: i.periodDays ?? undefined, topUpIccid: i.topUpIccid ?? undefined }))}
                total={total}
                cashTotal={cashTotal}
                balance={balance}
                user={user}
                emailError={emailError}
                setEmailError={setEmailError}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
