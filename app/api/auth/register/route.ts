import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { query } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import { sendVerificationEmailForUser } from '@/lib/email/verification';
import { getClientIp, checkRateLimit, recordFailedAttempt } from '@/lib/auth/rateLimit';
import { getEffectiveAccountStatus, getAccountLockMessage } from '@/lib/auth/accountStatus';
import { validateEmail } from '@/lib/validation/email';
import {
  getIpSubnet,
  enforceRateLimits,
  isHoneypotTripped,
  verifyTurnstileToken,
  getEmailDomain,
  isMajorEmailProvider,
  hashBucketKey,
} from '@/lib/security/antiAbuse';

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const ipSubnet = getIpSubnet(ip);
    const ipKey = `register:ip:${ip}`;

    // Rate-limiting check per IP (existing progressive backoff)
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

    const body = await request.json().catch(() => ({}));
    const { email, password, fullName, turnstileToken } = body;

    if (isHoneypotTripped(body)) {
      return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 });
    }

    if (!email || !password) {
      return NextResponse.json({ error: 'E-Mail und Passwort sind erforderlich' }, { status: 400 });
    }

    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      return NextResponse.json(
        { error: 'Bitte gib eine gültige E-Mail-Adresse ein.', code: emailValidation.errorKey === 'blocked_domain' ? 'INVALID_EMAIL_DOMAIN' : 'INVALID_EMAIL' },
        { status: 422 }
      );
    }

    if (typeof password !== 'string' || password.length < 8) {
      return NextResponse.json({ error: 'Das Passwort muss mindestens 8 Zeichen lang sein' }, { status: 400 });
    }

    const captchaRes = await verifyTurnstileToken(
      turnstileToken || body['cf-turnstile-response'] || request.headers.get('x-turnstile-token'),
      ip,
      { expectedAction: 'register' }
    );
    if (!captchaRes.ok) {
      return NextResponse.json({ error: captchaRes.error || 'CAPTCHA_INVALID', code: 'CAPTCHA_FAILED' }, { status: 403 });
    }

    const trimmedEmail = emailValidation.normalized;
    const emailDomain = getEmailDomain(trimmedEmail);

    // Distributed anti-botnet shields: IP + /24 subnet + custom domain + global hourly cap
    const regChecks: Array<{ key: string; max: number; windowSeconds: number; blockSeconds?: number; label?: string }> = [
      { key: `register:b_ip1h:${ip}`, max: 4, windowSeconds: 3600, blockSeconds: 3600, label: 'register_ip_1h' },
      { key: `register:subnet1h:${ipSubnet}`, max: 8, windowSeconds: 3600, blockSeconds: 3600, label: 'register_subnet_1h' },
      { key: 'register:global1h', max: 15, windowSeconds: 3600, blockSeconds: 600, label: 'register_global_1h' },
    ];
    if (emailDomain && !isMajorEmailProvider(emailDomain)) {
      regChecks.push(
        { key: hashBucketKey('register:domain1h', emailDomain), max: 5, windowSeconds: 3600, blockSeconds: 3600, label: 'register_custom_domain_1h' }
      );
    }
    const rl = await enforceRateLimits(regChecks);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: rl.retryAfterSeconds },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    const accountState = await getEffectiveAccountStatus({ email: trimmedEmail });
    if (accountState.isHardLocked || accountState.isSoftLocked) {
      await recordFailedAttempt({ ipKey, ip });
      return NextResponse.json(
        { error: getAccountLockMessage(accountState, 'de'), code: 'ACCOUNT_RESTRICTED' },
        { status: 403 }
      );
    }

    // Check if user already exists
    const checkRes = await query('SELECT id, is_verified FROM public.users WHERE email = $1', [trimmedEmail]);
    if (checkRes.rows.length > 0) {
      // Record rate limit attempt
      await recordFailedAttempt({ ipKey, ip });

      // Neutral response to avoid email enumeration
      return NextResponse.json({
        success: true,
        message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
        requiresVerification: true,
      });
    }

    // Record attempt for IP
    await recordFailedAttempt({ ipKey, ip });

    // Generate UUID and hash password
    const userId = crypto.randomUUID();
    const passwordHash = hashPassword(password);

    // Insert user into local DB with is_verified = FALSE
    await query(
      `INSERT INTO public.users (id, email, password_hash, full_name, is_verified, created_at, updated_at) 
       VALUES ($1, $2, $3, $4, FALSE, NOW(), NOW())`,
      [userId, trimmedEmail, passwordHash, fullName || '']
    );

    // Dispatch activation email immediately
    try {
      await sendVerificationEmailForUser(userId, trimmedEmail, request);
    } catch (mailErr) {
      console.error('[Register Email Dispatch Error]', mailErr);
    }

    return NextResponse.json({
      success: true,
      message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.',
      requiresVerification: true,
    });
  } catch (err: any) {
    console.error('[Registration Error]', err);
    return NextResponse.json({ error: 'Interner Serverfehler während der Registrierung' }, { status: 500 });
  }
}
