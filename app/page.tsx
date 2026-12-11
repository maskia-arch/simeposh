import type { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import { HomePageClient } from '@/components/HomePageClient';
import { CalculatorTeaser } from '@/components/calculator/CalculatorTeaser';
import { CalculatorLazyHost } from '@/components/calculator/CalculatorLazyHost';
import { getServerLocale, getServerT } from '@/lib/i18n/server';
import { query } from '@/lib/db';
import { buildAlternates, getOgLocale, getOgLocaleAlternates } from '@/lib/seo';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getServerLocale();
  const t = getServerT(locale);

  const title = t('meta_home_title' as any) || (locale === 'de'
    ? 'PureSim – Günstige eSIMs weltweit'
    : 'PureSim – Affordable Global eSIMs');

  const description = t('meta_home_desc' as any) || (locale === 'de'
    ? 'Kaufe in der Regel sofort einsatzbereite eSIMs für über 200 Reiseziele weltweit. Günstige Tarife, einfache Aktivierung per QR-Code.'
    : 'Buy ready-to-use eSIMs for 200+ destinations worldwide. Affordable plans, easy QR code setup, no roaming fees.');

  return {
    title,
    description,
    openGraph: {
      type: 'website',
      locale: getOgLocale(locale),
      alternateLocale: getOgLocaleAlternates(locale),
      title,
      description,
    },
    alternates: buildAlternates(locale),
  };
}

export const revalidate = 600;

const HOME_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface FeaturedDestinationRow {
  country_code: string;
  country_name: string;
  flag_emoji: string | null;
  min_price_eur: number;
  location_codes: string[] | null;
  region: string | null;
}

let featuredCache: { data: FeaturedDestinationRow[]; timestamp: number } | null = null;
let featuredInFlight: Promise<FeaturedDestinationRow[]> | null = null;

async function getFeaturedDestinations(): Promise<FeaturedDestinationRow[]> {
  const now = Date.now();
  if (featuredCache && now - featuredCache.timestamp < HOME_CACHE_TTL_MS) {
    return featuredCache.data;
  }
  if (featuredInFlight) {
    return featuredInFlight;
  }

  featuredInFlight = (async () => {
    try {
      const { rows } = await query<{
        country_code: string;
        country_name: string;
        flag_emoji: string | null;
        min_price_eur: string | number;
        location_codes: string[] | null;
        region: string | null;
        sales_count: number;
      }>(`
        WITH country_agg AS (
          SELECT DISTINCT ON (country_code)
            country_code,
            country_name,
            flag_emoji,
            COALESCE(sale_price_eur, 999) AS min_price_eur,
            location_codes,
            region
          FROM public.tariffs
          WHERE is_active = true AND country_code IS NOT NULL
          ORDER BY country_code, COALESCE(sale_price_eur, 999) ASC, id ASC
        ),
        sales_90d AS (
          SELECT t.country_code, COUNT(*)::int AS sales_count
          FROM public.orders o
          JOIN public.tariffs t ON t.id = o.tariff_id
          WHERE o.status IN ('completed', 'paid', 'provisioning')
            AND o.created_at >= NOW() - INTERVAL '90 days'
            AND t.country_code IS NOT NULL
          GROUP BY t.country_code
        )
        SELECT
          c.country_code,
          c.country_name,
          c.flag_emoji,
          c.min_price_eur,
          c.location_codes,
          c.region,
          COALESCE(s.sales_count, 0)::int AS sales_count
        FROM country_agg c
        LEFT JOIN sales_90d s ON s.country_code = c.country_code
        ORDER BY COALESCE(s.sales_count, 0) DESC, c.country_code ASC
      `);

      const countryMap = new Map<string, FeaturedDestinationRow>();
      const popularCountryCodes: string[] = [];

      for (const r of rows) {
        if (!r.country_code) continue;
        const entry: FeaturedDestinationRow = {
          country_code: r.country_code,
          country_name: r.country_name,
          flag_emoji: r.flag_emoji,
          min_price_eur: Number(r.min_price_eur) || 999,
          location_codes: r.location_codes,
          region: r.region,
        };
        countryMap.set(r.country_code, entry);
        if ((Number(r.sales_count) || 0) > 0) {
          popularCountryCodes.push(r.country_code);
        }
      }

      const featuredDestinations: FeaturedDestinationRow[] = [];
      const addedCodes = new Set<string>();

      for (const code of popularCountryCodes) {
        const dest = countryMap.get(code);
        if (dest) {
          featuredDestinations.push(dest);
          addedCodes.add(code);
        }
      }

      if (featuredDestinations.length < 8) {
        const fallbackCodes = ['DE', 'AT', 'CH', 'TR', 'IT', 'ES', 'FR', 'GB', 'US', 'TH', 'EG', 'GR'];
        for (const code of fallbackCodes) {
          if (!addedCodes.has(code)) {
            const dest = countryMap.get(code);
            if (dest) {
              featuredDestinations.push(dest);
              addedCodes.add(code);
              if (featuredDestinations.length >= 8) break;
            }
          }
        }
      }

      if (featuredDestinations.length < 8) {
        for (const dest of Array.from(countryMap.values())) {
          if (!addedCodes.has(dest.country_code)) {
            featuredDestinations.push(dest);
            addedCodes.add(dest.country_code);
            if (featuredDestinations.length >= 8) break;
          }
        }
      }

      const result = featuredDestinations.slice(0, 8);
      if (result.length > 0) {
        featuredCache = { data: result, timestamp: Date.now() };
      }
      return result.length > 0 ? result : (featuredCache?.data ?? []);
    } catch (err) {
      console.error('[getFeaturedDestinations] Error:', err);
      return featuredCache?.data ?? [];
    } finally {
      featuredInFlight = null;
    }
  })();

  return featuredInFlight;
}

