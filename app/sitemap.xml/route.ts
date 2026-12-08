import { SUPPORTED_LOCALES } from '@/lib/i18n/config';
import { BASE_URL } from '@/lib/seo';

export const dynamic = 'force-dynamic';
export const revalidate = 3600;

function buildSitemapIndexXml(): string {
  const lastmod = new Date().toISOString();
  const entries = SUPPORTED_LOCALES.map(
    (l) => `  <sitemap>\n    <loc>${BASE_URL}/sitemap/${l.code}.xml</loc>\n    <lastmod>${lastmod}</lastmod>\n  </sitemap>`
  ).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</sitemapindex>`;
}

const XML_HEADERS = {
  'Content-Type': 'application/xml; charset=utf-8',
  'Cache-Control': 'public, max-age=3600, s-maxage=3600',
};

export async function GET() {
  return new Response(buildSitemapIndexXml(), {
    status: 200,
    headers: XML_HEADERS,
  });
}

export async function HEAD() {
  return new Response(null, {
    status: 200,
    headers: XML_HEADERS,
  });
}
