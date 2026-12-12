import crypto from 'node:crypto';
import { query } from '@/lib/db';
import {
  maskTail,
  queryEsimUsageBatch,
  sendEsimSms,
} from '@/lib/esimaccess/client';
import {
  derivePublicEsimStatus,
  isUnlimitedPlan,
  loadPersistedEsimByOrderId,
  saveUsageItemToCache,
  type PersistedEsimRow,
} from '@/lib/esim-profiles';
import { ensureUsageTokenForOrder } from '@/lib/usage-token';

// ── GSM-7 Character Set Validation (3GPP TS 23.038) ──────────

const GSM7_BASIC = new Set<string>([
  '@', '£', '$', '¥', 'è', 'é', 'ù', 'ì', 'ò', 'Ç', '\n', 'Ø', 'ø', '\r', 'Å', 'å',
  'Δ', '_', 'Φ', 'Γ', 'Λ', 'Ω', 'Π', 'Ψ', 'Σ', 'Θ', 'Ξ', 'Æ', 'æ', 'ß', 'É',
  ' ', '!', '"', '#', '¤', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', ':', ';', '<', '=', '>', '?',
  '¡', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O',
  'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Ä', 'Ö', 'Ñ', 'Ü', '§',
  '¿', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
  'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'ä', 'ö', 'ñ', 'ü', 'à',
]);

// Extension table characters count as 2 septets (escape 0x1B + char).
// Note: '€' is explicitly banned by spec even though it is in GSM-7 ext!
const GSM7_EXT = new Set<string>(['\f', '^', '{', '}', '\\', '[', '~', ']', '|']);

export const MAX_SMS_SEPTETS = 160;

/**
 * Validate standard GSM-7 encoding and calculate exact septet length.
 * Explicitly rejects €, –, ≈, emojis, and any non-GSM-7 Unicode characters.
 */
export function validateGsm7Sms(text: string): {
  valid: boolean;
  septets: number;
  invalidChars: string[];
  reason?: string;
} {
  let septets = 0;
  const invalidChars: string[] = [];

  for (const ch of text) {
    if (ch === '€' || ch === '–' || ch === '—' || ch === '≈') {
      invalidChars.push(ch);
      continue;
    }
    if (GSM7_BASIC.has(ch)) {
      septets += 1;
    } else if (GSM7_EXT.has(ch)) {
      septets += 2;
    } else {
      invalidChars.push(ch);
    }
  }

  if (invalidChars.length > 0) {
    return {
      valid: false,
      septets,
      invalidChars: Array.from(new Set(invalidChars)),
      reason: `Non-GSM-7 characters: ${Array.from(new Set(invalidChars)).join(' ')}`,
    };
  }
  if (septets > MAX_SMS_SEPTETS) {
    return {
      valid: false,
      septets,
      invalidChars: [],
      reason: `Message length ${septets} exceeds ${MAX_SMS_SEPTETS} GSM-7 septets`,
    };
  }
  return { valid: true, septets, invalidChars: [] };
}

// ── Language, Date & Volume Formatting ───────────────────────

export type SmsLang = 'de' | 'en';
export type ThresholdKey = 'vol_75' | 'vol_95' | 'time_90' | 'time_99' | 'day1_95';
export type SmsTemplateId = 'A' | 'B' | 'C' | 'D' | 'E';

/**
 * Language rule: German ONLY if destination is strictly Germany (single country DE).
 * All other countries and multi-country regions (even those including DE) -> English.
 */
