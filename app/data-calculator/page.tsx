import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n/server';
import { buildAlternates, BASE_URL, getOgLocale, getOgLocaleAlternates } from '@/lib/seo';
import { CalculatorTeaser } from '@/components/calculator/CalculatorTeaser';
import { CalculatorLazyHost } from '@/components/calculator/CalculatorLazyHost';
import { formatCalcNumber, formatCalcPercent } from '@/lib/calculator/format';
import { USAGE_RATES } from '@/lib/calculator/usage-catalog';

export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getServerLocale();
  const t = getServerT(locale);
  const title = t('page_title' as any);
  const description = t('page_description' as any);
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const canonicalUrl = `${BASE_URL}${prefix}/data-calculator`;

  return {
    title: { absolute: title },
    description,
    alternates: buildAlternates(locale, {
      dePath: 'data-calculator',
      enPath: 'data-calculator',
    }),
    openGraph: {
      type: 'website',
      locale: getOgLocale(locale),
      alternateLocale: getOgLocaleAlternates(locale),
      title,
      description,
      url: canonicalUrl,
    },
  };
}

export default async function DataCalculatorPage() {
  const locale = await getServerLocale();
  const t = getServerT(locale);
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const pageUrl = `${BASE_URL}${prefix}/data-calculator`;
  const homeUrl = `${BASE_URL}${prefix || '/'}`;

  const h1 = t('page_h1' as any);
  const metaDesc = t('page_description' as any);
  const pct20 = formatCalcPercent(20, locale);

  const usageRows = [
    {
      label: t('calc_table_messaging' as any),
      value: t('calc_unit_per_msg' as any, {
        mb: formatCalcNumber(USAGE_RATES.messageMb, locale, 2),
      }),
    },
    {
      label: t('calc_table_web' as any),
      value: t('calc_unit_per_page' as any, {
        mb: formatCalcNumber(USAGE_RATES.webPageMb, locale, 1),
      }),
    },
    {
      label: t('calc_extra_navigation' as any),
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.navigationMbPerHour, locale, 0),
      }),
    },
    {
      label: t('calc_extra_music' as any),
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.musicMbPerHour, locale, 0),
      }),
    },
    {
      label: `${t('calc_extra_video' as any)} (${t('calc_video_low' as any)})`,
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.videoMbPerHour.low, locale, 0),
      }),
    },
    {
      label: t('calc_extra_videocalls' as any),
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.videocallMbPerHour, locale, 0),
      }),
    },
    {
      label: `${t('calc_extra_video' as any)} (${t('calc_video_auto' as any)})`,
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.videoMbPerHour.auto, locale, 0),
      }),
    },
    {
      label: t('calc_extra_social' as any),
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.socialMbPerHour, locale, 0),
      }),
    },
    {
      label: `${t('calc_extra_video' as any)} (${t('calc_video_high' as any)})`,
      value: t('calc_unit_per_hour' as any, {
        mb: formatCalcNumber(USAGE_RATES.videoMbPerHour.high, locale, 0),
      }),
    },
    {
      label: t('calc_table_bg' as any),
      value: `+${pct20}`,
    },
  ];

  const faqs = [
    { q: t('calc_faq_q1' as any), a: t('calc_faq_a1' as any), topupLink: false },
    { q: t('calc_faq_q2' as any), a: t('calc_faq_a2' as any), topupLink: false },
    { q: t('calc_faq_q3' as any), a: t('calc_faq_a3' as any), topupLink: false },
    { q: t('calc_faq_q4' as any), a: t('calc_faq_a4' as any), topupLink: false },
    { q: t('calc_faq_q5' as any), a: t('calc_faq_a5' as any), topupLink: true },
    { q: t('calc_faq_q6' as any), a: t('calc_faq_a6' as any), topupLink: false },
  ];

  // JSON-LD: WebApplication (strictly NO ratings, NO prices), BreadcrumbList, FAQPage
  const webAppJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: h1,
    description: metaDesc,
    url: pageUrl,
    inLanguage: locale,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'All',
    browserRequirements: 'Requires JavaScript',
    publisher: {
      '@type': 'Organization',
      name: 'PureSim',
      url: BASE_URL,
    },
  };

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    inLanguage: locale,
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: t('nav_home' as any),
        item: homeUrl,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: h1,
        item: pageUrl,
      },
    ],
  };

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: f.a,
      },
    })),
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(webAppJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />

      <div className="mx-auto max-w-6xl px-4 py-8 md:py-12">
        {/* Breadcrumb */}
        <nav aria-label={t('aria_breadcrumb' as any)} className="mb-4 text-xs text-[#475569]">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link href={prefix || '/'} className="hover:text-[#2563eb] hover:underline">
                {t('nav_home' as any)}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="font-semibold text-[#0f172a]">
              {h1}
            </li>
          </ol>
        </nav>

        {/* Page H1 */}
        <header className="mb-6">
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#0f172a] leading-tight">
            {h1}
          </h1>
          <p className="mt-2 text-base text-[#475569] max-w-2xl">
            {t('page_description' as any)}
          </p>
        </header>

        {/* Interactive Data Calculator (SSR Teaser + Lazy Island) */}
        <section aria-label={h1} className="mb-12">
          <CalculatorLazyHost
            isStandalonePage
            teaser={<CalculatorTeaser locale={locale} isStandalonePage />}
          />
        </section>

        {/* Explanatory Text (300–500 words, server-rendered) */}
        <section className="mb-12 rounded-[20px] border border-[#e2e8f0] bg-white p-6 md:p-8">
          <h2 className="text-2xl font-bold text-[#0f172a] mb-4">
            {t('calc_page_guide_title' as any)}
          </h2>
          <div className="space-y-4 text-sm sm:text-base text-[#334155] leading-relaxed">
            <p>{t('calc_page_intro_p1' as any)}</p>
            <p>{t('calc_page_intro_p2' as any)}</p>
            <p>{t('calc_page_intro_p3' as any)}</p>
            <p>{t('calc_page_intro_p4' as any)}</p>
          </div>

          {/* Practical Wi-Fi Tip */}
          <div className="mt-6 rounded-xl border border-[#2563eb]/20 bg-[#eff6ff] p-4 flex items-start gap-3">
            <svg className="h-5 w-5 text-[#2563eb] shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <p className="text-sm font-medium text-[#0f172a]">
              {t('calc_page_tip' as any)}
            </p>
          </div>
        </section>

        {/* Consumption Table */}
        <section id="how-we-calculate" className="mb-12 rounded-[20px] border border-[#e2e8f0] bg-white p-6 md:p-8 scroll-mt-20">
          <h2 className="text-2xl font-bold text-[#0f172a] mb-2">
            {t('calc_page_table_title' as any)}
          </h2>
          <p className="text-sm text-[#475569] mb-5">
            {t('calc_page_table_sub' as any)}
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#e2e8f0] text-xs font-bold uppercase tracking-wide text-[#475569]">
                  <th className="py-3 pr-4">{t('calc_table_col_activity' as any)}</th>
                  <th className="py-3 pl-4 text-right">{t('calc_table_col_estimate' as any)}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e2e8f0]">
                {usageRows.map((row) => (
                  <tr key={row.label}>
                    <td className="py-3 pr-4 font-medium text-[#0f172a]">{row.label}</td>
                    <td className="py-3 pl-4 text-right font-semibold text-[#334155] whitespace-nowrap">
                      {row.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-4 text-xs text-[#475569]">
            {t('calc_page_sources' as any)}
          </p>
        </section>

        {/* Visible FAQ Section */}
        <section className="rounded-[20px] border border-[#e2e8f0] bg-white p-6 md:p-8">
          <h2 className="text-2xl font-bold text-[#0f172a] mb-6">
            {t('calc_faq_title' as any)}
          </h2>
          <div className="divide-y divide-[#e2e8f0]">
            {faqs.map((item) => (
              <div key={item.q} className="py-4 first:pt-0 last:pb-0">
                <h3 className="text-base font-bold text-[#0f172a] leading-snug">
                  {item.q}
                </h3>
                <p className="mt-2 text-sm text-[#334155] leading-relaxed">
                  {item.a}
                  {item.topupLink && (
                    <>
                      {' '}
                      <Link
                        href={`${prefix}/topup`}
                        className="font-semibold text-[#2563eb] underline underline-offset-2 hover:opacity-80"
                      >
                        {t('nav_topup' as any)} →
                      </Link>
                    </>
                  )}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
