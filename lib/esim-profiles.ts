import { query } from '@/lib/db';
import {
  maskTail,
  normalizeEsimStatus,
  queryEsimProfiles,
  queryEsimUsageBatch,
  type EsimDetail,
  type EsimQueryProfile,
  type EsimUsageQueryItem,
} from '@/lib/esimaccess/client';
import { ensureUsageTokenForOrder } from '@/lib/usage-token';

export interface PersistedEsimRow {
  orderId: string;
  userId: string | null;
  checkoutRef: string | null;
  setupToken: string | null;
  locale: string;
  iccid: string | null;
  esimTranNo: string | null;
  providerOrderNo: string | null;
  esimProviderStatus: string | null;
  esimLifecycle: string | null;
  smdpStatus: string | null;
  expiredTime: string | null;
  activateTime: string | null;
  totalDuration: number | null;
  durationUnit: string | null;
  dataType: number | null;
  supportTopUpType: number | null;
  smsStatus: number | null;
  countryCode: string | null;
  countryName: string | null;
  countrySlug: string | null;
  planName: string | null;
  tariffType: string;
  locationCodes: string[] | null;
  totalVolumeBytes: number | null;
  dataUsedBytes: number | null;
  dataRemainingBytes: number | null;
  dailyHighspeedBytes: number | null;
  lastUpdateTime: string | null;
  usageCachedAt: string | null;
  usageLastRefreshAt: string | null;
  usageSmsEnabled: boolean;
  usageCycle: number;
  topupCount: number;
  createdAt: string;
}

export function maskIccidShort(iccid: string | null | undefined): string {
  if (!iccid) return '…';
  const clean = iccid.replace(/\s+/g, '');
  return clean.length >= 4 ? `…${clean.slice(-4)}` : `…${clean}`;
}

export type PublicUsageStatus = 'active' | 'not_installed' | 'depleted' | 'expired';

/**
 * Derive customer-facing status from provider esimStatus / smdpStatus / remainingBytes / expiresAt.
 */
export function derivePublicEsimStatus(params: {
  providerStatus: string | null;
  smdpStatus: string | null;
  activateTime: string | null;
  expiresAt: string | null;
  remainingBytes: number | null;
  totalBytes: number | null;
  now?: Date;
}): PublicUsageStatus {
  const nowMs = (params.now ?? new Date()).getTime();
  const raw = (params.providerStatus ?? '').toUpperCase();
  const smdp = (params.smdpStatus ?? '').toUpperCase();

  // Check explicit expiry or cancellation
  if (/(USED_?EXPIRED|UNUSED_?EXPIRED|EXPIRED|CANCEL|REVOKE)/.test(raw)) {
    return 'expired';
  }
  if (params.expiresAt) {
    const expMs = new Date(params.expiresAt).getTime();
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      return 'expired';
    }
  }

  // Depleted (volume used up, validity may remain)
  if (/USED_?UP|DEPLET/.test(raw)) {
    return 'depleted';
  }
  if (
    params.totalBytes !== null &&
    params.totalBytes > 0 &&
    params.remainingBytes !== null &&
    params.remainingBytes <= 0 &&
    (/IN_?USE|ACTIVE|ENABLED/.test(raw) || Boolean(params.activateTime))
  ) {
    return 'depleted';
  }

  // Active / In Use
  if (/IN_?USE|ACTIVE|ONBOARD/.test(raw) || smdp === 'ENABLED') {
    return 'active';
  }

  // Not yet installed
  if (
    /GOT_?RESOURCE|NEW|READY|NOT_?ACTIVATED|RELEASED/.test(raw) ||
    smdp === 'RELEASED' ||
    smdp === 'DOWNLOAD' ||
    !params.activateTime
  ) {
    return 'not_installed';
  }

  return 'active';
}

export function isUnlimitedPlan(dataType: number | null, tariffType: string | null): boolean {
  if (dataType !== null && dataType >= 2 && dataType <= 4) return true;
  return tariffType === 'unlimited_eco' || tariffType === 'unlimited_pro' || tariffType === 'unlimited_real';
}

