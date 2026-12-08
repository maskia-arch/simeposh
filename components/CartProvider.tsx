'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import type { PublicTariff } from '@/lib/tariffs';
import type { Database } from '@/lib/supabase/types';
import { useTranslation } from '@/lib/i18n';
import { useHideChatBubble } from '@/lib/useHideChatBubble';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { formatGb } from '@/lib/utils';
import { displayCountryName, formatLocalizedTariffName, formatFullCheckoutTariffName } from '@/lib/tariff-display';
import { useThemeDemo } from '@/lib/theme-demo-context';
import { calculatePromoPriceCents } from '@/lib/promo-calculator';
import type { Promotion } from '@/lib/pricing-service';

type Tariff = PublicTariff | Database['public']['Tables']['tariffs']['Row'];

export interface CartItem {
  /** unique line key = tariffId + periodDays + topUpIccid */
  key:          string;
  tariffId:     string;
  packageCode:  string;
  name:         string;
  countryName:  string;
  countryCode:  string;
  flagEmoji:    string | null;
  dataGb:       number | null;
  validityDays: number;
  /** Effective payable price per unit */
  priceEur:     number;
  /** Regular base price per unit before promo discounts */
  regularPriceEur?: number;
  /** Reference/Strikethrough price per unit if reference price is enabled */
  referencePriceEur?: number | null;
  /** Promotional badge text, e.g. "-15 %" */
  promoBadge?:  string | null;
  tariffType:   string | null;
  /** snapshot of coverage for nicer display in the cart */
  locationCodes: string[] | null;
  region:       string | null;
  /** custom day-pass duration (null = fixed package) */
  periodDays:   number | null;
  /** top-up ICCID if this is a refill item */
  topUpIccid?:  string | null;
  quantity:     number;
  isPremium?:    boolean;
  premiumDiffChip?: string | null;
}

interface CartContextValue {
  items:      CartItem[];
  count:      number;          // total units
  distinct:   number;          // distinct line items
  total:      number;          // total EUR (crypto / displayed)
  cashTotal:  number;          // total EUR when paying with eSIM Cash (respects applies_to_cash)
  isOpen:     boolean;
  open:       () => void;
  close:      () => void;
  toggle:     () => void;
  addItem:    (tariff: Tariff, quantity?: number, opts?: { periodDays?: number; topUpIccid?: string; openDrawer?: boolean }) => void;
  removeItem: (key: string) => void;
  setQuantity:(key: string, quantity: number) => void;
  clear:      () => void;
}

const CartContext = createContext<CartContextValue | null>(null);
const STORAGE_KEY = 'esim_cart_v1';

function loadCart(): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: any) => ({
      ...item,
      regularPriceEur: item.regularPriceEur ?? item.priceEur,
    }));
  } catch {
    return [];
  }
}