type BlogHomeData = { featuredGuide: any | null; latestNews: any[] };
const blogHomeCache = new Map<string, { data: BlogHomeData; timestamp: number }>();
const blogHomeInFlight = new Map<string, Promise<BlogHomeData>>();

async function getBlogPosts(locale: string): Promise<BlogHomeData> {
  const now = Date.now();
  const cached = blogHomeCache.get(locale);
  if (cached && now - cached.timestamp < HOME_CACHE_TTL_MS) {
    return cached.data;
  }
  const existing = blogHomeInFlight.get(locale);
  if (existing) {
    return existing;
  }

  const p = (async (): Promise<BlogHomeData> => {
    try {
      const supabase = await createClient();
      const nowIso = new Date().toISOString();

      // Fetch latest published guide & latest 2 news in parallel
      const [{ data: guidePosts }, { data: newsPosts }] = (await Promise.all([
        supabase
          .from('posts')
          .select('id, title, slug, excerpt, category, featured_image, published_at, created_at, post_translations(locale, title, slug, excerpt)')
          .eq('is_published', true)
          .eq('status', 'approved')
          .eq('category', 'guide')
          .or(`published_at.is.null,published_at.lte.${nowIso}`)
          .order('published_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false })
          .limit(1),
        supabase
          .from('posts')
          .select('id, title, slug, excerpt, category, featured_image, published_at, created_at, post_translations(locale, title, slug, excerpt)')
          .eq('is_published', true)
          .eq('status', 'approved')
          .eq('category', 'news')
          .or(`published_at.is.null,published_at.lte.${nowIso}`)
          .order('published_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false })
          .limit(2),
      ])) as any;

      const mapPost = (post: any) => {
        if (!post) return null;
        const translation = post.post_translations?.find((tr: any) => tr.locale === locale);
        return {
          id: post.id,
          title: translation?.title || post.title,
          slug: translation?.slug || post.slug,
          excerpt: translation?.excerpt || post.excerpt,
          category: post.category,
          featured_image: post.featured_image || null,
          published_at: post.published_at || null,
          created_at: post.created_at || null,
        };
      };

      const data: BlogHomeData = {
        featuredGuide: mapPost(guidePosts?.[0]) || null,
        latestNews: (newsPosts ?? []).map(mapPost).filter(Boolean),
      };
      blogHomeCache.set(locale, { data, timestamp: Date.now() });
      return data;
    } catch (err) {
      console.error('[getBlogPosts] Error:', err);
      return cached?.data ?? { featuredGuide: null, latestNews: [] };
    } finally {
      blogHomeInFlight.delete(locale);
    }
  })();

  blogHomeInFlight.set(locale, p);
  return p;
}

type FeedbackStats = { averageRating: number; totalCount: number; recentReviews: any[] };
let feedbackStatsCache: { data: FeedbackStats; timestamp: number } | null = null;
let feedbackStatsInFlight: Promise<FeedbackStats> | null = null;

async function getFeedbackStats(): Promise<FeedbackStats> {
  const now = Date.now();
  if (feedbackStatsCache && now - feedbackStatsCache.timestamp < HOME_CACHE_TTL_MS) {
    return feedbackStatsCache.data;
  }
  if (feedbackStatsInFlight) {
    return feedbackStatsInFlight;
  }

  feedbackStatsInFlight = (async (): Promise<FeedbackStats> => {
    try {
      const [aggRes, recentRes] = await Promise.all([
        query<{ total_count: number; avg_rating: number }>(
          'SELECT COUNT(*)::int AS total_count, COALESCE(ROUND(AVG(rating)::numeric, 1), 5.0)::float AS avg_rating FROM public.feedbacks'
        ),
        query(
          `SELECT id, rating, comment, display_name, is_verified, source, created_at
           FROM public.feedbacks
           WHERE comment IS NOT NULL AND LENGTH(TRIM(comment)) > 10
           ORDER BY created_at DESC
           LIMIT 3`
        ),
      ]);

      const totalCount = Number(aggRes.rows[0]?.total_count) || 0;
      const averageRating = totalCount > 0 ? Number(aggRes.rows[0]?.avg_rating) || 5.0 : 5.0;
      const data: FeedbackStats = {
        averageRating,
        totalCount,
        recentReviews: recentRes.rows ?? [],
      };
      feedbackStatsCache = { data, timestamp: Date.now() };
      return data;
    } catch (err) {
      console.error('[getFeedbackStats] Error:', err);
      return feedbackStatsCache?.data ?? { averageRating: 5.0, totalCount: 0, recentReviews: [] };
    } finally {
      feedbackStatsInFlight = null;
    }
  })();

  return feedbackStatsInFlight;
}

export default async function HomePage() {
  const locale = await getServerLocale();
  const [popularDestinations, blogData, feedbackStats] = await Promise.all([
    getFeaturedDestinations(),
    getBlogPosts(locale),
    getFeedbackStats(),
  ]);

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://puresim.net';

  const webSiteJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'PureSim',
    alternateName: ['PureSim eSIM', 'puresim.net'],
    url: baseUrl,
  };

  const organizationJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'PureSim',
    url: baseUrl,
    logo: `${baseUrl}/logo.png`,
    sameAs: ['https://t.me/PureSim'],
    contactPoint: {
      '@type': 'ContactPoint',
      url: 'https://t.me/autoacts',
      contactType: 'customer support',
    },
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(webSiteJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationJsonLd) }}
      />
      <HomePageClient
        popularDestinations={popularDestinations}
        featuredGuide={blogData.featuredGuide}
        latestNews={blogData.latestNews}
        averageRating={feedbackStats.averageRating}
        totalCount={feedbackStats.totalCount}
        recentReviews={feedbackStats.recentReviews}
        calculatorSection={
          <CalculatorLazyHost teaser={<CalculatorTeaser locale={locale} />} />
        }
      />
    </>
  );
}
