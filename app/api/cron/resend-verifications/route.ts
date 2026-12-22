import { NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { sendVerificationEmailForUser } from '@/lib/email/verification';
import { isBlockedEmailDomain } from '@/lib/validation/email';
import { getEmailQuotaStatus } from '@/lib/email/quota';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const authHeader = req.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;

    // Fail closed: CRON_SECRET must be configured and match
    if (!cronSecret) {
      return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
    }
    if (authHeader !== `Bearer ${cronSecret}`) {
      const url = new URL(req.url);
      const keyParam = url.searchParams.get('key');
      if (keyParam !== cronSecret) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const quota = await getEmailQuotaStatus();
    if (!quota.canSendMarketing) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: 'email_quota_buffer_active',
        dailyRemaining: quota.dailyRemaining,
      });
    }

    // Only remind accounts created in the last 72 hours (NOT 30 days!) and at most 10 per run
    const unverifiedRes = await query(
      `SELECT id, email, locale, created_at
       FROM public.users
       WHERE (is_verified IS FALSE OR is_verified IS NULL)
         AND deleted_at IS NULL
         AND created_at > NOW() - INTERVAL '72 hours'
         AND created_at < NOW() - INTERVAL '24 hours'
       ORDER BY created_at DESC
       LIMIT 10`
    );

    const unverifiedUsers = unverifiedRes.rows;
    let sentCount = 0;
    let skippedBlocked = 0;
    const errors: string[] = [];

    for (const user of unverifiedUsers) {
      try {
        if (isBlockedEmailDomain(user.email)) {
          skippedBlocked++;
          continue;
        }

        // Strict 24-hour cooldown & max 2 total verification emails sent per unverified user
        const historyRes = await query<{ cnt: string; recent: boolean }>(
          `SELECT
             count(*) AS cnt,
             bool_or(sent_at > NOW() - INTERVAL '24 hours') AS recent
           FROM public.sent_emails
           WHERE lower(recipient_email) = lower($1)
             AND email_type IN ('email_verifizierung', 'custom')`,
          [user.email]
        );
        const sentCnt = parseInt(historyRes.rows[0]?.cnt || '0', 10);
        const sentRecently = Boolean(historyRes.rows[0]?.recent);

        if (sentRecently || sentCnt >= 2) {
          continue;
        }

        await sendVerificationEmailForUser(user.id, user.email, undefined, user.locale || 'de');
        sentCount++;
        console.log(`[cron/resend-verifications] Sent activation reminder to ${user.email} (id: ${user.id})`);
      } catch (err: any) {
        console.error(`[cron/resend-verifications] Failed to send email to ${user.email}:`, err);
        errors.push(`${user.email}: ${err.message}`);
      }
    }

    return NextResponse.json({
      ok: true,
      timestamp: new Date().toISOString(),
      unverifiedChecked: unverifiedUsers.length,
      emailsSent: sentCount,
      skippedBlocked,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (err: any) {
    console.error('[cron/resend-verifications Error]', err);
    return NextResponse.json({ error: err.message || 'Cron execution failed' }, { status: 500 });
  }
}
