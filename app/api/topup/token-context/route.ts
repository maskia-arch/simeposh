import { NextRequest, NextResponse } from 'next/server';
import { loadPersistedEsimByOrderId, maskIccidShort } from '@/lib/esim-profiles';
import {
  USAGE_CTX_COOKIE_NAME,
  USAGE_ERR_COOKIE_NAME,
  verifyUsageContextCookieValue,
} from '@/lib/usage-token';
import { PRIVATE_NO_STORE_HEADERS } from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Returns the active short-link token context stored in the httpOnly cookie
 * set by /t/{token}, without ever exposing raw tokens or unmasked ICCIDs.
 */
export async function GET(req: NextRequest) {
  const errCookie = req.cookies.get(USAGE_ERR_COOKIE_NAME)?.value;
  if (errCookie === 'expired') {
    const res = NextResponse.json(
      { active: false, expired: true },
      { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
    );
    res.cookies.delete(USAGE_ERR_COOKIE_NAME);
    return res;
  }

  const rawCtx = req.cookies.get(USAGE_CTX_COOKIE_NAME)?.value;
  const ctx = verifyUsageContextCookieValue(rawCtx);
  if (!ctx) {
    return NextResponse.json(
      { active: false, expired: false },
      { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }

  const row = await loadPersistedEsimByOrderId(ctx.orderId);
  if (!row || row.esimTranNo !== ctx.esimTranNo) {
    const res = NextResponse.json(
      { active: false, expired: true },
      { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
    );
    res.cookies.delete(USAGE_CTX_COOKIE_NAME);
    return res;
  }

  return NextResponse.json(
    {
      active: true,
      expired: false,
      orderId: row.orderId,
      iccidMasked: maskIccidShort(row.iccid),
      plan: row.planName || '',
      country: row.countryName || row.countryCode || '',
    },
    { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
  );
}
