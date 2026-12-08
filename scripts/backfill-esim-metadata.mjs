/**
 * Idempotent one-time backfill script for existing eSIMs (Teil 0.2).
 * - Queries eSIM Access POST /esim/query (read-only, NO provider modifications)
 * - Throttled strictly below 5 req/s (260ms minimum spacing ≈ 3.8 req/s)
 * - Missing provider values stay NULL (never coerced to 0)
 * - Upserts public.esim_profiles (PK: esim_tran_no), updates public.orders,
 *   ensures usage_sms_enabled = true and creates /t/{token} in esim_usage_tokens.
 * - Safe to run repeatedly with zero duplicates.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

const envText = fs.existsSync('.env.local') ? fs.readFileSync('.env.local', 'utf8') : '';
const env = { ...process.env };
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !env[m[1]]) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}

const apiUrl = env.ESIMACCESS_API_URL;
const accessCode = env.ESIMACCESS_ACCESS_CODE;
const secretKey = env.ESIMACCESS_SECRET_KEY || '';
const dbUrl = env.DATABASE_URL;
const jwtSecret = env.JWT_SECRET || 'dev-fallback-secret-must-be-at-least-32-chars!!';

if (!apiUrl || !accessCode || !dbUrl) {
  console.error('Missing ESIMACCESS_API_URL, ESIMACCESS_ACCESS_CODE, or DATABASE_URL');
  process.exit(1);
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const tokenSecretKey = crypto.createHash('sha256').update(`puresim-usage-token:${jwtSecret}`).digest();

function generateToken(len = 16) {
  const out = [];
  while (out.length < len) {
    const b = crypto.randomBytes(len * 2);
    for (let i = 0; i < b.length && out.length < len; i++) {
      if (b[i] < 248) out.push(BASE62[b[i] % 62]);
    }
  }
  return out.join('');
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function encryptToken(raw) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tokenSecretKey, iv);
  const enc = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

function parseDateOrNull(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const d = new Date(raw.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function intOrNull(v) {
  const n = numOrNull(v);
  return n !== null ? Math.trunc(n) : null;
}

function normalizeLifecycle(raw) {
  const s = (raw || '').toUpperCase();
  if (!s) return null;
  if (/(USED_?UP|DEPLET|EXPIR|FINISH|USED_?EXPIRED|REVOKE|DELETE|CANCEL)/.test(s)) return 'used';
  if (/(IN_?USE|ACTIVE|ENABLED|ONBOARD)/.test(s)) return 'in_use';
  if (/(NOT_?ACTIVE|NEW|READY|GOT_?RESOURCE|RELEASED|INSTALL|NOT_?ACTIVATED|ENABLE_?READY)/.test(s)) return 'new';
  return 'unknown';
}

async function queryProvider(body) {
  const rawBody = JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json',
    'RT-AccessCode': accessCode,
  };
  if (secretKey) {
    const ts = Date.now().toString();
    const reqId = crypto.randomUUID();
    const sig = crypto
      .createHmac('sha256', secretKey)
      .update(`${ts}${reqId}${accessCode}${rawBody}`)
      .digest('hex')
      .toLowerCase();
    headers['RT-Timestamp'] = ts;
    headers['RT-RequestID'] = reqId;
    headers['RT-Signature'] = sig;
  }

  const res = await fetch(`${apiUrl}/esim/query`, {
    method: 'POST',
    headers,
    body: rawBody,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

const forceAll = process.argv.includes('--all');
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number.parseInt(limitArg.slice('--limit='.length), 10) : null;

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const whereClause = forceAll
  ? `o.order_type = 'new_esim' AND o.iccid IS NOT NULL`
  : `o.order_type = 'new_esim' AND o.iccid IS NOT NULL AND (o.esim_tran_no IS NULL OR ep.esim_tran_no IS NULL)`;

const sql = `
  SELECT o.id, o.iccid, o.esim_tran_no, o.provider_order_no, o.esim_country_code, o.esim_tariff_type,
         o.support_top_up_type, o.usage_sms_enabled,
         t.country_code AS tariff_country_code, t.tariff_type AS tariff_tariff_type,
         t.support_top_up_type AS tariff_support_top_up_type
  FROM public.orders o
  LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
  LEFT JOIN public.tariffs t ON t.id = o.tariff_id
  WHERE ${whereClause}
  ORDER BY o.created_at DESC
  ${limit ? `LIMIT ${limit}` : ''}
`;

const todoRes = await client.query(sql);
const rows = todoRes.rows;
const totalRes = await client.query(
  `SELECT count(*)::int AS total, count(esim_tran_no)::int AS with_tran FROM public.orders WHERE order_type = 'new_esim' AND iccid IS NOT NULL`
);

console.log(
  `[backfill] Total new_esim orders with ICCID: ${totalRes.rows[0].total} (already populated: ${totalRes.rows[0].with_tran}). Queue to process: ${rows.length}`
);

const MIN_INTERVAL_MS = 260; // max ~3.85 req/s (< 5 req/s)
let filled = 0;
let missingAtProvider = 0;
let errors = 0;
let duplicatesSkipped = 0;
const startTs = Date.now();

for (let i = 0; i < rows.length; i++) {
  const row = rows[i];
  const reqStart = Date.now();

  try {
    const queryBody = row.esim_tran_no
      ? { esimTranNo: row.esim_tran_no, pager: { pageNum: 1, pageSize: 5 } }
      : row.provider_order_no
        ? { orderNo: row.provider_order_no, pager: { pageNum: 1, pageSize: 5 } }
        : { iccid: row.iccid.trim(), pager: { pageNum: 1, pageSize: 5 } };

    const res = await queryProvider(queryBody);
    const list = res?.obj?.esimList || [];
    const e = list[0];

    if (!res?.success || !e || !e.esimTranNo) {
      missingAtProvider += 1;
    } else {
      const pkg0 = Array.isArray(e.packageList) ? e.packageList[0] : null;
      const esimTranNo = String(e.esimTranNo);
      const orderNo = e.orderNo ? String(e.orderNo) : null;
      const esimStatus = e.esimStatus ? String(e.esimStatus) : null;
      const smdpStatus = e.smdpStatus ? String(e.smdpStatus) : null;
      const expiredTime = parseDateOrNull(e.expiredTime);
      const activateTime = parseDateOrNull(e.activateTime);
      const totalDuration = intOrNull(e.totalDuration ?? pkg0?.duration);
      const durationUnit = typeof (e.durationUnit ?? pkg0?.durationUnit) === 'string'
        ? String(e.durationUnit ?? pkg0?.durationUnit).toUpperCase()
        : null;
      const dataType = intOrNull(e.dataType ?? pkg0?.dataType);
      const supportTopUpType = intOrNull(e.supportTopUpType ?? pkg0?.supportTopUpType ?? row.support_top_up_type ?? row.tariff_support_top_up_type);
      const smsStatus = intOrNull(e.smsStatus ?? pkg0?.smsStatus);
      const totalVolume = numOrNull(e.totalVolume);
      const orderUsage = numOrNull(e.orderUsage);
      const remaining = totalVolume !== null && orderUsage !== null ? Math.max(0, totalVolume - orderUsage) : null;
      const countryCode = row.esim_country_code || row.tariff_country_code || (typeof pkg0?.locationCode === 'string' ? pkg0.locationCode : null);
      const tariffType = row.esim_tariff_type || row.tariff_tariff_type || null;
      const lifecycle = normalizeLifecycle(esimStatus);

      // Guard if esimTranNo already assigned to another order (recycled ICCID protection)
      const clash = await client.query(
        `SELECT id FROM public.orders WHERE esim_tran_no = $1 AND id <> $2 LIMIT 1`,
        [esimTranNo, row.id]
      );
      if (clash.rows.length > 0) {
        duplicatesSkipped += 1;
      } else {
        await client.query(
          `UPDATE public.orders
           SET
             esim_tran_no = $2,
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
             esim_country_code = COALESCE($14, esim_country_code),
             esim_tariff_type = COALESCE($15, esim_tariff_type),
             data_total_bytes = COALESCE($16, data_total_bytes),
             data_used_bytes = COALESCE($17, data_used_bytes),
             data_remaining_bytes = COALESCE($18, data_remaining_bytes),
             usage_sms_enabled = COALESCE(usage_sms_enabled, true),
             updated_at = now()
           WHERE id = $1`,
          [
            row.id,
            esimTranNo,
            orderNo,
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
            countryCode,
            tariffType,
            totalVolume,
            orderUsage,
            remaining,
          ]
        );

        await client.query(
          `INSERT INTO public.esim_profiles (
             esim_tran_no, order_id, provider_order_no, iccid, esim_status, smdp_status,
             expired_time, activate_time, total_duration, duration_unit, data_type,
             support_top_up_type, sms_status, country_code, tariff_type,
             total_volume_bytes, data_used_bytes, data_remaining_bytes,
             usage_sms_enabled, usage_cycle
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::timestamptz, $8::timestamptz, $9, $10, $11,
             $12, $13, $14, $15,
             $16, $17, $18,
             $19, 1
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
             updated_at = now()`,
          [
            esimTranNo,
            row.id,
            orderNo,
            e.iccid ? String(e.iccid) : row.iccid.trim(),
            esimStatus,
            smdpStatus,
            expiredTime,
            activateTime,
            totalDuration,
            durationUnit,
            dataType,
            supportTopUpType,
            smsStatus,
            countryCode,
            tariffType,
            totalVolume,
            orderUsage,
            remaining,
            row.usage_sms_enabled !== false,
          ]
        );

        // Ensure /t/{token} exists (idempotent via ON CONFLICT (order_id) DO NOTHING)
        const rawTok = generateToken(16);
        const tokExp = expiredTime
          ? new Date(new Date(expiredTime).getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
          : new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString();
        await client.query(
          `INSERT INTO public.esim_usage_tokens (token_hash, esim_tran_no, order_id, token_ciphertext, expires_at)
           VALUES ($1, $2, $3, $4, $5::timestamptz)
           ON CONFLICT (order_id) DO NOTHING`,
          [hashToken(rawTok), esimTranNo, row.id, encryptToken(rawTok), tokExp]
        );

        filled += 1;
      }
    }
  } catch (err) {
    errors += 1;
    console.warn(`[backfill] error on order …${row.id.slice(-4)}: ${err.message}`);
  }

  if ((i + 1) % 50 === 0 || i + 1 === rows.length) {
    const elapsedSec = ((Date.now() - startTs) / 1000).toFixed(1);
    const rate = rows.length > 0 ? ((i + 1) / Math.max(0.1, (Date.now() - startTs) / 1000)).toFixed(2) : '0.00';
    console.log(
      `[backfill] Progress ${i + 1}/${rows.length} | filled=${filled} missing=${missingAtProvider} dup=${duplicatesSkipped} err=${errors} | ${elapsedSec}s (${rate} req/s)`
    );
  }

  const elapsed = Date.now() - reqStart;
  if (i + 1 < rows.length && elapsed < MIN_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_INTERVAL_MS - elapsed));
  }
}

const finalSummary = await client.query(`
  SELECT
    (SELECT count(*)::int FROM public.orders WHERE order_type='new_esim' AND iccid IS NOT NULL) AS total_orders,
    (SELECT count(*)::int FROM public.orders WHERE order_type='new_esim' AND esim_tran_no IS NOT NULL) AS orders_with_tran,
    (SELECT count(*)::int FROM public.esim_profiles) AS profiles_count,
    (SELECT count(*)::int FROM public.esim_usage_tokens) AS tokens_count,
    (SELECT count(*)::int FROM public.orders WHERE order_type='new_esim' AND usage_sms_enabled = true) AS sms_enabled_count
`);
console.log('[backfill] FINAL DB STATE:', finalSummary.rows[0]);
await client.end();
