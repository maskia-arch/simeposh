/**
 * E-Mail service using Nodemailer over SMTP or Resend HTTP API.
 * Marked as High Priority for client push notifications & full multi-language i18n support.
 */
import nodemailer from 'nodemailer';
import { getEmailTranslations, formatBerlinTime, normalizeEmailLocale } from './i18n';
import {
  buildEsimPurchasedHtml,
  buildEsimPurchasedText,
  type EsimPurchasedData,
} from './templates/esim-purchased';
import {
  buildTopUpHtml,
  buildTopUpText,
  type TopUpConfirmedData,
} from './templates/topup-confirmed';
import {
  buildCashbackEarnedHtml,
  buildCashbackEarnedText,
  buildGuestMilestoneHtml,
  buildGuestMilestoneText,
  buildGuestExpirationReminderHtml,
  buildGuestExpirationReminderText,
  type CashbackEarnedData,
  type GuestMilestoneData,
  type GuestExpirationReminderData,
} from './templates/cashback-notifications';
import {
  buildTicketCreatedCustomerHtml,
  buildTicketCreatedAdminHtml,
  buildTicketAnsweredCustomerHtml,
  type TicketCreatedData,
  type TicketAnsweredData,
} from './templates/ticket-notifications';
import {
  buildUnderpaymentHtml,
  buildUnderpaymentText,
  type UnderpaymentData,
} from './templates/underpayment-notification';
import {
  buildFeedbackInviteHtml,
  buildFeedbackInviteText,
  type FeedbackInviteData,
} from './templates/feedback-invite';
import {
  buildConsolidatedOrderHtml,
  buildConsolidatedOrderText,
  type ConsolidatedOrderData,
} from './templates/order-consolidated';

function getSmtpConfig() {
  const host   = process.env.SMTP_HOST;
  const port   = parseInt(process.env.SMTP_PORT ?? '587', 10);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const user   = process.env.SMTP_USER;
  const pass   = process.env.SMTP_PASS;

  return { host, port, secure, user, pass };
}

function fromAddress(): string {
  const name    = process.env.SMTP_FROM_NAME    ?? 'PureSim';
  let address = process.env.SMTP_FROM_ADDRESS ?? process.env.SMTP_USER ?? 'noreply@puresim.net';
  if (!address || address.includes('example.com')) {
    address = 'noreply@puresim.net';
  }
  return `"${name}" <${address}>`;
}

import { createServiceClient } from '@/lib/supabase/server';
import { getEmailQuotaStatus, canSendEmailCategory, TRANSACTIONAL_BUFFER } from './quota';
import { enqueueEmail } from './queue';
import { isBlockedEmailDomain } from '@/lib/validation/email';

