/**
 * Public API: GET / HEAD /api/calculator/offers?dest=DE&days=7&locale=de
 *
 * Returns strictly whitelisted public tariff offers for the Data Calculator.
 * - Single destination per request, active codes only.
 * - Days must be an integer 1..180.
 * - Rate limited to 60 requests / minute / IP.
 * - Only GET and HEAD allowed.
 * - Cache-Control respects promotion boundaries (never caches past promo start/end).
 */

import { NextResponse, type NextRequest } from 'next/server';
import { isValidLocale, type LocaleCode } from '@/lib/i18n/config';
import { MAX_DAYS, MIN_DAYS } from '@/lib/calculator/usage-catalog';
import {
  checkCalculatorRateLimit,
  getCalculatorOffers,
  isValidActiveDestCode,
} from '@/lib/calculator/offers-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for') ||
    ''
  );
}

function noStoreJson(body: Record<string, unknown>, status: number, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function handleRead(request: NextRequest, isHead: boolean): Promise<NextResponse> {
  const clientIp = getClientIp(request);
  const rl = checkCalculatorRateLimit(clientIp);
  if (!rl.allowed) {
    return new NextResponse(isHead ? null : JSON.stringify({ error: 'Too many requests' }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfter || 60),
      },
    });
  }

  const { searchParams } = request.nextUrl;

  // Reject multi-destination requests (e.g. ?dest=DE&dest=FR or ?dest=DE,FR)
  const allDests = searchParams.getAll('dest');
  if (allDests.length !== 1) {
    return noStoreJson({ error: 'Invalid dest parameter' }, 400);
  }
  const destRaw = allDests[0].trim().toUpperCase();
  if (!destRaw || destRaw.includes(',') || !isValidActiveDestCode(destRaw)) {
    return noStoreJson({ error: 'Unknown or inactive destination' }, 400);
  }

  // Validate days strictly as integer in [1, 180]
  const daysRaw = searchParams.get('days');
  if (!daysRaw || !/^\d+$/.test(daysRaw.trim())) {
    return noStoreJson({ error: 'Invalid days parameter' }, 400);
  }
  const days = Number.parseInt(daysRaw.trim(), 10);
  if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
    return noStoreJson({ error: `Days must be an integer between ${MIN_DAYS} and ${MAX_DAYS}` }, 400);
  }

  // Validate locale (defaults to 'de')
  const localeRaw = searchParams.get('locale');
  let locale: LocaleCode = 'de';
  if (localeRaw !== null && localeRaw.trim() !== '') {
    const cleanLoc = localeRaw.trim().toLowerCase();
    if (!isValidLocale(cleanLoc)) {
      return noStoreJson({ error: 'Invalid locale parameter' }, 400);
    }
    locale = cleanLoc;
  }

  try {
    const result = await getCalculatorOffers({ dest: destRaw, days, locale });
    if (!result) {
      return noStoreJson({ error: 'Destination not found' }, 404);
    }

    const cacheHeader =
      result.sMaxAge > 0
        ? `public, s-maxage=${result.sMaxAge}, stale-while-revalidate=${result.staleWhileRevalidate}`
        : 'no-store';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheHeader,
    };

    if (isHead) {
      return new NextResponse(null, { status: 200, headers });
    }

    return NextResponse.json(result.payload, { status: 200, headers });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Service unavailable';
    console.error('[api/calculator/offers] Error:', msg);
    return noStoreJson({ error: 'Failed to load offers' }, 500);
  }
}

export async function GET(request: NextRequest) {
  return handleRead(request, false);
}

export async function HEAD(request: NextRequest) {
  return handleRead(request, true);
}

function methodNotAllowed() {
  return new NextResponse(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json',
      Allow: 'GET, HEAD',
      'Cache-Control': 'no-store',
    },
  });
}

export async function POST() {
  return methodNotAllowed();
}
export async function PUT() {
  return methodNotAllowed();
}
export async function PATCH() {
  return methodNotAllowed();
}
export async function DELETE() {
  return methodNotAllowed();
}
