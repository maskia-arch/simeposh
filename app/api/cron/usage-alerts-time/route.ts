import { NextRequest, NextResponse } from 'next/server';
import { runTimeAlertJob } from '@/lib/sms-alerts';
import { PRIVATE_NO_STORE_HEADERS } from '@/lib/esim-rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isAuthorizedCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // fail-closed
  const auth = req.headers.get('authorization');
  if (auth === `Bearer ${secret}`) return true;
  const qp = req.nextUrl.searchParams.get('secret');
  return Boolean(qp && qp === secret);
}

/**
 * 15-Minute Time Alert Job:
 * Purely local evaluation from persisted expired_time and total_duration (0 provider API calls).
 */
export async function GET(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  }
  const dryRunParam = req.nextUrl.searchParams.get('dryRun');
  const dryRun = dryRunParam === '1' || dryRunParam === 'true' ? true : undefined;
  const result = await runTimeAlertJob({ dryRun });
  return NextResponse.json(result, { status: 200, headers: PRIVATE_NO_STORE_HEADERS });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
