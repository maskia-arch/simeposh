import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  derivePublicEsimStatus,
  isUnlimitedPlan,
  loadPersistedEsimByOrderId,
  maskIccidShort,
  syncSingleEsimUsageFromProvider,
} from '@/lib/esim-profiles';
import {
  USAGE_CTX_COOKIE_NAME,
  verifyUsageContextCookieValue,
} from '@/lib/usage-token';
import {
  PRIVATE_NO_STORE_HEADERS,
  checkEsimEndpointRateLimit,
} from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SERVER_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;  // 5 minutes manual refresh lock
const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function neutralNotFound() {
  return NextResponse.json(
    { error: 'Not found' },
    { status: 404, headers: PRIVATE_NO_STORE_HEADERS }
  );
}

/**
 * GET /api/esims/[id]/usage (?refresh=1)
 * Authorized strictly for:
 *   1) Logged-in user owning this eSIM order, OR
 *   2) Valid httpOnly puresim_usage_ctx cookie (from /t/{token}) bound to this exact eSIM.
 * Identical neutral 404 for unknown & unauthorized eSIMs.
 * Never leaks supplier codes, wholesale prices, raw provider fields, or secrets.
 */
export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
) {
  const idParam = (context.params?.id || '').trim();
  const rl = checkEsimEndpointRateLimit(req, `usage:${idParam.slice(-8)}`, {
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

  // Resolve target orderId (either UUID or literal "current" via /t/ cookie)
  const cookieCtx = verifyUsageContextCookieValue(req.cookies.get(USAGE_CTX_COOKIE_NAME)?.value);
  const targetOrderId = idParam === 'current' ? (cookieCtx?.orderId ?? '') : idParam;

  if (!UUID_RE.test(targetOrderId)) {
    return neutralNotFound();
  }

  // Check logged-in owner
  let loggedInUserId: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    loggedInUserId = user?.id ?? null;
  } catch {
    loggedInUserId = null;
  }

  const row = await loadPersistedEsimByOrderId(targetOrderId);
  if (!row) {
    return neutralNotFound();
  }

  const isOwner = Boolean(loggedInUserId && row.userId && loggedInUserId === row.userId);
  const isTokenAuthorized = Boolean(
    cookieCtx &&
    cookieCtx.orderId === row.orderId &&
    row.esimTranNo &&
    cookieCtx.esimTranNo === row.esimTranNo
  );

  if (!isOwner && !isTokenAuthorized) {
    return neutralNotFound();
  }

  const wantRefresh = req.nextUrl.searchParams.get('refresh') === '1';
  const nowMs = Date.now();

  // Enforce 5-minute cooldown on manual refresh
  if (wantRefresh && row.usageLastRefreshAt) {
    const lastRefMs = new Date(row.usageLastRefreshAt).getTime();
    if (!Number.isNaN(lastRefMs) && nowMs - lastRefMs < REFRESH_COOLDOWN_MS) {
      const retryAfterSeconds = Math.max(1, Math.ceil((REFRESH_COOLDOWN_MS - (nowMs - lastRefMs)) / 1000));
      const refreshLockedUntil = new Date(lastRefMs + REFRESH_COOLDOWN_MS).toISOString();
      return NextResponse.json(
        {
          error: 'refresh_cooldown',
          retryAfterSeconds,
          refreshLockedUntil,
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

  // Decide whether to fetch from eSIM Access (15-min server cache unless manual refresh)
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

  const checkedAt = current.lastUpdateTime;
  const stale = Boolean(
    checkedAt && nowMs - new Date(checkedAt).getTime() > STALE_THRESHOLD_MS
  );

  let refreshLockedUntil: string | null = null;
  if (current.usageLastRefreshAt) {
    const lockEnd = new Date(current.usageLastRefreshAt).getTime() + REFRESH_COOLDOWN_MS;
    if (lockEnd > nowMs) {
      refreshLockedUntil = new Date(lockEnd).toISOString();
    }
  }

  // Strictly whitelisted DTO — zero internal/supplier/raw fields
  const payload: Record<string, unknown> = {
    orderId: current.orderId,
    iccidMasked: maskIccidShort(current.iccid),
    plan: current.planName || '',
    country: current.countryName || current.countryCode || '',
    countryCode: current.countryCode || '',
    countrySlug: current.countrySlug || null,
    status,
    totalBytes: apiError ? null : totalBytes,
    usedBytes: apiError ? null : usedBytes,
    remainingBytes: apiError ? null : remainingBytes,
    expiresAt: current.expiredTime,
    totalDuration: current.totalDuration,
    durationUnit: current.durationUnit,
    renewable,
    supportTopUpType: current.supportTopUpType,
    checkedAt,
    isUnlimited: isUnl,
    tariffType: current.tariffType,
    stale,
    apiError,
    refreshLockedUntil,
  };

  if (isUnl && current.dailyHighspeedBytes !== null && current.dailyHighspeedBytes > 0) {
    payload.dailyHighspeedBytes = current.dailyHighspeedBytes;
  }

  // Only logged-in owners can view/toggle SMS alert preference (never via /t/{token})
  if (isOwner) {
    payload.usageSmsEnabled = current.usageSmsEnabled;
    payload.canToggleSms = !isExpired;
  }

  return NextResponse.json(payload, {
    status: 200,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}