/**
 * Persist full provider metadata into esim_profiles (PK: esim_tran_no) and orders right after allocateEsim().
 * Missing provider values stay NULL (never coerced to 0).
 */
export async function persistAllocatedEsimMetadata(params: {
  orderId: string;
  esim: EsimDetail;
  countryCode: string | null;
  tariffType: string | null;
  fallbackSupportTopUpType?: number | null;
  fallbackDuration?: number | null;
  fallbackDurationUnit?: string | null;
  fallbackDataType?: number | null;
  fallbackSmsStatus?: number | null;
}): Promise<{ usageToken: string | null }> {
  const e = params.esim;
  const totalBytes = e.totalVolume ?? null;
  const usedBytes = e.orderUsage ?? null;
  const remainingBytes =
    totalBytes !== null && usedBytes !== null ? Math.max(0, totalBytes - usedBytes) : totalBytes;

  const totalDuration = e.totalDuration ?? params.fallbackDuration ?? null;
  const durationUnit = e.durationUnit ?? params.fallbackDurationUnit ?? (totalDuration !== null ? 'DAY' : null);
  const dataType = e.dataType ?? params.fallbackDataType ?? null;
  const supportTopUpType = e.supportTopUpType ?? params.fallbackSupportTopUpType ?? null;
  const smsStatus = e.smsStatus ?? params.fallbackSmsStatus ?? null;
  const countryCode = params.countryCode ?? e.locationCode ?? null;
  const lifecycle = e.esimStatus ? normalizeEsimStatus(e.esimStatus) : 'new';

  await query(
    `UPDATE public.orders
     SET
       esim_tran_no = COALESCE($2, esim_tran_no),
       provider_order_no = COALESCE($3, provider_order_no),
       esim_provider_status = COALESCE($4, esim_provider_status),
       esim_status = $5,
       smdp_status = COALESCE($6, smdp_status),
       esim_expired_at = COALESCE($7::timestamptz, esim_expired_at),
       esim_activated_at = COALESCE($8::timestamptz, esim_activated_at),
       total_duration = COALESCE($9, total_duration),
       duration_unit = COALESCE($10, duration_unit),
       data_type = COALESCE($11, data_type),
       support_top_up_type = COALESCE($12, support_top_up_type),
       sms_status = COALESCE($13, sms_status),
       esim_country_code = COALESCE($14, esim_country_code),
       esim_tariff_type = COALESCE($15, esim_tariff_type),
       data_total_bytes = COALESCE($16, data_total_bytes),
       data_used_bytes = COALESCE($17, data_used_bytes),
       data_remaining_bytes = COALESCE($18, data_remaining_bytes),
       esim_usage_updated_at = now(),
       usage_sms_enabled = COALESCE(usage_sms_enabled, true),
       updated_at = now()
     WHERE id = $1`,
    [
      params.orderId,
      e.esimTranNo ?? null,
      e.providerOrderNo ?? null,
      e.esimStatus ?? null,
      lifecycle,
      e.smdpStatus ?? null,
      e.expiredTime ?? null,
      e.activateTime ?? null,
      totalDuration,
      durationUnit,
      dataType,
      supportTopUpType,
      smsStatus,
      countryCode,
      params.tariffType ?? null,
      totalBytes,
      usedBytes,
      remainingBytes,
    ]
  );

  let usageToken: string | null = null;
  if (e.esimTranNo) {
    await query(
      `INSERT INTO public.esim_profiles (
        esim_tran_no, order_id, provider_order_no, iccid, esim_status, smdp_status,
        expired_time, activate_time, total_duration, duration_unit, data_type,
        support_top_up_type, sms_status, country_code, tariff_type,
        total_volume_bytes, data_used_bytes, data_remaining_bytes,
        usage_cached_at, usage_sms_enabled, usage_cycle
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7::timestamptz, $8::timestamptz, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17, $18,
        now(), true, 1
      )
      ON CONFLICT (esim_tran_no) DO UPDATE SET
        order_id = COALESCE(EXCLUDED.order_id, public.esim_profiles.order_id),
        provider_order_no = COALESCE(EXCLUDED.provider_order_no, public.esim_profiles.provider_order_no),
        iccid = COALESCE(EXCLUDED.iccid, public.esim_profiles.iccid),
        esim_status = COALESCE(EXCLUDED.esim_status, public.esim_profiles.esim_status),
        smdp_status = COALESCE(EXCLUDED.smdp_status, public.esim_profiles.smdp_status),
        expired_time = COALESCE(EXCLUDED.expired_time, public.esim_profiles.expired_time),
        activate_time = COALESCE(EXCLUDED.activate_time, public.esim_profiles.activate_time),
        total_duration = COALESCE(EXCLUDED.total_duration, public.esim_profiles.total_duration),
        duration_unit = COALESCE(EXCLUDED.duration_unit, public.esim_profiles.duration_unit),
        data_type = COALESCE(EXCLUDED.data_type, public.esim_profiles.data_type),
        support_top_up_type = COALESCE(EXCLUDED.support_top_up_type, public.esim_profiles.support_top_up_type),
        sms_status = COALESCE(EXCLUDED.sms_status, public.esim_profiles.sms_status),
        country_code = COALESCE(EXCLUDED.country_code, public.esim_profiles.country_code),
        tariff_type = COALESCE(EXCLUDED.tariff_type, public.esim_profiles.tariff_type),
        total_volume_bytes = COALESCE(EXCLUDED.total_volume_bytes, public.esim_profiles.total_volume_bytes),
        data_used_bytes = COALESCE(EXCLUDED.data_used_bytes, public.esim_profiles.data_used_bytes),
        data_remaining_bytes = COALESCE(EXCLUDED.data_remaining_bytes, public.esim_profiles.data_remaining_bytes),
        usage_cached_at = now(),
        updated_at = now()`,
      [
        e.esimTranNo,
        params.orderId,
        e.providerOrderNo ?? null,
        e.iccid,
        e.esimStatus ?? null,
        e.smdpStatus ?? null,
        e.expiredTime ?? null,
        e.activateTime ?? null,
        totalDuration,
        durationUnit,
        dataType,
        supportTopUpType,
        smsStatus,
        countryCode,
        params.tariffType ?? null,
        totalBytes,
        usedBytes,
        remainingBytes,
      ]
    );

    const tok = await ensureUsageTokenForOrder({
      orderId: params.orderId,
      esimTranNo: e.esimTranNo,
      expiredTime: e.expiredTime ?? null,
    });
    usageToken = tok.token;
  }

  return { usageToken };
}