export async function sendMailDirect(mailOptions: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  emailType?: string;
  metadata?: any;
}): Promise<void> {
  const cleanTo = mailOptions.to.trim();

  if (!cleanTo || !cleanTo.includes('@')) {
    console.error('[mailer] Cannot send email: invalid or empty recipient address:', mailOptions.to);
    return;
  }

  // Final belt-and-suspenders block for RFC 2606 / synthetic test domains
  if (isBlockedEmailDomain(cleanTo)) {
    console.warn(`[mailer] Blocked outbound email to reserved/synthetic domain: ${cleanTo} (${mailOptions.emailType || 'custom'})`);
    return;
  }

  const resendApiKey = process.env.RESEND_API_KEY || (process.env.SMTP_PASS?.startsWith('re_') ? process.env.SMTP_PASS : null);
  const smtp = getSmtpConfig();

  const domain = (process.env.SMTP_FROM_ADDRESS?.split('@')[1] || 'puresim.net').toLowerCase();
  const msgId = `<ps-${Date.now()}-${Math.random().toString(36).substring(2, 9)}@${domain}>`;

  const priorityHeaders = {
    'X-Priority': '1 (Highest)',
    'X-MSMail-Priority': 'High',
    'Importance': 'High',
    'Priority': 'urgent',
    'Precedence': 'first-class',
    'X-Auto-Response-Suppress': 'OOF, AutoReply',
    'Message-ID': msgId,
  };

  let sendSuccess = false;
  let lastError: any = null;

  // 1. Primary: Use Resend HTTP REST API if key is available or host is Resend
  const isResend = Boolean(resendApiKey) || smtp.host?.includes('resend.com');
  const effectiveResendKey = resendApiKey || smtp.pass;

  if (isResend && effectiveResendKey) {
    try {
      console.log('[mailer] Dispatching High Priority email via Resend HTTP API to:', cleanTo);
      const fromName = process.env.SMTP_FROM_NAME ?? 'PureSim';
      let fromAddr = process.env.SMTP_FROM_ADDRESS ?? process.env.SMTP_USER ?? 'noreply@puresim.net';
      if (!fromAddr || fromAddr.includes('example.com')) {
        fromAddr = 'noreply@puresim.net';
      }
      const cleanFrom = `"${fromName}" <${fromAddr}>`;

      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${effectiveResendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: cleanFrom,
          to: [cleanTo],
          subject: mailOptions.subject,
          html: mailOptions.html,
          text: mailOptions.text || undefined,
          headers: priorityHeaders,
        }),
      });

      if (response.ok) {
        console.log(`[mailer] Resend HTTP email successfully sent to ${cleanTo}`);
        sendSuccess = true;
      } else {
        const errText = await response.text();
        console.warn(`[mailer] Resend API returned status ${response.status}: ${errText}`);
        lastError = new Error(`Resend API error (${response.status}): ${errText}`);
      }
    } catch (err) {
      console.error('[mailer] Resend HTTP API dispatch failed:', err);
      lastError = err;
    }
  }

  // 2. Secondary: Fallback to Nodemailer SMTP
  const isResendQuotaError = isResend && lastError && (
    String(lastError).includes('429') || 
    String(lastError).includes('403') || 
    String(lastError).includes('quota') || 
    String(lastError).includes('limit') || 
    String(lastError).includes('Too Many Requests')
  );

  if (!sendSuccess && !isResendQuotaError && smtp.host && smtp.user && smtp.pass && !smtp.host.includes('example.com')) {
    const portsToTry = Array.from(new Set([smtp.port, 587, 465, 2525]));
    for (const port of portsToTry) {
      if (sendSuccess) break;
      try {
        const isSecure = port === 465;
        const transporter = nodemailer.createTransport({
          host: smtp.host,
          port,
          secure: isSecure,
          auth: { user: smtp.user, pass: smtp.pass },
          tls: { rejectUnauthorized: false },
          connectionTimeout: 8000,
          greetingTimeout: 8000,
          socketTimeout: 10000,
        });

        await transporter.sendMail({
          from:     fromAddress(),
          to:       cleanTo,
          subject:  mailOptions.subject,
          html:     mailOptions.html,
          text:     mailOptions.text,
          priority: 'high',
          headers:  priorityHeaders,
          messageId: msgId,
        });
        console.log(`[mailer] High Priority SMTP email successfully sent to ${cleanTo} via port ${port}`);
        sendSuccess = true;
        break;
      } catch (smtpErr) {
        console.warn(`[mailer] SMTP dispatch on port ${port} failed for ${cleanTo}:`, (smtpErr as Error).message);
        lastError = lastError ? new Error(`${lastError.message} | SMTP (${port}): ${(smtpErr as Error).message}`) : smtpErr;
      }
    }
  }

  // Log transcript to sent_emails table for admin audit & inspection
  try {
    const db = createServiceClient();
    await (db.from('sent_emails' as any)).insert({
      recipient_email: cleanTo.toLowerCase(),
      subject: mailOptions.subject,
      email_type: mailOptions.emailType || 'custom',
      body_html: mailOptions.html,
      body_text: mailOptions.text || null,
      metadata: {
        ...(mailOptions.metadata || {}),
        error: sendSuccess ? null : (lastError instanceof Error ? lastError.message : String(lastError)),
      },
      status: sendSuccess ? 'sent' : 'failed',
      sent_at: new Date().toISOString(),
    });
    console.log(`[mailer] Saved email transcript (${sendSuccess ? 'sent' : 'failed'}) for ${cleanTo} in sent_emails`);
  } catch (logErr: any) {
    console.error('[mailer] Failed to save sent_emails transcript:', logErr.message);
  }

  if (!sendSuccess) {
    throw lastError || new Error(`Failed to deliver email to ${cleanTo}: No working email transport configured`);
  }
}

