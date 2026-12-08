import { NextRequest } from 'next/server';

interface Bucket {
  count: number;
  resetAt: number;
}

const ipBuckets = new Map<string, Bucket>();
const resourceBuckets = new Map<string, Bucket>();

function checkBucket(
  store: Map<string, Bucket>,
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  if (store.size > 5000) {
    store.forEach((b, k) => {
      if (b.resetAt <= now) store.delete(k);
    });
  }
  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getRequestClientIp(req: NextRequest): string {
  const cf = req.headers.get('cf-connecting-ip')?.trim();
  if (cf) return cf;
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return real;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

/**
 * Dual-key rate limit (per IP + per eSIM/token) shared by usage and SMS-toggle endpoints.
 */
export function checkEsimEndpointRateLimit(
  req: NextRequest,
  resourceKey: string,
  opts?: { ipLimit?: number; resourceLimit?: number; windowMs?: number }
): { allowed: boolean; retryAfterSeconds: number } {
  const windowMs = opts?.windowMs ?? 60_000;
  const ipLimit = opts?.ipLimit ?? 60;
  const resourceLimit = opts?.resourceLimit ?? 25;

  const ip = getRequestClientIp(req);
  const r1 = checkBucket(ipBuckets, `ip:${ip}`, ipLimit, windowMs);
  if (!r1.allowed) return r1;

  if (resourceKey) {
    const r2 = checkBucket(resourceBuckets, `res:${resourceKey}`, resourceLimit, windowMs);
    if (!r2.allowed) return r2;
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Verify same-origin CSRF protection for state-changing POST routes.
 */
export function verifySameOriginCsrf(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  if (!host) return true;

  const allowedHosts = new Set<string>([
    host.toLowerCase(),
    'puresim.net',
    'www.puresim.net',
    'esim.puresim.net',
  ]);

  const checkUrlHost = (urlStr: string): boolean => {
    try {
      const u = new URL(urlStr);
      return allowedHosts.has(u.host.toLowerCase());
    } catch {
      return false;
    }
  };

  if (origin) return checkUrlHost(origin);
  if (referer) return checkUrlHost(referer);
  // Reject cross-site fetch without Origin/Referer when Sec-Fetch-Site says cross-site
  const secFetchSite = req.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site' && secFetchSite !== 'none') {
    return false;
  }
  return true;
}

export const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Pragma: 'no-cache',
} as const;
