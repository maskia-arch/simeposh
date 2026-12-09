import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/utils';
import { getEsimOverviewUrl } from '@/lib/url';
import { checkEsimEndpointRateLimit, PRIVATE_NO_STORE_HEADERS } from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseOrderIds(raw: any): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim());
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^"|"$/g, ''));
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim());
      return [String(parsed).trim()];
    } catch {
      return [trimmed];
    }
  }
  return [String(raw).trim()];
}

const VALID_STATUSES = ['completed', 'paid', 'provisioning'];
const VALID_TOKEN_RE = /^[a-zA-Z0-9_-]{16,128}$/;

function pickOrder(orders: any[] | null): any {
  if (!orders || orders.length === 0) return null;
  const deliveredNew = orders.find((o) => VALID_STATUSES.includes(o.status) && o.order_type !== 'top_up' && o.setup_token);
  if (deliveredNew) return deliveredNew;
  const delivered = orders.find((o) => VALID_STATUSES.includes(o.status) && o.setup_token);
  return delivered || null;
}

/**
 * Legacy redirect: /{invoiceId}/{iccid} -> https://esim.puresim.net/s/{setup_token}
 *
 * Security:
 *  - Requires BOTH invoiceId (matching setup_token, crypto_sessions.id, checkout_ref, or orders.id)
 *    AND matching iccid on the same order. Bare ICCID guessing with an arbitrary prefix is rejected (404).
 *  - Always resolves target URL via getEsimOverviewUrl() so internal container bindings (0.0.0.0:4444)
 *    can NEVER leak into Location headers.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ invoiceId: string; iccid: string }> }
) {
  const { invoiceId, iccid } = await params;
  const cleanInvoiceId = (invoiceId || '').trim();
  const cleanIccid = (iccid || '').trim();

  if (!cleanInvoiceId || !cleanIccid || !/^[0-9]{10,25}$/.test(cleanIccid)) {
    return new NextResponse('Not Found', {
      status: 404,
      headers: { ...PRIVATE_NO_STORE_HEADERS, 'X-Robots-Tag': 'noindex, nofollow' },
    });
  }

  const rl = checkEsimEndpointRateLimit(request, `legacy-setup:${cleanIccid.slice(-6)}`, {
    ipLimit: 40,
    resourceLimit: 20,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return new NextResponse('Too Many Requests', {
      status: 429,
      headers: {
        ...PRIVATE_NO_STORE_HEADERS,
        'Retry-After': String(rl.retryAfterSeconds),
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const db = createServiceClient();
  let matchingOrder: any = null;

  // 0. Look up via setup_token + iccid (matches existing Admin Dashboard legacy links)
  if (!matchingOrder && VALID_TOKEN_RE.test(cleanInvoiceId)) {
    try {
      const { data: orders } = await db
        .from('orders')
        .select('id, setup_token, status, order_type')
        .eq('setup_token', cleanInvoiceId)
        .eq('iccid', cleanIccid);
      matchingOrder = pickOrder(orders);
    } catch (err) {
      console.error('[DirectSetupRedirect] setup_token lookup error:', err);
    }
  }

  // 1. Look up via crypto session (invoiceId == crypto_sessions.id) + iccid
  if (!matchingOrder && isUuid(cleanInvoiceId)) {
    try {
      const { data: session } = await db
        .from('crypto_sessions')
        .select('order_ids')
        .eq('id', cleanInvoiceId)
        .maybeSingle();

      if (session && session.order_ids) {
        const orderIds = parseOrderIds(session.order_ids).filter(isUuid);
        if (orderIds.length > 0) {
          const { data: orders } = await db
            .from('orders')
            .select('id, setup_token, status, order_type')
            .in('id', orderIds)
            .eq('iccid', cleanIccid);
          matchingOrder = pickOrder(orders);
        }
      }
    } catch (err) {
      console.error('[DirectSetupRedirect] Session lookup error:', err);
    }
  }

  // 2. Look up via checkout_ref + iccid
  if (!matchingOrder) {
    try {
      const { data: orders } = await db
        .from('orders')
        .select('id, setup_token, status, order_type')
        .eq('checkout_ref', cleanInvoiceId)
        .eq('iccid', cleanIccid);
      matchingOrder = pickOrder(orders);
    } catch (err) {
      console.error('[DirectSetupRedirect] Checkout ref lookup error:', err);
    }
  }

  // 3. Look up via order ID directly (invoiceId == orders.id) + iccid
  if (!matchingOrder && isUuid(cleanInvoiceId)) {
    try {
      const { data: orders } = await db
        .from('orders')
        .select('id, setup_token, status, order_type')
        .eq('id', cleanInvoiceId)
        .eq('iccid', cleanIccid);
      matchingOrder = pickOrder(orders);
    } catch (err) {
      console.error('[DirectSetupRedirect] Order ID lookup error:', err);
    }
  }

  if (!matchingOrder || !matchingOrder.setup_token) {
    return new NextResponse('Not Found', {
      status: 404,
      headers: { ...PRIVATE_NO_STORE_HEADERS, 'X-Robots-Tag': 'noindex, nofollow' },
    });
  }

  // 301 Permanent Redirect to canonical opaque setup URL on https://esim.puresim.net/s/{token}
  const targetUrl = getEsimOverviewUrl(matchingOrder.setup_token);
  const response = NextResponse.redirect(targetUrl, 301);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