async function sendMailThroughTransporter(mailOptions: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  emailType?: string;
  metadata?: any;
}): Promise<void> {
  const cleanTo = mailOptions.to.trim();
  if (!cleanTo || !cleanTo.includes('@')) {
    console.error('[mailer] Cannot send email: invalid or empty recipient address:', mailOptions.to);
    return;
  }

  const emailType = mailOptions.emailType || 'custom';

  // Hard block reserved/synthetic test domains BEFORE quota check or queueing
  if (isBlockedEmailDomain(cleanTo)) {
    console.warn(`[mailer] Skipped outbound email & queueing for reserved domain: ${cleanTo} (${emailType})`);
    return;
  }

  const isTransactional = [
    'esim_lieferung',
    'verspaetet_lieferung',
    'topup_bestaetigung',
    'underpayment_warnung',
    'ticket_created',
    'ticket_reply',
    'passwort_geandert',
    'admin_ticket_alert',
  ].includes(emailType);
  const priority = isTransactional ? 1 : 2;

  // Ephemeral checkout links expire after ~30 minutes: never backlog them in email_queue!
  const isEphemeralCheckoutEmail = emailType === 'krypto_checkout';

  // 1a. Per-category burst/daily cap for non-transactional emails (protects quota against distributed spam)
  if (!isTransactional) {
    try {
      const catCheck = await canSendEmailCategory(emailType);
      if (!catCheck.allowed) {
        console.warn(`[mailer] Non-transactional category cap hit (${catCheck.reason}) for ${cleanTo}. Skipping send${isEphemeralCheckoutEmail ? ' (not queued)' : ''}.`);
        return;
      }
    } catch (catErr: any) {
      console.warn('[mailer] Category quota check error:', catErr?.message || catErr);
    }
  }

  // 1b. Quota Check against 200/day and 3000/month (reserving TRANSACTIONAL_BUFFER strictly for Priority 1)
  try {
    const quota = await getEmailQuotaStatus();
    const canSend = isTransactional ? quota.canSendTransactional : quota.canSendMarketing;

    if (!canSend) {
      if (isEphemeralCheckoutEmail) {
        console.warn(`[mailer] Quota buffer active (${quota.dailySent}/200, buffer ${TRANSACTIONAL_BUFFER}). Dropping ephemeral krypto_checkout email for ${cleanTo}.`);
        return;
      }
      // Do NOT flood email_queue with thousands of non-transactional spam messages either!
      if (!isTransactional && (emailType === 'support_ticket_erstellt' || emailType === 'email_verifizierung' || emailType === 'custom')) {
        console.warn(`[mailer] Quota buffer active (${quota.dailySent}/200). Skipping queueing of non-transactional ${emailType} email for ${cleanTo} to keep queue clean for paying customers.`);
        return;
      }
      console.warn(
        `[mailer] Quota reached or reserved (daily: ${quota.dailySent}/200, monthly: ${quota.monthlySent}/3000). Enqueueing email for ${cleanTo} (${emailType}) with Priority ${priority} for 03:00 reset.`
      );
      await enqueueEmail({
        to: cleanTo,
        subject: mailOptions.subject,
        html: mailOptions.html,
        text: mailOptions.text,
        emailType,
        metadata: mailOptions.metadata,
        priority,
        reason: quota.isDailyLimitReached ? 'daily_quota_200_reached' : 'monthly_quota_3000_reached',
        nextAttemptAt: quota.nextResetAt,
      });

      // Do NOT crash transactional caller (checkout / payment verify)
      return;
    }
  } catch (quotaErr: any) {
    console.warn('[mailer] Error checking quota status, attempting direct send:', quotaErr?.message || quotaErr);
  }

  // 2. Direct Send Attempt
  try {
    await sendMailDirect(mailOptions);
  } catch (sendErr: any) {
    const errStr = String(sendErr?.message || sendErr);
    const isQuotaOrLimitError =
      errStr.includes('429') ||
      errStr.includes('quota') ||
      errStr.includes('limit') ||
      errStr.includes('Too Many Requests');

    console.warn(`[mailer] Direct send failed for ${cleanTo}: ${errStr}. Enqueueing into email_queue.`);

    // Enqueue into database queue so it is guaranteed to be retried
    await enqueueEmail({
      to: cleanTo,
      subject: mailOptions.subject,
      html: mailOptions.html,
      text: mailOptions.text,
      emailType,
      metadata: mailOptions.metadata,
      priority,
      reason: isQuotaOrLimitError ? 'resend_rate_limit_429' : 'send_error_retry',
    });

    // If transactional, we log clearly and do NOT throw to protect checkout/payment flow
    if (isTransactional) {
      console.log(`[mailer] Transactional email for ${cleanTo} safely queued in database. Proceeding without crash.`);
      return;
    }

    throw sendErr;
  }
}