function computePromoForItem(
  item: {
    regularPriceEur?: number;
    priceEur: number;
    topUpIccid?: string | null;
    tariffType?: string | null;
    dataGb?: number | null;
    customerPriceEur?: number;
    referencePriceEur?: number | null;
    promoBadge?: string | null;
  },
  activePromo: Promotion | null,
  activeTopupPromo: Promotion | null,
  locale: string,
) {
  const isTopUp = Boolean(item.topUpIccid);
  const promo = isTopUp ? activeTopupPromo : activePromo;
  const baseRegPrice = item.regularPriceEur ?? item.priceEur;

  let targetPrice = item.customerPriceEur ?? baseRegPrice;
  let targetRef: number | null = item.referencePriceEur ?? null;
  let targetBadge: string | null = item.promoBadge ?? null;

  if (promo && promo.discount_basis_points > 0) {
    const regCents = Math.round(baseRegPrice * 100);
    const promoCalc = calculatePromoPriceCents(regCents, promo.discount_basis_points, promo.rounding_strategy);
    if (promoCalc.applied) {
      targetPrice = promoCalc.promoCents / 100;
      targetRef = promo.show_reference_price ? baseRegPrice : null;
      targetBadge = promo.badge_texts?.[locale] || promo.badge_texts?.['de'] || `−${Math.round(promo.discount_basis_points / 100)} %`;
    }
  } else if (!promo || promo.discount_basis_points <= 0) {
    targetPrice = baseRegPrice;
    targetRef = null;
    targetBadge = null;
  }

  return {
    regularPriceEur: baseRegPrice,
    priceEur: targetPrice,
    referencePriceEur: targetRef,
    promoBadge: targetBadge,
  };
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const { locale, t } = useTranslation();
  const demo = useThemeDemo();
  const [items,  setItems]  = useState<CartItem[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [toast, setToast] = useState<{ show: boolean; message: string } | null>(null);

  useHideChatBubble(toast !== null);

  // Hydrate from localStorage on mount
  useEffect(() => {
    setItems(loadCart());
    setHydrated(true);
  }, []);

  // Reconcile and dynamically re-price cart items whenever promotion or locale changes
  useEffect(() => {
    if (!hydrated) return;
    setItems((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        const promoFields = computePromoForItem(
          item,
          demo?.activePromo ?? null,
          demo?.activeTopupPromo ?? null,
          locale,
        );
        if (
          item.priceEur !== promoFields.priceEur ||
          item.regularPriceEur !== promoFields.regularPriceEur ||
          item.referencePriceEur !== promoFields.referencePriceEur ||
          item.promoBadge !== promoFields.promoBadge
        ) {
          changed = true;
          return { ...item, ...promoFields };
        }
        return item;
      });
      return changed ? next : prev;
    });
  }, [hydrated, demo?.activePromo, demo?.activeTopupPromo, locale]);

  // Auto-hide toast notification
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3500);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Persist whenever items change (after hydration)
  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      const tariffStr = Array.from(new Set(items.map((i) => formatFullCheckoutTariffName({
        countryName: i.countryName,
        countryCode: i.countryCode,
        locationCodes: i.locationCodes,
        region: i.region,
        tariffType: i.tariffType,
        dataGb: i.dataGb,
        validityDays: i.periodDays || i.validityDays,
        name: i.name,
      }, locale)))).filter(Boolean).join(', ');
      const tot = items.reduce((s, i) => s + (Number(i.priceEur) || 0) * (Number(i.quantity) || 1), 0);
      const amountStr = tot > 0 ? `${tot.toFixed(2)} €` : '';
      const validityStr = Array.from(new Set(items.map((i) => (i.periodDays || i.validityDays) ? formatDaysWithUnit(i.periodDays || i.validityDays, locale) : ''))).filter(Boolean).join(', ');
      if (tariffStr) {
        document.cookie = `esim_checkout_tariff=${encodeURIComponent(tariffStr)};path=/;max-age=86400;SameSite=Lax`;
        window.localStorage.setItem('esim_checkout_tariff', tariffStr);
      }
      if (validityStr) {
        document.cookie = `esim_checkout_validity=${encodeURIComponent(validityStr)};path=/;max-age=86400;SameSite=Lax`;
        window.localStorage.setItem('esim_checkout_validity', validityStr);
      }
      if (amountStr) {
        document.cookie = `esim_checkout_amount=${encodeURIComponent(amountStr)};path=/;max-age=86400;SameSite=Lax`;
        window.localStorage.setItem('esim_checkout_amount', amountStr);
      }
    } catch { /* quota / private mode – ignore */ }
  }, [items, hydrated, locale]);

  // Sync across tabs & external clear events (e.g. after successful checkout)
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === STORAGE_KEY) setItems(loadCart());
    }
    function onCartCleared() {
      setItems([]);
    }
    window.addEventListener('storage', onStorage);
    window.addEventListener('cart-cleared', onCartCleared);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('cart-cleared', onCartCleared);
    };
  }, []);

  const addItem = useCallback((tariff: Tariff, quantity = 1, opts?: { periodDays?: number; topUpIccid?: string; openDrawer?: boolean }) => {
    const periodDays = opts?.periodDays ?? null;
    const topUpIccid = opts?.topUpIccid?.trim() || null;
    const shouldOpenDrawer = opts?.openDrawer !== false;
    const key = `${tariff.id}__${periodDays ?? ''}__${topUpIccid ?? ''}`;
    if (shouldOpenDrawer) {
      setIsOpen(true);
    }
    const countryLabel = displayCountryName(tariff, locale);
    const localizedName = formatLocalizedTariffName(tariff.name, countryLabel, tariff.country_name, locale);

    const regularPriceEur = (tariff as any).regular_price_eur ?? (tariff as any).sale_price_eur ?? tariff.sale_price_eur;
    const promoFields = computePromoForItem(
      {
        regularPriceEur,
        priceEur: (tariff as any).customer_price_eur ?? tariff.sale_price_eur,
        topUpIccid,
        tariffType: tariff.tariff_type,
        dataGb: tariff.data_gb,
        customerPriceEur: (tariff as any).customer_price_eur,
        referencePriceEur: (tariff as any).reference_price_eur,
        promoBadge: (tariff as any).promo_badge,
      },
      demo?.activePromo ?? null,
      demo?.activeTopupPromo ?? null,
      locale,
    );

    setItems((prev) => {
      const idx = prev.findIndex((i) => i.key === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          ...promoFields,
          quantity: Math.min(99, next[idx].quantity + quantity),
        };
        return next;
      }
      const item: CartItem = {
        key,
        tariffId:      tariff.id,
        packageCode:   tariff.package_code,
        name:          localizedName,
        countryName:   tariff.country_name,
        countryCode:   tariff.country_code,
        flagEmoji:     tariff.flag_emoji,
        dataGb:        tariff.data_gb,
        validityDays:  tariff.validity_days,
        priceEur:      promoFields.priceEur,
        regularPriceEur: promoFields.regularPriceEur,
        referencePriceEur: promoFields.referencePriceEur,
        promoBadge:    promoFields.promoBadge,
        tariffType:    tariff.tariff_type,
        locationCodes: tariff.location_codes,
        region:        tariff.region,
        periodDays,
        topUpIccid,
        quantity:      Math.min(99, Math.max(1, quantity)),
        isPremium:     Boolean((tariff as any).is_premium),
        premiumDiffChip: (tariff as any).premium_diff_chip ? String((tariff as any).premium_diff_chip) : null,
      };
      return [...prev, item];
    });

    if (shouldOpenDrawer) {
      setToast({
        show: true,
        message: localizedName,
      });
    }
  }, [locale, demo?.activePromo, demo?.activeTopupPromo]);

  const removeItem = useCallback((key: string) => {
    setItems((prev) => prev.filter((i) => i.key !== key));
  }, []);

  const setQuantity = useCallback((key: string, quantity: number) => {
    setItems((prev) =>
      prev
        .map((i) => (i.key === key ? { ...i, quantity: Math.min(99, Math.max(0, quantity)) } : i))
        .filter((i) => i.quantity > 0),
    );
  }, []);

  const clear = useCallback(() => setItems([]), []);
  const open  = useCallback(() => setIsOpen(true),  []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle= useCallback(() => setIsOpen((v) => !v), []);

  const count    = useMemo(() => items.reduce((s, i) => s + i.quantity, 0), [items]);
  const distinct = items.length;
  const total    = useMemo(
    () => items.reduce((s, i) => s + Math.round(i.priceEur * 100) * i.quantity, 0) / 100,
    [items],
  );
  const cashTotal = useMemo(() => {
    const cents = items.reduce((sum, item) => {
      const isTopUp = Boolean(item.topUpIccid);
      const promo = isTopUp ? demo?.activeTopupPromo : demo?.activePromo;
      const promoAppliesToCash = Boolean(promo && promo.discount_basis_points > 0 && promo.applies_to_cash);
      const unitEur = promoAppliesToCash ? item.priceEur : (item.regularPriceEur ?? item.priceEur);
      return sum + Math.round(unitEur * 100) * item.quantity;
    }, 0);
    return cents / 100;
  }, [items, demo?.activePromo, demo?.activeTopupPromo]);

  const value: CartContextValue = {
    items, count, distinct, total, cashTotal, isOpen,
    open, close, toggle, addItem, removeItem, setQuantity, clear,
  };

  return (
    <CartContext.Provider value={value}>
      {children}
      {/* Add to Cart Toast Overlay (Desktop & Mobile) */}
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-6 right-6 left-6 md:left-auto md:w-96 z-[9999] animate-in slide-in-from-bottom duration-300">
          <div className="bg-slate-900 text-white p-5 rounded-2xl shadow-2xl border border-slate-800 flex flex-col gap-3.5">
            <div className="flex items-start gap-2.5">
              <span className="text-sm mt-0.5">🛒</span>
              <div>
                <p className="text-xs font-extrabold text-slate-100">
                  {t('cart_toast_added' as any) || (locale === 'de' ? 'Produkt hinzugefügt' : 'Product added')}
                </p>
                <p className="text-[11px] text-slate-350 mt-1 leading-normal">
                  {toast.message}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 border-t border-slate-800/80 pt-3">
              <button
                onClick={() => setToast(null)}
                className="rounded-xl px-3 py-2 text-[10px] font-bold text-slate-350 hover:text-white hover:bg-slate-800 transition-all cursor-pointer"
              >
                {t('cart_toast_continue' as any) || (locale === 'de' ? 'Weiter shoppen' : 'Continue shopping')}
              </button>
              <button
                onClick={() => {
                  setIsOpen(true);
                  setToast(null);
                }}
                className="bg-brand-600 hover:bg-brand-700 text-white text-[10px] font-bold px-3.5 py-2 rounded-xl transition-all shadow-md cursor-pointer"
              >
                {t('cart_toast_view_cart' as any) || (locale === 'de' ? 'Zum Warenkorb' : 'Go to cart')}
              </button>
            </div>
          </div>
        </div>
      )}
    </CartContext.Provider>
  );
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
}
