import crypto from 'node:crypto';
import { query } from '@/lib/db';

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const TOKEN_LENGTH = 16; // >= 12 chars required; 16 Base62 chars ≈ 95 bits entropy
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FALLBACK_VALIDITY_MS = 180 * 24 * 60 * 60 * 1000;

export const USAGE_CTX_COOKIE_NAME = 'puresim_usage_ctx';
export const USAGE_ERR_COOKIE_NAME = 'puresim_usage_token_err';
export const USAGE_CTX_TTL_SECONDS = 30 * 60; // 30 minutes short-lived httpOnly cookie

function getTokenSecretKey(): Buffer {
  const secret = process.env.JWT_SECRET || 'dev-fallback-secret-must-be-at-least-32-chars!!';
  return crypto.createHash('sha256').update(`puresim-usage-token:${secret}`).digest();
}

/** Generate a cryptographically random Base62 token (>= 12 chars, zero relation to ICCID/order). */
export function generateUsageToken(length = TOKEN_LENGTH): string {
  const effectiveLen = Math.max(12, length);
  const chars: string[] = [];
  while (chars.length < effectiveLen) {
    const buf = crypto.randomBytes(effectiveLen * 2);
    for (let i = 0; i < buf.length && chars.length < effectiveLen; i++) {
      // Rejection sampling to avoid modulo bias (62 * 4 = 248)
      if (buf[i] < 248) {
        chars.push(BASE62_ALPHABET[buf[i] % 62]);
      }
    }
  }
  return chars.join('');
}

/** SHA-256 hex digest of a raw token (stored as primary key in esim_usage_tokens). */
export function hashUsageToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

