import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { maskTail } from '@/lib/esimaccess/client';
import { evaluateSingleEsimByTranNo } from '@/lib/sms-alerts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Official eSIM Access webhook sender IP whitelist (docs.esimaccess.com + verified AWS ap-southeast-1 egress). */
const ESIMACCESS_WEBHOOK_IPS = new Set<string>([
  '3.1.131.226',
  '54.254.74.88',
  '18.136.190.97',
  '18.136.60.197',
  '18.136.19.137',
  '54.151.164.206',
  '52.76.129.149',
  '18.142.83.98',
  ...(process.env.ESIMACCESS_WEBHOOK_EXTRA_IPS
    ? process.env.ESIMACCESS_WEBHOOK_EXTRA_IPS.split(',').map((s) => s.trim()).filter(Boolean)
    : []),
]);

function extractClientIp(req: NextRequest): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return '';
}

function isAllowedWebhookIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/, '').trim();
  if (ESIMACCESS_WEBHOOK_IPS.has(normalized)) return true;
  // Allow localhost ONLY when explicitly enabled for local automated tests (never in production)
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.ESIMACCESS_WEBHOOK_ALLOW_LOCALHOST === 'true' &&
    (normalized === '127.0.0.1' || normalized === '::1')
  ) {
    return true;
  }
  return false;
}

export async function POST(req: NextRequest) {
  const clientIp = extractClientIp(req);
  if (!isAllowedWebhookIp(clientIp)) {
    return NextResponse.json(
      { success: false, error: 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'Invalid JSON' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const notifyType = String(body?.notifyType || body?.type || '').trim().toUpperCase();
  const content = body?.content || body?.obj || {};
  const esimTranNo = typeof content?.esimTranNo === 'string' ? content.esimTranNo.trim() : null;

  // 1. CHECK_HEALTH — immediate 200 acknowledgement for webhook/save validation
  if (notifyType === 'CHECK_HEALTH') {
    return NextResponse.json(
      { success: true, event: 'CHECK_HEALTH' },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // 2. Idempotency key (notifyId if provided, otherwise hash of notifyType + esimTranNo + timestamp/threshold)
  const rawKey =
    body?.notifyId ||
    `${notifyType}:${esimTranNo || ''}:${content?.remainThreshold ?? ''}:${content?.lastUpdateTime ?? ''}:${content?.expiredTime ?? ''}`;
  const eventKey = crypto.createHash('sha256').update(String(rawKey)).digest('hex');

  const inserted = await query<{ event_key: string }>(
    `INSERT INTO public.esim_webhook_events (event_key, notify_type, esim_tran_no)
     VALUES ($1, $2, $3)
     ON CONFLICT (event_key) DO NOTHING
     RETURNING event_key`,
    [eventKey, notifyType || 'UNKNOWN', esimTranNo]
  );

  if (inserted.rows.length === 0) {
    return NextResponse.json(
      { success: true, duplicate: true },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // 3. DATA_USAGE & VALIDITY_USAGE -> trigger Teil B evaluation ONLY (never send SMS directly from webhook)
  if (notifyType === 'DATA_USAGE' || notifyType === 'VALIDITY_USAGE') {
    if (esimTranNo) {
      try {
        const result = await evaluateSingleEsimByTranNo(esimTranNo, `webhook:${notifyType}`);
        console.log(
          `[webhook/esimaccess] ${notifyType} ${maskTail(esimTranNo)} -> ${result.action}`
        );
      } catch (err) {
        console.warn(
          `[webhook/esimaccess] ${notifyType} ${maskTail(esimTranNo)} eval warning:`,
          (err as Error).message
        );
      }
    }
    return NextResponse.json(
      { success: true, handled: true },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // 4. All other / unknown event types: ignore cleanly with 200
  return NextResponse.json(
    { success: true, ignored: true },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
  );
}
