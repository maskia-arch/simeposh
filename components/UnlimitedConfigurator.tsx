'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { formatGb } from '@/lib/utils';
import type { UnlimitedPriceTable, ClientTier } from '@/lib/pricing';
import { Price } from '@/components/Price';
import { formatCurrencyEuro } from '@/lib/currency';
import type { PublicTariff } from '@/lib/tariffs';
import { CheckoutModal } from '@/components/CheckoutModal';
import { CountryFlag } from '@/components/CountryFlag';
import { aliasToCode, aliasToRegion } from '@/lib/i18n/countryAliases';
import { useTranslation } from '@/lib/i18n';
import { formatDaysWithUnit, formatDayMark, formatPercent, getPluralKeySuffix, formatCountriesWithUnit } from '@/lib/i18n/plural';
import { useCart } from '@/components/CartProvider';
import { useThemeDemo } from '@/lib/theme-demo-context';
import { calculatePromoPriceCents } from '@/lib/promo-calculator';
import { getTariffSpecialFeatures, getTariffOperators, bestNetworkType, displayCountryName, getReloadabilityInfo, isRealUnlimitedTariff, isFixedDurationUnlimitedTariff, isDayPassTariff } from '@/lib/tariff-display';
import { InfinityIcon, RealUnlimitedIcon, EcoIcon, BoltIcon, NetworkIcon, GiftIcon, InfoIcon, SearchIcon, ShieldIcon } from '@/components/Icons';

type Tariff = PublicTariff;
type TariffType = 'unlimited_eco' | 'unlimited_pro' | 'unlimited_real';

// ── helpers ──────────────────────────────────────────────────────────────────

export function perDayEur(t: { sale_price_eur: number; validity_days: number }): number {
  return t.sale_price_eur / (t.validity_days || 1);
}

// ── Day slider mapping ──────────────────────────────────────────────────────
export const DAY_MARKS = [1, 3, 7, 14, 30, 90, 180, 365];
export const SEG       = 100;
export const SLIDER_MAX = (DAY_MARKS.length - 1) * SEG;

export function rawToDays(raw: number): number {
  const seg  = Math.min(DAY_MARKS.length - 2, Math.max(0, Math.floor(raw / SEG)));
  const frac = (raw - seg * SEG) / SEG;
  return Math.round(DAY_MARKS[seg] + (DAY_MARKS[seg + 1] - DAY_MARKS[seg]) * frac);
}

export function daysToRaw(days: number): number {
  if (days <= DAY_MARKS[0]) return 0;
  if (days >= DAY_MARKS[DAY_MARKS.length - 1]) return SLIDER_MAX;
  for (let i = 0; i < DAY_MARKS.length - 1; i++) {
    if (days <= DAY_MARKS[i + 1]) {
      const frac = (days - DAY_MARKS[i]) / (DAY_MARKS[i + 1] - DAY_MARKS[i]);
      return Math.round((i + frac) * SEG);
    }
  }
  return SLIDER_MAX;
}

const POPULAR_DESTINATIONS = ['DE', 'EU', 'US', 'JP', 'TH', 'TR', 'CH', 'GB'];

// ── Compact DaySlider Component with Numeric Input Field ────────────────────