// ─── Send Consolidated Order confirmation (1 email for all eSIMs & Top-Ups) ───

export async function sendConsolidatedOrderEmail(data: ConsolidatedOrderData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const isDe = normLoc === 'de';
  const t = getEmailTranslations(normLoc);

  const newEsims = data.items.filter((i) => i.type === 'new_esim');
  const topUps = data.items.filter((i) => i.type === 'top_up');
  const isAllTopUp = data.items.length > 0 && newEsims.length === 0;
  const isMixed = newEsims.length > 0 && topUps.length > 0;
  const shortOrderId = (data.orderRef || data.items[0]?.orderId || 'ORDER').split('-')[0].toUpperCase();

  let subject: string;
  if (isAllTopUp) {
    if (topUps.length === 1) {
      subject = t.topUpSubject(topUps[0].dataGb);
    } else {
      subject = isDe
        ? `✅ Top-Up erfolgreich – ${topUps.length} Aufladungen bestätigt`
        : `✅ Top-Up Successful – ${topUps.length} Recharges Confirmed`;
    }
  } else if (isMixed) {
    subject = isDe
      ? `✨ Deine Bestellung #${shortOrderId} ist bereit (${newEsims.length} neue eSIM(s), ${topUps.length} Top-Up(s))`
      : `✨ Your Order #${shortOrderId} is Ready (${newEsims.length} new eSIM(s), ${topUps.length} Top-Up(s))`;
  } else {
    // All new eSIMs
    if (newEsims.length === 1) {
      subject = data.isLatePayment
        ? (t.esimLateSubject ? t.esimLateSubject(newEsims[0].countryName) : t.esimSubject(newEsims[0].countryName))
        : t.esimSubject(newEsims[0].countryName);
    } else {
      subject = isDe
        ? `📱 Deine ${newEsims.length} eSIMs sind bereit (Bestellung #${shortOrderId})`
        : `📱 Your ${newEsims.length} eSIMs are ready (Order #${shortOrderId})`;
    }
  }

  const emailType = isAllTopUp
    ? 'topup_bestaetigung'
    : (data.isLatePayment ? 'verspaetet_lieferung' : 'esim_lieferung');

  const primaryOrderId = data.items[0]?.orderId || data.orderRef;
  const orderIds = data.items.map((i) => i.orderId);

  await sendMailThroughTransporter({
    to: data.to,
    subject: subject,
    html: buildConsolidatedOrderHtml(data),
    text: buildConsolidatedOrderText(data),
    emailType: emailType,
    metadata: {
      order_id: primaryOrderId,
      order_ids: orderIds,
      order_ref: data.orderRef,
      item_count: data.items.length,
      iccids: data.items.map((i) => i.iccid),
      is_late_payment: data.isLatePayment,
    },
  });
}

// ─── Send eSIM purchase confirmation ─────────────────────────

export async function sendEsimEmail(data: EsimPurchasedData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const t = getEmailTranslations(normLoc);
  const subject = data.isLatePayment ? t.esimLateSubject(data.countryName) : t.esimSubject(data.countryName);

  await sendMailThroughTransporter({
    to:        data.to,
    subject:   subject,
    html:      buildEsimPurchasedHtml(data),
    text:      buildEsimPurchasedText(data),
    emailType: data.isLatePayment ? 'verspaetet_lieferung' : 'esim_lieferung',
    metadata:  { order_id: data.orderId, iccid: data.iccid, country: data.countryName, is_late_payment: data.isLatePayment },
  });
}


// ─── Send Top-Up confirmation ─────────────────────────────────

export async function sendTopUpEmail(data: TopUpConfirmedData & { to: string }): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const t = getEmailTranslations(normLoc);

  await sendMailThroughTransporter({
    to:        data.to,
    subject:   t.topUpSubject(data.dataGb),
    html:      buildTopUpHtml(data),
    text:      buildTopUpText(data),
    emailType: 'topup_bestaetigung',
    metadata:  { iccid: data.iccid, data_gb: data.dataGb },
  });
}

// ─── Send eSIM Cash Earned notification ───────────────────────

