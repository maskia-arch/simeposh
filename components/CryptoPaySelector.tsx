'use client';

import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/lib/i18n';
import { validateEmail } from '@/lib/validation/email';
import { OpenChatButton } from '@/components/OpenChatButton';
import { useCart } from '@/components/CartProvider';
import { formatCurrencyEuro } from '@/lib/currency';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { formatFullCheckoutTariffName, formatLocalizedTariffName, displayCountryName } from '@/lib/tariff-display';
import { TurnstileWidget, getLatestTurnstileToken } from '@/components/TurnstileWidget';

interface CoinOption {
  code: string; name: string; surchargePct: number; surchargeFixedEur: number; confirmations: number; minOrderEur?: number;
}

const COIN_ICON: Record<string, string> = {
  BTC: 'https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png',
  LTC: 'https://coin-images.coingecko.com/coins/images/2/large/litecoin.png',
  ETH: 'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png',
  SOL: 'https://coin-images.coingecko.com/coins/images/4128/large/solana.png',
  USDC: 'https://coin-images.coingecko.com/coins/images/6319/large/USD_Coin_icon.png',
  USDT: 'https://coin-images.coingecko.com/coins/images/325/large/Tether.png',
  TRX: 'https://coin-images.coingecko.com/coins/images/1094/large/tron-logo.png',
  TON: 'https://coin-images.coingecko.com/coins/images/17980/large/ton_symbol.png',
};

const COIN_NETWORK_LABEL: Record<string, string> = {
  BTC: 'BTC Native',
  LTC: 'LTC Native',
  ETH: 'Ethereum',
  SOL: 'Solana',
  USDC: 'ETH (ERC-20)',
  USDT: 'ETH (ERC-20)',
  TRX: 'TRON (TRC-20)',
  TON: 'TON (Memo Required)',
};

export interface CryptoItem { tariffId: string; quantity: number; days?: number; topUpIccid?: string }

interface CryptoPaySelectorProps {
  email: string;
  items: CryptoItem[];
  total: number;
  cashTotal?: number;
  balance: number;
  user: any;
  emailError?: string;
  setEmailError?: (err: string) => void;
}

function BitcoinIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M23.638 14.904c-1.602 6.43-8.113 10.34-14.542 8.736C2.67 22.038-1.24 15.527.362 9.1 1.962 2.67 8.472-1.24 14.902.362c6.43 1.602 10.34 8.112 8.736 14.542zM15.4 10.222c.28-.936-.572-1.439-1.547-1.774l.317-1.27-1.028-.257-.308 1.237c-.27-.067-.547-.132-.824-.197l.31-1.245-1.028-.256-.317 1.272c-.224-.05-.443-.102-.656-.154l.002-.007-1.417-.354-.274 1.1s.762.175.746.186c.416.104.492.38.479.599l-.48 1.926c.029.007.066.018.107.034l-.11-.027-.673 2.697c-.051.127-.182.317-.477.244.01.015-.747-.187-.747-.187l-.51 1.176 1.338.334c.249.062.493.127.734.189l-.32 1.285 1.028.256.317-1.273c.28.076.553.148.82.217l-.315 1.264 1.028.257.32-1.282c1.755.332 3.075.198 3.63-1.39.448-1.278-.022-2.016-.946-2.497.673-.155 1.18-.598 1.316-1.512zm-2.355 3.3c-.319 1.282-2.476.589-3.173.415l.566-2.27c.698.174 2.932.52 2.607 1.855zm.319-3.32c-.29 1.166-2.087.574-2.668.429l.513-2.057c.581.145 2.45.416 2.155 1.628z" fill="#F7931A"/>
    </svg>
  );
}

function WalletIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
    </svg>
  );
}

function ShieldCheckIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  );
}

