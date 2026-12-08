import { MetadataRoute } from 'next';

export const revalidate = 3600;

export default function robots(): MetadataRoute.Robots {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://puresim.net';
  
  return {
    rules: [
      {
        userAgent: '*',
        allow: [
          '/',
          '/ai',
          '/llms.txt',
          '/api/destinations',
          '/api/topup/packages',
        ],
        disallow: [
          '/s/',
          '/*/s/',
          '/t/',
          '/*/t/',
          '/dashboard',
          '/*/dashboard',
          '/checkout',
          '/*/checkout',
          '/cart',
          '/order',
          '/success',
          '/api/',
        ],
      },
      {
        userAgent: [
          'SemrushBot',
          'AhrefsBot',
          'MJ12bot',
          'DotBot',
          'PetalBot',
          'Scrapy',
          'coccocbot',
        ],
        disallow: '/',
      }
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
