import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { createClient } from '@/lib/supabase/server';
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
 * POST /api/orders/[id]/sms-alerts-bulk
 * Toggles usage_sms_enabled for ALL non-expired eSIMs belonging to an order group
 * (matched by checkout_ref, crypto_sessions.id, or order.id).
 * Body: { enabled: boolean, setupToken?: string, orderRef?: string }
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

  const refId = (context.params?.id || '').trim();
  const rl = checkEsimEndpointRateLimit(req, `smsbulk:${refId.slice(-8)}`, {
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

  if (!UUID_RE.test(refId)) {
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

  // Locate sibling eSIM orders belonging to this checkout_ref, crypto_session, or orderId
  const sessRes = await query<{ order_ids: string[] }>(
    `SELECT order_ids FROM public.crypto_sessions WHERE id = $1 LIMIT 1`,
    [refId]
  );

  let ordersRes;
  if (sessRes.rows[0]?.order_ids?.length) {
    ordersRes = await query<any>(
      `SELECT o.id, o.user_id, o.checkout_ref, o.setup_token, o.esim_tran_no,
              COALESCE(ep.expired_time, o.esim_expired_at) AS expired_time
       FROM public.orders o
       LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
       WHERE o.id = ANY($1::uuid[]) AND o.order_type = 'new_esim'`,
      [sessRes.rows[0].order_ids]
    );
  } else {
    ordersRes = await query<any>(
      `SELECT o.id, o.user_id, o.checkout_ref, o.setup_token, o.esim_tran_no,
              COALESCE(ep.expired_time, o.esim_expired_at) AS expired_time
       FROM public.orders o
       LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
       WHERE o.order_type = 'new_esim'
         AND (
           o.checkout_ref = $1
           OR o.id = $1::uuid
           OR o.checkout_ref = (SELECT checkout_ref FROM public.orders WHERE id = $1::uuid AND checkout_ref IS NOT NULL LIMIT 1)
         )`,
      [refId]
    );
  }

  const rows = ordersRes.rows;
  if (rows.length === 0) {
    return neutralNotFound();
  }

  const setupToken = typeof body.setupToken === 'string' ? body.setupToken.trim() : '';
  const orderRef = typeof body.orderRef === 'string' ? body.orderRef.trim() : '';

  const isOwner = Boolean(loggedInUserId && rows.every((r: any) => r.user_id === loggedInUserId));
  const hasSetupToken = Boolean(setupToken && rows.some((r: any) => r.setup_token === setupToken));
  const hasOrderRef = Boolean(
    orderRef &&
    UUID_RE.test(orderRef) &&
    (orderRef === refId || rows.some((r: any) => r.id === orderRef || r.checkout_ref === orderRef))
  );

  if (!isOwner && !hasSetupToken && !hasOrderRef) {
    return neutralNotFound();
  }

  const nowMs = Date.now();
  const updatedOrderIds: string[] = [];
  const skippedExpiredIds: string[] = [];
  const usageCheckUrls: Record<string, string | null> = {};

  for (const r of rows) {
    const expMs = r.expired_time ? new Date(r.expired_time).getTime() : null;
    if (expMs !== null && !Number.isNaN(expMs) && expMs <= nowMs) {
      skippedExpiredIds.push(r.id);
      continue;
    }

    await query(
      `UPDATE public.orders SET usage_sms_enabled = $2, updated_at = now() WHERE id = $1`,
      [r.id, body.enabled]
    );
    if (r.esim_tran_no) {
      await query(
        `UPDATE public.esim_profiles SET usage_sms_enabled = $2, updated_at = now() WHERE esim_tran_no = $1`,
        [r.esim_tran_no, body.enabled]
      );
    }
    updatedOrderIds.push(r.id);

    if (body.enabled && r.esim_tran_no) {
      try {
        const tok = await ensureUsageTokenForOrder({
          orderId: r.id,
          esimTranNo: r.esim_tran_no,
          expiredTime: r.expired_time,
        });
        usageCheckUrls[r.id] = buildShortUsageUrl(tok.token);
      } catch {
        usageCheckUrls[r.id] = null;
      }
    } else {
      usageCheckUrls[r.id] = null;
    }
  }

  return NextResponse.json(
    {
      enabled: body.enabled,
      updatedOrderIds,
      skippedExpiredIds,
      usageCheckUrls,
    },
    { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
  );
}
