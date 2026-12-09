import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { createClient } from '@/lib/supabase/server';
import {
  derivePublicEsimStatus,
  isUnlimitedPlan,
  loadPersistedEsimByOrderId,
  maskIccidShort,
  syncSingleEsimUsageFromProvider,
} from '@/lib/esim-profiles';
import { USAGE_CTX_COOKIE_NAME, verifyUsageContextCookieValue } from '@/lib/usage-token';
import { PRIVATE_NO_STORE_HEADERS, checkEsimEndpointRateLimit } from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SERVER_CACHE_TTL_MS = 15 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;
const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function neutralNotFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404, headers: PRIVATE_NO_STORE_HEADERS });
}

/**
 * Legacy /api/esim/usage endpoint — hardened for Update 2:
 * - Bare ?iccid=... is strictly rejected (404) so unauthenticated ICCID probes never leak usage.
 * - Requires either valid setupToken (used by /s/[token] setup page), logged-in owner (orderId),
 *   or valid /t/{token} httpOnly cookie.
 * - Uses esimTranNo + POST /esim/usage/query with 15-min server cache, 5-min manual refresh cooldown,
 *   never fakes 0% or 100% on provider error, and returns Cache-Control: private, no-store.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const setupToken = searchParams.get('setupToken')?.trim() || '';
    const orderIdParam = searchParams.get('orderId')?.trim() || '';
    const wantRefresh = searchParams.get('refresh') === '1';

    const rl = checkEsimEndpointRateLimit(
      request,
      `legacy-usage:${(setupToken || orderIdParam).slice(-8)}`,
      { ipLimit: 60, resourceLimit: 25, windowMs: 60_000 }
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

    let resolvedOrderId: string | null = null;
    let isAuthorized = false;

    if (setupToken) {
      if (!/^[a-zA-Z0-9_-]{16,128}$/.test(setupToken)) {
        return neutralNotFound();
      }
      const res = await query<{ id: string }>(
        `SELECT id FROM public.orders
         WHERE setup_token = $1
           AND order_type = 'new_esim'
           AND status IN ('completed', 'paid', 'provisioning')
         LIMIT 1`,
        [setupToken]
      );
      if (res.rows[0]?.id) {
        resolvedOrderId = res.rows[0].id;
        isAuthorized = true;
      }
    } else if (orderIdParam && UUID_RE.test(orderIdParam)) {
      let loggedInUserId: string | null = null;
      try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        loggedInUserId = user?.id ?? null;
      } catch {
        loggedInUserId = null;
      }
      const cookieCtx = verifyUsageContextCookieValue(request.cookies.get(USAGE_CTX_COOKIE_NAME)?.value);
      const rowCheck = await loadPersistedEsimByOrderId(orderIdParam);
      if (rowCheck) {
        const isOwner = Boolean(loggedInUserId && rowCheck.userId && loggedInUserId === rowCheck.userId);
        const isTokenOk = Boolean(
          cookieCtx && cookieCtx.orderId === rowCheck.orderId && rowCheck.esimTranNo && cookieCtx.esimTranNo === rowCheck.esimTranNo
        );
        if (isOwner || isTokenOk) {
          resolvedOrderId = rowCheck.orderId;
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized || !resolvedOrderId) {
      return neutralNotFound();
    }

    const row = await loadPersistedEsimByOrderId(resolvedOrderId);
    if (!row) return neutralNotFound();

    const nowMs = Date.now();
    if (wantRefresh && row.usageLastRefreshAt) {
      const lastRefMs = new Date(row.usageLastRefreshAt).getTime();
      if (!Number.isNaN(lastRefMs) && nowMs - lastRefMs < REFRESH_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((REFRESH_COOLDOWN_MS - (nowMs - lastRefMs)) / 1000));
        return NextResponse.json(
          {
            error: 'refresh_cooldown',
            retryAfterSeconds,
            refreshLockedUntil: new Date(lastRefMs + REFRESH_COOLDOWN_MS).toISOString(),
          },
          {
            status: 429,
            headers: {
              ...PRIVATE_NO_STORE_HEADERS,
              'Retry-After': String(retryAfterSeconds),
            },
          }
        );
      }
    }

    const cachedMs = row.usageCachedAt ? new Date(row.usageCachedAt).getTime() : 0;
    const cacheFresh = cachedMs > 0 && nowMs - cachedMs < SERVER_CACHE_TTL_MS;
    let current = row;
    let apiError = false;

    if (wantRefresh || !cacheFresh) {
      const syncRes = await syncSingleEsimUsageFromProvider(row, { markManualRefresh: wantRefresh });
      if (syncRes.ok) {
        current = syncRes.row;
      } else {
        apiError = true;
      }
    }

    const isUnl = isUnlimitedPlan(current.dataType, current.tariffType);
    const totalBytes = apiError ? null : current.totalVolumeBytes;
    const usedBytes = apiError ? null : current.dataUsedBytes;
    const remainingBytes =
      apiError
        ? null
        : totalBytes !== null && usedBytes !== null
          ? Math.max(0, totalBytes - usedBytes)
          : current.dataRemainingBytes !== null
            ? Math.max(0, current.dataRemainingBytes)
            : null;

    const status = derivePublicEsimStatus({
      providerStatus: current.esimProviderStatus,
      smdpStatus: current.smdpStatus,
      activateTime: current.activateTime,
      expiresAt: current.expiredTime,
      remainingBytes,
      totalBytes,
    });

    const isExpired =
      status === 'expired' ||
      Boolean(current.expiredTime && new Date(current.expiredTime).getTime() <= nowMs);
    const renewable =
      !isExpired &&
      (current.supportTopUpType === 2 || current.supportTopUpType === 3) &&
      current.topupCount < 9;

    let refreshLockedUntil: string | null = null;
    if (current.usageLastRefreshAt) {
      const lockEnd = new Date(current.usageLastRefreshAt).getTime() + REFRESH_COOLDOWN_MS;
      if (lockEnd > nowMs) refreshLockedUntil = new Date(lockEnd).toISOString();
    }

    return NextResponse.json(
      {
        orderId: current.orderId,
        iccidMasked: maskIccidShort(current.iccid),
        plan: current.planName || '',
        country: current.countryName || current.countryCode || '',
        countryCode: current.countryCode || '',
        countrySlug: current.countrySlug || null,
        status,
        totalBytes,
        usedBytes,
        remainingBytes,
        expiresAt: current.expiredTime,
        totalDuration: current.totalDuration,
        durationUnit: current.durationUnit,
        renewable,
        supportTopUpType: current.supportTopUpType,
        checkedAt: current.lastUpdateTime,
        isUnlimited: isUnl,
        tariffType: current.tariffType,
        ...(isUnl && current.dailyHighspeedBytes && current.dailyHighspeedBytes > 0
          ? { dailyHighspeedBytes: current.dailyHighspeedBytes }
          : {}),
        stale: Boolean(current.lastUpdateTime && nowMs - new Date(current.lastUpdateTime).getTime() > STALE_THRESHOLD_MS),
        apiError,
        refreshLockedUntil,
      },
      { status: 200, headers: PRIVATE_NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { error: 'Unable to query usage' },
      { status: 500, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }
}
