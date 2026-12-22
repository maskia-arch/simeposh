import crypto from 'crypto';
import { query } from '@/lib/db';

/**
 * Extract real client IP behind Cloudflare + Nginx.
 * puresim-cache Nginx sets both CF-Connecting-IP and X-Real-IP to the verified client IP.
 */
export function getTrustedClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp && /^[0-9a-fA-F.:]+$/.test(cfIp)) return cfIp;

  const xRealIp = req.headers.get('x-real-ip')?.trim();
  if (xRealIp && /^[0-9a-fA-F.:]+$/.test(xRealIp)) return xRealIp;

  const xff = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff && /^[0-9a-fA-F.:]+$/.test(xff)) return xff;

  return 'unknown';
}

/**
 * Compute subnet prefix (/24 for IPv4, /64 for IPv6) to catch rotating cloud-IP botnets.
 */
export function getIpSubnet(ip: string): string {
  if (!ip || ip === 'unknown') return 'unknown';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    return `${parts.slice(0, 4).join(':')}::/64`;
  }
  return ip;
}

export interface BucketLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Atomic PostgreSQL fixed-window rate limiter.
 * Survives container restarts and works cleanly across concurrent requests / workers.
 */
export async function consumeRateLimitBucket(
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number,
  blockSeconds?: number
): Promise<BucketLimitResult> {
  const effectiveBlockSeconds = blockSeconds ?? windowSeconds;

  try {
    // Lazily prune expired buckets ~1% of calls to keep table tiny
    if (Math.random() < 0.01) {
      query(
        `DELETE FROM public.rate_limit_buckets
         WHERE updated_at < NOW() - INTERVAL '24 hours'
           AND (blocked_until IS NULL OR blocked_until < NOW())`
      ).catch(() => {});
    }

    const res = await query<{
      attempts: number;
      window_start: string;
      blocked_until: string | null;
      is_blocked: boolean;
      retry_after: number;
    }>(
      `INSERT INTO public.rate_limit_buckets (bucket_key, attempts, window_start, blocked_until, updated_at)
       VALUES ($1, 1, NOW(), NULL, NOW())
       ON CONFLICT (bucket_key) DO UPDATE
       SET
         attempts = CASE
           WHEN public.rate_limit_buckets.blocked_until IS NOT NULL
                AND public.rate_limit_buckets.blocked_until > NOW()
             THEN public.rate_limit_buckets.attempts + 1
           WHEN public.rate_limit_buckets.window_start < NOW() - ($2 * INTERVAL '1 second')
             THEN 1
           ELSE public.rate_limit_buckets.attempts + 1
         END,
         window_start = CASE
           WHEN public.rate_limit_buckets.blocked_until IS NOT NULL
                AND public.rate_limit_buckets.blocked_until > NOW()
             THEN public.rate_limit_buckets.window_start
           WHEN public.rate_limit_buckets.window_start < NOW() - ($2 * INTERVAL '1 second')
             THEN NOW()
           ELSE public.rate_limit_buckets.window_start
         END,
         blocked_until = CASE
           WHEN public.rate_limit_buckets.blocked_until IS NOT NULL
                AND public.rate_limit_buckets.blocked_until > NOW()
             THEN public.rate_limit_buckets.blocked_until
           WHEN (
             CASE
               WHEN public.rate_limit_buckets.window_start < NOW() - ($2 * INTERVAL '1 second') THEN 1
               ELSE public.rate_limit_buckets.attempts + 1
             END
           ) > $3
             THEN NOW() + ($4 * INTERVAL '1 second')
           ELSE NULL
         END,
         updated_at = NOW()
       RETURNING
         attempts,
         window_start,
         blocked_until,
         (blocked_until IS NOT NULL AND blocked_until > NOW()) AS is_blocked,
         CASE
           WHEN blocked_until IS NOT NULL AND blocked_until > NOW()
             THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (blocked_until - NOW())))::int)
           ELSE 0
         END AS retry_after`,
      [bucketKey, windowSeconds, maxAttempts, effectiveBlockSeconds]
    );

    const row = res.rows[0];
    if (!row) return { allowed: true, count: 1, retryAfterSeconds: 0 };

    if (row.is_blocked || row.attempts > maxAttempts) {
      return {
        allowed: false,
        count: Number(row.attempts),
        retryAfterSeconds: Math.max(1, Number(row.retry_after || effectiveBlockSeconds)),
      };
    }

    return { allowed: true, count: Number(row.attempts), retryAfterSeconds: 0 };
  } catch (err) {
    // If DB table is temporarily unavailable during startup migration, fail open cleanly
    console.warn('[antiAbuse] Rate limit bucket check error:', (err as Error).message);
    return { allowed: true, count: 0, retryAfterSeconds: 0 };
  }
}

/**
 * Checks multiple rate-limit buckets in sequence; returns first denied bucket.
 */