/** AES-256-GCM encrypt raw token so DB never stores plaintext tokens. */
export function encryptUsageToken(rawToken: string): string {
  const key = getTokenSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

/** AES-256-GCM decrypt token ciphertext. Returns null on error. */
export function decryptUsageToken(ciphertext: string): string | null {
  try {
    const parts = ciphertext.split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const enc = Buffer.from(parts[2], 'base64url');
    const key = getTokenSecretKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function computeTokenExpiry(expiredTime: string | Date | null | undefined): string {
  if (expiredTime) {
    const d = expiredTime instanceof Date ? expiredTime : new Date(expiredTime);
    if (!Number.isNaN(d.getTime())) {
      return new Date(d.getTime() + SEVEN_DAYS_MS).toISOString();
    }
  }
  return new Date(Date.now() + FALLBACK_VALIDITY_MS).toISOString();
}

/**
 * Ensure a short-link usage token exists for an eSIM order and return the raw token.
 * Idempotent: returns existing token (and extends expiry if expiredTime grew after top-up).
 */
export async function ensureUsageTokenForOrder(params: {
  orderId: string;
  esimTranNo: string;
  expiredTime?: string | Date | null;
}): Promise<{ token: string; tokenHash: string; expiresAt: string }> {
  const expiresAt = computeTokenExpiry(params.expiredTime);

  const existing = await query<{
    token_hash: string;
    token_ciphertext: string;
    esim_tran_no: string;
    expires_at: string;
  }>(
    `SELECT token_hash, token_ciphertext, esim_tran_no, expires_at
     FROM public.esim_usage_tokens
     WHERE order_id = $1
     LIMIT 1`,
    [params.orderId]
  );

  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    const decrypted = decryptUsageToken(row.token_ciphertext);
    if (decrypted) {
      // Keep esim_tran_no & expires_at fresh (e.g. after top-up)
      if (row.esim_tran_no !== params.esimTranNo || new Date(expiresAt) > new Date(row.expires_at)) {
        await query(
          `UPDATE public.esim_usage_tokens
           SET esim_tran_no = $2,
               expires_at = GREATEST(expires_at, $3::timestamptz),
               updated_at = now()
           WHERE token_hash = $1`,
          [row.token_hash, params.esimTranNo, expiresAt]
        );
      }
      return { token: decrypted, tokenHash: row.token_hash, expiresAt };
    }
  }

  const rawToken = generateUsageToken();
  const tokenHash = hashUsageToken(rawToken);
  const ciphertext = encryptUsageToken(rawToken);

  await query(
    `INSERT INTO public.esim_usage_tokens (token_hash, esim_tran_no, order_id, token_ciphertext, expires_at)
     VALUES ($1, $2, $3, $4, $5::timestamptz)
     ON CONFLICT (order_id) DO UPDATE
       SET esim_tran_no = EXCLUDED.esim_tran_no,
           expires_at = GREATEST(public.esim_usage_tokens.expires_at, EXCLUDED.expires_at),
           updated_at = now()`,
    [tokenHash, params.esimTranNo, params.orderId, ciphertext, expiresAt]
  );

  // Re-read in case of concurrent insert race
  const finalRow = await query<{ token_hash: string; token_ciphertext: string; expires_at: string }>(
    `SELECT token_hash, token_ciphertext, expires_at FROM public.esim_usage_tokens WHERE order_id = $1 LIMIT 1`,
    [params.orderId]
  );
  const resolved = finalRow.rows[0];
  const finalToken = (resolved && decryptUsageToken(resolved.token_ciphertext)) || rawToken;
  return {
    token: finalToken,
    tokenHash: resolved?.token_hash || tokenHash,
    expiresAt: resolved?.expires_at || expiresAt,
  };
}

/**
 * Look up an active usage token (for /t/{token} route).
 * Returns null if unknown or expired.
 */
export async function resolveUsageToken(rawToken: string): Promise<{
  tokenHash: string;
  esimTranNo: string;
  orderId: string;
  locale: string;
  expiresAt: string;
} | null> {
  const clean = (rawToken || '').trim();
  if (!/^[0-9A-Za-z]{12,64}$/.test(clean)) return null;

  const tokenHash = hashUsageToken(clean);
  const res = await query<{
    token_hash: string;
    esim_tran_no: string;
    order_id: string;
    expires_at: string;
    locale: string | null;
  }>(
    `SELECT t.token_hash, t.esim_tran_no, t.order_id, t.expires_at, o.locale
     FROM public.esim_usage_tokens t
     JOIN public.orders o ON o.id = t.order_id
     WHERE t.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }

  return {
    tokenHash: row.token_hash,
    esimTranNo: row.esim_tran_no,
    orderId: row.order_id,
    locale: row.locale || 'de',
    expiresAt: row.expires_at,
  };
}

/** Build public short link https://puresim.net/t/{token}. */
export function buildShortUsageUrl(rawToken: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || 'https://puresim.net').replace(/\/$/, '');
  return `${base}/t/${rawToken}`;
}

export interface UsageContextCookiePayload {
  orderId: string;
  esimTranNo: string;
  tokenHash: string;
  exp: number; // Unix seconds
}

/** Sign short-lived httpOnly cookie payload so raw token never stays in URL/logs/analytics. */
export function createUsageContextCookieValue(
  payload: Omit<UsageContextCookiePayload, 'exp'>,
  ttlSeconds = USAGE_CTX_TTL_SECONDS
): string {
  const full: UsageContextCookiePayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const bodyB64 = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecretKey())
    .update(bodyB64)
    .digest('base64url');
  return `${bodyB64}.${sig}`;
}

/** Verify httpOnly cookie payload. Returns null if invalid or expired. */
export function verifyUsageContextCookieValue(
  cookieVal: string | undefined | null
): UsageContextCookiePayload | null {
  if (!cookieVal) return null;
  const parts = cookieVal.split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecretKey())
    .update(bodyB64)
    .digest('base64url');

  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as UsageContextCookiePayload;
    if (!parsed || typeof parsed.orderId !== 'string' || typeof parsed.esimTranNo !== 'string') {
      return null;
    }
    if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
