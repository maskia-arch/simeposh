import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { query } from '@/lib/db';
import { sendVerificationEmailForUser } from '@/lib/email/verification';
import { getClientIp, checkRateLimit, recordFailedAttempt } from '@/lib/auth/rateLimit';
import { getEffectiveAccountStatus, getAccountLockMessage } from '@/lib/auth/accountStatus';
import { validateEmail } from '@/lib/validation/email';
import { getIpSubnet, enforceRateLimits, verifyTurnstileToken, hashBucketKey } from '@/lib/security/antiAbuse';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const ipKey = `resend_verification:ip:${ip}`;

    // Rate-limiting check per IP (5 free, then stages)
    const check = await checkRateLimit([ipKey]);
    if (!check.allowed) {
      const retryAfter = check.retryAfterSeconds || 30;
      return NextResponse.json(
        { error: 'rate_limited', retryAfter },
        {
          status: 429,
          headers: {
            'Retry-After': String(retryAfter),
          },
        }
      );
    }

    let email: string | undefined;
    let isAuthenticatedSelfResend = false;

    const body = await req.json().catch(() => ({}));
    if (body?.email && typeof body.email === 'string') {
      email = body.email.trim().toLowerCase();
    }

    // If authenticated user matches (or no email supplied), skip CAPTCHA check for self-service resend
    try {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (user && user.email) {
        const authedEmail = user.email.toLowerCase();
        if (!email) {
          email = authedEmail;
          isAuthenticatedSelfResend = true;
        } else if (email === authedEmail) {
          isAuthenticatedSelfResend = true;
        }
      }
    } catch {}

    if (!email) {
      return NextResponse.json({ error: 'E-Mail-Adresse ist erforderlich.' }, { status: 400 });
    }

    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      return NextResponse.json({
        success: true,
        message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
      });
    }
    email = emailValidation.normalized;

    if (!isAuthenticatedSelfResend) {
      const captchaRes = await verifyTurnstileToken(
        body?.turnstileToken || body?.['cf-turnstile-response'] || req.headers.get('x-turnstile-token'),
        ip,
        { expectedAction: 'resend_verification' }
      );
      if (!captchaRes.ok) {
        return NextResponse.json({ error: captchaRes.error || 'CAPTCHA_INVALID', code: 'CAPTCHA_FAILED' }, { status: 403 });
      }
    }

    const ipSubnet = getIpSubnet(ip);
    const rl = await enforceRateLimits([
      { key: `resend_v:ip1h:${ip}`, max: 5, windowSeconds: 3600, blockSeconds: 1800, label: 'resend_v_ip_1h' },
      { key: `resend_v:subnet1h:${ipSubnet}`, max: 10, windowSeconds: 3600, blockSeconds: 1800, label: 'resend_v_subnet_1h' },
      { key: hashBucketKey('resend_v:email1h', email), max: 2, windowSeconds: 3600, blockSeconds: 3600, label: 'resend_v_email_1h' },
      { key: 'resend_v:global1h', max: 15, windowSeconds: 3600, blockSeconds: 600, label: 'resend_v_global_1h' },
    ]);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: rl.retryAfterSeconds },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    // Record rate limit attempt for IP
    await recordFailedAttempt({ ipKey, ip });

    // Look up user in database
    const userRes = await query(
      'SELECT id, email, is_verified, locale FROM public.users WHERE email = $1 AND deleted_at IS NULL',
      [email]
    );
    const userRow = userRes.rows[0];

    if (!userRow) {
      // Neutral response to prevent email enumeration attacks
      return NextResponse.json({
        success: true,
        message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
      });
    }

    if (userRow.is_verified) {
      return NextResponse.json({
        success: true,
        message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
      });
    }

    const accountState = await getEffectiveAccountStatus({ userId: userRow.id, email });
    if (accountState.isHardLocked) {
      return NextResponse.json(
        { error: getAccountLockMessage(accountState, userRow.locale || 'de'), code: 'ACCOUNT_LOCKED' },
        { status: 403 }
      );
    }

    const userId: string = userRow.id;
    const locale: string = userRow.locale || 'de';

    // Send verification email using unified helper
    await sendVerificationEmailForUser(userId, userRow.email, req, locale);

    return NextResponse.json({
      success: true,
      message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
    });
  } catch (err: any) {
    console.error('[Resend Verification Error]', err);
    return NextResponse.json({ error: 'Serverfehler beim Senden' }, { status: 500 });
  }
}