/**
 * After a successful top-up, query fresh profile state from eSIM Access,
 * increment usage_cycle (resetting SMS thresholds for the new cycle),
 * persist updated totalVolume / expiredTime / totalDuration, and extend /t/{token} expiry.
 */
export async function refreshEsimAfterTopUp(params: {
  iccid: string;
  esimTranNo?: string | null;
  topUpOrderId?: string;
}): Promise<void> {
  try {
    // Locate original new_esim order by esimTranNo (preferred) or iccid
    const parentRes = await query<{ id: string; esim_tran_no: string | null; usage_cycle: number }>(
      params.esimTranNo
        ? `SELECT id, esim_tran_no, usage_cycle FROM public.orders WHERE esim_tran_no = $1 LIMIT 1`
        : `SELECT id, esim_tran_no, usage_cycle FROM public.orders
           WHERE order_type = 'new_esim' AND status = 'completed' AND iccid = $1
           ORDER BY created_at DESC LIMIT 1`,
      [params.esimTranNo || params.iccid]
    );
    const parent = parentRes.rows[0];
    const lookupTranNo = params.esimTranNo || parent?.esim_tran_no || undefined;

    const qRes = await queryEsimProfiles(
      lookupTranNo ? { esimTranNo: lookupTranNo } : { iccid: params.iccid }
    );
    const p: EsimQueryProfile | undefined = qRes.success ? qRes.profiles[0] : undefined;

    const resolvedTranNo = p?.esimTranNo || lookupTranNo || null;
    const totalBytes = p?.totalVolume ?? null;
    const usedBytes = p?.orderUsage ?? null;
    const remainingBytes =
      totalBytes !== null && usedBytes !== null ? Math.max(0, totalBytes - usedBytes) : null;

    if (parent) {
      const nextCycle = (parent.usage_cycle ?? 1) + 1;
      await query(
        `UPDATE public.orders
         SET
           esim_tran_no = COALESCE($2, esim_tran_no),
           esim_provider_status = COALESCE($3, esim_provider_status),
           esim_status = COALESCE($4, esim_status),
           smdp_status = COALESCE($5, smdp_status),
           esim_expired_at = COALESCE($6::timestamptz, esim_expired_at),
           total_duration = COALESCE($7, total_duration),
           duration_unit = COALESCE($8, duration_unit),
           data_total_bytes = COALESCE($9, data_total_bytes),
           data_used_bytes = COALESCE($10, data_used_bytes),
           data_remaining_bytes = COALESCE($11, data_remaining_bytes),
           usage_cycle = $12,
           esim_usage_updated_at = now(),
           updated_at = now()
         WHERE id = $1`,
        [
          parent.id,
          resolvedTranNo,
          p?.esimStatus ?? null,
          p?.esimStatus ? normalizeEsimStatus(p.esimStatus) : null,
          p?.smdpStatus ?? null,
          p?.expiredTime ?? null,
          p?.totalDuration ?? null,
          p?.durationUnit ?? null,
          totalBytes,
          usedBytes,
          remainingBytes,
          nextCycle,
        ]
      );

      if (resolvedTranNo) {
        await query(
          `INSERT INTO public.esim_profiles (
             esim_tran_no, order_id, iccid, esim_status, smdp_status, expired_time,
             total_duration, duration_unit, data_type, support_top_up_type, sms_status,
             total_volume_bytes, data_used_bytes, data_remaining_bytes,
             usage_cached_at, usage_cycle
           ) VALUES (
             $1, $2, $3, $4, $5, $6::timestamptz,
             $7, $8, $9, $10, $11,
             $12, $13, $14,
             now(), $15
           )
           ON CONFLICT (esim_tran_no) DO UPDATE SET
             esim_status = COALESCE(EXCLUDED.esim_status, public.esim_profiles.esim_status),
             smdp_status = COALESCE(EXCLUDED.smdp_status, public.esim_profiles.smdp_status),
             expired_time = COALESCE(EXCLUDED.expired_time, public.esim_profiles.expired_time),
             total_duration = COALESCE(EXCLUDED.total_duration, public.esim_profiles.total_duration),
             duration_unit = COALESCE(EXCLUDED.duration_unit, public.esim_profiles.duration_unit),
             data_type = COALESCE(EXCLUDED.data_type, public.esim_profiles.data_type),
             support_top_up_type = COALESCE(EXCLUDED.support_top_up_type, public.esim_profiles.support_top_up_type),
             sms_status = COALESCE(EXCLUDED.sms_status, public.esim_profiles.sms_status),
             total_volume_bytes = COALESCE(EXCLUDED.total_volume_bytes, public.esim_profiles.total_volume_bytes),
             data_used_bytes = COALESCE(EXCLUDED.data_used_bytes, public.esim_profiles.data_used_bytes),
             data_remaining_bytes = COALESCE(EXCLUDED.data_remaining_bytes, public.esim_profiles.data_remaining_bytes),
             usage_cached_at = now(),
             usage_cycle = EXCLUDED.usage_cycle,
             updated_at = now()`,
          [
            resolvedTranNo,
            parent.id,
            p?.iccid ?? params.iccid,
            p?.esimStatus ?? null,
            p?.smdpStatus ?? null,
            p?.expiredTime ?? null,
            p?.totalDuration ?? null,
            p?.durationUnit ?? null,
            p?.dataType ?? null,
            p?.supportTopUpType ?? null,
            p?.smsStatus ?? null,
            totalBytes,
            usedBytes,
            remainingBytes,
            nextCycle,
          ]
        );

        await ensureUsageTokenForOrder({
          orderId: parent.id,
          esimTranNo: resolvedTranNo,
          expiredTime: p?.expiredTime ?? null,
        });
      }
    }
  } catch (err) {
    console.warn(`[esim-profiles] refreshEsimAfterTopUp warning for ${maskTail(params.iccid)}:`, (err as Error).message);
  }
}