export function CryptoPaySelector({ email, items, total, cashTotal, balance, user, emailError, setEmailError }: CryptoPaySelectorProps) {
  const { locale, t } = useTranslation();
  const { items: cartItems, clear: clearCart } = useCart();
  const [coins, setCoins]                 = useState<CoinOption[]>([]);
  const [loading, setLoading]             = useState<string | null>(null);
  const [error, setError]                 = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      try {
        return localStorage.getItem('esim_checkout_terms') === 'true';
      } catch {}
    }
    return false;
  });
  const [termsError, setTermsError]       = useState('');
  const [acceptedNewsletter, setAcceptedNewsletter] = useState(false);
  const [selectedMethod, setSelectedMethod] = useState<string | null>(null);
  const [activeTab, setActiveTab]        = useState<'crypto' | 'cash'>('crypto');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [honeypot, setHoneypot]           = useState('');
  const submittingRef = useRef(false);
  const userChoseMethodRef = useRef(false);

  const effectiveCashTotal = cashTotal ?? total;
  const balanceCents = Math.round((Number(balance) || 0) * 100);
  const cashTotalCents = Math.round((Number(effectiveCashTotal) || 0) * 100);
  const hasEnoughBalance = Boolean(user) && cashTotalCents > 0 && balanceCents >= cashTotalCents;

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedTerms = localStorage.getItem('esim_checkout_terms');
        if (savedTerms === 'true') {
          setAcceptedTerms(true);
        }
      } catch {}
    }
  }, []);

  useEffect(() => {
    fetch('/api/crypto/coins')
      .then((r) => r.json())
      .then((d) => {
        const loadedCoins: CoinOption[] = d.coins ?? [];
        setCoins(loadedCoins);
      })
      .catch(() => {
        setCoins([]);
      });
  }, []);

  useEffect(() => {
    if (userChoseMethodRef.current) return;
    const currentVisibleCoins = coins.filter((c) => total >= (c.minOrderEur || 0));
    if (user && hasEnoughBalance) {
      setActiveTab('cash');
      setSelectedMethod('ESIM_CASH');
    } else if (currentVisibleCoins.length > 0) {
      setActiveTab('crypto');
      const defaultCoin = currentVisibleCoins.find((c) => c.code === 'LTC') || currentVisibleCoins[0];
      setSelectedMethod(defaultCoin.code);
    } else {
      setActiveTab('crypto');
      setSelectedMethod('LTC');
    }
  }, [user, hasEnoughBalance, coins, total]);

  function validateCheckoutForm(): boolean {
    let emailOk = true;
    let termsOk = true;

    const effectiveEmail = (user?.email || email || '').trim();
    const emailRes = validateEmail(effectiveEmail);

    if (!emailRes.isValid) {
      emailOk = false;
      const msg = emailRes.errorKey === 'empty' ? t('checkout_email_empty') : t('checkout_email_invalid');
      if (setEmailError) {
        setEmailError(msg);
      }
    } else {
      if (setEmailError) setEmailError('');
    }

    if (!acceptedTerms) {
      termsOk = false;
      setTermsError(t('checkout_agree_error'));
    } else {
      setTermsError('');
    }

    if (!emailOk && !termsOk) {
      const emailEl = document.getElementById('checkout-email');
      if (emailEl) {
        emailEl.focus();
        emailEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return false;
    }

    if (!emailOk) {
      const emailEl = document.getElementById('checkout-email');
      if (emailEl) {
        emailEl.focus();
        emailEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return false;
    }

    if (!termsOk) {
      const termsEl = document.getElementById('accept-terms-checkout');
      if (termsEl) {
        termsEl.focus();
        termsEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return false;
    }

    return true;
  }

  async function handleEsimCashPay() {
    if (submittingRef.current || loading !== null) return;
    setError('');
    if (!validateCheckoutForm()) return;

    const effectiveEmail = (user?.email || email || '').trim().toLowerCase();
    if (!user) {
      if (typeof window !== 'undefined') {
        const currentPath = window.location.pathname + window.location.search;
        window.location.href = `/login?redirect=${encodeURIComponent(currentPath)}`;
      }
      return;
    }
    if (!hasEnoughBalance) {
      setError(
        t('pay_insufficient', {
          total: formatCurrencyEuro(effectiveCashTotal, locale),
          balance: formatCurrencyEuro(balance, locale),
        })
      );
      return;
    }

    submittingRef.current = true;
    setLoading('ESIM_CASH');

    if (typeof window !== 'undefined') {
      try {
        const tariffVal = Array.from(new Set(cartItems.map((i) => {
          return formatFullCheckoutTariffName({
            countryName: i.countryName,
            countryCode: i.countryCode,
            locationCodes: i.locationCodes,
            region: i.region,
            tariffType: i.tariffType,
            dataGb: i.dataGb,
            validityDays: i.periodDays || i.validityDays,
            name: i.name,
          }, locale);
        }))).filter(Boolean).join(', ');
        localStorage.setItem('esim_checkout_email', effectiveEmail);
        localStorage.setItem('esim_checkout_terms', 'true');
        localStorage.setItem('esim_checkout_amount', `${finalTotal.toFixed(2)} €`);
        localStorage.setItem('esim_checkout_tariff', tariffVal);
      } catch {}
    }

    try {
      const res = await fetch('/api/crypto/checkout', {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({
           email: effectiveEmail,
           coin: 'ESIM_CASH',
           items,
           expectedTotalCents: cashTotalCents,
           termsAccepted: true,
           termsVersion: '2026-06',
           newsletterConsent: acceptedNewsletter,
           locale,
         }),
      });
      const data = await res.json();
      if (!res.ok) {
        submittingRef.current = false;
        setLoading(null);
        setCaptchaResetKey((k) => k + 1);
        if (res.status === 422) {
          if (data.field === 'email') {
            setEmailError?.(t('checkout_email_invalid'));
            document.getElementById('checkout-email')?.focus();
            document.getElementById('checkout-email')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
          if (data.field === 'terms') {
            setTermsError(t('checkout_agree_error'));
            document.getElementById('accept-terms-checkout')?.focus();
            document.getElementById('accept-terms-checkout')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
        }
        if (res.status === 409 && data.code === 'PRICE_CHANGED') {
          setError(data.error ?? t('pay_error'));
          return;
        }
        throw new Error(data.error ?? t('pay_error'));
      }
      if (!data.ref) {
        submittingRef.current = false;
        setLoading(null);
        throw new Error(data.error ?? t('pay_error'));
      }
      try {
        clearCart();
        localStorage.removeItem('esim_cart_v1');
      } catch {}
      const orderUrl = locale === 'de' ? `/order?ref=${data.ref}` : `/${locale}/order?ref=${data.ref}`;
      window.location.href = orderUrl;
    } catch (err) {
      submittingRef.current = false;
      setLoading(null);
      setError(err instanceof Error ? err.message : t('pay_error'));
    }
  }

  async function start(coin: string) {
    if (submittingRef.current || loading !== null) return;
    setError('');
    if (!validateCheckoutForm()) return;

    const effectiveEmail = (user?.email || email || '').trim().toLowerCase();
    const effectiveTurnstileToken =
      turnstileToken || getLatestTurnstileToken('checkout-turnstile-box');

    // Check if Turnstile is configured client-side and not solved yet
    const turnstileEnabled = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
    if (turnstileEnabled && !effectiveTurnstileToken) {
      setError(
        locale === 'de'
          ? 'Bitte schließe kurz die Sicherheitsprüfung über dem Button ab und versuche es erneut.'
          : 'Please complete the security check above the button and try again.'
      );
      document.getElementById('checkout-turnstile-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    submittingRef.current = true;
    setLoading(coin);

    if (typeof window !== 'undefined') {
      try {
        const tariffVal = Array.from(new Set(cartItems.map((i) => {
          return formatFullCheckoutTariffName({
            countryName: i.countryName,
            countryCode: i.countryCode,
            locationCodes: i.locationCodes,
            region: i.region,
            tariffType: i.tariffType,
            dataGb: i.dataGb,
            validityDays: i.periodDays || i.validityDays,
            name: i.name,
          }, locale);
        }))).filter(Boolean).join(', ');
        const validityVal = cartItems.map((i) => (i.periodDays || i.validityDays) ? formatDaysWithUnit(i.periodDays || i.validityDays, locale) : '').filter(Boolean).join(', ');
        const amountVal = `${finalTotal.toFixed(2)} €`;
        localStorage.setItem('esim_checkout_email', effectiveEmail);
        localStorage.setItem('esim_checkout_terms', 'true');
        localStorage.setItem('esim_checkout_amount', amountVal);
        localStorage.setItem('esim_checkout_tariff', tariffVal);
        if (validityVal) {
          localStorage.setItem('esim_checkout_validity', validityVal);
          document.cookie = `esim_checkout_validity=${encodeURIComponent(validityVal)};path=/;max-age=86400;SameSite=Lax`;
        }
        if (tariffVal) {
          document.cookie = `esim_checkout_tariff=${encodeURIComponent(tariffVal)};path=/;max-age=86400;SameSite=Lax`;
        }
        if (amountVal) {
          document.cookie = `esim_checkout_amount=${encodeURIComponent(amountVal)};path=/;max-age=86400;SameSite=Lax`;
        }
      } catch {}
    }

    try {
      const res = await fetch('/api/crypto/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: effectiveEmail,
          coin,
          items,
          termsAccepted: true,
          termsVersion: '2026-06',
          newsletterConsent: acceptedNewsletter,
          locale,
          turnstileToken: effectiveTurnstileToken || undefined,
          website: honeypot || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        submittingRef.current = false;
        setLoading(null);
        setCaptchaResetKey((k) => k + 1);
        if (res.status === 422) {
          if (data.field === 'email') {
            setEmailError?.(
              data.error === 'INVALID_EMAIL_DOMAIN'
                ? (locale === 'de'
                    ? 'Bitte gib eine echte, zustellbare E-Mail-Adresse ein.'
                    : 'Please enter a valid, deliverable email address.')
                : t('checkout_email_invalid')
            );
            document.getElementById('checkout-email')?.focus();
            document.getElementById('checkout-email')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
          if (data.field === 'terms') {
            setTermsError(t('checkout_agree_error'));
            document.getElementById('accept-terms-checkout')?.focus();
            document.getElementById('accept-terms-checkout')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
        }
        if (res.status === 403 && data.code === 'CAPTCHA_FAILED') {
          setError(
            locale === 'de'
              ? 'Bitte schließe die Sicherheitsprüfung über dem Button ab und klicke erneut auf „Jetzt bezahlen“.'
              : 'Please complete the security check above the button and click Pay Now again.'
          );
          document.getElementById('checkout-turnstile-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        throw new Error(data.error ?? t('pay_error'));
      }
      if (!data.sessionId) {
        submittingRef.current = false;
        setLoading(null);
        throw new Error(data.error ?? t('pay_error'));
      }
      const checkoutUrl = locale === 'de'
        ? `/checkout/crypto/${data.sessionId}`
        : `/${locale}/checkout/crypto/${data.sessionId}`;
      window.location.href = checkoutUrl;
    } catch (err) {
      submittingRef.current = false;
      setLoading(null);
      setError(err instanceof Error ? err.message : t('pay_error'));
    }
  }

  const visibleCoins = coins.filter((c) => total >= (c.minOrderEur || 0));
  const hiddenCoinsCount = coins.length - visibleCoins.length;
  const selectedCoin = visibleCoins.find((c) => c.code === selectedMethod);
  const isCashSelected = selectedMethod === 'ESIM_CASH' || activeTab === 'cash';
  const baseSubtotal = isCashSelected ? effectiveCashTotal : total;
  let fee = 0;
  if (!isCashSelected && selectedCoin) {
    if (selectedCoin.surchargePct > 0) {
      fee = total * (selectedCoin.surchargePct / 100);
    } else if (selectedCoin.surchargeFixedEur > 0) {
      fee = selectedCoin.surchargeFixedEur;
    }
  }
  const finalTotal = Math.round((baseSubtotal + fee) * 100) / 100;
  const cashDisabled = isCashSelected && (!user || !hasEnoughBalance);
  const loginRedirectUrl =
    typeof window !== 'undefined'
      ? `/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`
      : '/login';

  return (
    <div className="space-y-3">
      {/* 1. Sleek Compact Segmented Payment Tab Switch */}
      <div className="space-y-1.5">
        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
          {t('cart_payment_method' as any) || 'Zahlungsart'}
        </label>
        
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => {
              userChoseMethodRef.current = true;
              setActiveTab('crypto');
              if (visibleCoins.length > 0) {
                const defaultCoin = visibleCoins.find((c) => c.code === 'LTC') || visibleCoins[0];
                setSelectedMethod(defaultCoin.code);
              }
              setError('');
            }}
            className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
              activeTab === 'crypto'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <BitcoinIcon className="h-4 w-4 shrink-0" />
            <span>{t('cart_pay_crypto' as any) || 'Krypto'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              userChoseMethodRef.current = true;
              setActiveTab('cash');
              setSelectedMethod('ESIM_CASH');
              setError('');
            }}
            className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
              activeTab === 'cash'
                ? 'bg-white text-brand-700 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <WalletIcon className="h-3.5 w-3.5 text-brand-600" />
            <span>eSIM Cash</span>
          </button>
        </div>

        {/* Tab Content: Crypto Coins Pills with Explicit Fee Badges & Network Labels */}
        {activeTab === 'crypto' && (
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap gap-1.5">
              {visibleCoins.map((c) => {
                const isSelected = selectedMethod === c.code;
                const isErc20 = c.code === 'USDC' || c.code === 'USDT';
                const iconUrl = COIN_ICON[c.code] ?? 'https://coin-images.coingecko.com/coins/images/2/large/litecoin.png';
                const netLabel = COIN_NETWORK_LABEL[c.code] || c.code;
                const coinFee = c.surchargePct > 0
                  ? `+${c.surchargePct}%`
                  : c.surchargeFixedEur > 0 ? `+${formatCurrencyEuro(c.surchargeFixedEur, locale)}` : '0%';
                
                return (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => {
                      userChoseMethodRef.current = true;
                      setSelectedMethod(c.code);
                      setError('');
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition-all cursor-pointer ${
                      isSelected
                        ? isErc20
                          ? 'border-blue-600 bg-blue-50 text-blue-950 ring-1 ring-blue-400 shadow-xs'
                          : 'border-brand-600 bg-brand-50 text-brand-900 ring-1 ring-brand-400 shadow-xs'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <img src={iconUrl} alt={c.code} className="h-4 w-4 shrink-0 object-contain" />
                    <div className="flex flex-col items-start leading-none">
                      <span>{c.code}</span>
                      <span className={`text-[8px] font-extrabold ${isErc20 ? 'text-blue-600' : 'text-slate-400'}`}>
                        {netLabel}
                      </span>
                    </div>
                    <span className={`ml-0.5 text-[9px] px-1.5 py-0.5 rounded-md font-semibold ${c.surchargePct > 0 || c.surchargeFixedEur > 0 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                      {coinFee}
                    </span>
                  </button>
                );
              })}
            </div>

            {selectedCoin && (selectedCoin.code === 'USDC' || selectedCoin.code === 'USDT') && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-900 flex items-start gap-2">
                <span className="text-sm shrink-0">🌐</span>
                <div>
                  <p className="font-extrabold text-[11px] text-blue-950">
                    {t('pay_eth_network_title')}
                  </p>
                  <p className="text-[10px] text-blue-800 leading-snug mt-0.5">
                    {selectedCoin.code} {t('pay_eth_network_desc')}
                  </p>
                </div>
              </div>
            )}

            {selectedCoin && selectedCoin.code === 'TON' && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-900 flex items-start gap-2">
                <span className="text-sm shrink-0">💎</span>
                <div>
                  <p className="font-extrabold text-[11px] text-sky-950">
                    Netzwerk: TON (The Open Network)
                  </p>
                  <p className="text-[10px] text-sky-800 leading-snug mt-0.5">
                    Zahlung erfordert die Eingabe einer persönlichen <strong>Memo-ID / Verwendungszweck</strong> im TON-Netzwerk.
                  </p>
                </div>
              </div>
            )}

            {selectedCoin && selectedCoin.code === 'TRX' && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-900 flex items-start gap-2">
                <span className="text-sm shrink-0">🔴</span>
                <div>
                  <p className="font-extrabold text-[11px] text-rose-950">
                    Netzwerk: TRON (TRC-20 Native)
                  </p>
                  <p className="text-[10px] text-rose-800 leading-snug mt-0.5">
                    Abwicklung direkt im TRON-Netzwerk an die angezeigte TRON-Adresse.
                  </p>
                </div>
              </div>
            )}

            {hiddenCoinsCount > 0 && (
              <p className="text-[9px] text-slate-400 font-medium pt-0.5">
                {t('pay_eth_min_notice')}
              </p>
            )}
          </div>
        )}

        {/* Tab Content: eSIM Cash Info */}
        {activeTab === 'cash' && (
          <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-2.5 text-xs space-y-1.5">
            <div className="flex items-center justify-between text-slate-800 font-bold">
              <span>{t('pay_cash_balance_label')}</span>
              <span className={hasEnoughBalance ? 'text-emerald-700 font-extrabold' : 'text-amber-600 font-extrabold'}>
                {user ? formatCurrencyEuro(balance, locale) : t('pay_not_logged_in')}
              </span>
            </div>
            {!user ? (
              <p className="text-[11px] text-slate-600 leading-snug">
                {t('pay_cash_login_hint')}{' '}
                <a href={loginRedirectUrl} className="font-extrabold text-brand-700 underline hover:text-brand-900">
                  {t('cart_login_link')}
                </a>
              </p>
            ) : !hasEnoughBalance ? (
              <p className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 leading-snug">
                {t('pay_insufficient', {
                  total: formatCurrencyEuro(effectiveCashTotal, locale),
                  balance: formatCurrencyEuro(balance, locale),
                })}
              </p>
            ) : (
              <p className="text-[11px] font-semibold text-emerald-700 leading-snug">
                {locale === 'de'
                  ? `Verbleibend nach Kauf: ${formatCurrencyEuro((balanceCents - cashTotalCents) / 100, locale)}`
                  : `Remaining after purchase: ${formatCurrencyEuro((balanceCents - cashTotalCents) / 100, locale)}`}
              </p>
            )}
            {Math.round(effectiveCashTotal * 100) > Math.round(total * 100) && (
              <p className="text-[10px] text-slate-500 leading-snug">
                {locale === 'de'
                  ? 'Hinweis: Aktionsrabatte gelten nur bei Krypto-Zahlung (regulärer Tarifpreis bei eSIM Cash).'
                  : 'Note: Promotional discounts apply to crypto payments only (regular plan price with eSIM Cash).'}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 3. Balanced Sticky Drawer Footer with Explicit Price & Fee Breakdown */}
      <div className="sticky -bottom-4 -mx-4 -mb-4 border-t border-slate-200 bg-white/95 backdrop-blur-md px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-md space-y-2.5 z-20">
        <div className="space-y-0.5">
          <div className="flex items-baseline justify-between text-xs text-slate-500">
            <span>{t('pay_subtotal')}</span>
            <span className="tabular-nums font-semibold">{formatCurrencyEuro(baseSubtotal, locale)}</span>
          </div>
          {fee > 0 ? (
            <div className="flex items-baseline justify-between text-xs text-amber-700 font-semibold">
              <span>{t('pay_fee_label')} ({selectedMethod})</span>
              <span className="tabular-nums">+{formatCurrencyEuro(fee, locale)}</span>
            </div>
          ) : (
            <div className="flex items-baseline justify-between text-[11px] text-emerald-600 font-semibold">
              <span>{t('pay_fee_label')}</span>
              <span>{t('pay_free')}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between pt-1 border-t border-slate-100">
            <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">{t('checkout_total')}</span>
            <span className="text-xl font-extrabold text-slate-900 tabular-nums">{formatCurrencyEuro(finalTotal, locale)}</span>
          </div>
        </div>

        {/* Prominent, Touch-Friendly Legal Checkbox inside Sticky Container (Guaranteed 100% Visible on Mobile/Brave) */}
        <div
          className={`rounded-xl border p-2.5 transition-all ${
            termsError
              ? 'border-red-400 bg-red-50/90 text-red-900 ring-2 ring-red-300'
              : 'border-slate-200 bg-slate-50/80 text-slate-700 hover:bg-slate-100/80'
          }`}
        >
          <label htmlFor="accept-terms-checkout" className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              id="accept-terms-checkout"
              data-testid="checkout-terms-checkbox"
              type="checkbox"
              required
              aria-required="true"
              aria-invalid={!!termsError}
              aria-describedby={termsError ? 'checkout-terms-error' : undefined}
              checked={acceptedTerms}
              onChange={(e) => {
                const checked = e.target.checked;
                setAcceptedTerms(checked);
                if (checked) setTermsError('');
                if (typeof window !== 'undefined') {
                  try {
                    localStorage.setItem('esim_checkout_terms', checked ? 'true' : 'false');
                  } catch {}
                }
              }}
              className="mt-0.5 h-5 w-5 rounded border-slate-300 text-brand-600 focus:ring-brand-500 cursor-pointer accent-brand-600 shrink-0"
            />
            <span className="text-[11px] font-medium leading-snug">
              {t('checkout_agree_prefix')}{' '}
              <Link
                href="/agb"
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="font-bold text-brand-600 underline hover:text-brand-800"
              >
                {t('checkout_agree_link')}
              </Link>{' '}
              {t('checkout_agree_middle')}{' '}
              <Link
                href="/datenschutz"
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="font-bold text-brand-600 underline hover:text-brand-800"
              >
                {t('checkout_agree_privacy_link')}
              </Link>
              {t('checkout_agree_suffix') ? (t('checkout_agree_suffix').startsWith('.') ? t('checkout_agree_suffix') : ` ${t('checkout_agree_suffix')}`) : ''}
            </span>
          </label>
          {termsError && (
            <p
              id="checkout-terms-error"
              data-testid="checkout-terms-error"
              role="alert"
              className="mt-1 text-[11px] font-semibold text-red-600"
            >
              {termsError}
            </p>
          )}
        </div>

        {error && (
          <p className="rounded-lg bg-red-50 border border-red-200 px-2.5 py-1 text-[11px] font-semibold text-red-600">
            {error}
          </p>
        )}

        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
          className="hidden"
        />

        {!isCashSelected && (
          <TurnstileWidget
            id="checkout-turnstile-box"
            action="checkout"
            locale={locale}
            onVerify={(tok) => {
              setTurnstileToken(tok);
              if (tok) setError('');
            }}
            resetKey={captchaResetKey}
            className="flex justify-center"
          />
        )}

        <button
          type="button"
          data-testid="pay-now"
          disabled={loading !== null || submittingRef.current || cashDisabled}
          aria-busy={loading !== null || submittingRef.current ? 'true' : undefined}
          onClick={() => {
            if (submittingRef.current || loading !== null) return;
            if (selectedMethod === 'ESIM_CASH') {
              handleEsimCashPay();
            } else if (selectedMethod) {
              start(selectedMethod);
            } else {
              setError(t('pay_select_method'));
            }
          }}
          className="w-full h-12 flex items-center justify-center gap-2 rounded-xl bg-brand-600 hover:bg-brand-700 active:scale-[0.99] py-3 text-center text-xs font-extrabold text-white shadow-md disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
        >
          {loading ? (
            <span className="flex items-center gap-1.5">
              <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <span>{t('pay_redirecting')}</span>
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <ShieldCheckIcon className="h-4 w-4 shrink-0" />
              <span>{t('pay_now')} ({formatCurrencyEuro(finalTotal, locale)})</span>
            </span>
          )}
        </button>

        {/* Support Chat Link */}
        <div className="pt-3 flex justify-center">
          <OpenChatButton />
        </div>

        <p className="text-center text-[9px] text-slate-400 font-medium">
          {t('pay_ssl_notice')}
        </p>
      </div>
    </div>
  );
}
