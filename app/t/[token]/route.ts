import { NextRequest, NextResponse } from 'next/server';
import { SUPPORTED_LOCALES } from '@/lib/i18n/config';
import {
  USAGE_CTX_COOKIE_NAME,
  USAGE_CTX_TTL_SECONDS,
  USAGE_ERR_COOKIE_NAME,
  createUsageContextCookieValue,
  resolveUsageToken,
} from '@/lib/usage-token';
import { checkEsimEndpointRateLimit } from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_LOCALE_SET = new Set<string>(SUPPORTED_LOCALES.map((l) => l.code));

export async function GET(
  req: NextRequest,
  context: { params: { token: string } }
) {
  const rawToken = context.params?.token || '';
  const rl = checkEsimEndpointRateLimit(req, `t:${rawToken.slice(-4)}`, {
    ipLimit: 40,
    resourceLimit: 20,
    windowMs: 60_000,
  });

  if (!rl.allowed) {
    return new NextResponse('Too Many Requests', {
      status: 429,
      headers: {
        'Retry-After': String(rl.retryAfterSeconds),
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const proto = (req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', '') || 'https')
    .split(',')[0]
    .trim();
  const host = (req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host)
    .split(',')[0]
    .trim();
  const origin = `${proto}://${host}`;
  const isSecure = proto === 'https';

  const resolved = await resolveUsageToken(rawToken);

  if (!resolved) {
    const res = NextResponse.redirect(`${origin}/topup`, { status: 302 });
    res.headers.set('Cache-Control', 'private, no-store');
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    res.headers.set('Referrer-Policy', 'no-referrer');
    res.cookies.delete(USAGE_CTX_COOKIE_NAME);
    res.cookies.set(USAGE_ERR_COOKIE_NAME, 'expired', {
      httpOnly: false,
      sameSite: 'lax',
      secure: isSecure,
      path: '/',
      maxAge: 120,
    });
    return res;
  }

  const loc = VALID_LOCALE_SET.has(resolved.locale) ? resolved.locale : 'de';
  const topupPath = loc === 'de' ? '/topup' : `/${loc}/topup`;
  const cookieVal = createUsageContextCookieValue({
    orderId: resolved.orderId,
    esimTranNo: resolved.esimTranNo,
    tokenHash: resolved.tokenHash,
  });

  const res = NextResponse.redirect(`${origin}${topupPath}`, { status: 302 });
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  res.headers.set('Referrer-Policy', 'no-referrer');
  res.cookies.delete(USAGE_ERR_COOKIE_NAME);
  res.cookies.set(USAGE_CTX_COOKIE_NAME, cookieVal, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure,
    path: '/',
    maxAge: USAGE_CTX_TTL_SECONDS,
  });

  return res;
}