/**
 * Write a usage/query result item into esim_profiles & orders cache (used by both Teil A and Teil B hourly job).
 */
export async function saveUsageItemToCache(
  item: EsimUsageQueryItem,
  opts?: { markManualRefresh?: boolean }
): Promise<void> {
  const totalBytes = item.totalData;
  const usedBytes = item.dataUsage;
  const remainingBytes =
    totalBytes !== null && usedBytes !== null ? Math.max(0, totalBytes - usedBytes) : null;

  await query(
    `UPDATE public.esim_profiles
     SET
       total_volume_bytes = COALESCE($2, total_volume_bytes),
       data_used_bytes = COALESCE($3, data_used_bytes),
       data_remaining_bytes = COALESCE($4, data_remaining_bytes),
       daily_highspeed_bytes = COALESCE($5, daily_highspeed_bytes),
       last_update_time = COALESCE($6::timestamptz, last_update_time),
       usage_cached_at = now(),
       usage_last_refresh_at = CASE WHEN $7::boolean THEN now() ELSE usage_last_refresh_at END,
       updated_at = now()
     WHERE esim_tran_no = $1`,
    [
      item.esimTranNo,
      totalBytes,
      usedBytes,
      remainingBytes,
      item.dailyHighspeedBytes ?? null,
      item.lastUpdateTime ?? null,
      Boolean(opts?.markManualRefresh),
    ]
  );

  await query(
    `UPDATE public.orders
     SET
       data_total_bytes = COALESCE($2, data_total_bytes),
       data_used_bytes = COALESCE($3, data_used_bytes),
       data_remaining_bytes = COALESCE($4, data_remaining_bytes),
       daily_highspeed_bytes = COALESCE($5, daily_highspeed_bytes),
       esim_usage_updated_at = COALESCE($6::timestamptz, esim_usage_updated_at),
       usage_last_refresh_at = CASE WHEN $7::boolean THEN now() ELSE usage_last_refresh_at END,
       updated_at = now()
     WHERE esim_tran_no = $1`,
    [
      item.esimTranNo,
      totalBytes,
      usedBytes,
      remainingBytes,
      item.dailyHighspeedBytes ?? null,
      item.lastUpdateTime ?? null,
      Boolean(opts?.markManualRefresh),
    ]
  );
}