export async function enforceRateLimits(
  checks: Array<{ key: string; max: number; windowSeconds: number; blockSeconds?: number; label?: string }>
): Promise<{ allowed: boolean; retryAfterSeconds: number; deniedLabel?: string }> {
  for (const c of checks) {
    const res = await consumeRateLimitBucket(c.key, c.max, c.windowSeconds, c.blockSeconds);
    if (!res.allowed) {
      console.warn(`[antiAbuse] Rate limit exceeded: ${c.label || c.key} (count=${res.count}, retryAfter=${res.retryAfterSeconds}s)`);
      return {
        allowed: false,
        retryAfterSeconds: res.retryAfterSeconds,
        deniedLabel: c.label || c.key,
      };
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Check a hidden honeypot field. Bots frequently auto-fill fields like `website` or `company_url`.
 */
export function isHoneypotTripped(body: Record<string, unknown> | null | undefined): boolean {
  if (!body || typeof body !== 'object') return false;
  const trapFields = ['website', 'company_url', 'hp_field'];
  for (const f of trapFields) {
    const val = body[f];
    if (typeof val === 'string' && val.trim().length > 0) {
      return true;
    }
  }
  return false;
}

const MAJOR_EMAIL_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com',
  'outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'live.com', 'live.de', 'msn.com',
  'icloud.com', 'me.com', 'mac.com',
  'yahoo.com', 'yahoo.de', 'yahoo.co.uk',
  'web.de', 'gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'gmx.com',
  't-online.de', 'freenet.de', 'arcor.de', 'vodafone.de', 'mail.de',
  'proton.me', 'protonmail.com', 'pm.me',
  'tutamail.com', 'tutanota.com', 'tuta.io', 'tuta.com',
  'posteo.de', 'mailbox.org',
]);

export function getEmailDomain(email: string): string {
  const parts = String(email || '').trim().toLowerCase().split('@');
  return parts.length === 2 ? parts[1] : '';
}

export function isMajorEmailProvider(domain: string): boolean {
  return MAJOR_EMAIL_PROVIDERS.has(domain.toLowerCase());
}

/**
 * Lightweight domain-hash for privacy-safe bucket keys.
 */
export function hashBucketKey(prefix: string, raw: string): string {
  const digest = crypto.createHash('sha256').update(raw.trim().toLowerCase()).digest('hex').slice(0, 16);
  return `${prefix}:${digest}`;
}

let turnstileNoticeLogged = false;

/**
 * Verify a Cloudflare Turnstile token when TURNSTILE_SECRET_KEY is configured.
 * If TURNSTILE_SECRET_KEY is not configured yet, passes cleanly so existing UX stays alive
 * while all DB-backed anti-abuse shields remain active.
 */
export async function verifyTurnstileToken(
  token: string | null | undefined,
  remoteIp?: string,
  opts?: { expectedAction?: string }
): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    if (!turnstileNoticeLogged) {
      turnstileNoticeLogged = true;
      console.warn('[antiAbuse] TURNSTILE_SECRET_KEY not configured; Turnstile verification skipped (DB rate limits, domain blocking, pending caps & email circuit breakers remain active).');
    }
    return { ok: true, skipped: true };
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || cleanToken.length > 2048) {
    return { ok: false, error: 'CAPTCHA_REQUIRED' };
  }

  const allowedHostnames = new Set(
    (process.env.TURNSTILE_HOSTNAMES || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
  );

  try {
    const formData = new URLSearchParams();
    formData.set('secret', secret);
    formData.set('response', cleanToken);
    if (remoteIp && remoteIp !== 'unknown') {
      formData.set('remoteip', remoteIp);
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      console.error(`[antiAbuse] Turnstile verify HTTP ${res.status}`);
      return { ok: false, error: 'CAPTCHA_VERIFY_FAILED' };
    }

    const data = await res.json() as {
      success?: boolean;
      action?: string;
      hostname?: string;
      'error-codes'?: string[];
    };
    if (!data.success) {
      console.warn('[antiAbuse] Turnstile rejected token:', data['error-codes']);
      return { ok: false, error: 'CAPTCHA_INVALID' };
    }

    if (allowedHostnames.size > 0) {
      const respHost = String(data.hostname || '').trim().toLowerCase();
      if (!respHost || !allowedHostnames.has(respHost)) {
        console.warn(`[antiAbuse] Turnstile hostname mismatch: got "${respHost}"`);
        return { ok: false, error: 'CAPTCHA_INVALID_HOST' };
      }
    }

    if (opts?.expectedAction && data.action && data.action !== opts.expectedAction) {
      console.warn(`[antiAbuse] Turnstile action mismatch: got "${data.action}", expected "${opts.expectedAction}"`);
      return { ok: false, error: 'CAPTCHA_INVALID_ACTION' };
    }

    return { ok: true };
  } catch (err) {
    console.error('[antiAbuse] Turnstile verify error:', (err as Error).message);
    return { ok: false, error: 'CAPTCHA_VERIFY_FAILED' };
  }
}

/**
 * Counts active unpaid crypto sessions for an email address.
 */
export async function countActivePendingSessionsForEmail(email: string): Promise<number> {
  try {
    const { rows } = await query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM public.crypto_sessions
       WHERE lower(customer_email) = lower($1)
         AND status IN ('pending', 'detected', 'partially_paid')
         AND expires_at > NOW()`,
      [email.trim()]
    );
    return Number(rows[0]?.cnt || 0);
  } catch {
    return 0;
  }
}