export async function sendCashbackEarnedEmail(data: CashbackEarnedData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const t = getEmailTranslations(normLoc);

  await sendMailThroughTransporter({
    to:        data.to,
    subject:   t.cashbackEarnedSubject((Number(data.earnedEur) || 0).toFixed(2)),
    html:      buildCashbackEarnedHtml(data),
    text:      buildCashbackEarnedText(data),
    emailType: 'cashback_gutschrift',
    metadata:  { earned_eur: data.earnedEur, rank: data.rank, order_id: data.orderId },
  });

}


// ─── Send Guest Milestone notification ────────────────────────

export async function sendGuestMilestoneEmail(data: GuestMilestoneData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const t = getEmailTranslations(normLoc);

  await sendMailThroughTransporter({
    to:      data.to,
    subject: t.guestMilestoneSubject,
    html:    buildGuestMilestoneHtml(data),
    text:    buildGuestMilestoneText(data),
  });
}

export async function sendFeedbackInviteEmail(data: FeedbackInviteData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const isEn = normLoc === 'en';
  const shortOrderId = data.orderId.split('-')[0].toUpperCase();
  const subject = isEn 
    ? `✨ How was your experience with PureSim? (#${shortOrderId})`
    : `✨ Wie war deine Erfahrung mit PureSim? (#${shortOrderId})`;

  await sendMailThroughTransporter({
    to:        data.to,
    subject:   subject,
    html:      buildFeedbackInviteHtml(data),
    text:      buildFeedbackInviteText(data),
    emailType: 'feedback_einladung',
    metadata:  { 
      order_id: data.orderId, 
      tariff_name: data.tariffName, 
      country: data.countryName,
      customer_name: data.customerName,
    },
  });
}

export async function sendGenericEmail(opts: { to: string; subject: string; html: string; text?: string; emailType?: string; metadata?: any }): Promise<void> {
  await sendMailThroughTransporter(opts);
}

export async function sendCheckoutNotificationEmail(opts: {
  to: string;
  invoiceId: string;
  coin: string;
  cryptoAmount: string;
  amountEur: number;
  expiresAt: string;
  checkoutLink: string;
  locale?: string;
  durationMins?: number;
}): Promise<void> {
  const normLoc = normalizeEmailLocale(opts.locale);
  const t = getEmailTranslations(normLoc);
  const duration = opts.durationMins && opts.durationMins > 0 ? opts.durationMins : 30;
  const { fullString: berlinTimeFormatted } = formatBerlinTime(opts.expiresAt, normLoc);
  const expiryDisplay = `${berlinTimeFormatted} ${t.validMinutes(duration)}`;

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://puresim.net';
  const logoUrl = `${appUrl}/logo.png`;

  const html = `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff; box-shadow: 0 4px 24px rgba(0,0,0,0.06);">
      <div style="text-align: center; margin-bottom: 20px;">
        <table border="0" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto 12px; border-collapse:collapse;">
          <tr>
            <td align="center" style="vertical-align:middle; padding-right:8px;">
              <img src="${logoUrl}" width="44" height="44" alt="PureSim Logo" style="display:block; width:44px; height:44px; object-fit:contain; border:0; outline:none;" />
            </td>
            <td align="center" style="vertical-align:middle;">
              <span style="font-size:24px; font-weight:800; font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; letter-spacing:-0.5px; line-height:1.2;">
                <span style="color:#1d4ed8;">Pur</span><span style="color:#0ea5e9;">eSim</span>
              </span>
            </td>
          </tr>
        </table>
        <h2 style="color: #0f172a; margin: 0 0 8px; font-size: 20px; font-weight: 800;">${t.checkoutTitle}</h2>
      </div>
      <p style="color: #475569; font-size: 14px; line-height: 1.5;">${t.greeting()}</p>
      <p style="color: #475569; font-size: 14px; line-height: 1.5;">
        ${t.checkoutSub}
      </p>
      <div style="background-color: #f8fafc; border-radius: 8px; padding: 16px; margin: 20px 0; border: 1px solid #f1f5f9;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #334155;">
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">${t.invoiceIdLabel}</td>
            <td style="padding: 6px 0; text-align: right; font-family: monospace; font-weight: bold;">${opts.invoiceId}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">${t.paymentMethodLabel}</td>
            <td style="padding: 6px 0; text-align: right;">${opts.coin}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">${t.amountLabel}</td>
            <td style="padding: 6px 0; text-align: right; font-weight: bold;">${(Number(opts.amountEur) || 0).toFixed(2)} €</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">${t.validUntilLabel}</td>
            <td style="padding: 6px 0; text-align: right; color: #dc2626; font-weight: bold;">${expiryDisplay}</td>
          </tr>
        </table>
      </div>
      <p style="color: #475569; font-size: 14px; line-height: 1.5; margin-bottom: 24px;">
        ${t.checkoutInstruction}
      </p>
      <div style="text-align: center; margin-bottom: 24px;">
        <a href="${opts.checkoutLink}" target="_blank" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; font-weight: bold; border-radius: 6px; text-decoration: none; display: inline-block;">
          ${t.checkoutCta((Number(opts.amountEur) || 0).toFixed(2))}
        </a>
      </div>
      <p style="color: #94a3b8; font-size: 11px; line-height: 1.4;">
        ${t.checkoutIgnoreText}
      </p>
    </div>
  `;

  const text = `
${t.greeting()}

${t.checkoutSub}

${t.invoiceIdLabel} ${opts.invoiceId}
${t.paymentMethodLabel} ${opts.coin}
${t.amountLabel} ${(Number(opts.amountEur) || 0).toFixed(2)} €
${t.validUntilLabel} ${expiryDisplay}

${t.checkoutInstruction}
${opts.checkoutLink}

${t.checkoutIgnoreText}
  `.trim();

  await sendMailThroughTransporter({
    to:        opts.to,
    subject:   t.checkoutSubject(opts.invoiceId),
    html,
    text,
    emailType: 'krypto_checkout',
    metadata:  { invoice_id: opts.invoiceId, coin: opts.coin, amount_eur: opts.amountEur },
  });
}