/**
 * Load a persisted eSIM row joined with esim_profiles, tariffs, and esims.topup_count by orderId.
 */
export async function loadPersistedEsimByOrderId(orderId: string): Promise<PersistedEsimRow | null> {
  const res = await query<any>(
    `SELECT
       o.id AS order_id,
       o.user_id,
       o.checkout_ref,
       o.setup_token,
       COALESCE(o.locale, 'de') AS locale,
       COALESCE(ep.iccid, o.iccid) AS iccid,
       COALESCE(ep.esim_tran_no, o.esim_tran_no) AS esim_tran_no,
       COALESCE(ep.provider_order_no, o.provider_order_no) AS provider_order_no,
       COALESCE(ep.esim_status, o.esim_provider_status) AS esim_provider_status,
       o.esim_status AS esim_lifecycle,
       COALESCE(ep.smdp_status, o.smdp_status) AS smdp_status,
       COALESCE(ep.expired_time, o.esim_expired_at) AS expired_time,
       COALESCE(ep.activate_time, o.esim_activated_at) AS activate_time,
       COALESCE(ep.total_duration, o.total_duration, o.period_num, t.validity_days) AS total_duration,
       COALESCE(ep.duration_unit, o.duration_unit, 'DAY') AS duration_unit,
       COALESCE(ep.data_type, o.data_type) AS data_type,
       COALESCE(ep.support_top_up_type, o.support_top_up_type, t.support_top_up_type) AS support_top_up_type,
       COALESCE(ep.sms_status, o.sms_status) AS sms_status,
       COALESCE(ep.country_code, o.esim_country_code, t.country_code) AS country_code,
       t.country_name,
       t.name AS plan_name,
       COALESCE(ep.tariff_type, o.esim_tariff_type, t.tariff_type, 'travel_standard') AS tariff_type,
       t.location_codes,
       COALESCE(ep.total_volume_bytes, o.data_total_bytes) AS total_volume_bytes,
       COALESCE(ep.data_used_bytes, o.data_used_bytes) AS data_used_bytes,
       COALESCE(ep.data_remaining_bytes, o.data_remaining_bytes) AS data_remaining_bytes,
       COALESCE(ep.daily_highspeed_bytes, o.daily_highspeed_bytes) AS daily_highspeed_bytes,
       COALESCE(ep.last_update_time, o.esim_usage_updated_at) AS last_update_time,
       ep.usage_cached_at,
       COALESCE(ep.usage_last_refresh_at, o.usage_last_refresh_at) AS usage_last_refresh_at,
       COALESCE(o.usage_sms_enabled, ep.usage_sms_enabled, true) AS usage_sms_enabled,
       COALESCE(ep.usage_cycle, o.usage_cycle, 1) AS usage_cycle,
       COALESCE(e.topup_count, 0) AS topup_count,
       o.created_at
     FROM public.orders o
     LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no OR (o.esim_tran_no IS NULL AND ep.order_id = o.id)
     LEFT JOIN public.tariffs t ON t.id = o.tariff_id
     LEFT JOIN public.esims e ON e.iccid = o.iccid
     WHERE o.id = $1 AND o.order_type = 'new_esim'
     LIMIT 1`,
    [orderId]
  );

  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    orderId: r.order_id,
    userId: r.user_id,
    checkoutRef: r.checkout_ref,
    setupToken: r.setup_token,
    locale: r.locale || 'de',
    iccid: r.iccid,
    esimTranNo: r.esim_tran_no,
    providerOrderNo: r.provider_order_no,
    esimProviderStatus: r.esim_provider_status,
    esimLifecycle: r.esim_lifecycle,
    smdpStatus: r.smdp_status,
    expiredTime: r.expired_time ? new Date(r.expired_time).toISOString() : null,
    activateTime: r.activate_time ? new Date(r.activate_time).toISOString() : null,
    totalDuration: r.total_duration !== null ? Number(r.total_duration) : null,
    durationUnit: r.duration_unit,
    dataType: r.data_type !== null ? Number(r.data_type) : null,
    supportTopUpType: r.support_top_up_type !== null ? Number(r.support_top_up_type) : null,
    smsStatus: r.sms_status !== null ? Number(r.sms_status) : null,
    countryCode: r.country_code,
    countryName: r.country_name,
    countrySlug: r.country_name ? r.country_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : null,
    planName: r.plan_name,
    tariffType: r.tariff_type,
    locationCodes: Array.isArray(r.location_codes) ? r.location_codes : null,
    totalVolumeBytes: r.total_volume_bytes !== null ? Number(r.total_volume_bytes) : null,
    dataUsedBytes: r.data_used_bytes !== null ? Number(r.data_used_bytes) : null,
    dataRemainingBytes: r.data_remaining_bytes !== null ? Number(r.data_remaining_bytes) : null,
    dailyHighspeedBytes: r.daily_highspeed_bytes !== null ? Number(r.daily_highspeed_bytes) : null,
    lastUpdateTime: r.last_update_time ? new Date(r.last_update_time).toISOString() : null,
    usageCachedAt: r.usage_cached_at ? new Date(r.usage_cached_at).toISOString() : null,
    usageLastRefreshAt: r.usage_last_refresh_at ? new Date(r.usage_last_refresh_at).toISOString() : null,
    usageSmsEnabled: r.usage_sms_enabled !== false,
    usageCycle: Number(r.usage_cycle || 1),
    topupCount: Number(r.topup_count || 0),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/**
 * Fetch fresh usage + profile metadata from eSIM Access for a single eSIM and update DB cache.
 * Never fakes 0% or 100% on provider failure — returns { ok: false } instead.
 */
export async function syncSingleEsimUsageFromProvider(
  row: PersistedEsimRow,
  opts?: { markManualRefresh?: boolean }
): Promise<{ ok: boolean; row: PersistedEsimRow }> {
  try {
    let tranNo = row.esimTranNo;
    let profile: EsimQueryProfile | null = null;

    // Step 1: If we lack esimTranNo, expiredTime, status, or dataType, call esim/query
    const needsProfileQuery =
      !tranNo ||
      !row.esimProviderStatus ||
      !row.expiredTime ||
      row.dataType === null ||
      row.supportTopUpType === null ||
      row.smsStatus === null;

    if (needsProfileQuery && (tranNo || row.iccid)) {
      const qRes = await queryEsimProfiles(tranNo ? { esimTranNo: tranNo } : { iccid: row.iccid! });
      if (!qRes.success) {
        return { ok: false, row };
      }
      profile = qRes.profiles[0] ?? null;
      if (profile?.esimTranNo) {
        tranNo = profile.esimTranNo;
      }
    }

    // Step 2: Call usage/query by esimTranNo (primary key)
    let usageItem: EsimUsageQueryItem | null = null;
    if (tranNo) {
      const uRes = await queryEsimUsageBatch([tranNo]);
      if (!uRes.success) {
        return { ok: false, row };
      }
      usageItem = uRes.items.find((i) => i.esimTranNo === tranNo) ?? uRes.items[0] ?? null;
    } else {
      return { ok: false, row };
    }

    // Step 3: Merge & persist without coercing missing values to 0
    const totalBytes = usageItem?.totalData ?? profile?.totalVolume ?? row.totalVolumeBytes;
    const usedBytes = usageItem?.dataUsage ?? profile?.orderUsage ?? row.dataUsedBytes;
    const remainingBytes =
      totalBytes !== null && usedBytes !== null
        ? Math.max(0, totalBytes - usedBytes)
        : row.dataRemainingBytes;
    const dailyHighspeedBytes =
      usageItem?.dailyHighspeedBytes ?? profile?.dailyHighspeedBytes ?? row.dailyHighspeedBytes;
    const lastUpdateTime = usageItem?.lastUpdateTime ?? row.lastUpdateTime;
    const esimStatus = profile?.esimStatus ?? row.esimProviderStatus;
    const smdpStatus = profile?.smdpStatus ?? row.smdpStatus;
    const expiredTime = profile?.expiredTime ?? row.expiredTime;
    const activateTime = profile?.activateTime ?? row.activateTime;
    const totalDuration = profile?.totalDuration ?? row.totalDuration;
    const durationUnit = profile?.durationUnit ?? row.durationUnit;
    const dataType = profile?.dataType ?? row.dataType;
    const supportTopUpType = profile?.supportTopUpType ?? row.supportTopUpType;
    const smsStatus = profile?.smsStatus ?? row.smsStatus;
    const lifecycle = esimStatus ? normalizeEsimStatus(esimStatus) : row.esimLifecycle;

    await query(
      `INSERT INTO public.esim_profiles (
         esim_tran_no, order_id, provider_order_no, iccid, esim_status, smdp_status,
         expired_time, activate_time, total_duration, duration_unit, data_type,
         support_top_up_type, sms_status, country_code, tariff_type,
         total_volume_bytes, data_used_bytes, data_remaining_bytes, daily_highspeed_bytes,
         last_update_time, usage_cached_at, usage_last_refresh_at, usage_sms_enabled, usage_cycle
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7::timestamptz, $8::timestamptz, $9, $10, $11,
         $12, $13, $14, $15,
         $16, $17, $18, $19,
         $20::timestamptz, now(), CASE WHEN $21::boolean THEN now() ELSE NULL END, $22, $23
       )
       ON CONFLICT (esim_tran_no) DO UPDATE SET
         order_id = COALESCE(EXCLUDED.order_id, public.esim_profiles.order_id),
         provider_order_no = COALESCE(EXCLUDED.provider_order_no, public.esim_profiles.provider_order_no),
         iccid = COALESCE(EXCLUDED.iccid, public.esim_profiles.iccid),
         esim_status = COALESCE(EXCLUDED.esim_status, public.esim_profiles.esim_status),
         smdp_status = COALESCE(EXCLUDED.smdp_status, public.esim_profiles.smdp_status),
         expired_time = COALESCE(EXCLUDED.expired_time, public.esim_profiles.expired_time),
         activate_time = COALESCE(EXCLUDED.activate_time, public.esim_profiles.activate_time),
         total_duration = COALESCE(EXCLUDED.total_duration, public.esim_profiles.total_duration),
         duration_unit = COALESCE(EXCLUDED.duration_unit, public.esim_profiles.duration_unit),
         data_type = COALESCE(EXCLUDED.data_type, public.esim_profiles.data_type),
         support_top_up_type = COALESCE(EXCLUDED.support_top_up_type, public.esim_profiles.support_top_up_type),
         sms_status = COALESCE(EXCLUDED.sms_status, public.esim_profiles.sms_status),
         total_volume_bytes = COALESCE(EXCLUDED.total_volume_bytes, public.esim_profiles.total_volume_bytes),
         data_used_bytes = COALESCE(EXCLUDED.data_used_bytes, public.esim_profiles.data_used_bytes),
         data_remaining_bytes = COALESCE(EXCLUDED.data_remaining_bytes, public.esim_profiles.data_remaining_bytes),
         daily_highspeed_bytes = COALESCE(EXCLUDED.daily_highspeed_bytes, public.esim_profiles.daily_highspeed_bytes),
         last_update_time = COALESCE(EXCLUDED.last_update_time, public.esim_profiles.last_update_time),
         usage_cached_at = now(),
         usage_last_refresh_at = CASE WHEN $21::boolean THEN now() ELSE public.esim_profiles.usage_last_refresh_at END,
         updated_at = now()`,
      [
        tranNo,
        row.orderId,
        profile?.orderNo ?? row.providerOrderNo,
        profile?.iccid ?? row.iccid,
        esimStatus,
        smdpStatus,
        expiredTime,
        activateTime,
        totalDuration,
        durationUnit,
        dataType,
        supportTopUpType,
        smsStatus,
        row.countryCode,
        row.tariffType,
        totalBytes,
        usedBytes,
        remainingBytes,
        dailyHighspeedBytes,
        lastUpdateTime,
        Boolean(opts?.markManualRefresh),
        row.usageSmsEnabled,
        row.usageCycle,
      ]
    );

    await query(
      `UPDATE public.orders
       SET
         esim_tran_no = COALESCE($2, esim_tran_no),
         provider_order_no = COALESCE($3, provider_order_no),
         esim_provider_status = COALESCE($4, esim_provider_status),
         esim_status = COALESCE($5, esim_status),
         smdp_status = COALESCE($6, smdp_status),
         esim_expired_at = COALESCE($7::timestamptz, esim_expired_at),
         esim_activated_at = COALESCE($8::timestamptz, esim_activated_at),
         total_duration = COALESCE($9, total_duration),
         duration_unit = COALESCE($10, duration_unit),
         data_type = COALESCE($11, data_type),
         support_top_up_type = COALESCE($12, support_top_up_type),
         sms_status = COALESCE($13, sms_status),
         data_total_bytes = COALESCE($14, data_total_bytes),
         data_used_bytes = COALESCE($15, data_used_bytes),
         data_remaining_bytes = COALESCE($16, data_remaining_bytes),
         daily_highspeed_bytes = COALESCE($17, daily_highspeed_bytes),
         esim_usage_updated_at = COALESCE($18::timestamptz, esim_usage_updated_at),
         usage_last_refresh_at = CASE WHEN $19::boolean THEN now() ELSE usage_last_refresh_at END,
         updated_at = now()
       WHERE id = $1`,
      [
        row.orderId,
        tranNo,
        profile?.orderNo ?? row.providerOrderNo,
        esimStatus,
        lifecycle,
        smdpStatus,
        expiredTime,
        activateTime,
        totalDuration,
        durationUnit,
        dataType,
        supportTopUpType,
        smsStatus,
        totalBytes,
        usedBytes,
        remainingBytes,
        dailyHighspeedBytes,
        lastUpdateTime,
        Boolean(opts?.markManualRefresh),
      ]
    );

    const updated = await loadPersistedEsimByOrderId(row.orderId);
    return { ok: true, row: updated ?? row };
  } catch (err) {
    console.warn(`[esim-profiles] syncSingleEsimUsage failed for ${maskTail(row.esimTranNo || row.iccid)}:`, (err as Error).message);
    return { ok: false, row };
  }
}
