import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { createClient } from '@/lib/supabase/server';
import { loadPersistedEsimByOrderId } from '@/lib/esim-profiles';
import { buildShortUsageUrl, ensureUsageTokenForOrder } from '@/lib/usage-token';
import {
  PRIVATE_NO_STORE_HEADERS,
  checkEsimEndpointRateLimit,
  verifySameOriginCsrf,
} from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function neutralNotFound() {
  return NextResponse.json(
    { error: 'Not found' },
    { status: 404, headers: PRIVATE_NO_STORE_HEADERS }
  );
}

/**
 * POST /api/esims/[id]/sms-alerts
 * Body: { enabled: boolean, setupToken?: string, orderRef?: string }
 *
 * Allowed strictly for:
 *  - Logged-in buyer owning the order, OR
 *  - Holder of the existing order delivery token (setupToken or checkout_ref/orderId orderRef).
 * Explicitly forbidden via bare ICCID or /t/{token} short-link cookie!
 * Rejected after expiredTime.
 */
export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
) {
  if (!verifySameOriginCsrf(req)) {
    return NextResponse.json(
      { error: 'Forbidden' },
      { status: 403, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }

  const orderId = (context.params?.id || '').trim();
  const rl = checkEsimEndpointRateLimit(req, `sms:${orderId.slice(-8)}`, {
    ipLimit: 60,
    resourceLimit: 25,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests', retryAfterSeconds: rl.retryAfterSeconds },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          'Retry-After': String(rl.retryAfterSeconds),
        },
      }
    );
  }

  if (!UUID_RE.test(orderId)) {
    return neutralNotFound();
  }

  let body: { enabled?: unknown; setupToken?: string; orderRef?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON' },
      { status: 400, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }

  if (typeof body.enabled !== 'boolean') {
    return NextResponse.json(
      { error: 'Invalid enabled value' },
      { status: 400, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }

  let loggedInUserId: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    loggedInUserId = user?.id ?? null;
  } catch {
    loggedInUserId = null;
  }

  const row = await loadPersistedEsimByOrderId(orderId);
  if (!row) {
    return neutralNotFound();
  }

  const isOwner = Boolean(loggedInUserId && row.userId && loggedInUserId === row.userId);
  const setupToken = typeof body.setupToken === 'string' ? body.setupToken.trim() : '';
  const orderRef = typeof body.orderRef === 'string' ? body.orderRef.trim() : '';
  const hasSetupToken = Boolean(setupToken && row.setupToken && setupToken === row.setupToken);

  let hasOrderRef = false;
  if (orderRef && UUID_RE.test(orderRef)) {
    if (orderRef === row.orderId || (row.checkoutRef && orderRef === row.checkoutRef)) {
      hasOrderRef = true;
    } else {
      // Check if orderRef is the crypto_session.id containing this order
      const sessRes = await query<{ id: string }>(
        `SELECT id FROM public.crypto_sessions WHERE id = $1 AND $2::uuid = ANY(order_ids) LIMIT 1`,
        [orderRef, row.orderId]
      );
      hasOrderRef = sessRes.rows.length > 0;
    }
  }

  if (!isOwner && !hasSetupToken && !hasOrderRef) {
    return neutralNotFound();
  }

  // Server-side guard: cannot toggle after expiredTime
  if (row.expiredTime && new Date(row.expiredTime).getTime() <= Date.now()) {
    return NextResponse.json(
      { error: 'expired' },
      { status: 409, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }

  await query(
    `UPDATE public.orders SET usage_sms_enabled = $2, updated_at = now() WHERE id = $1`,
    [row.orderId, body.enabled]
  );

  if (row.esimTranNo) {
    await query(
      `UPDATE public.esim_profiles SET usage_sms_enabled = $2, updated_at = now() WHERE esim_tran_no = $1`,
      [row.esimTranNo, body.enabled]
    );
  }

  let usageCheckUrl: string | null = null;
  if (body.enabled && row.esimTranNo) {
    try {
      const tok = await ensureUsageTokenForOrder({
        orderId: row.orderId,
        esimTranNo: row.esimTranNo,
        expiredTime: row.expiredTime,
      });
      usageCheckUrl = buildShortUsageUrl(tok.token);
    } catch {
      usageCheckUrl = null;
    }
  }

  return NextResponse.json(
    {
      orderId: row.orderId,
      enabled: body.enabled,
      usageCheckUrl,
    },
    { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
  );
}
