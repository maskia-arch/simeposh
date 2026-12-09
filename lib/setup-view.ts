import { createServiceClient } from '@/lib/supabase/server';
import QRCode from 'qrcode';
import { buildShortUsageUrl, ensureUsageTokenForOrder } from '@/lib/usage-token';

export interface SetupViewData {
  orderId: string;
  orderStatus: string;
  maskedIccid: string;
  hasIccid: boolean;
  setupToken: string;
  checkoutRef: string | null;
  smdpAddress: string;
  activationCode: string;
  apn: string;
  qrCodeDataUrl: string;
  countryName: string;
  countryCode: string | null;
  planName: string;
  flag: string | null;
  dataGb: number | null;
  validityDays: number;
  siblingEsims: { setupToken: string; countryName: string; flag: string | null; orderId: string; usageSmsEnabled: boolean; isExpired: boolean }[];
  usageSmsEnabled: boolean;
  usageCheckUrl: string | null;
  isExpired: boolean;
}

const VALID_TOKEN_RE = /^[a-zA-Z0-9_-]{16,128}$/;

/**
 * Loads sanitized, tamper-proof setup data for a single eSIM by opaque setup_token.
 * Never exposes full ICCID, wholesale prices, supplier package codes, or raw provider data.
 */
export async function loadSetupViewData(rawToken: string | null | undefined): Promise<SetupViewData | null> {
  const token = (rawToken || '').trim();
  if (!token || !VALID_TOKEN_RE.test(token)) {
    return null;
  }

  const db = createServiceClient();

  const { data: order, error } = await db
    .from('orders')
    .select(
      'id, status, order_type, iccid, smdp_address, activation_code, apn, period_num, checkout_ref, setup_token, esim_tran_no, esim_expired_at, usage_sms_enabled, tariff_id, tariffs(name, country_name, country_code, flag_emoji, data_gb, validity_days)'
    )
    .eq('setup_token', token)
    .maybeSingle();

  if (error || !order || !['completed', 'paid', 'provisioning'].includes(order.status)) {
    return null;
  }

  const tariff = (order as any).tariffs;
  const countryName = tariff?.country_name || 'eSIM';
  const countryCode = tariff?.country_code || null;
  const planName = tariff?.name || countryName;
  const flag = tariff?.flag_emoji || countryCode || '🌐';
  const dataGb = order.period_num ? null : (tariff?.data_gb ?? null);
  const validityDays = order.period_num ?? tariff?.validity_days ?? 1;

  // Masked ICCID: only last 4 digits in initial HTML/RSC
  const maskedIccid = order.iccid ? `•••• ${order.iccid.slice(-4)}` : '';

  // Sibling eSIMs in same checkout (strictly new_esim orders with valid setup_token)
  let siblingEsims: SetupViewData['siblingEsims'] = [];
  if (order.checkout_ref) {
    try {
      const { data: siblings } = await db
        .from('orders')
        .select('id, setup_token, order_type, usage_sms_enabled, esim_expired_at, tariffs(country_name, country_code, flag_emoji)')
        .eq('checkout_ref', order.checkout_ref)
        .in('status', ['completed', 'paid', 'provisioning'])
        .order('created_at', { ascending: true });

      const newEsimSiblings = (siblings || []).filter(
        (s: any) => s.setup_token && s.order_type !== 'top_up'
      );

      if (newEsimSiblings.length > 1) {
        const nowMs = Date.now();
        siblingEsims = newEsimSiblings.map((s: any) => ({
          orderId: s.id,
          setupToken: s.setup_token,
          countryName: s.tariffs?.country_name || 'eSIM',
          flag: s.tariffs?.country_code || s.tariffs?.flag_emoji || null,
          usageSmsEnabled: s.usage_sms_enabled !== false,
          isExpired: Boolean(s.esim_expired_at && new Date(s.esim_expired_at).getTime() <= nowMs),
        }));
      }
    } catch {
      // Non-critical: sibling lookup failed
    }
  }

  // Generate QR code server-side (full LPA string if smdp_address is available)
  let qrCodeDataUrl = '';
  const qrPayload =
    order.smdp_address && order.activation_code && !order.activation_code.startsWith('LPA:')
      ? `LPA:1$${order.smdp_address}$${order.activation_code}`
      : order.activation_code;

  if (qrPayload) {
    try {
      qrCodeDataUrl = await QRCode.toDataURL(qrPayload, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
        color: { dark: '#000000', light: '#ffffff' },
      });
    } catch {
      // Non-critical: QR generation failed
    }
  }

  const usageSmsEnabled = (order as any).usage_sms_enabled !== false;
  const isExpired = Boolean(
    (order as any).esim_expired_at && new Date((order as any).esim_expired_at).getTime() <= Date.now()
  );

  // Only generate/surface /t/ shortlink when SMS alerts are enabled
  let usageCheckUrl: string | null = null;
  if (usageSmsEnabled && (order as any).esim_tran_no) {
    try {
      const tok = await ensureUsageTokenForOrder({
        orderId: order.id,
        esimTranNo: (order as any).esim_tran_no,
        expiredTime: (order as any).esim_expired_at ?? null,
      });
      usageCheckUrl = buildShortUsageUrl(tok.token);
    } catch {
      usageCheckUrl = null;
    }
  }

  return {
    orderId: order.id,
    orderStatus: order.status,
    maskedIccid,
    hasIccid: Boolean(order.iccid),
    setupToken: (order as any).setup_token,
    checkoutRef: order.checkout_ref ?? null,
    smdpAddress: order.smdp_address || '',
    activationCode: order.activation_code || '',
    apn: order.apn || 'globaldata',
    qrCodeDataUrl,
    countryName,
    countryCode,
    planName,
    flag,
    dataGb,
    validityDays,
    siblingEsims,
    usageSmsEnabled,
    usageCheckUrl,
    isExpired,
  };
}