export async function sendTicketCreatedEmail(data: TicketCreatedData): Promise<void> {
  await sendMailThroughTransporter({
    to:        data.customerEmail,
    subject:   `[PureSim] Support-Ticket empfangen: ${data.ticketNumber}`,
    html:      buildTicketCreatedCustomerHtml(data),
    text:      `Hallo ${data.customerName || 'Kunde'},\n\nwir haben deine Anfrage (${data.ticketNumber}: ${data.subject}) erhalten.\nDu kannst dein Ticket im Dashboard verfolgen:\n${process.env.NEXT_PUBLIC_APP_URL}/dashboard?tab=tickets`,
    emailType: 'support_ticket_erstellt',
    metadata:  { ticket_number: data.ticketNumber, category: data.category },
  });
}

export async function sendTicketAdminAlertEmail(data: TicketCreatedData): Promise<void> {
  const adminEmail = process.env.ADMIN_EMAIL?.trim();
  if (!adminEmail) {
    console.warn('[Admin Alert Email] ADMIN_EMAIL environment variable not set, skipping admin alert email.');
    return;
  }
  await sendMailThroughTransporter({
    to:        adminEmail,
    subject:   `🚨 [Admin Alert] Neues Support-Ticket ${data.ticketNumber} von ${data.customerEmail}`,
    html:      buildTicketCreatedAdminHtml(data),
    text:      `Neues Ticket ${data.ticketNumber} von ${data.customerEmail}.\nBetreff: ${data.subject}\nNachricht:\n${data.description}`,
    emailType: 'admin_ticket_alert',
    metadata:  { ticket_number: data.ticketNumber },
  });
}

export async function sendTicketAnsweredEmail(data: TicketAnsweredData): Promise<void> {
  await sendMailThroughTransporter({
    to:        data.customerEmail,
    subject:   `[PureSim] Antwort auf Support-Ticket ${data.ticketNumber}`,
    html:      buildTicketAnsweredCustomerHtml(data),
    text:      `Hallo ${data.customerName || 'Kunde'},\n\nes gibt eine neue Antwort auf dein Ticket ${data.ticketNumber}:\n\n${data.replyMessage}\n\nAntworten kannst du im Dashboard:\n${process.env.NEXT_PUBLIC_APP_URL}/dashboard?tab=tickets`,
    emailType: 'support_ticket_antwort',
    metadata:  { ticket_number: data.ticketNumber },
  });
}