export function resolveSmsLanguage(
  countryCode: string | null | undefined,
  locationCodes?: string[] | null
): SmsLang {
  const cc = (countryCode || '').trim().toUpperCase();
  if (cc !== 'DE') return 'en';
  if (Array.isArray(locationCodes) && locationCodes.length > 1) {
    return 'en';
  }
  return 'de';
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Format expiry date for SMS:
 * - DE: "12.12. 18:00 Uhr" in Europe/Berlin
 * - EN: "12 Dec 18:00 UTC" in UTC
 */
export function formatSmsDate(dateInput: Date | string, lang: SmsLang): string {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';

  if (lang === 'de') {
    const parts = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    return `${get('day')}.${get('month')}. ${get('hour')}:${get('minute')} Uhr`;
  }

  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = EN_MONTHS[d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${hh}:${mm} UTC`;
}

/**
 * Format remaining bytes for SMS using binary 1 GB = 1024 MB:
 * - <= 0: empty string (callers render depleted copy instead of "0 MB")
 * - > 0 and < 1 MB: "unter 1 MB" (DE) / "< 1 MB" (EN)
 * - < 1 GB: whole MB >= 1 (e.g. "450 MB")
 * - >= 1 GB: 1 decimal ("2,3 GB" in DE, "2.3 GB" in EN)
 */
export function formatSmsRemaining(remainingBytes: number, lang: SmsLang): string {
  const safeBytes = Math.max(0, remainingBytes);
  if (safeBytes <= 0) return '';
  const BYTES_PER_MB = 1024 * 1024;
  const BYTES_PER_GB = 1024 * 1024 * 1024;

  if (safeBytes < BYTES_PER_MB) {
    return lang === 'de' ? 'unter 1 MB' : '< 1 MB';
  }
  if (safeBytes < BYTES_PER_GB) {
    const mb = Math.max(1, Math.round(safeBytes / BYTES_PER_MB));
    return `${mb} MB`;
  }
  const gb = (safeBytes / BYTES_PER_GB).toFixed(1);
  return lang === 'de' ? `${gb.replace('.', ',')} GB` : `${gb} GB`;
}

export function thresholdToTemplate(threshold: ThresholdKey): SmsTemplateId {
  switch (threshold) {
    case 'vol_75': return 'A';
    case 'vol_95': return 'B';
    case 'time_90': return 'C';
    case 'time_99': return 'D';
    case 'day1_95': return 'E';
  }
}

export interface BuildSmsParams {
  template: SmsTemplateId;
  lang: SmsLang;
  remainingBytes?: number | null;
  remainingDays?: number | null;
  expiresAt: Date | string;
  token?: string | null;
  isUnlimited?: boolean;
  renewable: boolean;
}

/**
 * Render exact SMS copy (A–E, DE/EN, Unlimited & non-renewable variants)
 * and validate GSM-7 + <= 160 septets.
 */
export function buildSmsMessage(params: BuildSmsParams): {
  text: string;
  valid: boolean;
  septets: number;
  reason?: string;
} {
  const { template, lang, expiresAt, token, isUnlimited, renewable } = params;
  const datum = formatSmsDate(expiresAt, lang);
  const hasRemaining = !isUnlimited && params.remainingBytes !== null && params.remainingBytes !== undefined;
  const isDepleted = hasRemaining && params.remainingBytes! <= 0;
  const showRest = hasRemaining && params.remainingBytes! > 0;
  const isSub1Mb = showRest && params.remainingBytes! < 1024 * 1024;
  const rest = showRest ? formatSmsRemaining(params.remainingBytes!, lang) : '';
  const tage = Math.max(1, Math.round(params.remainingDays ?? 1));
  const shortLink = token ? `puresim.net/t/${token}` : 'puresim.net/topup';

  const nonRenewDe = 'Diese eSIM ist nicht aufladbar. Neue Tarife: puresim.net';
  const nonRenewEn = "This eSIM can't be topped up. New plans: puresim.net/en";

  let text = '';
  if (lang === 'de') {
    const restPart = showRest
      ? isSub1Mb
        ? ', noch unter 1 MB'
        : `, noch ca. ${rest}`
      : isDepleted
        ? ' (Daten aufgebraucht)'
        : '';
    switch (template) {
      case 'A':
        text = `PureSim: Ca. 75 % deines Datenvolumens verbraucht${restPart}. ${
          renewable ? `Aufladen bis ${datum}: ${shortLink}` : nonRenewDe
        }`;
        break;
      case 'B':
        text = isDepleted
          ? `PureSim: Dein Datenvolumen ist aufgebraucht. ${
              renewable ? `Jetzt aufladen bis ${datum}: ${shortLink}` : nonRenewDe
            }`
          : `PureSim: Dein Datenvolumen ist fast leer (ca. 95 %)${restPart}. ${
              renewable ? `Jetzt aufladen bis ${datum}: ${shortLink}` : nonRenewDe
            }`;
        break;
      case 'C': {
        const dayPhrase = tage === 1 ? 'in 1 Tag' : `in ${tage} Tagen`;
        text = `PureSim: Deine eSIM läuft ${dayPhrase} ab${restPart}. ${
          renewable ? `Aufladen bis ${datum}: ${shortLink}` : nonRenewDe
        }`;
        break;
      }
      case 'D':
        text = `PureSim: Deine eSIM läuft am ${datum} ab${restPart}. ${
          renewable ? `Jetzt aufladen: ${shortLink}` : nonRenewDe
        }`;
        break;
      case 'E':
        text = `PureSim: Ca. 95 % deines Tagesvolumens verbraucht. ${
          renewable ? `Aufladen bis ${datum}: ${shortLink}` : nonRenewDe
        }`;
        break;
    }
  } else {
    const restPart = showRest
      ? isSub1Mb
        ? ', < 1 MB left'
        : `, about ${rest} left`
      : isDepleted
        ? ' (data used up)'
        : '';
    switch (template) {
      case 'A':
        text = `PureSim: About 75% of your data used${restPart}. ${
          renewable ? `Top up by ${datum}: ${shortLink}` : nonRenewEn
        }`;
        break;
      case 'B':
        text = isDepleted
          ? `PureSim: Your data is used up. ${
              renewable ? `Top up now by ${datum}: ${shortLink}` : nonRenewEn
            }`
          : `PureSim: Your data is almost used up (about 95%)${restPart}. ${
              renewable ? `Top up now by ${datum}: ${shortLink}` : nonRenewEn
            }`;
        break;
      case 'C': {
        const dayPhrase = tage === 1 ? 'in 1 day' : `in ${tage} days`;
        text = `PureSim: Your eSIM expires ${dayPhrase}${restPart}. ${
          renewable ? `Top up by ${datum}: ${shortLink}` : nonRenewEn
        }`;
        break;
      }
      case 'D':
        text = `PureSim: Your eSIM expires on ${datum}${restPart}. ${
          renewable ? `Top up now: ${shortLink}` : nonRenewEn
        }`;
        break;
      case 'E':
        text = `PureSim: About 95% of your 1-day data used. ${
          renewable ? `Top up by ${datum}: ${shortLink}` : nonRenewEn
        }`;
        break;
    }
  }

  const check = validateGsm7Sms(text);
  return {
    text,
    valid: check.valid,
    septets: check.septets,
    reason: check.reason,
  };
}

// ── Threshold Evaluation Logic (Pure & Unit-Testable) ────────

export interface ThresholdEvalInput {
  now: Date;
  dataType: number | null;
  tariffType?: string | null;
  totalDuration: number | null;
  durationUnit: string | null;
  totalVolumeBytes: number | null;
  dataUsedBytes: number | null;
  expiresAt: string | Date | null;
  lastUpdateTime: string | Date | null;
  esimProviderStatus: string | null;
  smdpStatus?: string | null;
  activateTime?: string | Date | null;
  alreadyDoneThresholds: Set<ThresholdKey>;
  checkVolume?: boolean;
  checkTime?: boolean;
}

export interface ThresholdEvalResult {
  /** Highest threshold to send (at most 1 per run), or null if none. */
  selected: ThresholdKey | null;
  /** Lower triggered thresholds in the same run that must be marked done (skipped_superseded). */
  superseded: ThresholdKey[];
  remainingBytes: number | null;
  remainingDays: number | null;
  volumePct: number | null;
  timePct: number | null;
}

/**
 * Priority order when multiple thresholds are hit in the same run:
 *   95% vol > 99% time > 90% time > 75% vol
 *   (Satisfies: 95% before 75%, 99% before 90%, Vol-95% before Time-90%, Time-99% before Vol-75%)
 */
const THRESHOLD_PRIORITY: Record<ThresholdKey, number> = {
  day1_95: 100,
  vol_95: 100,
  time_99: 90,
  time_90: 80,
  vol_75: 70,
};

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function evaluateThresholds(input: ThresholdEvalInput): ThresholdEvalResult {
  const empty: ThresholdEvalResult = {
    selected: null,
    superseded: [],
    remainingBytes: null,
    remainingDays: null,
    volumePct: null,
    timePct: null,
  };

  const nowMs = input.now.getTime();
  const rawStatus = (input.esimProviderStatus ?? '').toUpperCase();
  const smdp = (input.smdpStatus ?? '').toUpperCase();

  // Never trigger on expired/cancelled/revoked eSIMs
  if (/(USED_?EXPIRED|UNUSED_?EXPIRED|EXPIRED|CANCEL|REVOKE)/.test(rawStatus)) {
    return empty;
  }

  let expMs: number | null = null;
  if (input.expiresAt) {
    const d = input.expiresAt instanceof Date ? input.expiresAt : new Date(input.expiresAt);
    if (!Number.isNaN(d.getTime())) expMs = d.getTime();
  }
  if (expMs !== null && expMs <= nowMs) {
    return empty;
  }

  // Must be installed / in use (not GOT_RESOURCE / RELEASED without activation)
  const isInUse =
    /(IN_?USE|USED_?UP|ACTIVE|ENABLED|ONBOARD)/.test(rawStatus) ||
    smdp === 'ENABLED' ||
    Boolean(input.activateTime);
  if (!isInUse) {
    return empty;
  }

  const isUnlimited = isUnlimitedPlan(input.dataType, input.tariffType ?? null);
  const unit = (input.durationUnit || 'DAY').toUpperCase();
  const isOneDayPlan = !isUnlimited && input.totalDuration === 1 && unit === 'DAY';
  const checkVolume = input.checkVolume !== false;
  const checkTime = input.checkTime !== false;

  const triggered: ThresholdKey[] = [];
  let volumePct: number | null = null;
  let remainingBytes: number | null = null;
  let timePct: number | null = null;
  let remainingDays: number | null = null;

  // 1. Volume thresholds (only for dataType === 1 / non-unlimited)
  if (checkVolume && !isUnlimited && input.totalVolumeBytes !== null && input.totalVolumeBytes > 0 && input.dataUsedBytes !== null) {
    // Reject stale volume data (> 24h old) or missing lastUpdateTime
    let isFresh = false;
    if (input.lastUpdateTime) {
      const lu = input.lastUpdateTime instanceof Date ? input.lastUpdateTime : new Date(input.lastUpdateTime);
      if (!Number.isNaN(lu.getTime()) && nowMs - lu.getTime() <= TWENTY_FOUR_HOURS_MS) {
        isFresh = true;
      }
    }

    if (isFresh) {
      remainingBytes = Math.max(0, input.totalVolumeBytes - input.dataUsedBytes);
      volumePct = (input.dataUsedBytes / input.totalVolumeBytes) * 100;

      if (isOneDayPlan) {
        if (volumePct >= 95) triggered.push('day1_95');
      } else {
        if (volumePct >= 95) triggered.push('vol_95');
        if (volumePct >= 75) triggered.push('vol_75');
      }
    }
  } else if (!isUnlimited && input.totalVolumeBytes !== null && input.totalVolumeBytes > 0 && input.dataUsedBytes !== null) {
    remainingBytes = Math.max(0, input.totalVolumeBytes - input.dataUsedBytes);
  }

  // 2. Time thresholds (only multi-day plans, NOT 1-day plans)
  if (checkTime && !isOneDayPlan && expMs !== null && input.totalDuration !== null && input.totalDuration > 1 && unit === 'DAY') {
    const durationMs = input.totalDuration * DAY_MS;
    const startMs = expMs - durationMs;
    if (durationMs > 0 && nowMs >= startMs) {
      timePct = ((nowMs - startMs) / durationMs) * 100;
      remainingDays = Math.max(1, Math.ceil((expMs - nowMs) / DAY_MS));
      if (timePct >= 99) triggered.push('time_99');
      if (timePct >= 90) triggered.push('time_90');
    }
  } else if (expMs !== null) {
    remainingDays = Math.max(1, Math.ceil((expMs - nowMs) / DAY_MS));
  }

  // Filter out thresholds already processed in this cycle
  const pending = triggered.filter((k) => !input.alreadyDoneThresholds.has(k));
  if (pending.length === 0) {
    return { selected: null, superseded: [], remainingBytes, remainingDays, volumePct, timePct };
  }

  // Sort descending by strict priority
  pending.sort((a, b) => THRESHOLD_PRIORITY[b] - THRESHOLD_PRIORITY[a]);
  const selected = pending[0];
  const superseded = pending.slice(1);

  return {
    selected,
    superseded,
    remainingBytes,
    remainingDays,
    volumePct,
    timePct,
  };
}

// ── Database Execution & Distributed Job Locks ───────────────

export function isUsageSmsFeatureEnabled(): boolean {
  return process.env.USAGE_SMS_ENABLED === 'true';
}

export function isUsageSmsDryRun(): boolean {
  return process.env.USAGE_SMS_DRY_RUN === 'true' || !isUsageSmsFeatureEnabled();
}

export async function acquireJobLock(jobName: string, ttlSeconds: number): Promise<string | null> {
  const owner = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const res = await query<{ owner: string }>(
    `INSERT INTO public.job_locks (job_name, locked_until, owner, updated_at)
     VALUES ($1, now() + ($2 || ' seconds')::interval, $3, now())
     ON CONFLICT (job_name) DO UPDATE
       SET locked_until = now() + ($2 || ' seconds')::interval,
           owner = $3,
           updated_at = now()
       WHERE public.job_locks.locked_until < now()
     RETURNING owner`,
    [jobName, String(ttlSeconds), owner]
  );
  return res.rows[0]?.owner === owner ? owner : null;
}

export async function releaseJobLock(jobName: string, owner: string): Promise<void> {
  await query(
    `DELETE FROM public.job_locks WHERE job_name = $1 AND owner = $2`,
    [jobName, owner]
  ).catch(() => {});
}

async function recordNotificationOutcome(params: {
  esimTranNo: string;
  orderId: string | null;
  thresholdKey: ThresholdKey;
  usageCycle: number;
  outcome:
    | 'sent'
    | 'dry_run'
    | 'skipped_sms_status'
    | 'skipped_disabled'
    | 'skipped_not_installed'
    | 'skipped_superseded'
    | 'error';
  lang?: SmsLang | null;
  errorDetail?: string | null;
  messageText?: string | null;
  templateId?: SmsTemplateId | null;
  septets?: number | null;
  triggerSource?: string | null;
}): Promise<boolean> {
  const res = await query<{ id: string }>(
    `INSERT INTO public.esim_sms_notifications
       (esim_tran_no, order_id, threshold_key, usage_cycle, outcome, message_lang, error_detail, message_text, template_id, septets, trigger_source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (esim_tran_no, threshold_key, usage_cycle) DO NOTHING
     RETURNING id`,
    [
      params.esimTranNo,
      params.orderId,
      params.thresholdKey,
      params.usageCycle,
      params.outcome,
      params.lang ?? null,
      params.errorDetail ?? null,
      params.messageText ?? null,
      params.templateId ?? null,
      params.septets ?? null,
      params.triggerSource ?? null,
    ]
  );
  return res.rows.length > 0;
}

/**
 * Evaluate and (if enabled) dispatch at most one SMS alert for a single eSIM.
 * Re-reads usage_sms_enabled freshly from DB right before sendSms!
 */
export async function evaluateAndDispatchForEsim(
  row: PersistedEsimRow,
  opts: {
    now?: Date;
    checkVolume?: boolean;
    checkTime?: boolean;
    dryRun?: boolean;
    trigger?: string;
    sendSmsFn?: typeof sendEsimSms;
  } = {}
): Promise<{
  action: string;
  threshold?: ThresholdKey;
  messagePreview?: string;
  lang?: SmsLang;
}> {
  if (!row.esimTranNo) {
    return { action: 'no_esim_tran_no' };
  }

  const now = opts.now ?? new Date();
  const cycle = row.usageCycle || 1;
  const dryRun = opts.dryRun ?? isUsageSmsDryRun();

  // Fetch already processed thresholds for this cycle
  const doneRes = await query<{ threshold_key: string }>(
    `SELECT threshold_key FROM public.esim_sms_notifications
     WHERE esim_tran_no = $1 AND usage_cycle = $2`,
    [row.esimTranNo, cycle]
  );
  const doneSet = new Set<ThresholdKey>(doneRes.rows.map((r) => r.threshold_key as ThresholdKey));

  const evalRes = evaluateThresholds({
    now,
    dataType: row.dataType,
    tariffType: row.tariffType,
    totalDuration: row.totalDuration,
    durationUnit: row.durationUnit,
    totalVolumeBytes: row.totalVolumeBytes,
    dataUsedBytes: row.dataUsedBytes,
    expiresAt: row.expiredTime,
    lastUpdateTime: row.lastUpdateTime,
    esimProviderStatus: row.esimProviderStatus,
    smdpStatus: row.smdpStatus,
    activateTime: row.activateTime,
    alreadyDoneThresholds: doneSet,
    checkVolume: opts.checkVolume,
    checkTime: opts.checkTime,
  });

  if (!evalRes.selected) {
    return { action: 'none' };
  }

  const triggerSource = opts.trigger || (opts.checkVolume ? 'cron:volume' : 'cron:time');

  // Mark lower superseded thresholds done first
  for (const sup of evalRes.superseded) {
    await recordNotificationOutcome({
      esimTranNo: row.esimTranNo,
      orderId: row.orderId,
      thresholdKey: sup,
      usageCycle: cycle,
      outcome: 'skipped_superseded',
      templateId: thresholdToTemplate(sup),
      triggerSource,
    });
  }

  const threshold = evalRes.selected;
  const templateId = thresholdToTemplate(threshold);
  const lang = resolveSmsLanguage(row.countryCode, row.locationCodes);

  // CRITICAL: Fresh DB read of usage_sms_enabled & sms_status directly before sendSms!
  const freshToggleRes = await query<{ usage_sms_enabled: boolean; sms_status: number | null }>(
    `SELECT COALESCE(o.usage_sms_enabled, ep.usage_sms_enabled, true) AS usage_sms_enabled,
            COALESCE(ep.sms_status, o.sms_status) AS sms_status
     FROM public.orders o
     LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
     WHERE o.id = $1
     LIMIT 1`,
    [row.orderId]
  );
  const freshEnabled = freshToggleRes.rows[0]?.usage_sms_enabled !== false;
  const freshSmsStatus = freshToggleRes.rows[0]?.sms_status ?? row.smsStatus;

  if (!freshEnabled) {
    await recordNotificationOutcome({
      esimTranNo: row.esimTranNo,
      orderId: row.orderId,
      thresholdKey: threshold,
      usageCycle: cycle,
      outcome: 'skipped_disabled',
      lang,
      errorDetail: 'übersprungen (deaktiviert)',
      templateId,
      triggerSource,
    });
    console.log(
      `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} cycle=${cycle}: übersprungen (deaktiviert)`
    );
    return { action: 'skipped_disabled', threshold, lang };
  }

  if (freshSmsStatus !== 1 && freshSmsStatus !== 2) {
    await recordNotificationOutcome({
      esimTranNo: row.esimTranNo,
      orderId: row.orderId,
      thresholdKey: threshold,
      usageCycle: cycle,
      outcome: 'skipped_sms_status',
      lang,
      errorDetail: `smsStatus=${String(freshSmsStatus)}`,
      templateId,
      triggerSource,
    });
    console.log(
      `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} cycle=${cycle}: skipped (smsStatus=${freshSmsStatus})`
    );
    return { action: 'skipped_sms_status', threshold, lang };
  }

  const renewable =
    (row.supportTopUpType === 2 || row.supportTopUpType === 3) &&
    row.topupCount < 9;

  // For time-based alerts on volume plans, refresh live usage if cached data is > 15 min old
  // so remaining MB/GB in the SMS is always fresh and never stale.
  const isUnlimited = isUnlimitedPlan(row.dataType, row.tariffType);
  let effectiveRemainingBytes = evalRes.remainingBytes;
  if ((threshold === 'time_90' || threshold === 'time_99') && !isUnlimited && opts.checkVolume === false) {
    const cachedMs = row.usageCachedAt ? new Date(row.usageCachedAt).getTime() : 0;
    const isCacheStale = !cachedMs || Number.isNaN(cachedMs) || now.getTime() - cachedMs > 15 * 60 * 1000;
    if (isCacheStale) {
      try {
        const uRes = await queryEsimUsageBatch([row.esimTranNo]);
        if (uRes.success && uRes.items[0]) {
          await saveUsageItemToCache(uRes.items[0]);
          const item = uRes.items[0];
          const tot = item.totalData ?? row.totalVolumeBytes;
          const used = item.dataUsage ?? row.dataUsedBytes;
          if (tot !== null && tot > 0 && used !== null) {
            effectiveRemainingBytes = Math.max(0, tot - used);
          }
        }
      } catch {
        // Keep previously evaluated remainingBytes on transient provider error
      }
    }
  }

  let token: string | null = null;
  if (renewable) {
    const tok = await ensureUsageTokenForOrder({
      orderId: row.orderId,
      esimTranNo: row.esimTranNo,
      expiredTime: row.expiredTime,
    });
    token = tok.token;
  }

  const built = buildSmsMessage({
    template: templateId,
    lang,
    remainingBytes: effectiveRemainingBytes,
    remainingDays: evalRes.remainingDays,
    expiresAt: row.expiredTime || now,
    token,
    isUnlimited,
    renewable,
  });

  // Always mask the bearer short-link token in archived text & logs (last 4 chars only)
  const archivedText = token ? built.text.replace(token, `…${token.slice(-4)}`) : built.text;

  if (!built.valid) {
    await recordNotificationOutcome({
      esimTranNo: row.esimTranNo,
      orderId: row.orderId,
      thresholdKey: threshold,
      usageCycle: cycle,
      outcome: 'error',
      lang,
      errorDetail: built.reason || 'GSM-7/length validation failed',
      messageText: archivedText,
      templateId,
      septets: built.septets,
      triggerSource,
    });
    console.error(
      `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} validation failed: ${built.reason}`
    );
    return { action: 'validation_error', threshold, lang };
  }

  if (dryRun) {
    // In dry-run mode (or when USAGE_SMS_ENABLED !== 'true'), log masked preview and do NOT send!
    console.log(
      `[sms-alerts][DRY-RUN] ${maskTail(row.esimTranNo)} threshold=${threshold} cycle=${cycle} lang=${lang} (${built.septets} septets): ${archivedText}`
    );
    return { action: 'dry_run', threshold, lang, messagePreview: archivedText };
  }

  // Claim unique (esim_tran_no, threshold_key, usage_cycle) slot BEFORE calling provider
  // so duplicate/parallel runs can NEVER send twice!
  const claimed = await recordNotificationOutcome({
    esimTranNo: row.esimTranNo,
    orderId: row.orderId,
    thresholdKey: threshold,
    usageCycle: cycle,
    outcome: 'sent',
    lang,
    messageText: archivedText,
    templateId,
    septets: built.septets,
    triggerSource,
  });
  if (!claimed) {
    return { action: 'already_claimed', threshold, lang };
  }

  const sender = opts.sendSmsFn ?? sendEsimSms;
  try {
    const res = await sender({ esimTranNo: row.esimTranNo, message: built.text });
    if (!res.success) {
      await query(
        `UPDATE public.esim_sms_notifications
         SET outcome = 'error', error_detail = $4
         WHERE esim_tran_no = $1 AND threshold_key = $2 AND usage_cycle = $3`,
        [row.esimTranNo, threshold, cycle, `provider_error:${res.errorCode || 'unknown'}`]
      );
      console.warn(
        `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} sendSms failed (${res.errorCode || 'unknown'}) — marked done, no retry`
      );
      return { action: 'provider_error', threshold, lang };
    }

    console.log(
      `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} cycle=${cycle} lang=${lang} SENT (${built.septets} septets)`
    );
    return { action: 'sent', threshold, lang };
  } catch (err) {
    await query(
      `UPDATE public.esim_sms_notifications
       SET outcome = 'error', error_detail = $4
       WHERE esim_tran_no = $1 AND threshold_key = $2 AND usage_cycle = $3`,
      [row.esimTranNo, threshold, cycle, (err as Error).message.slice(0, 120)]
    );
    console.warn(
      `[sms-alerts] ${maskTail(row.esimTranNo)} threshold=${threshold} exception — marked done, no retry`
    );
    return { action: 'error', threshold, lang };
  }
}

/**
 * Trigger single-eSIM alert check (called by eSIM Access webhook on DATA_USAGE / VALIDITY_USAGE).
 * Refreshes usage from usage/query first, then evaluates thresholds.
 */
export async function evaluateSingleEsimByTranNo(
  esimTranNo: string,
  trigger: string
): Promise<{ action: string; threshold?: ThresholdKey }> {
  const ordRes = await query<{ id: string }>(
    `SELECT id FROM public.orders WHERE esim_tran_no = $1 LIMIT 1`,
    [esimTranNo]
  );
  const orderId = ordRes.rows[0]?.id;
  if (!orderId) return { action: 'unknown_esim' };

  // Refresh latest usage from usage/query so we never trust raw webhook numbers blindly
  try {
    const uRes = await queryEsimUsageBatch([esimTranNo]);
    if (uRes.success && uRes.items[0]) {
      await saveUsageItemToCache(uRes.items[0]);
    }
  } catch {
    // Continue with persisted data if available
  }

  const row = await loadPersistedEsimByOrderId(orderId);
  if (!row) return { action: 'unknown_esim' };

  return evaluateAndDispatchForEsim(row, {
    checkVolume: true,
    checkTime: true,
    trigger,
  });
}

/**
 * Hourly Volume Job:
 * Queries all in-use eSIMs via POST /esim/usage/query in batches of 10 at max 4 req/s (250ms spacing),
 * writes results into cache for Teil A, and runs Teil B threshold evaluation.
 */
export async function runHourlyVolumeAlertJob(opts?: { dryRun?: boolean }) {
  const lockOwner = await acquireJobLock('usage_alerts_volume', 3300);
  if (!lockOwner) {
    return { skipped: true, reason: 'lock_held' };
  }

  const stats = {
    checked: 0,
    batches: 0,
    sent: 0,
    dryRunMatches: 0,
    skippedDisabled: 0,
    skippedSmsStatus: 0,
    errors: 0,
    previews: [] as Array<{ esimTail: string; threshold: string; lang: string; text: string }>,
  };

  try {
    const activeRes = await query<{ id: string; esim_tran_no: string }>(
      `SELECT o.id, o.esim_tran_no
       FROM public.orders o
       LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
       WHERE o.order_type = 'new_esim'
         AND o.status = 'completed'
         AND o.esim_tran_no IS NOT NULL
         AND COALESCE(ep.esim_status, o.esim_provider_status, '') IN ('IN_USE', 'USED_UP', 'ACTIVE', 'ENABLED')
         AND (COALESCE(ep.expired_time, o.esim_expired_at) IS NULL OR COALESCE(ep.expired_time, o.esim_expired_at) > now())
       ORDER BY o.created_at DESC`
    );

    const list = activeRes.rows;
    const BATCH_SIZE = 10;
    const MIN_SPACING_MS = 260; // <= 3.85 req/s (well below 4-5/s cap & 8/s provider limit)

    for (let i = 0; i < list.length; i += BATCH_SIZE) {
      const batch = list.slice(i, i + BATCH_SIZE);
      const t0 = Date.now();
      stats.batches += 1;

      try {
        const uRes = await queryEsimUsageBatch(batch.map((b) => b.esim_tran_no));
        if (uRes.success) {
          for (const item of uRes.items) {
            await saveUsageItemToCache(item);
          }
        }
      } catch {
        stats.errors += 1;
      }

      for (const entry of batch) {
        stats.checked += 1;
        const row = await loadPersistedEsimByOrderId(entry.id);
        if (!row) continue;
        const r = await evaluateAndDispatchForEsim(row, {
          checkVolume: true,
          checkTime: true,
          dryRun: opts?.dryRun,
          trigger: 'hourly_volume_job',
        });
        if (r.action === 'sent') stats.sent += 1;
        else if (r.action === 'dry_run') {
          stats.dryRunMatches += 1;
          if (r.messagePreview && r.threshold && r.lang) {
            stats.previews.push({
              esimTail: maskTail(entry.esim_tran_no),
              threshold: r.threshold,
              lang: r.lang,
              text: r.messagePreview,
            });
          }
        } else if (r.action === 'skipped_disabled') stats.skippedDisabled += 1;
        else if (r.action === 'skipped_sms_status') stats.skippedSmsStatus += 1;
        else if (r.action === 'error' || r.action === 'provider_error') stats.errors += 1;
      }

      const elapsed = Date.now() - t0;
      if (i + BATCH_SIZE < list.length && elapsed < MIN_SPACING_MS) {
        await new Promise((res) => setTimeout(res, MIN_SPACING_MS - elapsed));
      }
    }

    return { skipped: false, dryRun: opts?.dryRun ?? isUsageSmsDryRun(), ...stats };
  } finally {
    await releaseJobLock('usage_alerts_volume', lockOwner);
  }
}

/**
 * 15-Minute Time Job:
 * Purely local calculation from persisted expired_time and total_duration — ZERO provider API calls.
 */
export async function runTimeAlertJob(opts?: { dryRun?: boolean }) {
  const lockOwner = await acquireJobLock('usage_alerts_time', 840);
  if (!lockOwner) {
    return { skipped: true, reason: 'lock_held' };
  }

  const stats = {
    checked: 0,
    sent: 0,
    dryRunMatches: 0,
    skippedDisabled: 0,
    skippedSmsStatus: 0,
    errors: 0,
    previews: [] as Array<{ esimTail: string; threshold: string; lang: string; text: string }>,
  };

  try {
    const activeRes = await query<{ id: string; esim_tran_no: string }>(
      `SELECT o.id, o.esim_tran_no
       FROM public.orders o
       LEFT JOIN public.esim_profiles ep ON ep.esim_tran_no = o.esim_tran_no
       WHERE o.order_type = 'new_esim'
         AND o.status = 'completed'
         AND o.esim_tran_no IS NOT NULL
         AND COALESCE(ep.expired_time, o.esim_expired_at) IS NOT NULL
         AND COALESCE(ep.expired_time, o.esim_expired_at) > now()
         AND COALESCE(ep.esim_status, o.esim_provider_status, '') IN ('IN_USE', 'USED_UP', 'ACTIVE', 'ENABLED')`
    );

    for (const entry of activeRes.rows) {
      stats.checked += 1;
      const row = await loadPersistedEsimByOrderId(entry.id);
      if (!row) continue;
      const r = await evaluateAndDispatchForEsim(row, {
        checkVolume: false,
        checkTime: true,
        dryRun: opts?.dryRun,
        trigger: 'time_15m_job',
      });
      if (r.action === 'sent') stats.sent += 1;
      else if (r.action === 'dry_run') {
        stats.dryRunMatches += 1;
        if (r.messagePreview && r.threshold && r.lang) {
          stats.previews.push({
            esimTail: maskTail(entry.esim_tran_no),
            threshold: r.threshold,
            lang: r.lang,
            text: r.messagePreview,
          });
        }
      } else if (r.action === 'skipped_disabled') stats.skippedDisabled += 1;
      else if (r.action === 'skipped_sms_status') stats.skippedSmsStatus += 1;
      else if (r.action === 'error' || r.action === 'provider_error') stats.errors += 1;
    }

    return { skipped: false, dryRun: opts?.dryRun ?? isUsageSmsDryRun(), ...stats };
  } finally {
    await releaseJobLock('usage_alerts_time', lockOwner);
  }
}
