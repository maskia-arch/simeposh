/**
 * Pure Server Component teaser / skeleton for the Data Calculator.
 *
 * Zero client JavaScript. Reserves identical height per breakpoint to
 * `<CalculatorIsland />` so CLS = 0 when the interactive island hydrates.
 */

import Link from 'next/link';
import type { LocaleCode } from '@/lib/i18n/config';
import { getServerT } from '@/lib/i18n/server';
import { formatDaysWithUnit } from '@/lib/i18n/plural';
import { DAY_PRESETS } from '@/lib/calculator/usage-catalog';
import { formatCalcNumber, formatCalcPercent } from '@/lib/calculator/format';

export interface CalculatorTeaserProps {
  locale: LocaleCode;
  isStandalonePage?: boolean;
}

export function CalculatorTeaser({ locale, isStandalonePage = false }: CalculatorTeaserProps) {
  const t = getServerT(locale);
  const prefix = locale === 'de' ? '' : `/${locale}`;

  // Default estimate for 7 days, Normal (mid): 6.2 GB
  const defaultGbFormatted = formatCalcNumber(6.2, locale, 1);
  const defaultDaysLabel = locale === 'fi' ? '7 päivän' : formatDaysWithUnit(7, locale);
  const pctLabel = formatCalcPercent(20, locale);

  return (
    <div
      data-calculator-teaser="true"
      className="rounded-[20px] border border-[#e2e8f0] bg-white p-5 sm:p-6 md:p-8 shadow-sm min-h-[760px] lg:min-h-[540px]"
    >
      {/* Header */}
      <div className="mb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold text-[#0f172a] leading-tight">
            {t('calc_title' as any)}
          </h2>
          <p className="mt-1 text-sm text-[#475569]">{t('calc_sub' as any)}</p>
        </div>
        {!isStandalonePage && (
          <Link
            href={`${prefix}/data-calculator`}
            prefetch={false}
            className="inline-flex items-center gap-1 text-sm font-medium text-[#2563eb] hover:underline min-h-[44px] shrink-0"
          >
            <span>{t('calc_page_link' as any)}</span>
            <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </Link>
        )}
      </div>

      {/* Main 2-column grid matching CalculatorIsland */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Left: 3 input groups + collapsed extra trigger */}
        <div className="lg:col-span-7 space-y-5">
          {/* 1. Destination */}
          <div>
            <span className="block text-sm font-semibold text-[#0f172a] mb-2">
              {t('calc_dest' as any)}
            </span>
            <button
              type="button"
              data-calc-action="focus-dest"
              className="w-full h-12 rounded-xl border border-[#e2e8f0] bg-white px-4 flex items-center justify-between gap-3 text-left text-sm text-[#475569] hover:border-[#2563eb] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <svg className="h-5 w-5 text-[#475569] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 100-18 9 9 0 000 18z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 010 18M12 3a13.5 13.5 0 000 18" />
                </svg>
                <span className="truncate">{t('calc_dest_placeholder' as any)}</span>
              </span>
              <svg className="h-4 w-4 text-[#475569] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {/* 2. Duration chips */}
          <div>
            <span className="block text-sm font-semibold text-[#0f172a] mb-2">
              {t('calc_days' as any)}
            </span>
            <div className="flex flex-wrap gap-2">
              {DAY_PRESETS.map((d) => {
                const isDefault = d === 7;
                return (
                  <button
                    key={d}
                    type="button"
                    data-calc-action={`days:${d}`}
                    className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-semibold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                      isDefault
                        ? 'border-2 border-[#2563eb] bg-[#eff6ff] text-[#0f172a]'
                        : 'border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2563eb]'
                    }`}
                  >
                    {isDefault && (
                      <svg className="h-4 w-4 text-[#2563eb] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                    <span>{formatDaysWithUnit(d, locale)}</span>
                  </button>
                );
              })}
              <button
                type="button"
                data-calc-action="days:other"
                className="min-h-[44px] rounded-xl px-4 py-2 text-sm font-semibold border border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2563eb] transition-colors inline-flex items-center cursor-pointer"
              >
                {t('calc_days_other' as any)}
              </button>
            </div>
          </div>

          {/* 3. Usage Profile */}
          <div>
            <span className="block text-sm font-semibold text-[#0f172a] mb-2">
              {t('calc_profile' as any)}
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-stretch">
              {(
                [
                  { id: 'low', label: t('calc_low' as any), desc: t('calc_low_desc' as any) },
                  { id: 'mid', label: t('calc_mid' as any), desc: t('calc_mid_desc' as any) },
                  { id: 'high', label: t('calc_high' as any), desc: t('calc_high_desc' as any) },
                ] as const
              ).map((opt) => {
                const isSelected = opt.id === 'mid';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-calc-action={`profile:${opt.id}`}
                    className={`min-h-[68px] sm:min-h-0 h-full rounded-xl p-3.5 text-left border transition-colors flex sm:flex-col items-center sm:items-start gap-2.5 sm:gap-1.5 cursor-pointer ${
                      isSelected
                        ? 'border-2 border-[#2563eb] bg-[#eff6ff]'
                        : 'border-[#e2e8f0] bg-white hover:border-[#2563eb]'
                    }`}
                  >
                    <span className="flex items-center gap-2 shrink-0 sm:w-full">
                      <span
                        aria-hidden="true"
                        className={`h-4 w-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          isSelected ? 'border-[#2563eb]' : 'border-slate-300'
                        }`}
                      >
                        {isSelected && <span className="h-2 w-2 rounded-full bg-[#2563eb]" />}
                      </span>
                      <span className="text-sm font-bold text-[#0f172a]">{opt.label}</span>
                    </span>
                    <span className="text-xs text-[#475569] leading-snug">{opt.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Collapsed extra trigger */}
          <div className="pt-2 border-t border-[#e2e8f0]">
            <button
              type="button"
              data-calc-action="toggle-more"
              className="min-h-[44px] w-full flex items-center justify-between gap-2 text-sm font-semibold text-[#334155] hover:text-[#0f172a] cursor-pointer"
            >
              <span>{t('calc_more' as any)}</span>
              <svg className="h-4 w-4 text-[#475569] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>
        </div>

        {/* Right: Result panel with fixed minimum height */}
        <div className="lg:col-span-5 rounded-2xl border border-[#e2e8f0] bg-[#eff6ff]/40 p-5 min-h-[380px] flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-baseline gap-2.5">
              <p className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#0f172a] whitespace-nowrap">
                {t('calc_result' as any, { gb: defaultGbFormatted })}
              </p>
              <span className="inline-flex items-center rounded-full bg-[#fef3c7] border border-[#f59e0b]/30 px-2.5 py-0.5 text-xs font-semibold text-[#92400e]">
                {t('calc_estimate' as any)}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[#475569]">
              {t('calc_result_note' as any, { days: defaultDaysLabel, pct: pctLabel })}
            </p>

            {/* Reserved card slot matching CalculatorIsland height exactly */}
            <div className="mt-4 min-h-[208px]">
              <div className="min-h-[208px] rounded-2xl border-2 border-dashed border-[#e2e8f0] bg-white p-5 flex flex-col items-center justify-center text-center gap-3">
                <p className="text-sm font-medium text-[#475569] max-w-xs">
                  {t('calc_no_dest' as any)}
                </p>
                <button
                  type="button"
                  data-calc-action="focus-dest"
                  className="min-h-[44px] rounded-xl border border-[#2563eb] text-[#2563eb] px-4 py-2 text-sm font-semibold hover:bg-[#eff6ff] transition-colors cursor-pointer"
                >
                  {t('calc_dest_placeholder' as any)}
                </button>
              </div>
            </div>

            {/* Matching secondary action row height */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="min-h-[44px] inline-flex items-center text-sm font-medium text-[#475569] underline underline-offset-2">
                {t('calc_how' as any)}
              </span>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#e2e8f0]">
            <p className="text-xs text-[#475569] leading-relaxed">
              {t('calc_disclaimer' as any)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