export async function sendGuestCashReminderEmail(data: GuestExpirationReminderData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const isDe = normLoc === 'de';
  const formattedBalance = (Number(data.balanceEur) || 0).toFixed(2);
  const subject = isDe
    ? `⏰ Dein eSIM Cash Guthaben (${formattedBalance} €) verfällt in Kürze – Jetzt verlängern!`
    : `⏰ Your eSIM Cash balance (${formattedBalance} €) expires soon – Extend now!`;

  await sendMailThroughTransporter({
    to:      data.to,
    subject: subject,
    html:    buildGuestExpirationReminderHtml(data),
    text:    buildGuestExpirationReminderText(data),
  });
}

export async function sendUnderpaymentEmail(data: UnderpaymentData): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const isDe = normLoc === 'de';
  const subject = isDe
    ? `⚠️ Teilzahlung erhalten: Bestellung ${data.orderId}`
    : `⚠️ Partial Payment Received: Order ${data.orderId}`;

  await sendMailThroughTransporter({
    to:        data.to,
    subject:   subject,
    html:      buildUnderpaymentHtml(data),
    text:      buildUnderpaymentText(data),
    emailType: 'krypto_unterzahlung',
    metadata:  { order_id: data.orderId, coin: data.coin, received: data.receivedAmount, expected: data.expectedAmount },
  });
}

const PWD_CHANGED_SUBJECTS: Record<string, string> = {
  de: 'Dein PureSim-Passwort wurde geändert',
  en: 'Your PureSim password has been changed',
  fr: 'Votre mot de passe PureSim a été modifié',
  es: 'Tu contraseña de PureSim ha sido modificada',
  it: 'La tua password PureSim è stata modificata',
  nl: 'Je PureSim-wachtwoord is gewijzigd',
  pl: 'Twoje hasło do PureSim zostało zmienione',
  pt: 'A sua palavra-passe da PureSim foi alterada',
  tr: 'PureSim şifreniz değiştirildi',
  sv: 'Ditt PureSim-lösenord har ändrats',
  da: 'Din PureSim-adgangskode er blevet ændret',
  fi: 'PureSim-salasanasi on vaihdettu',
  cs: 'Vaše heslo k PureSim bylo změněno',
  ro: 'Parola dvs. PureSim a fost modificată',
  hu: 'A PureSim jelszava megváltozott',
};

export async function sendPasswordChangedEmail(data: {
  to: string;
  locale?: string;
  userName?: string;
}): Promise<void> {
  const normLoc = normalizeEmailLocale(data.locale);
  const subject = PWD_CHANGED_SUBJECTS[normLoc] || PWD_CHANGED_SUBJECTS.de;
  const isDe = normLoc === 'de';

  const greeting = data.userName ? `Hallo ${data.userName},` : (isDe ? 'Hallo,' : 'Hello,');
  const mainText = isDe
    ? 'Das Passwort für dein PureSim-Konto wurde soeben erfolgreich geändert. Aus Sicherheitsgründen wurden alle anderen aktiven Sitzungen und Geräte abgemeldet.'
    : 'The password for your PureSim account has just been successfully changed. For security reasons, all other active sessions and devices have been logged out.';
  const warningText = isDe
    ? 'Falls du diese Änderung nicht selbst vorgenommen hast, kontaktiere bitte umgehend unseren Support, um dein Konto zu sichern.'
    : 'If you did not make this change, please contact our support team immediately to secure your account.';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px;">
  <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
    <div style="text-align: center; margin-bottom: 24px;">
      <span style="font-size: 36px;">🔒</span>
      <h2 style="color: #0f172a; margin: 12px 0 4px 0; font-size: 20px;">${subject}</h2>
    </div>
    <p style="color: #334155; font-size: 14px; line-height: 1.6;">${greeting}</p>
    <p style="color: #334155; font-size: 14px; line-height: 1.6;">${mainText}</p>
    <div style="background-color: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 14px; margin: 20px 0;">
      <p style="color: #991b1b; font-size: 13px; line-height: 1.5; margin: 0;"><strong>⚠️ ${warningText}</strong></p>
    </div>
    <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
    <p style="color: #94a3b8; font-size: 12px; text-align: center; margin: 0;">PureSim.net – Global eSIM Shop</p>
  </div>
</body>
</html>`;

  const text = `${greeting}\n\n${mainText}\n\n${warningText}\n\nPureSim.net`;

  await sendMailThroughTransporter({
    to: data.to,
    subject,
    html,
    text,
    emailType: 'passwort_geandert',
  });
}



