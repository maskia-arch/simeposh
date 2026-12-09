import { NextRequest, NextResponse } from 'next/server';
import { createClient, createServiceClient } from '@/lib/supabase/server';
import { verifyJwt } from '@/lib/auth/jwt';
import { isUuid } from '@/lib/utils';
import {
  checkEsimEndpointRateLimit,
  PRIVATE_NO_STORE_HEADERS,
  verifySameOriginCsrf,
} from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_TOKEN_RE = /^[a-zA-Z0-9_-]{16,128}$/;

function neutralNotFound() {
  return NextResponse.json(
    { error: 'Not found' },
    { status: 404, headers: PRIVATE_NO_STORE_HEADERS }
  );
}

export async function POST(request: NextRequest) {
  try {
    if (!verifySameOriginCsrf(request)) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    const body = await request.json().catch(() => ({}));
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : null;
    const setupToken = typeof body.setupToken === 'string' ? body.setupToken.trim() : null;

    if (!orderId && !setupToken) {
      return NextResponse.json(
        { error: 'Missing parameters' },
        { status: 400, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    const rl = checkEsimEndpointRateLimit(
      request,
      `reveal:${(setupToken || orderId || '').slice(-8)}`,
      { ipLimit: 40, resourceLimit: 20, windowMs: 60_000 }
    );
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

    const service = createServiceClient();

    // 1. Setup token lookup (used on the dedicated setup page /s/[token])
    if (setupToken) {
      if (!VALID_TOKEN_RE.test(setupToken)) {
        return neutralNotFound();
      }
      const { data: order } = await service
        .from('orders')
        .select('id, iccid, status')
        .eq('setup_token', setupToken)
        .in('status', ['completed', 'paid', 'provisioning'])
        .maybeSingle();

      if (order && order.iccid) {
        return NextResponse.json(
          { iccid: order.iccid },
          { headers: PRIVATE_NO_STORE_HEADERS }
        );
      }
      return neutralNotFound();
    }

    // 2. Authenticated user session lookup (used in dashboard, order details, topup)
    if (orderId && isUuid(orderId)) {
      const supabase = await createClient();
      let { data: { user } } = await supabase.auth.getUser();

      if (!user) {
        const cookieHeader = request.headers.get('cookie') || '';
        const match = cookieHeader.match(/(^|;)\s*session_token\s*=\s*([^;]+)/);
        if (match) {
          const decoded = await verifyJwt(match[2]);
          if (decoded && decoded.id) {
            user = { id: decoded.id } as any;
          }
        }
      }

      if (!user || !user.id) {
        return neutralNotFound();
      }

      const { data: order } = await service
        .from('orders')
        .select('id, iccid, user_id, status')
        .eq('id', orderId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (!order || !order.iccid) {
        return neutralNotFound();
      }

      return NextResponse.json(
        { iccid: order.iccid },
        { headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    return neutralNotFound();
  } catch (err: any) {
    console.error('[reveal-iccid] Error:', err);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }
}