export function DaySlider({
  days,
  onChange,
  label,
  tiers,
  currentDiscountPct = 0,
}: {
  days: number;
  onChange: (d: number) => void;
  label?: string;
  tiers?: ClientTier[];
  currentDiscountPct?: number;
}) {
  const { t, locale } = useTranslation();
  const lastIdx = DAY_MARKS.length - 1;
  const presets = [1, 3, 7, 14, 30, 90];

  // Dynamic next tier resolution
  const nextTier = (tiers || []).find((tier) => tier.minDays > days && tier.discountPct > currentDiscountPct);

  const [inputValue, setInputValue] = useState<string>(String(days));

  useEffect(() => {
    setInputValue(String(days));
  }, [days]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value;
    setInputValue(rawVal);
    const parsed = parseInt(rawVal, 10);
    if (!isNaN(parsed) && parsed >= 1) {
      const clamped = Math.min(365, Math.max(1, parsed));
      onChange(clamped);
    }
  };

  const handleInputBlur = () => {
    const parsed = parseInt(inputValue, 10);
    if (isNaN(parsed) || parsed < 1) {
      setInputValue(String(days));
      onChange(days);
    } else {
      const clamped = Math.min(365, Math.max(1, parsed));
      setInputValue(String(clamped));
      onChange(clamped);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 min-h-[34px]">
        <label className="text-xs font-extrabold uppercase tracking-wider text-slate-500 truncate">
          {label ?? (t('cfg_step3_duration' as any) || '3. Laufzeit (Tage)')}
        </label>
        
        {/* Interactive Direct Numeric Input */}
        <div className="flex items-center gap-1 bg-brand-50 border border-brand-200 rounded-xl px-2.5 py-1 focus-within:ring-2 focus-within:ring-brand-400 focus-within:border-brand-500 transition-all shadow-2xs shrink-0">
          <input
            type="number"
            min={1}
            max={365}
            value={inputValue}
            onChange={handleInputChange}
            onBlur={handleInputBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.target as HTMLInputElement).blur();
              }
            }}
            aria-label={t('cfg_duration')}
            title="Tage manuell eingeben"
            className="w-10 text-center text-sm font-black text-brand-700 bg-transparent border-none outline-none p-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none cursor-text"
          />
          <span className="text-xs font-extrabold text-brand-700 select-none">
            {days === 1 ? t('cfg_day') : t('cfg_days')}
          </span>
        </div>
      </div>

      {/* Quick Day Presets */}
      <div role="radiogroup" aria-label={t('cfg_duration')} className="flex flex-wrap gap-1">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={days === p}
            onClick={() => onChange(p)}
            className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl px-3 py-2 text-xs font-bold transition-all cursor-pointer ${
              days === p
                ? 'bg-brand-600 text-white shadow-xs ring-2 ring-brand-600 ring-offset-1'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {formatDaysWithUnit(p, locale)}
          </button>
        ))}
      </div>

      {/* Slider */}
      <div className="pt-1">
        <input
          type="range"
          min={0}
          max={SLIDER_MAX}
          step={1}
          value={daysToRaw(days)}
          onChange={(e) => onChange(rawToDays(Number(e.target.value)))}
          aria-label={t('cfg_duration')}
          className="w-full h-2 rounded-full appearance-none bg-slate-200 accent-brand-600 cursor-pointer touch-none"
        />

        <div className="relative mt-1 h-3.5">
          {DAY_MARKS.map((m, i) => {
            const transform = i === 0 ? 'translateX(0)' : i === lastIdx ? 'translateX(-100%)' : 'translateX(-50%)';
            return (
              <button
                key={m}
                type="button"
                onClick={() => onChange(m)}
                style={{ left: `${(i / lastIdx) * 100}%`, transform }}
                className={`absolute -top-3 pt-3 pb-2 min-h-[44px] min-w-[36px] items-center justify-center text-[10px] leading-none transition-colors hover:text-brand-600 ${
                  i === 0 || i === lastIdx ? 'inline-flex' : 'hidden sm:inline-flex'
                } ${
                  days === m ? 'text-brand-600 font-extrabold' : 'text-slate-600'
                }`}
              >
                {formatDayMark(m, locale)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Dynamic Discount Hint: strictly fixed 2-line height (46px) with leading-4 so 390px, 768px, 1280px have 0px jump */}
      <div className="h-[46px] min-h-[46px] flex items-center">
        {currentDiscountPct > 0 ? (
          <p className="text-[11px] leading-4 font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 inline-flex items-center gap-1 flex-wrap">
            <span>{t('cfg_disc_incl', { pct: formatPercent(currentDiscountPct, locale) })}</span>
            {nextTier && (
              <span className="text-emerald-800 font-medium">
                {' '}· {t('cfg_disc_next', { n: nextTier.minDays, pct: formatPercent(nextTier.discountPct, locale) })}
              </span>
            )}
          </p>
        ) : (
          <div className="w-full h-[46px] opacity-0 pointer-events-none select-none" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

// ── Main UnlimitedConfigurator Component ─────────────────────────────────────

interface Props {
  tariffs: Tariff[];
  initialQuery?: string;
  initialTariffType?: TariffType;
  onTariffTypeChange?: (type: TariffType) => void;
  initialCountryCode?: string;
  allDestinations?: Array<{ code: string; name: string; flag?: string | null; slug: string }>;
  isStandaloneRoute?: boolean;
  priceTables?: Record<string, UnlimitedPriceTable>;
}

export function UnlimitedConfigurator({
  tariffs,
  initialQuery = '',
  initialTariffType,
  onTariffTypeChange,
  initialCountryCode,
  allDestinations,
  isStandaloneRoute = false,
  priceTables,
}: Props) {
  const router = useRouter();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const changeCountryBtnRef = useRef<HTMLButtonElement>(null);

  const [activePriceTables, setActivePriceTables] = useState<Record<string, UnlimitedPriceTable>>(priceTables || {});

  useEffect(() => {
    if (priceTables) {
      setActivePriceTables((prev) => ({ ...prev, ...priceTables }));
    }
  }, [priceTables]);

  const [countrySearch, setCountrySearch]     = useState('');
  const [selectedCountry, setSelectedCountry] = useState<string | null>(initialCountryCode ?? 'DE');
  const [isChangingCountry, setIsChangingCountry] = useState(false);
  const [tariffType, setTariffType]           = useState<TariffType>(initialTariffType ?? 'unlimited_eco');

  useEffect(() => {
    if (initialCountryCode) {
      setSelectedCountry(initialCountryCode);
    }
  }, [initialCountryCode]);

  useEffect(() => {
    if (initialTariffType) {
      setTariffType(initialTariffType);
    }
  }, [initialTariffType]);

  // Focus search input when country changer opens
  useEffect(() => {
    if (isChangingCountry) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    }
  }, [isChangingCountry]);

  // Escape listener for country selector panel
  useEffect(() => {
    if (!isChangingCountry) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsChangingCountry(false);
        changeCountryBtnRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isChangingCountry]);

  const [selectedGb, setSelectedGb]           = useState<number | null>(null);
  const [days, setDays]                       = useState(7);
  const [checkoutTariff, setCheckoutTariff]   = useState<Tariff | null>(null);
  const [added, setAdded]                     = useState(false);
  const { addItem, open }                     = useCart();
  const { t, locale }                         = useTranslation();
  const isDe                                  = locale === 'de';

  // ── Step 1: Extract available countries ──────────────────────────────────
  type CountryEntry = {
    name:   string;
    flag:   string;
    code:   string;
    slug?:  string;
    covers: Set<string>;
  };

  const [extraDestinations, setExtraDestinations] = useState<any[]>([]);
  useEffect(() => {
    if (isChangingCountry && (!allDestinations || allDestinations.length === 0) && extraDestinations.length === 0) {
      import('@/lib/client-destinations').then(({ getClientDestinations }) => {
        getClientDestinations().then((dists) => {
          if (dists && dists.length > 0) setExtraDestinations(dists);
        });
      });
    }
  }, [isChangingCountry, allDestinations, extraDestinations.length]);

  const activeDestinations = (allDestinations && allDestinations.length > 0) ? allDestinations : extraDestinations;

  const countries = useMemo(() => {
    if (activeDestinations && activeDestinations.length > 0) {
      return activeDestinations.map((d) => ({
        name:   d.name,
        flag:   d.flag ?? '',
        code:   d.code,
        slug:   d.slug,
        covers: new Set<string>([d.code.toUpperCase()]),
      })).sort((a, b) => a.name.localeCompare(b.name));
    }
    const map = new Map<string, CountryEntry>();
    tariffs.forEach((t) => {
      let entry = map.get(t.country_code);
      if (!entry) {
        entry = {
          name:   t.country_name,
          flag:   t.flag_emoji ?? '',
          code:   t.country_code,
          slug:   t.slug,
          covers: new Set<string>(),
        };
        map.set(t.country_code, entry);
      }
      const locs = t.location_codes ?? [t.country_code];
      for (const l of locs) entry.covers.add(l.toUpperCase());
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [tariffs, activeDestinations]);

  const handleSelectCountry = (code: string) => {
    if (isStandaloneRoute) {
      const match = countries.find((c) => c.code === code);
      const slug = match?.slug || code.toLowerCase();
      const prefix = locale === 'de' ? '' : `/${locale}`;
      router.push(`${prefix}/unlimited/${slug}`);
      setIsChangingCountry(false);
      return;
    }
    setSelectedCountry(code);
    setCountrySearch('');
    setIsChangingCountry(false);
    changeCountryBtnRef.current?.focus();
  };

  useEffect(() => {
    if (countries.length > 0 && (!selectedCountry || !countries.some(c => c.code === selectedCountry))) {
      setSelectedCountry(countries[0].code);
    }
  }, [countries, selectedCountry]);

  // Search filter
  const filteredCountries = useMemo(() => {
    if (!countrySearch.trim()) return countries;
    const q  = countrySearch.trim().toLowerCase();
    const rc = aliasToCode(q);
    const rr = aliasToRegion(q);

    const scored: Array<{ c: CountryEntry; score: number }> = [];
    for (const c of countries) {
      const code = c.code.toLowerCase();
      const name = c.name.toLowerCase();
      let score = 0;

      if (rc && code === rc.toLowerCase())      score = 100;
      else if (code === q)                      score = 100;
      else if (name === q)                      score = 95;
      else if (rr && code === rr.toLowerCase()) score = 90;
      else if (name.startsWith(q))              score = 80;
      else if (name.includes(q))                score = 70;
      else if (rc && c.covers.has(rc.toUpperCase())) score = 50;
      else if (code.includes(q))                score = 20;

      if (score > 0) scored.push({ c, score });
    }

    scored.sort((a, b) => (b.score - a.score) || a.c.name.localeCompare(b.c.name));
    return scored.map((s) => s.c);
  }, [countries, countrySearch]);

  useEffect(() => {
    const query = (initialQuery ?? '').trim();
    if (!query) return;
    const qLow = query.toLowerCase();
    const rc = aliasToCode(qLow);
    const rr = aliasToRegion(qLow);
    const match = countries.find(
      (c) =>
        (rc && c.code.toLowerCase() === rc.toLowerCase()) ||
        (rr && c.code.toLowerCase() === rr.toLowerCase()) ||
        c.code.toLowerCase() === qLow ||
        c.name.toLowerCase().includes(qLow)
    );
    if (match) {
      setSelectedCountry(match.code);
      setIsChangingCountry(false);
    }
  }, [initialQuery, countries]);

  // ── Step 2: Available speed tiers ─────────────────────────────────────────
  const availableSpeedTypes = useMemo(() => {
    if (!selectedCountry) return [];
    const countryTariffs = tariffs.filter((t) => t.country_code === selectedCountry);
    const hasEco  = countryTariffs.some((t) => t.tariff_type === 'unlimited_eco');
    const hasPro  = countryTariffs.some((t) => t.tariff_type === 'unlimited_pro');
    const hasReal = countryTariffs.some((t) => isRealUnlimitedTariff(t));
    const types: TariffType[] = [];
    if (hasEco)  types.push('unlimited_eco');
    if (hasPro)  types.push('unlimited_pro');
    if (hasReal) types.push('unlimited_real');
    return types;
  }, [tariffs, selectedCountry]);

  useEffect(() => {
    if (availableSpeedTypes.length > 0 && !availableSpeedTypes.includes(tariffType)) {
      setTariffType(availableSpeedTypes[0]);
    }
  }, [availableSpeedTypes, tariffType]);

  // ── Step 3: Available options (DayPass GB vs Fixed-Duration Real / 10Mbps) ─
  const availablePackages = useMemo(() => {
    if (!selectedCountry) return [];
    return tariffs.filter(
      (t) => t.country_code === selectedCountry && t.tariff_type === tariffType
    );
  }, [tariffs, selectedCountry, tariffType]);

  const isRealMode = tariffType === 'unlimited_real';

  const fixedDurationPackages = useMemo(() => {
    if (isRealMode) {
      return [...availablePackages].sort((a, b) => Number(a.validity_days) - Number(b.validity_days));
    }
    return [...availablePackages.filter((t) => isFixedDurationUnlimitedTariff(t))].sort(
      (a, b) => Number(a.validity_days) - Number(b.validity_days)
    );
  }, [availablePackages, isRealMode]);

  const dayPassPackages = useMemo(() => {
    if (isRealMode) return [];
    return availablePackages.filter((t) => !isFixedDurationUnlimitedTariff(t));
  }, [availablePackages, isRealMode]);

  const [selectedFixedCode, setSelectedFixedCode] = useState<string | null>(null);

  useEffect(() => {
    if (isRealMode) {
      if (fixedDurationPackages.length > 0 && !fixedDurationPackages.some((p) => p.package_code === selectedFixedCode)) {
        const preferred = fixedDurationPackages.find((p) => Number(p.validity_days) === 7) ?? fixedDurationPackages[0];
        setSelectedFixedCode(preferred.package_code);
      }
    } else if (selectedFixedCode && !fixedDurationPackages.some((p) => p.package_code === selectedFixedCode)) {
      setSelectedFixedCode(null);
    }
  }, [isRealMode, fixedDurationPackages, selectedFixedCode]);

  const activeFixedPackage = useMemo(
    () => fixedDurationPackages.find((p) => p.package_code === selectedFixedCode) ?? (isRealMode ? fixedDurationPackages[0] ?? null : null),
    [fixedDurationPackages, selectedFixedCode, isRealMode]
  );

  // Unique country coverage options (e.g. [6, 20]) for regional packages
  const coverageOptions = useMemo(() => {
    const set = new Set<number>();
    dayPassPackages.forEach((t) => {
      const count = (t.location_codes ?? []).length;
      if (count > 1) set.add(count);
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [dayPassPackages]);

  const [selectedCoverage, setSelectedCoverage] = useState<number | null>(null);

  useEffect(() => {
    if (coverageOptions.length > 0) {
      if (selectedCoverage === null || !coverageOptions.includes(selectedCoverage)) {
        setSelectedCoverage(coverageOptions[0]);
      }
    } else {
      setSelectedCoverage(null);
    }
  }, [coverageOptions, selectedCoverage]);

  const gbOptions = useMemo(() => {
    const set = new Set<number>();
    const filtered = selectedCoverage !== null
      ? dayPassPackages.filter((t) => (t.location_codes ?? []).length === selectedCoverage)
      : dayPassPackages;
    filtered.forEach((t) => {
      if (t.data_gb !== null && Number(t.data_gb) > 0 && Number(t.data_gb) < 999) {
        set.add(Number(t.data_gb));
      }
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [dayPassPackages, selectedCoverage]);

  useEffect(() => {
    if (gbOptions.length > 0 && (selectedGb === null || !gbOptions.includes(selectedGb))) {
      setSelectedGb(gbOptions[0]);
    }
  }, [gbOptions, selectedGb]);

  // ── Step 4: Price & supplier product resolution ───────────────────────────
  const isFixedSelection = Boolean(isRealMode || activeFixedPackage);

  const bestPackage = useMemo<Tariff | null>(() => {
    if (isFixedSelection && activeFixedPackage) return activeFixedPackage;
    if (selectedGb === null || dayPassPackages.length === 0) return dayPassPackages[0] ?? null;
    let matching = dayPassPackages.filter((t) => Number(t.data_gb) === selectedGb);
    if (selectedCoverage !== null && matching.some((t) => (t.location_codes ?? []).length === selectedCoverage)) {
      matching = matching.filter((t) => (t.location_codes ?? []).length === selectedCoverage);
    }
    if (matching.length === 0) return dayPassPackages[0];
    return matching.reduce((best, t) => (perDayEur(t) < perDayEur(best) ? t : best));
  }, [isFixedSelection, activeFixedPackage, dayPassPackages, selectedGb, selectedCoverage]);

  const effectiveDays = isFixedSelection && bestPackage ? Math.max(1, Number(bestPackage.validity_days) || 1) : days;

  const bestPerDay = useMemo(() => {
    return bestPackage ? perDayEur(bestPackage) : null;
  }, [bestPackage]);

  // Fetch price table dynamically ONLY for configurable DayPass plans
  useEffect(() => {
    if (!bestPackage || isFixedSelection || !isDayPassTariff(bestPackage)) return;
    const code = bestPackage.package_code;
    if (activePriceTables[code]) return;

    let cancelled = false;
    fetch(`/api/tariffs/price-table?code=${encodeURIComponent(code)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.priceTable) {
          setActivePriceTables((prev) => ({ ...prev, [code]: data.priceTable }));
        }
      })
      .catch((err) => console.warn('[configurator] Failed to fetch price table:', err));

    return () => {
      cancelled = true;
    };
  }, [bestPackage, activePriceTables, isFixedSelection]);

  const demo = useThemeDemo();
  const activePromo = demo?.activePromo;

  const currentPriceTable = !isFixedSelection && bestPackage ? activePriceTables[bestPackage.package_code] : null;
  const dayInfo = currentPriceTable?.days?.[effectiveDays];

  const frontPricePerDay = isFixedSelection
    ? (bestPerDay ?? 0)
    : (currentPriceTable?.frontPricePerDay ?? (bestPerDay ?? 0));
  const finalPrice = isFixedSelection
    ? (bestPackage ? bestPackage.sale_price_eur : null)
    : (dayInfo?.priceEur ?? (bestPackage ? bestPackage.sale_price_eur : null));
  const subtotalBeforeDiscount = isFixedSelection
    ? finalPrice
    : (dayInfo?.subtotalEur ?? (finalPrice !== null ? finalPrice : null));
  const savedEur = isFixedSelection
    ? 0
    : (dayInfo?.savedEur ?? (subtotalBeforeDiscount !== null && finalPrice !== null ? Math.max(0, Math.round((subtotalBeforeDiscount - finalPrice) * 100) / 100) : 0));
  const discountPct = isFixedSelection ? 0 : (dayInfo?.discountPct ?? 0);
  const hasDiscount = !isFixedSelection && finalPrice !== null && subtotalBeforeDiscount !== null && finalPrice < subtotalBeforeDiscount && discountPct > 0;
  const perDayDisplay = finalPrice !== null
    ? (isFixedSelection
        ? Math.round((finalPrice / effectiveDays) * 100) / 100
        : (!hasDiscount ? frontPricePerDay : Math.min(frontPricePerDay, Math.round((finalPrice / effectiveDays) * 100) / 100)))
    : null;

  // Active promotional campaign calculation (e.g. Black Week, Black Friday, Cyber Monday, Christmas)
  let promoFinalPrice: number | null = finalPrice;
  let promoRefPrice: number | null = null;
  let promoBadge: string | null = null;
  let promoPerDayDisplay: number | null = perDayDisplay;

  if (finalPrice !== null && activePromo && activePromo.discount_basis_points > 0) {
    const regCents = Math.round(finalPrice * 100);
    const promoCalc = calculatePromoPriceCents(regCents, activePromo.discount_basis_points, activePromo.rounding_strategy);
    if (promoCalc.applied) {
      promoFinalPrice = promoCalc.promoCents / 100;
      promoRefPrice = activePromo.show_reference_price ? finalPrice : null;
      promoBadge = activePromo.badge_texts?.[locale] || activePromo.badge_texts?.['de'] || `−${Math.round(activePromo.discount_basis_points / 100)} %`;
      if (promoFinalPrice !== null && effectiveDays > 0) {
        promoPerDayDisplay = Math.round((promoFinalPrice / effectiveDays) * 100) / 100;
      }
    }
  }

  const betterDealDays = isFixedSelection ? undefined : dayInfo?.betterDealDays;
  const betterDealPriceEur = isFixedSelection ? undefined : dayInfo?.betterDealPriceEur;
  const compareDays = dayInfo?.compareDays ?? effectiveDays;

  const syntheticTariff = useMemo((): Tariff | null => {
    if (!finalPrice || !selectedCountry || !bestPackage) return null;
    if (!isFixedSelection && selectedGb === null) return null;
    const effectivePrice = promoFinalPrice ?? finalPrice;
    return {
      ...bestPackage,
      id:                  bestPackage.id,
      validity_days:       effectiveDays,
      data_gb:             isFixedSelection ? bestPackage.data_gb : selectedGb,
      sale_price_eur:      effectivePrice,
      regular_price_eur:   finalPrice,
      customer_price_eur:  effectivePrice,
      reference_price_eur: promoRefPrice,
      promo_badge:         promoBadge,
      tariff_type:         tariffType,
    };
  }, [finalPrice, promoFinalPrice, promoRefPrice, promoBadge, selectedGb, selectedCountry, effectiveDays, bestPackage, tariffType, isFixedSelection]);

  const selectedCountryData = countries.find((c) => c.code === selectedCountry);
  const localizedCountry = selectedCountryData
    ? displayCountryName({ country_code: selectedCountryData.code, country_name: selectedCountryData.name, region: null, location_codes: null }, locale)
    : '';
  const specialFeatures     = bestPackage ? getTariffSpecialFeatures(bestPackage, locale) : [];
  const ops                 = bestPackage ? getTariffOperators(bestPackage, 4) : [];
  const network             = bestNetworkType(ops);

  // ── Render Unified Configurator Studio ────────────────────────────────────
  return (
    <div className="space-y-4 max-w-5xl mx-auto">
      {/* ── Compact Header & Destination Bar ── */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        {!isChangingCountry && selectedCountryData ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <CountryFlag countryCode={selectedCountryData.code} countryName={localizedCountry} size={32} className="shrink-0 rounded-md shadow-xs" />
              <div>
                <h2 className="text-base font-extrabold text-slate-900 leading-tight flex items-center gap-2">
                  <span>{localizedCountry}</span>
                  <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                    {t('cfg_plans_count' as any, { count: availablePackages.length }) || `${availablePackages.length} plans`}
                  </span>
                </h2>
              </div>
            </div>
            <button
              ref={changeCountryBtnRef}
              type="button"
              onClick={() => setIsChangingCountry(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 min-h-[44px] text-xs font-bold text-slate-700 hover:bg-brand-50 hover:border-brand-300 hover:text-brand-700 transition-all cursor-pointer"
            >
              <span>{t('cfg_change_destination' as any) || (isDe ? '🔍 Zielgebiet ändern' : '🔍 Change destination')}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <SearchIcon size={14} className="text-brand-600" />
                <span>{t('cfg_change_destination')}</span>
              </h3>
              {selectedCountryData && (
                <button
                  type="button"
                  onClick={() => {
                    setIsChangingCountry(false);
                    changeCountryBtnRef.current?.focus();
                  }}
                  className="text-xs font-bold text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {t('btn_close')} ✕
                </button>
              )}
            </div>

            <input
              ref={searchInputRef}
              type="search"
              value={countrySearch}
              onChange={(e) => setCountrySearch(e.target.value)}
              placeholder={t('cfg_search_country')}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-all"
            />

            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[10px] font-bold text-slate-500 mr-1">Beliebt:</span>
              {POPULAR_DESTINATIONS.map((code) => {
                const item = countries.find((c) => c.code === code);
                if (!item) return null;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => handleSelectCountry(item.code)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-all cursor-pointer ${
                      selectedCountry === item.code
                        ? 'border-brand-500 bg-brand-50 text-brand-700 font-bold'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <CountryFlag countryCode={item.code} countryName={item.name} size={14} />
                    <span>{item.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-1.5 max-h-48 overflow-y-auto pr-1 pt-1 scrollbar-thin">
              {filteredCountries.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => handleSelectCountry(c.code)}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-all cursor-pointer ${
                    selectedCountry === c.code
                      ? 'border-brand-500 bg-brand-50 font-bold text-brand-700 shadow-xs'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'
                  }`}
                >
                  <CountryFlag countryCode={c.code} countryName={c.name} size={18} className="shrink-0" />
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── Main Unified Grid (No Redundancy) ── */}
      {selectedCountryData && (
        <div className="grid gap-6 lg:grid-cols-12 items-start">

          {/* ── LEFT COLUMN: Compact Controls (7 Cols) ── */}
          <div className="lg:col-span-7 space-y-4">

            {/* 1. Speed & Quality (Segmented Switch) */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-2">
              <label id="cfg-speed-label" className="block text-xs font-extrabold uppercase tracking-wider text-slate-500">
                {t('cfg_step1_speed' as any) || (isStandaloneRoute ? '1. Speed & Quality' : '1. Geschwindigkeit & Qualität')}
              </label>

              {availableSpeedTypes.length === 0 ? (
                <p className="text-xs text-red-500 font-medium">Keine Unlimited-Tarife verfügbar.</p>
              ) : (
                <div
                  role="radiogroup"
                  aria-labelledby="cfg-speed-label"
                  className={`grid grid-cols-1 gap-2 ${availableSpeedTypes.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
                >
                  {availableSpeedTypes.includes('unlimited_eco') && (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={tariffType === 'unlimited_eco'}
                      onClick={() => {
                        setTariffType('unlimited_eco');
                        setSelectedFixedCode(null);
                        onTariffTypeChange?.('unlimited_eco');
                      }}
                      className={`rounded-xl border p-3 text-left transition-all cursor-pointer flex items-center justify-between ${
                        tariffType === 'unlimited_eco'
                          ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-300 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-emerald-200'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <EcoIcon size={20} className="shrink-0" />
                        <div>
                          <span className="block font-extrabold text-slate-900 text-xs">Unlimited Eco</span>
                          <span className="block text-[10px] text-slate-500">{t('cfg_after_limit_eco' as any) || (isDe ? 'Nach Limit: 512 kbps' : 'After limit: 512 kbps')}</span>
                        </div>
                      </div>
                      {tariffType === 'unlimited_eco' && <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />}
                    </button>
                  )}

                  {availableSpeedTypes.includes('unlimited_pro') && (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={tariffType === 'unlimited_pro'}
                      onClick={() => {
                        setTariffType('unlimited_pro');
                        setSelectedFixedCode(null);
                        onTariffTypeChange?.('unlimited_pro');
                      }}
                      className={`rounded-xl border p-3 text-left transition-all cursor-pointer flex items-center justify-between ${
                        tariffType === 'unlimited_pro'
                          ? 'border-violet-500 bg-violet-50/70 ring-2 ring-violet-300 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-violet-200'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <BoltIcon size={20} className="text-violet-600 shrink-0" />
                        <div>
                          <span className="block font-extrabold text-slate-900 text-xs">Unlimited Pro</span>
                          <span className="block text-[10px] text-slate-500">{t('cfg_after_limit_pro' as any) || 'Nach Limit: ≥ 1 Mbps'}</span>
                        </div>
                      </div>
                      {tariffType === 'unlimited_pro' && <span className="h-2 w-2 rounded-full bg-violet-500 shrink-0" />}
                    </button>
                  )}

                  {availableSpeedTypes.includes('unlimited_real') && (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={tariffType === 'unlimited_real'}
                      onClick={() => {
                        setTariffType('unlimited_real');
                        onTariffTypeChange?.('unlimited_real');
                      }}
                      className={`rounded-xl border p-3 text-left transition-all cursor-pointer flex items-center justify-between ${
                        tariffType === 'unlimited_real'
                          ? 'border-amber-400 bg-gradient-to-br from-slate-900 to-indigo-900 text-white ring-2 ring-amber-300 shadow-md'
                          : 'border-indigo-200 bg-indigo-50/60 hover:border-amber-400'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <RealUnlimitedIcon size={20} className={tariffType === 'unlimited_real' ? 'text-amber-300 shrink-0' : 'text-amber-500 shrink-0'} />
                        <div>
                          <span className={`block font-black text-xs ${tariffType === 'unlimited_real' ? 'text-white' : 'text-indigo-950'}`}>Real Unlimited</span>
                          <span className={`block text-[10px] ${tariffType === 'unlimited_real' ? 'text-amber-200' : 'text-indigo-700'}`}>{t('cfg_real_sub')}</span>
                        </div>
                      </div>
                      {tariffType === 'unlimited_real' && <span className="h-2 w-2 rounded-full bg-amber-300 shrink-0" />}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Country Coverage Option (e.g. 6 vs 20 countries for Latin America) */}
            {coverageOptions.length > 1 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between">
                  <label id="cfg-coverage-label" className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                    {t('cfg_country_coverage')}
                  </label>
                </div>
                <div role="radiogroup" aria-labelledby="cfg-coverage-label" className="flex flex-wrap gap-1.5">
                  {coverageOptions.map((count) => (
                    <button
                      key={count}
                      type="button"
                      role="radio"
                      aria-checked={selectedCoverage === count}
                      onClick={() => setSelectedCoverage(count)}
                      className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border px-3.5 py-2 font-extrabold text-xs transition-all cursor-pointer ${
                        selectedCoverage === count
                          ? 'border-brand-600 bg-brand-600 text-white shadow-xs ring-2 ring-brand-600 ring-offset-1'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'
                      }`}
                    >
                      {formatCountriesWithUnit(count, locale)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 2. Daily Data Volume Pills (DayPass) OR Fixed-Duration Selector (Real Unlimited) */}
            {isRealMode ? (
              <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-white via-indigo-50/40 to-amber-50/30 p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <label id="cfg-fixed-duration-label" className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
                    {t('cfg_step2_duration_fixed')}
                  </label>
                  <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-slate-900 to-indigo-900 text-amber-300 px-2.5 py-0.5 text-[10px] font-bold">
                    <RealUnlimitedIcon size={12} className="text-amber-300" />
                    <span>{t('cat_unlimited_real_speed')}</span>
                  </span>
                </div>
                <div role="radiogroup" aria-labelledby="cfg-fixed-duration-label" className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-1.5">
                  {fixedDurationPackages.map((pkg) => {
                    const isSelected = bestPackage?.package_code === pkg.package_code;
                    return (
                      <button
                        key={pkg.package_code}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setSelectedFixedCode(pkg.package_code)}
                        className={`min-h-[48px] flex flex-col items-center justify-center rounded-xl border px-2 py-1.5 transition-all cursor-pointer ${
                          isSelected
                            ? 'border-amber-400 bg-gradient-to-br from-slate-900 to-indigo-900 text-white shadow-sm ring-2 ring-amber-300'
                            : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/60'
                        }`}
                      >
                        <span className="text-xs font-extrabold leading-tight">{formatDaysWithUnit(pkg.validity_days, locale)}</span>
                        <span className={`text-[10px] font-semibold mt-0.5 ${isSelected ? 'text-amber-200' : 'text-slate-500'}`}>
                          {formatCurrencyEuro(pkg.sale_price_eur, locale)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="rounded-xl bg-slate-900/5 border border-indigo-200/70 p-3 text-xs text-slate-700 space-y-1">
                  <p className="font-bold text-indigo-950 flex items-center gap-1.5">
                    <RealUnlimitedIcon size={14} className="text-amber-500" />
                    <span>{t('tp_real_desc')}</span>
                  </p>
                  {bestPackage?.hotspot_gb && (
                    <p className="text-[11px] font-semibold text-indigo-900">
                      📶 {t('cfg_hotspot_total', { gb: bestPackage.hotspot_gb })}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-600">{t('cfg_single_install_note')}</p>
                </div>
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <label id="cfg-volume-label" className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                      {t('cfg_step2_volume' as any) || '2. Tägliches Highspeed-Volumen'}
                    </label>
                    <span className="text-[10px] text-slate-500">{t('cfg_renew_daily' as any) || 'Renews every day'}</span>
                  </div>

                  {gbOptions.length === 0 ? (
                    <p className="text-xs text-slate-400">Keine spezifischen Optionen verfügbar.</p>
                  ) : (
                    <div role="radiogroup" aria-labelledby="cfg-volume-label" className="flex flex-wrap gap-1.5">
                      {gbOptions.map((gb) => (
                        <button
                          key={gb}
                          type="button"
                          role="radio"
                          aria-checked={!activeFixedPackage && selectedGb === gb}
                          onClick={() => {
                            setSelectedFixedCode(null);
                            setSelectedGb(gb);
                          }}
                          className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border px-3.5 py-2 font-extrabold text-xs transition-all cursor-pointer ${
                            !activeFixedPackage && selectedGb === gb
                              ? 'border-brand-600 bg-brand-600 text-white shadow-xs ring-2 ring-brand-600 ring-offset-1'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'
                          }`}
                        >
                          {formatGb(gb)} / {t('cfg_day')}
                        </button>
                      ))}
                    </div>
                  )}

                  {fixedDurationPackages.length > 0 && (
                    <div className="pt-3 mt-2 border-t border-slate-100 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-violet-800">{t('cfg_fixed_10mbps_title')}</span>
                        <span className="text-[10px] font-semibold text-violet-600">{t('card_speed_10mbps')}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {fixedDurationPackages.map((pkg) => {
                          const isSelected = activeFixedPackage?.package_code === pkg.package_code;
                          return (
                            <button
                              key={pkg.package_code}
                              type="button"
                              onClick={() => setSelectedFixedCode(pkg.package_code)}
                              className={`min-h-[44px] inline-flex flex-col items-center justify-center rounded-xl border px-3 py-1 transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-violet-600 bg-violet-600 text-white shadow-xs ring-2 ring-violet-300'
                                  : 'border-violet-200 bg-violet-50/50 text-violet-900 hover:border-violet-400'
                              }`}
                            >
                              <span className="text-xs font-extrabold leading-tight">{formatDaysWithUnit(pkg.validity_days, locale)}</span>
                              <span className={`text-[10px] font-semibold ${isSelected ? 'text-violet-100' : 'text-violet-700'}`}>
                                {formatCurrencyEuro(pkg.sale_price_eur, locale)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. Duration Controls (only for configurable DayPass plans) */}
                {!activeFixedPackage && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                    <DaySlider
                      days={days}
                      onChange={setDays}
                      tiers={currentPriceTable?.tiers}
                      currentDiscountPct={discountPct}
                    />
                  </div>
                )}
              </>
            )}

            {/* Turkey Regulatory Notice in Main Content */}
            {selectedCountryData.code === 'TR' && (
              <div className="rounded-2xl border border-amber-200/90 bg-amber-50/80 p-4 text-xs text-amber-950 flex items-start gap-2.5 shadow-2xs">
                <span className="text-base shrink-0 mt-0.5" aria-hidden="true">ℹ️</span>
                <div className="leading-relaxed">
                  <span className="font-bold block mb-0.5">{isDe ? 'Rechtlicher Hinweis für die Türkei:' : 'Notice for Turkey:'}</span>
                  <span>{isDe
                    ? 'Ausländische Geräte können in der Türkei bis zu 120 Tage ohne behördliche IMEI-Registrierung genutzt werden. Unsere Prepaid-eSIMs sind reine Datentarife und erfordern keine Registrierung.'
                    : 'Foreign devices can be used in Turkey for up to 120 days without IMEI registration. Our prepaid eSIMs are data-only and require no local registration.'}</span>
                </div>
              </div>
            )}

          </div>

          {/* ── RIGHT COLUMN: High-Converting Crisp Live Price Card (5 Cols) ── */}
          <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-3">
            <div data-testid="unlimited-configurator-card" className="rounded-2xl border-2 border-brand-200 bg-white p-5 shadow-lg relative overflow-hidden">
              <div className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-brand-500 via-sky-400 to-indigo-500" />

              {/* Crisp Selected Specs Header */}
              <div className="flex items-center gap-3 pb-3 border-b border-slate-100 min-h-[60px]">
                <CountryFlag countryCode={selectedCountryData.code} countryName={localizedCountry} size={32} className="shrink-0 rounded-md shadow-xs" />
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold text-slate-900 text-base leading-tight truncate">
                    {bestPackage?.location_codes && bestPackage.location_codes.length > 1
                      ? `${localizedCountry} · ${formatCountriesWithUnit(bestPackage.location_codes.length, locale)}`
                      : localizedCountry}
                  </h4>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1 min-h-[34px] sm:min-h-[18px]">
                    {tariffType === 'unlimited_real' ? (
                      <span className="inline-flex items-center gap-1 font-bold text-indigo-800"><RealUnlimitedIcon size={14} className="text-amber-500" /> Real Unlimited</span>
                    ) : tariffType === 'unlimited_eco' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700"><EcoIcon size={14} /> Eco</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-semibold text-violet-700"><BoltIcon size={14} className="text-violet-600" /> Pro</span>
                    )} · <span className="font-bold text-slate-700">
                      {isRealMode
                        ? t('card_speed_real')
                        : activeFixedPackage
                          ? t('card_speed_10mbps')
                          : (selectedGb ? `${formatGb(selectedGb)} ${t('unit_per_day')}` : '–')}
                    </span> · <span>{formatDaysWithUnit(effectiveDays, locale)}</span>
                  </p>
                </div>
              </div>

              {/* Network Specs & Features Chips */}
              <div className="py-3 border-b border-slate-100 space-y-2 min-h-[64px]">
                {ops.length > 0 && (
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span className="flex items-center gap-1"><NetworkIcon size={12} className="text-slate-400" /> {t('cfg_network' as any) || (isStandaloneRoute ? 'Network:' : 'Mobilfunknetz:')}</span>
                    <span className="font-bold text-slate-800 truncate max-w-[150px]">{ops.map((o) => o.name).join(' · ')}</span>
                  </div>
                )}

                <div className="flex flex-wrap gap-1 pt-1 min-h-[26px]">
                  {specialFeatures.map((feat) => (
                    <span
                      key={feat.id}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${feat.cls}`}
                    >
                      <span>{feat.icon}</span>
                      <span>{t(feat.badgeKey as any)}</span>
                    </span>
                  ))}
                  {bestPackage && (() => {
                    const reload = getReloadabilityInfo(bestPackage);
                    return (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          reload.isReloadable
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-50 text-slate-600 border-slate-200'
                        }`}
                      >
                        <ShieldIcon size={11} className={reload.isReloadable ? 'text-emerald-600 shrink-0' : 'text-slate-400 shrink-0'} />
                        <span>{t(reload.badgeKey as any)}</span>
                      </span>
                    );
                  })()}
                </div>
              </div>

                {/* Price & Per-Day Rate */}
                <div data-testid="price-box" className="py-3 space-y-2 border-b border-slate-100">
                  <div className="flex items-start justify-between min-h-[46px]">
                    <div className="flex flex-col gap-1 min-h-[42px] justify-center">
                      <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-none">
                        {t('cfg_total' as any) || (isStandaloneRoute ? 'Total Price' : 'Gesamtpreis')}
                      </span>
                      <div className="h-[22px] flex items-center gap-1.5 flex-wrap">
                        {promoBadge && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-xs font-black text-white shadow-xs whitespace-nowrap">
                            {promoBadge}
                          </span>
                        )}
                        {hasDiscount && discountPct > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-xs font-bold text-emerald-700 whitespace-nowrap">
                            {t('cfg_tier_discount_badge' as any, { pct: formatPercent(discountPct, locale, { negative: true }) }) || `Staffelrabatt ${formatPercent(discountPct, locale, { negative: true })}`}
                          </span>
                        ) : !promoBadge ? (
                          <span className="inline-flex items-center px-2 py-0.5 text-xs border border-transparent opacity-0 pointer-events-none select-none" aria-hidden="true" />
                        ) : null}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {promoRefPrice && promoRefPrice > (promoFinalPrice ?? 0) && (
                        <span className="text-[11px] text-slate-400 line-through font-medium leading-none block mb-1">
                          statt {formatCurrencyEuro(promoRefPrice, locale)}
                        </span>
                      )}
                      <p className="text-2xl font-black text-slate-900 tracking-tight leading-tight whitespace-nowrap">
                        {promoFinalPrice !== null && promoFinalPrice > 0 ? formatCurrencyEuro(promoFinalPrice, locale) : '–'}
                      </p>
                      {promoPerDayDisplay !== null && promoPerDayDisplay > 0 && (
                        <span
                          aria-label={`${formatCurrencyEuro(promoPerDayDisplay, locale)} ${t('unit_per_day')}`}
                          className="text-[11px] text-slate-500 font-semibold block mt-0.5 whitespace-nowrap"
                        >
                          ({formatCurrencyEuro(promoPerDayDisplay, locale)} {t('unit_per_day')})
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Subtotal & Savings breakdown: reserved layout slot so height is 100% frozen */}
                  <div className="space-y-0.5 text-xs text-slate-500 h-[42px] min-h-[42px] flex flex-col justify-center">
                    {promoFinalPrice !== null && finalPrice !== null && promoFinalPrice < finalPrice ? (
                      <>
                        <div className="truncate text-xs">
                          {formatCurrencyEuro(finalPrice, locale)} {promoBadge} = <strong className="text-slate-900">{formatCurrencyEuro(promoFinalPrice, locale)}</strong>
                        </div>
                        <div className="font-semibold text-rose-600 text-[13px] truncate">
                          {t('cfg_you_save' as any, { saved: formatCurrencyEuro(Math.max(0, Math.round((finalPrice - promoFinalPrice) * 100) / 100), locale) }) || (isDe ? `Du sparst ${formatCurrencyEuro(Math.max(0, Math.round((finalPrice - promoFinalPrice) * 100) / 100), locale)} mit Aktion!` : `You save ${formatCurrencyEuro(Math.max(0, Math.round((finalPrice - promoFinalPrice) * 100) / 100), locale)} with promo!`)}
                        </div>
                      </>
                    ) : hasDiscount && subtotalBeforeDiscount !== null && frontPricePerDay > 0 && discountPct > 0 && finalPrice !== null && finalPrice > 0 ? (
                      <>
                        <div className="truncate text-xs">
                          {days} × {formatCurrencyEuro(frontPricePerDay, locale)} = {formatCurrencyEuro(subtotalBeforeDiscount, locale)} {formatPercent(discountPct, locale, { negative: true })} = {formatCurrencyEuro(finalPrice!, locale)}
                        </div>
                        <div className="font-semibold text-emerald-800 text-[13px] truncate">
                          {t('cfg_you_save' as any, { saved: formatCurrencyEuro(savedEur, locale) }) || (isDe ? `Du sparst ${formatCurrencyEuro(savedEur, locale)}` : `You save ${formatCurrencyEuro(savedEur, locale)}`)}
                        </div>
                      </>
                    ) : isFixedSelection && finalPrice !== null && finalPrice > 0 ? (
                      <>
                        <div className="truncate text-xs">
                          {formatDaysWithUnit(effectiveDays, locale)} · {isRealMode ? t('card_speed_real') : t('card_speed_10mbps')}
                          {bestPackage?.hotspot_gb ? ` · ${t('cfg_hotspot_total', { gb: bestPackage.hotspot_gb })}` : ''}
                        </div>
                        <div className="font-semibold text-indigo-800 text-[13px] truncate">
                          {t('cfg_single_install_note')}
                        </div>
                      </>
                    ) : frontPricePerDay > 0 && finalPrice !== null && finalPrice > 0 ? (
                      <>
                        <div className="truncate text-xs">
                          {effectiveDays} × {formatCurrencyEuro(frontPricePerDay, locale)} = {formatCurrencyEuro(finalPrice!, locale)}
                        </div>
                        <div className="font-semibold text-slate-600 text-[13px] truncate">
                          {t('cfg_standard_rate' as any) || (isDe ? 'Regulärer Tagespreis' : 'Regular daily rate')}
                        </div>
                      </>
                    ) : (
                      <div className="truncate text-xs text-slate-400">
                        –
                      </div>
                    )}
                  </div>

                  {/* Better Deal Recommendation or Next Tier Discount Hint: strictly preserved height on DayPass plans only */}
                  {!isFixedSelection && (() => {
                    const nextTier = (currentPriceTable?.tiers || []).find((tier) => tier.minDays > days && tier.discountPct > discountPct);

                    return (
                      <div className="h-[96px] min-h-[96px] max-h-[96px] flex items-center justify-center" role="status" aria-live="polite">
                        {betterDealDays && betterDealPriceEur !== undefined && finalPrice !== null ? (() => {
                          const effBetterPrice = (activePromo && activePromo.discount_basis_points > 0)
                            ? calculatePromoPriceCents(Math.round(betterDealPriceEur * 100), activePromo.discount_basis_points, activePromo.rounding_strategy).promoCents / 100
                            : betterDealPriceEur;
                          const currentEffPrice = promoFinalPrice ?? finalPrice;
                          const diffDays = betterDealDays - days;
                          const diffCents = Math.round((effBetterPrice - currentEffPrice) * 100);
                          const diff = diffCents / 100;
                          const absDiff = Math.abs(diff);
                          const formattedDiffAmount = formatCurrencyEuro(absDiff, locale);
                          const suffix = getPluralKeySuffix(diffDays, locale);

                          let diffText = '';
                          if (diff < 0) {
                            diffText = t((`cfg_better_deal_diff_less${suffix}`) as any, { days: diffDays, price: formattedDiffAmount });
                          } else if (diff === 0) {
                            diffText = t((`cfg_better_deal_diff_same${suffix}`) as any, { days: diffDays });
                          } else {
                            diffText = t((`cfg_better_deal_diff_more${suffix}`) as any, { days: diffDays, price: formattedDiffAmount });
                          }

                          const tipTitle = t((`cfg_duration_better_deal${getPluralKeySuffix(betterDealDays, locale)}`) as any, {
                            price: formatCurrencyEuro(effBetterPrice, locale),
                            days: betterDealDays,
                            diff: diffText,
                          });

                          const btnText = t((`cfg_duration_better_deal_btn${getPluralKeySuffix(betterDealDays, locale)}`) as any, {
                            days: betterDealDays,
                          });

                          return (
                            <div className="w-full h-full text-left rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[13px] text-amber-950 flex flex-col justify-between gap-1 shadow-2xs">
                              <span className="font-medium [text-wrap:pretty] leading-tight">
                                💡 {tipTitle}
                              </span>
                              <div className="flex justify-end pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => setDays(betterDealDays)}
                                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-[13px] font-bold text-amber-950 bg-amber-100/90 hover:bg-amber-200 border border-amber-300 rounded-lg px-2.5 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 underline cursor-pointer"
                                >
                                  {btnText}
                                </button>
                              </div>
                            </div>
                          );
                        })() : nextTier ? (() => {
                          const nextTierBtnText = (locale === 'cs' && nextTier.minDays >= 2 && nextTier.minDays <= 4)
                            ? `Změnit na ${nextTier.minDays} dny →`
                            : (t('cfg_next_tier_btn' as any, { days: nextTier.minDays }) || (isDe ? `Auf ${nextTier.minDays} Tage wechseln →` : `Switch to ${nextTier.minDays} days →`));

                          return (
                            <div className="w-full h-full text-left rounded-xl bg-amber-50/70 border border-amber-200/80 p-2.5 text-[13px] text-amber-950 flex flex-col justify-between gap-1 shadow-2xs">
                              <span className="font-medium [text-wrap:pretty] leading-tight flex items-center gap-1.5">
                                <span>🏷️</span>
                                <span>{t('cfg_next_tier_hint' as any, { days: nextTier.minDays, pct: formatPercent(nextTier.discountPct, locale, { negative: true }) }) || `Ab ${nextTier.minDays} Tagen ${formatPercent(nextTier.discountPct, locale, { negative: true })}`}</span>
                              </span>
                              <div className="flex justify-end pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => setDays(nextTier.minDays)}
                                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-[13px] font-bold text-amber-950 bg-amber-100/90 hover:bg-amber-200 border border-amber-300 rounded-lg px-2.5 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 underline cursor-pointer"
                                >
                                  {nextTierBtnText}
                                </button>
                              </div>
                            </div>
                          );
                        })() : discountPct > 0 ? (
                          <div className="w-full h-full text-left rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-2.5 text-[13px] text-emerald-950 flex flex-col justify-center gap-1 shadow-2xs">
                            <span className="font-semibold [text-wrap:pretty] leading-tight flex items-center gap-1.5">
                              <span>✓</span>
                              <span>{t('cfg_max_tier_hint' as any, { pct: formatPercent(discountPct, locale, { negative: true }) }) || `Maximaler Staffelrabatt (${formatPercent(discountPct, locale, { negative: true })}) aktiv`}</span>
                            </span>
                          </div>
                        ) : null}
                      </div>
                    );
                  })()}
                </div>

              {/* Action Buttons */}
              <div data-testid="action-container" className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (!syntheticTariff) return;
                    addItem(syntheticTariff, 1, isFixedSelection ? undefined : { periodDays: effectiveDays });
                    setAdded(true);
                    setTimeout(() => setAdded(false), 1500);
                  }}
                  disabled={!syntheticTariff}
                  className="w-full flex items-center justify-center gap-2 rounded-xl border border-brand-200 bg-brand-50 py-3 text-xs font-extrabold text-brand-700 hover:bg-brand-100 active:scale-[0.98] disabled:opacity-50 transition-all cursor-pointer"
                >
                  {added ? t('cfg_added') : t('cfg_add_cart')}
                </button>
                <button
                  type="button"
                  onClick={() => syntheticTariff && setCheckoutTariff(syntheticTariff)}
                  disabled={!syntheticTariff}
                  className="w-full btn-primary active:scale-[0.98] shadow-md"
                >
                  {t('cfg_buy_now')}{promoFinalPrice !== null ? ` · ${formatCurrencyEuro(promoFinalPrice, locale)}` : ''}
                </button>
              </div>

            </div>
          </div>

        </div>
      )}

      {/* ── Mobile Floating Bottom Sticky Bar ── */}
      {syntheticTariff && promoFinalPrice !== null && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 p-3.5 shadow-2xl flex items-center justify-between gap-3">
          <div>
            <span className="text-[10px] uppercase font-bold text-slate-500 block">{t('cfg_total' as any) || (isStandaloneRoute ? 'Total' : 'Gesamt')} ({formatDaysWithUnit(effectiveDays, locale)})</span>
            <div className="flex items-baseline gap-1.5">
              {promoRefPrice && promoRefPrice > promoFinalPrice && (
                <span className="text-xs text-slate-400 line-through font-medium">
                  statt {formatCurrencyEuro(promoRefPrice, locale)}
                </span>
              )}
              <Price eur={promoFinalPrice} className="text-lg font-black text-slate-900" />
              {promoBadge && (
                <span className="rounded bg-rose-600 px-1 py-0.5 text-[10px] font-black text-white">
                  {promoBadge}
                </span>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                addItem(syntheticTariff, 1, isFixedSelection ? undefined : { periodDays: effectiveDays });
                setAdded(true);
                setTimeout(() => setAdded(false), 1500);
              }}
              className="h-12 rounded-xl border border-brand-200 bg-brand-50 px-3.5 text-xs font-bold text-brand-700 cursor-pointer"
            >
              {added ? t('cfg_added') : t('cfg_add_cart')}
            </button>
            <button
              type="button"
              onClick={() => setCheckoutTariff(syntheticTariff)}
              className="btn-primary h-12 px-5 text-sm font-extrabold shadow-sm active:scale-[0.98]"
            >
              {t('cfg_buy_now')}
            </button>
          </div>
        </div>
      )}

      {/* Checkout modal */}
      {checkoutTariff && (
        <CheckoutModal
          tariff={checkoutTariff}
          orderType="new_esim"
          days={isFixedSelection ? undefined : effectiveDays}
          onClose={() => setCheckoutTariff(null)}
        />
      )}
    </div>
  );
}
