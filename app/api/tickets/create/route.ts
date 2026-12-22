import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyJwt } from '@/lib/auth/jwt';
import { createServiceClient } from '@/lib/supabase/server';
import { sendTicketCreatedEmail } from '@/lib/email/mailer';
import { getEffectiveAccountStatus, getAccountLockMessage } from '@/lib/auth/accountStatus';
import { validateEmail } from '@/lib/validation/email';
import {
  getTrustedClientIp,
  getIpSubnet,
  enforceRateLimits,
  isHoneypotTripped,
  verifyTurnstileToken,
  getEmailDomain,
  isMajorEmailProvider,
  hashBucketKey,
} from '@/lib/security/antiAbuse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      email,
      name,
      subject,
      category = 'general',
      description,
      invoiceId,
      iccid,
      attachments = [],
      turnstileToken,
    } = body;

    if (isHoneypotTripped(body)) {
      return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 });
    }

    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      return NextResponse.json(
        { error: 'Bitte gib eine gültige E-Mail-Adresse an.', code: emailValidation.errorKey === 'blocked_domain' ? 'INVALID_EMAIL_DOMAIN' : 'INVALID_EMAIL' },
        { status: 422 }
      );
    }
    if (!subject || typeof subject !== 'string' || !subject.trim()) {
      return NextResponse.json({ error: 'Betreff ist erforderlich' }, { status: 400 });
    }
    if (!description || typeof description !== 'string' || !description.trim()) {
      return NextResponse.json({ error: 'Beschreibung ist erforderlich' }, { status: 400 });
    }
    if (Array.isArray(attachments) && attachments.length > 5) {
      return NextResponse.json({ error: 'Maximal 5 Anhänge erlaubt' }, { status: 400 });
    }

    const cleanEmail = emailValidation.normalized;
    const cleanName = name ? String(name).trim().slice(0, 120) : null;
    const cleanSubject = String(subject).trim().slice(0, 200);
    const cleanCategory = String(category).trim().slice(0, 50);
    const cleanDesc = String(description).trim().slice(0, 5000);
    const cleanInvoiceId = invoiceId ? String(invoiceId).trim().slice(0, 100) : null;
    const cleanIccid = iccid ? String(iccid).trim().slice(0, 40) : null;

    // Check if customer is authenticated
    const cookieStore = await cookies();
    const token = cookieStore.get('session_token')?.value;
    const sessionUser = token ? await verifyJwt(token) : null;
    const userId = sessionUser ? sessionUser.id : null;

    const clientIp = getTrustedClientIp(request);
    const ipSubnet = getIpSubnet(clientIp);

    // Require Turnstile for anonymous tickets when TURNSTILE_SECRET_KEY is configured
    if (!userId) {
      const captchaRes = await verifyTurnstileToken(
        turnstileToken || body['cf-turnstile-response'] || request.headers.get('x-turnstile-token'),
        clientIp,
        { expectedAction: 'support_ticket' }
      );
      if (!captchaRes.ok) {
        return NextResponse.json({ error: captchaRes.error || 'CAPTCHA_INVALID', code: 'CAPTCHA_FAILED' }, { status: 403 });
      }
    }

    // Strict atomic DB rate limits (IP, /24 subnet, email, custom domain, and global burst)
    const emailDomain = getEmailDomain(cleanEmail);
    const rateChecks: Array<{ key: string; max: number; windowSeconds: number; blockSeconds?: number; label?: string }> = [
      { key: `ticket:ip10m:${clientIp}`, max: 3, windowSeconds: 600, blockSeconds: 1800, label: 'ticket_ip_10m' },
      { key: `ticket:ip1h:${clientIp}`, max: 8, windowSeconds: 3600, blockSeconds: 3600, label: 'ticket_ip_1h' },
      { key: `ticket:subnet10m:${ipSubnet}`, max: 6, windowSeconds: 600, blockSeconds: 1800, label: 'ticket_subnet_10m' },
      { key: hashBucketKey('ticket:email1h', cleanEmail), max: 3, windowSeconds: 3600, blockSeconds: 3600, label: 'ticket_email_1h' },
    ];
    if (!userId && emailDomain && !isMajorEmailProvider(emailDomain)) {
      rateChecks.push(
        { key: hashBucketKey('ticket:domain1h', emailDomain), max: 5, windowSeconds: 3600, blockSeconds: 3600, label: 'ticket_custom_domain_1h' }
      );
    }
    if (!userId) {
      rateChecks.push(
        { key: 'ticket:anon_global10m', max: 15, windowSeconds: 600, blockSeconds: 300, label: 'ticket_anon_global_10m' }
      );
    }
    const rl = await enforceRateLimits(rateChecks);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Zu viele Support-Anfragen in kurzer Zeit. Bitte versuche es später erneut.', code: 'RATE_LIMITED', retryAfter: rl.retryAfterSeconds },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    const emailState = await getEffectiveAccountStatus({ userId, email: cleanEmail });
    if (emailState.isHardLocked) {
      return NextResponse.json(
        { error: getAccountLockMessage(emailState, 'de'), code: 'ACCOUNT_LOCKED' },
        { status: 403 }
      );
    }
    if (sessionUser?.email && sessionUser.email.toLowerCase() !== cleanEmail) {
      const sessionState = await getEffectiveAccountStatus({ userId, email: sessionUser.email });
      if (sessionState.isHardLocked) {
        return NextResponse.json(
          { error: getAccountLockMessage(sessionState, 'de'), code: 'ACCOUNT_LOCKED' },
          { status: 403 }
        );
      }
    }

    const db = createServiceClient();

    // 1. Create support ticket row
    const { data: ticket, error: ticketError } = await db
      .from('support_tickets')
      .insert({
        user_id: userId,
        customer_email: cleanEmail,
        customer_name: cleanName,
        subject: cleanSubject,
        category: cleanCategory,
        status: 'open',
        priority: 'medium',
        invoice_id: cleanInvoiceId,
        iccid: cleanIccid,
      })
      .select('*')
      .single();

    if (ticketError || !ticket) {
      console.error('[Ticket Create API] DB Error:', ticketError);
      return NextResponse.json({ error: 'Ticket konnte nicht erstellt werden' }, { status: 500 });
    }

    // 2. Create initial ticket message row
    const { error: msgError } = await db
      .from('ticket_messages')
      .insert({
        ticket_id: ticket.id,
        sender_type: 'customer',
        sender_email: cleanEmail,
        sender_name: cleanName,
        message: cleanDesc,
        is_internal_note: false,
        attachments: JSON.stringify(Array.isArray(attachments) ? attachments : []),
      });

    if (msgError) {
      console.error('[Ticket Create API] Message DB Error:', msgError);
    }

    // 3. Dispatch customer confirmation email asynchronously (no admin alert email)
    sendTicketCreatedEmail({
      ticketNumber: ticket.ticket_number,
      customerEmail: cleanEmail,
      customerName: cleanName || undefined,
      subject: cleanSubject,
      category: cleanCategory,
      description: cleanDesc,
      invoiceId: cleanInvoiceId || undefined,
      iccid: cleanIccid || undefined,
    }).catch((err) => console.error('[Ticket Create API] Email error:', err));

    return NextResponse.json({
      success: true,
      ticket: {
        id: ticket.id,
        ticket_number: ticket.ticket_number,
        status: ticket.status,
        created_at: ticket.created_at,
      },
    });
  } catch (err: any) {
    console.error('[Ticket Create API] Exception:', err);
    return NextResponse.json({ error: err.message || 'Serverfehler' }, { status: 500 });
  }
}
