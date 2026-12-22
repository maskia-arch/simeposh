/**
 * esimaccess API client
 *
 * Base URL: https://api.esimaccess.com/api/v1/open
 * Auth:     POST header  RT-AccessCode: <accessCode>
 * Prices:   1/10 000 USD  →  divide by 10 000 to get USD dollars
 * Volume:   bytes         →  divide by 1 073 741 824 to get GB
 */
import crypto from 'node:crypto';
import type {
  EsimAccessListResponse,
  EsimAccessAllocateResponse,
  TopUpPackageListResponse,
  TopUpOrderResponse,
  EsimStatusResponse,
  EsimAccessPackage,
  EsimDetail,
  TariffType,
  EsimQueryProfile,
  EsimUsageQueryItem,
} from './types';

export type { EsimAccessPackage, EsimDetail, EsimQueryProfile, EsimUsageQueryItem };

/** Mask any sensitive token/ID/ICCID to its last 4 chars for safe logging. */
export function maskTail(value: string | null | undefined): string {
  if (!value) return '…';
  const clean = String(value).trim();
  if (clean.length <= 4) return '…' + clean;
  return '…' + clean.slice(-4);
}

/**
 * Safely parse eSIM Access UTC date strings (e.g. "2027-04-29T10:47:50+0000" or ISO).
 * Returns canonical UTC ISO string or null if invalid. Never throws.
 */
export function parseProviderUtcDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Normalize "+0000" / "-0500" timezone offset to "+00:00"
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function toFiniteNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toIntOrNull(v: unknown): number | null {
  const n = toFiniteNumberOrNull(v);
  return n !== null ? Math.trunc(n) : null;
}

// ── Config & HMAC-SHA256 Signing ─────────────────────────────

function getConfig() {
  const apiUrl     = process.env.ESIMACCESS_API_URL;
  const accessCode = process.env.ESIMACCESS_ACCESS_CODE;
  const secretKey  = process.env.ESIMACCESS_SECRET_KEY || '';
  if (!apiUrl || !accessCode) {
    throw new Error(
      'Missing esimaccess config: set ESIMACCESS_API_URL and ESIMACCESS_ACCESS_CODE'
    );
  }
  return { apiUrl, accessCode, secretKey };
}

/**
 * Build eSIM Access Open API v1 request headers.
 * When ESIMACCESS_SECRET_KEY is configured, signs every request with HMAC-SHA256:
 *   signData  = timestamp + requestId + accessCode + rawBody
 *   signature = HMAC-SHA256(signData, secretKey).hex().toLowerCase()
 */
export function buildSignedEsimHeaders(
  rawBody: string,
  opts?: { accessCode?: string; secretKey?: string; timestamp?: string; requestId?: string }
): Record<string, string> {
  const cfg = opts?.accessCode !== undefined
    ? { accessCode: opts.accessCode, secretKey: opts.secretKey ?? '' }
    : getConfig();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'RT-AccessCode': cfg.accessCode,
  };

  if (cfg.secretKey) {
    const timestamp = opts?.timestamp ?? Date.now().toString();
    const requestId = opts?.requestId ?? crypto.randomUUID();
    const signData = `${timestamp}${requestId}${cfg.accessCode}${rawBody}`;
    const signature = crypto
      .createHmac('sha256', cfg.secretKey)
      .update(signData)
      .digest('hex')
      .toLowerCase();

    headers['RT-Timestamp'] = timestamp;
    headers['RT-RequestID'] = requestId;
    headers['RT-Signature'] = signature;
  }

  return headers;
}

async function esimRequest<T>(
  endpoint: string,
  body: Record<string, unknown>
): Promise<T> {
  const { apiUrl } = getConfig();
  const url = `${apiUrl}${endpoint}`;
  const rawBody = JSON.stringify(body);
  const headers = buildSignedEsimHeaders(rawBody);

  const res = await fetch(url, {
    method:  'POST',
    headers,
    body:    rawBody,
    signal:  AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    throw new Error(`esimaccess HTTP ${res.status} on ${endpoint}`);
  }

  return res.json() as Promise<T>;
}

// ── Unit helpers ─────────────────────────────────────────────

/** Convert raw API price (1/10 000 USD units) to USD dollars */
export function priceToUsd(rawPrice: number): number {
  return rawPrice / 10_000;
}

/** Convert bytes to GB, rounded to 3 decimal places */
export function bytesToGb(bytes: number): number {
  if (!bytes || bytes === 0) return 0;
  return Math.round((bytes / 1_073_741_824) * 1000) / 1000;
}

/**
 * Extract volume in bytes from a package, handling both
 * the new `volume` field (bytes) and legacy `dataAmount` (MB).
 */
export function getVolumeBytes(pkg: EsimAccessPackage): number {
  if (typeof pkg.volume === 'number' && pkg.volume > 0) return pkg.volume;
  if (typeof pkg.dataAmount === 'number' && pkg.dataAmount > 0) {
    return pkg.dataAmount * 1_048_576; // MB → bytes
  }
  return 0;
}

/**
 * Detect which tariff category a package belongs to.
 *
 * Travel          – fixed data volume (volume > 0)
 * Unlimited Eco   – unlimited with FUP throttle ≤ 512 kbps
 * Unlimited Pro   – unlimited with FUP throttle ≥ 1 000 kbps (1 Mbps, e.g. 1 Mbps / 10 Mbps)
 * Real Unlimited  – truly unthrottled unlimited plan ("No-Throttling-Unlimited")
 */
export function detectTariffType(pkg: EsimAccessPackage): TariffType {
  const nameLower = (pkg.name ?? '').toLowerCase();
  const slugLower = (pkg.slug ?? '').toLowerCase();
  const descLower = (pkg.description ?? '').toLowerCase();
  const fupLower  = String((pkg as any).fupPolicy ?? '').toLowerCase();
  const combined  = `${nameLower} ${slugLower} ${descLower} ${fupLower}`;

  // Detect true unthrottled "Real Unlimited" packages before general checks
  if (
    /no[-_\s]?throttl|unthrottled/.test(combined) &&
    (combined.includes('unlimited') || pkg.dataType === 2 || /_unl_/i.test(slugLower))
  ) {
    return 'unlimited_real';
  }

  const volumeBytes = getVolumeBytes(pkg);
  const isUnlimited =
    volumeBytes === 0 ||
    pkg.dataType === 2 ||
    (pkg.type ?? '').toUpperCase().includes('UNLIMITED') ||
    nameLower.includes('unlimited') ||
    nameLower.includes('daily') ||
    nameLower.includes('day pass');

  if (!isUnlimited) return 'travel_standard';

  // Parse throttle speed (may come as number kbps, string "512kbps" / "1Mbps", or inside package name e.g. "Unlimited-10Mbps")
  let speedKbps = 0;
  if (typeof pkg.speed === 'number') {
    speedKbps = pkg.speed;
  } else if (typeof pkg.speed === 'string') {
    const m = pkg.speed.match(/(\d+(?:\.\d+)?)\s*(k|m)?bps?/i);
    if (m) {
      const val  = parseFloat(m[1]);
      const unit = (m[2] ?? '').toLowerCase();
      speedKbps  = unit === 'm' ? val * 1000 : val;
    }
  }
  if (speedKbps === 0) {
    const nm = nameLower.match(/(\d+(?:\.\d+)?)\s*(k|m)bps/i);
    if (nm) {
      const val  = parseFloat(nm[1]);
      const unit = (nm[2] ?? '').toLowerCase();
      speedKbps  = unit === 'm' ? val * 1000 : val;
    }
  }

  // Name-based heuristics as fallback
  if (speedKbps >= 1000 || nameLower.includes('pro') || nameLower.includes('1mbps') || nameLower.includes('10mbps')) {
    return 'unlimited_pro';
  }
  return 'unlimited_eco';
}

/**
 * Parse location codes from either the new `location` field
 * ("DE,FR,IT") or the legacy `locationCode` field ("DE").
 */
export function parseLocationCodes(pkg: EsimAccessPackage): string[] {
  if (pkg.location) {
    return pkg.location.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  }
  if (pkg.locationCode) return [pkg.locationCode.toUpperCase()];
  return [];
}

// ── Region definitions ────────────────────────────────────────

import { detectRegionFromText, normalizeRegionCode } from '@/lib/regions';

export interface RegionInfo {
  /** Virtual country code stored in DB (always 2 uppercase letters for flags, or GLOB/MULTI) */
  code: string;
  /** English display name */
  name: string;
  /** Member country codes (subset match is enough) */
  members: string[];
  /** Minimum member matches to qualify */
  minMatch: number;
}

export const REGIONS: RegionInfo[] = [
  {
    code: 'EUROPE', name: 'Europe',
    members: ['AT','BE','BG','CH','CY','CZ','DE','DK','EE','ES','FI','FR','GB','GR',
               'HR','HU','IE','IS','IT','LI','LT','LU','LV','MT','NL','NO','PL','PT',
               'RO','SE','SI','SK','AL','BA','ME','MK','RS','TR','UA','MD','GE','AM','AZ'],
    minMatch: 5,
  },
  {
    code: 'ASIA', name: 'Asia',
    members: ['CN','JP','KR','TH','VN','SG','MY','ID','PH','IN','BD','LK','MM','KH',
               'LA','MN','KZ','UZ','TJ','KG','TM','NP','BT','MV','PK','AF'],
    minMatch: 4,
  },
  {
    code: 'MIDDLE_EAST', name: 'Middle East',
    members: ['AE','SA','QA','KW','BH','OM','JO','LB','IL','IQ','IR','YE','SY'],
    minMatch: 3,
  },
  {
    code: 'NORTH_AMERICA', name: 'North America',
    members: ['US','CA','MX'],
    minMatch: 2,
  },
  {
    code: 'LATAM', name: 'Latin America',
    members: ['BR','AR','CL','CO','PE','VE','EC','BO','PY','UY','CR','PA','GT','HN',
               'SV','NI','DO','CU','JM','TT','BB','GY','SR'],
    minMatch: 4,
  },
  {
    code: 'OCEANIA', name: 'Oceania',
    members: ['AU','NZ','FJ','PG','SB','VU','WS','TO','KI','FM','PW','MH','NR','TV'],
    minMatch: 2,
  },
  {
    code: 'AFRICA', name: 'Africa',
    members: ['ZA','NG','KE','GH','TZ','ET','EG','MA','TN','DZ','SN','CI','CM',
               'UG','ZW','MZ','ZM','BW','RW','MG','AO','SD','LY'],
    minMatch: 4,
  },
  {
    code: 'SEA', name: 'Southeast Asia',
    members: ['SG','MY','TH','ID','PH','VN','MM','KH','LA','BN','TL'],
    minMatch: 4,
  },
];

/**
 * Detect which region a set of country codes belongs to.
 * Returns the best matching region, or null for single-country or no match.
 */
export function detectRegion(codes: string[]): RegionInfo | null {
  if (codes.length <= 1) return null;
  let best: RegionInfo | null = null;
  let bestScore = 0;
  for (const region of REGIONS) {
    const matches = codes.filter(c => region.members.includes(c)).length;
    const matchRatio = matches / codes.length;
    
    // To qualify as a regional eSIM, the majority of the package's countries (at least 60%) must belong to this region.
    // This prevents Global eSIMs (e.g. covering 100+ countries) from being classified as regional.
    if (matches >= region.minMatch && matchRatio >= 0.60) {
      const score = matches / Math.max(codes.length, region.members.length);
      if (score > bestScore) {
        best = region;
        bestScore = score;
      }
    }
  }
  return best;
}

/** Full English country name from an ISO alpha-2 code (falls back to the code). */
export function isoCountryName(code: string): string {
  if (!code || code.length !== 2) return code;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/**
 * Derive a clean, customer-friendly display name from a package.
 *
 * Single country      → "Germany"
 * Recognised region   → "Europe", "Asia", "Middle East", …
 * Large multi-country  → "Global"            (>= 40 countries)
 * Small multi-country  → "Germany & Austria" / "Germany, Austria +3"
 *
 * Never returns ugly placeholders like "2 Countries" / "30 Länder".
 */
export function getCountryName(pkg: EsimAccessPackage): string {
  const rawText = `${pkg.name || ''} ${pkg.locationName || ''}`.trim();
  const detectedReg = detectRegionFromText(rawText);
  if (detectedReg) {
    return detectedReg.name;
  }

  const codes = parseLocationCodes(pkg);

  // ── Single country ──────────────────────────────────────────
  if (codes.length === 1) {
    return pkg.locationName?.trim() || isoCountryName(codes[0]);
  }

  // ── Multi-country ───────────────────────────────────────────
  if (codes.length > 1) {
    // 1) Prefer a recognised region (Europe / Asia / …)
    const region = detectRegion(codes);
    if (region) return region.name;

    // 2) A clean human name from the API (not a comma-separated code dump)
    const apiName = pkg.locationName?.trim();
    if (apiName && !apiName.includes(',') && !/^\d/.test(apiName) && apiName.length < 40) {
      return apiName;
    }

    // 3) Very large bundle → Global
    if (codes.length >= 40) return 'Global';

    // 4) Otherwise build a readable short list of real country names
    const names = codes.slice(0, 2).map(isoCountryName);
    if (codes.length === 2) return names.join(' & ');
    return `${names.join(', ')} +${codes.length - 2}`;
  }

  return pkg.name ?? 'Unknown';
}

/** Virtual region code for multi-country packages or regional plans */
export function getRegionCode(codes: string[], pkg?: EsimAccessPackage): string {
  const rawText = pkg ? `${pkg.name || ''} ${pkg.locationName || ''}`.trim() : '';

  // 1. Text-based detection from central keywords has highest priority
  if (rawText) {
    const textRegion = detectRegionFromText(rawText);
    if (textRegion) {
      return textRegion.code;
    }
  }

  if (codes.length === 0) return 'XX';

  if (codes.length === 1) {
    // Only accept single location code if no region name is detected
    return codes[0];
  }

  const region = detectRegion(codes);
  if (region) {
    return normalizeRegionCode(region.code) || region.code;
  }

  if (codes.length >= 40) return 'GLOB';
  return 'GLOB';
}

/** Country flag emoji from ISO code */
export function getFlagEmoji(code: string): string {
  if (!code || code.length !== 2) return '🌐';
  try {
    return code.toUpperCase().split('').map(c =>
      String.fromCodePoint(127397 + c.charCodeAt(0))
    ).join('');
  } catch { return '🌐'; }
}

// ── Package List (with robust de-duplicating pagination) ─────

const PAGE_SIZE = 200; // requested page size
const MAX_PAGES = 60;  // hard safety ceiling

/**
 * Fetch ONE page of packages from POST /package/list.
 * NOTE: The esimaccess /package/list endpoint in practice IGNORES pageNum
 * and returns the FULL catalogue on every call. The de-duplicating loop in
 * fetchAllPages handles this correctly (it stops as soon as a page adds no
 * new packageCodes), while still supporting real pagination if the API ever
 * starts honouring pageNum.
 */
async function fetchPackagePage(
  extraFilters: Record<string, unknown>,
  pageNum: number
): Promise<EsimAccessListResponse> {
  return esimRequest<EsimAccessListResponse>('/package/list', {
    locationCode: '',
    type:         '',
    packageCode:  '',
    iccid:        '',
    slug:         '',
    pageNum,
    pageSize:     PAGE_SIZE,
    ...extraFilters,
  });
}

/**
 * Fetch ALL packages for a given filter set.
 *
 * De-duplicates by packageCode across pages. This is critical because the
 * esimaccess API returns the entire catalogue on every paginated request
 * (ignoring pageNum) — without de-dup we previously stored the same ~2 800
 * packages 50 times (= "140 000" phantom rows that collapsed back to 2 800
 * on upsert).
 *
 * Stop conditions (any one ends the loop):
 *   1. API reports totalPageNum and we've reached it.
 *   2. A page returns 0 packages.
 *   3. A page adds NO new packageCodes → the API isn't paginating / we've
 *      seen the whole catalogue.
 */
async function fetchAllPages(
  extraFilters: Record<string, unknown> = {}
): Promise<EsimAccessPackage[]> {
  const byCode = new Map<string, EsimAccessPackage>();

  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchPackagePage(extraFilters, page);
    if (!res.success || !res.obj) break;

    const list = res.obj.packageList ?? res.obj.packageInfoList ?? [];
    if (list.length === 0) break;

    const sizeBefore = byCode.size;
    for (const pkg of list) {
      if (pkg?.packageCode) byCode.set(pkg.packageCode, pkg);
    }
    const added = byCode.size - sizeBefore;

    const totalPages = res.obj.totalPageNum ?? null;
    if (totalPages !== null && page >= totalPages) break;
    // The decisive guard: page added nothing new → API returned a duplicate
    // full list (or we've exhausted the catalogue). Stop immediately.
    if (added === 0) break;
    // Genuine pagination would return a short final page.
    if (totalPages === null && list.length < PAGE_SIZE) break;
  }

  return Array.from(byCode.values());
}

/**
 * Fetch ALL travel (fixed-data) packages across all pages.
 */
export async function fetchTravelPackages(): Promise<EsimAccessPackage[]> {
  return fetchAllPages({});
}

/**
 * Fetch ALL unlimited/day-pass packages (Eco + Pro) across all pages.
 */
export async function fetchUnlimitedPackages(): Promise<EsimAccessPackage[]> {
  return fetchAllPages({ dataType: 2 });
}

/** Fetch both categories, merge and deduplicate by packageCode */
export async function fetchAllPackages(): Promise<EsimAccessListResponse> {
  const [travelResult, unlimitedResult] = await Promise.allSettled([
    fetchTravelPackages(),
    fetchUnlimitedPackages(),
  ]);

  const travelList    = travelResult.status    === 'fulfilled' ? travelResult.value    : [];
  const unlimitedList = unlimitedResult.status === 'fulfilled' ? unlimitedResult.value : [];

  if (travelResult.status === 'rejected') {
    console.error('[esimaccess] travel fetch failed:', travelResult.reason);
  }
  if (unlimitedResult.status === 'rejected') {
    console.error('[esimaccess] unlimited fetch failed:', unlimitedResult.reason);
  }

  // Merge + de-duplicate by packageCode (single source of truth).
  // Travel first, then unlimited overrides only NEW codes (marked dataType:2).
  const byCode = new Map<string, EsimAccessPackage>();
  for (const p of travelList) {
    if (p?.packageCode) byCode.set(p.packageCode, p);
  }
  let unlimitedNew = 0;
  for (const p of unlimitedList) {
    if (!p?.packageCode) continue;
    if (!byCode.has(p.packageCode)) {
      byCode.set(p.packageCode, { ...p, dataType: 2 as const });
      unlimitedNew++;
    }
  }

  const merged = Array.from(byCode.values());

  console.log(
    `[esimaccess] distinct packages: ${merged.length} ` +
    `(travel=${travelList.length}, unlimited=${unlimitedList.length}, unlimited-new=${unlimitedNew})`
  );

  return {
    success:   true,
    errorCode: null,
    obj:       { packageList: merged },
  };
}

/** Helper: get operators from a package (handles all esimaccess shapes) */
export function getOperatorList(pkg: EsimAccessPackage): import('./types').OperatorInfo[] {
  if (pkg.operatorList?.length) return pkg.operatorList;
  if (pkg.networkList?.length)  return pkg.networkList;
  // Newer API nests operators per location under locationNetworkList
  const nested = (pkg.locationNetworkList ?? []).flatMap((l) => l.operatorList ?? []);
  return nested;
}

// ── eSIM Provisioning ─────────────────────────────────────────

export async function allocateEsim(
  packageCode: string,
  orderRef:    string,
  opts?: {
    /** Day-pass duration in days → esimaccess `periodNum`. */
    periodNum?: number;
    /** Total esimaccess price in 1/10 000 USD units (per-day raw × periodNum). */
    priceRaw?:  number;
    /** Number of identical eSIMs (default 1). */
    count?:     number;
  }
): Promise<EsimAccessAllocateResponse> {
  const count = opts?.count ?? 1;

  // Build the package line. For day-pass/unlimited plans esimaccess requires `periodNum`.
  // Note: We avoid sending hardcoded price/amount unless explicitly provided and valid (> 0),
  // as esimaccess applies duration-based tiered discounts (4% to 18%) which causes
  // strict price checks to fail with error 200005 (Package price error).
  const item: Record<string, unknown> = {
    packageCode,
    count,
  };
  if (opts?.periodNum && opts.periodNum > 0) {
    item.periodNum = opts.periodNum;
  }
  if (opts?.priceRaw && opts.priceRaw > 0) {
    item.price = Math.round(opts.priceRaw);
  }

  const orderPayload: Record<string, unknown> = {
    packageInfoList: [item],
    transactionId:   orderRef,
  };
  if (typeof item.price === 'number') {
    orderPayload.amount = (item.price as number) * count;
  }

  // Step 1: place order
  let orderRes = await esimRequest<{
    success:   boolean;
    errorCode: string;
    obj: {
      orderNo:   string;
      esimList?: Array<{
        iccid: string; lpaCode: string; smdpAddress: string;
        matchingId: string; qrCodeUrl: string; apn: string; msisdn: string;
        shortUrl?: string; ac?: string;
      }>;
    };
  }>('/esim/order', orderPayload);

  // Resilient fallback: If price validation failed (e.g. 200005 Package price error or 200004),
  // retry without price/amount constraints so esimaccess automatically applies provider system pricing/discounts.
  if (!orderRes.success && (orderRes.errorCode === '200005' || orderRes.errorCode === '200004')) {
    console.warn(`[esimaccess] Order returned ${orderRes.errorCode} for ${packageCode}. Retrying without price/amount constraints...`);
    const cleanItem: Record<string, unknown> = {
      packageCode,
      count,
    };
    if (opts?.periodNum && opts.periodNum > 0) {
      cleanItem.periodNum = opts.periodNum;
    }
    orderRes = await esimRequest('/esim/order', {
      packageInfoList: [cleanItem],
      transactionId:   orderRef,
    });
  }

  if (!orderRes.success) {
    throw new Error(`esimaccess order failed (${orderRes.errorCode}) for ${packageCode}`);
  }

  // Helper to standardise and parse eSIM allocation result
  function formatEsimResult(esim: any): EsimAccessAllocateResponse {
    const iccid = esim.iccid;
    let lpaCode = esim.lpaCode || esim.ac || esim.lpa || '';
    let smdpAddress = esim.smdpAddress || esim.smdp_address || '';
    let matchingId = esim.matchingId || esim.matching_id || esim.activationCode || '';

    // Auto-extract smdpAddress and matchingId from LPA code string if needed
    if ((!smdpAddress || !matchingId) && lpaCode && lpaCode.startsWith('LPA:1$')) {
      const parts = lpaCode.split('$');
      if (!smdpAddress && parts[1]) smdpAddress = parts[1];
      if (!matchingId && parts[2]) matchingId = parts[2];
    }

    // Auto-reconstruct lpaCode if smdpAddress and matchingId are present
    if (!lpaCode && smdpAddress && matchingId) {
      lpaCode = `LPA:1$${smdpAddress}$${matchingId}`;
    }

    const pkg0 = Array.isArray(esim.packageList) ? esim.packageList[0] : null;

    return {
      success: true,
      errorCode: '0',
      obj: {
        iccid,
        lpaCode,
        smdpAddress,
        matchingId,
        qrCodeUrl: esim.qrCodeUrl || esim.qr_code_url || '',
        apn: esim.apn || 'internet',
        msisdn: esim.msisdn || '',
        shortUrl: esim.shortUrl || esim.short_url,
        esimTranNo: esim.esimTranNo ? String(esim.esimTranNo) : null,
        providerOrderNo: esim.orderNo ? String(esim.orderNo) : (orderRes.obj?.orderNo ? String(orderRes.obj.orderNo) : null),
        expiredTime: parseProviderUtcDate(esim.expiredTime),
        activateTime: parseProviderUtcDate(esim.activateTime),
        totalDuration: toIntOrNull(esim.totalDuration ?? pkg0?.duration),
        durationUnit: typeof (esim.durationUnit ?? pkg0?.durationUnit) === 'string'
          ? String(esim.durationUnit ?? pkg0?.durationUnit).toUpperCase()
          : null,
        totalVolume: toFiniteNumberOrNull(esim.totalVolume ?? pkg0?.volume),
        orderUsage: toFiniteNumberOrNull(esim.orderUsage),
        dataType: toIntOrNull(esim.dataType ?? pkg0?.dataType),
        supportTopUpType: toIntOrNull(esim.supportTopUpType ?? pkg0?.supportTopUpType),
        smsStatus: toIntOrNull(esim.smsStatus ?? pkg0?.smsStatus),
        esimStatus: esim.esimStatus ? String(esim.esimStatus) : null,
        smdpStatus: esim.smdpStatus ? String(esim.smdpStatus) : null,
        locationCode: typeof pkg0?.locationCode === 'string' ? pkg0.locationCode : null,
      }
    };
  }

  // Some versions return eSIM immediately in orderRes
  const rawOrderObj = orderRes.obj as any;
  const initialEsim =
    rawOrderObj?.esimList?.[0] ||
    rawOrderObj?.records?.[0] ||
    rawOrderObj?.list?.[0] ||
    rawOrderObj?.data?.[0];

  if (initialEsim && initialEsim.iccid) {
    return formatEsimResult(initialEsim);
  }

  // Fallback: query by orderNo & transactionId (retry up to 12 times with a 2.5s delay = 30s total)
  let esim: any = null;
  const maxRetries = 12;
  const delayMs = 2500;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[esimaccess] Querying order ${orderRes.obj?.orderNo} (attempt ${attempt}/${maxRetries})...`);
      const queryRes = await esimRequest<any>('/esim/query', { 
        orderNo: orderRes.obj?.orderNo,
        orderno: orderRes.obj?.orderNo,
        transactionId: orderRef,
        pager: { pageNum: 1, pageSize: 20 }
      });

      if (queryRes && queryRes.success && queryRes.obj) {
        const rawObj = queryRes.obj;
        const found =
          rawObj?.esimList?.[0] ||
          rawObj?.records?.[0] ||
          rawObj?.list?.[0] ||
          rawObj?.data?.[0] ||
          (Array.isArray(rawObj) ? rawObj[0] : null) ||
          (rawObj.iccid ? rawObj : null);

        if (found && found.iccid) {
          esim = found;
          break; // Found the profile!
        }
      }
      
      console.log(`[esimaccess] Profile not ready yet for order ${maskTail(orderRes.obj?.orderNo)} (attempt ${attempt}/${maxRetries})`);
    } catch (err) {
      console.warn(`[esimaccess] Query attempt ${attempt} failed:`, (err as Error).message);
    }

    if (attempt < maxRetries) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  if (!esim || !esim.iccid) {
    throw new Error(`esimaccess query returned no eSIM profiles after ${maxRetries} attempts`);
  }

  return formatEsimResult(esim);
}

// ── Top-Up ───────────────────────────────────────────────────

export async function fetchTopUpPackages(iccid: string, slug?: string): Promise<TopUpPackageListResponse> {
  return esimRequest<TopUpPackageListResponse>('/package/list', {
    iccid,
    type:         'TOPUP',
    packageCode:  '',
    locationCode: '',
    slug:         slug ?? '',
  });
}

export async function applyTopUp(
  iccid:       string,
  packageCode: string,
  orderRef:    string,
  opts?: {
    periodNum?: number;
    supportTopUpType?: number;
  }
): Promise<TopUpOrderResponse> {
  const cleanIccid = (iccid || '').trim().replace(/\s+/g, '');
  if (!/^89\d{16,20}$/.test(cleanIccid)) {
    throw new Error(`Invalid ICCID "${iccid}" for top-up. Must be 18-22 digits starting with 89.`);
  }

  // Enforce periodNum for validity-only plans (supportTopUpType = 3)
  if (opts?.supportTopUpType === 3 && (!opts?.periodNum || opts.periodNum <= 0)) {
    throw new Error(`Missing required periodNum for validity-only topup (supportTopUpType = 3) on ICCID ${cleanIccid}`);
  }

  // Ensure the top-up package code format expected by eSIMAccess (e.g. TOPUP_CKH978)
  let codeToSend = packageCode;
  if (!codeToSend.startsWith('TOPUP_') && !codeToSend.startsWith('ESIM_')) {
    codeToSend = `TOPUP_${codeToSend}`;
  }

  const payload: Record<string, unknown> = {
    iccid: cleanIccid,
    packageCode: codeToSend,
    transactionId: orderRef,
  };
  if (opts?.periodNum && opts.periodNum > 0) {
    payload.periodNum = opts.periodNum;
  }

  let res = await esimRequest<TopUpOrderResponse>('/esim/topup', payload);
  // Fallback: if sending with TOPUP_ failed with code not found, try raw packageCode
  if (!res.success && codeToSend !== packageCode) {
    payload.packageCode = packageCode;
    res = await esimRequest<TopUpOrderResponse>('/esim/topup', payload);
  }

  if (!res.success) {
    throw new Error(`esimaccess top-up failed (${res.errorCode}): ${res.errorMsg || 'unknown'} for ICCID ${iccid}`);
  }
  return res;
}

// ── eSIM Status ───────────────────────────────────────────────

export interface NormalizedEsimStatus {
  status: string;
  esimStatus?: string;
  smdpStatus?: string;
  dataRemaining: number;
  dataTotal: number;
  dataUsed: number;
  expiredTime: string;
}

export async function getEsimStatus(iccid: string): Promise<{
  success: boolean;
  errorCode?: string | null;
  obj: NormalizedEsimStatus;
}> {
  try {
    const res = await esimRequest<any>('/esim/query', {
      iccid,
      pager: { pageNum: 1, pageSize: 20 },
    });

    if (!res || res.success === false) {
      return {
        success: false,
        errorCode: res?.errorCode ?? 'QUERY_FAILED',
        obj: {
          status: 'NOT_ACTIVATED',
          esimStatus: 'NOT_ACTIVATED',
          smdpStatus: '',
          dataRemaining: 0,
          dataTotal: 0,
          dataUsed: 0,
          expiredTime: '',
        },
      };
    }

    const obj = res.obj ?? {};
    const esimItem = Array.isArray(obj)
      ? obj[0]
      : (obj.esimList?.[0] || obj.records?.[0] || obj.list?.[0] || obj);

    const esimStatus = esimItem?.esimStatus || esimItem?.status || obj.esimStatus || obj.status || 'NOT_ACTIVATED';
    const smdpStatus = esimItem?.smdpStatus || esimItem?.smdp_status || obj.smdpStatus || obj.smdp_status || '';

    const rawTotal = Number(
      esimItem?.totalVolume ??
      esimItem?.dataTotal ??
      esimItem?.packageList?.[0]?.totalVolume ??
      esimItem?.volume ??
      obj.totalVolume ??
      0
    );

    const orderUsage = Number(
      esimItem?.orderUsage ??
      esimItem?.useVolume ??
      esimItem?.packageList?.[0]?.useVolume ??
      0
    );

    let rawRemaining = esimItem?.remainVolume !== undefined && esimItem?.remainVolume !== null
      ? Number(esimItem.remainVolume)
      : (esimItem?.packageList?.[0]?.remainVolume !== undefined
          ? Number(esimItem.packageList[0].remainVolume)
          : (rawTotal > 0 ? Math.max(0, rawTotal - orderUsage) : 0));

    if (isNaN(rawRemaining)) rawRemaining = 0;
    const finalTotal = isNaN(rawTotal) ? 0 : rawTotal;
    const finalUsed = isNaN(orderUsage) ? Math.max(0, finalTotal - rawRemaining) : orderUsage;

    const expiredTime =
      esimItem?.expiredTime ||
      esimItem?.expiryTime ||
      esimItem?.expirationDate ||
      obj.expiredTime ||
      obj.expiryTime ||
      '';

    return {
      success: true,
      errorCode: null,
      obj: {
        status: String(esimStatus),
        esimStatus: String(esimStatus),
        smdpStatus: String(smdpStatus),
        dataRemaining: rawRemaining,
        dataTotal: finalTotal,
        dataUsed: finalUsed,
        expiredTime: String(expiredTime || ''),
      },
    };
  } catch (err: any) {
    console.error('[esimaccess] getEsimStatus failed for ICCID:', iccid, err);
    return {
      success: false,
      errorCode: err.message,
      obj: {
        status: 'NOT_ACTIVATED',
        esimStatus: 'NOT_ACTIVATED',
        smdpStatus: '',
        dataRemaining: 0,
        dataTotal: 0,
        dataUsed: 0,
        expiredTime: '',
      },
    };
  }
}

/** Normalised lifecycle state shown to customers. */
export type EsimLifecycle = 'new' | 'in_use' | 'used' | 'unknown';

/** Map any esimaccess status string to our 3-state lifecycle. */
export function normalizeEsimStatus(raw: string | null | undefined): EsimLifecycle {
  const s = (raw ?? '').toUpperCase();
  if (!s) return 'unknown';
  if (/(USED_?UP|DEPLET|EXPIR|FINISH|USED_?EXPIRED|REVOKE|DELETE)/.test(s)) return 'used';
  if (/(IN_?USE|ACTIVE|ENABLED|ONBOARD)/.test(s))                           return 'in_use';
  if (/(NOT_?ACTIVE|NEW|READY|GOT_?RESOURCE|RELEASED|INSTALL|NOT_?ACTIVATED|ENABLE_?READY)/.test(s)) return 'new';
  return 'unknown';
}

/**
 * Query the current lifecycle status of a single eSIM by ICCID.
 * Defensive against the various esimaccess response shapes; never throws.
 */
export async function queryEsimLifecycle(iccid: string): Promise<EsimLifecycle> {
  try {
    const res = await esimRequest<{
      success?: boolean;
      obj?: {
        status?: string;
        esimStatus?: string;
        smdpStatus?: string;
        esimList?: Array<{ esimStatus?: string; smdpStatus?: string; status?: string }>;
      } | null;
    }>('/esim/query', {
      iccid,
      pager: { pageNum: 1, pageSize: 20 }
    });

    const obj = res.obj;
    const raw =
      obj?.esimList?.[0]?.esimStatus ??
      obj?.esimList?.[0]?.status ??
      obj?.esimStatus ??
      obj?.status ??
      obj?.esimList?.[0]?.smdpStatus ??
      obj?.smdpStatus ??
      null;

    return normalizeEsimStatus(raw);
  } catch (err) {
    console.error('[esimaccess] status query failed for', iccid, err);
    return 'unknown';
  }
}

/**
 * Fetch discount rule definitions from eSIM Access /discountRule/list endpoint.
 */
export async function fetchDiscountRules(discountRuleCode?: string): Promise<{
  success: boolean;
  errorCode?: string | null;
  errorMsg?: string | null;
  obj?: {
    list?: Array<{
      discountRuleCode: string;
      rewardType?: number;
      periodRuleList?: Array<{
        minDays: number;
        maxDays: number;
        payRatio: number;
        discountAmount?: number | null;
      }>;
      validPeriod?: {
        startTime?: string;
        endTime?: string;
      };
    }>;
  } | null;
}> {
  return esimRequest('/discountRule/list', {
    discountRuleCode: discountRuleCode ?? '',
  });
}

// ── Update 2: eSIM Query (by esimTranNo / orderNo / iccid), Usage Batch, SMS & Webhooks ──

function parseEsimQueryItem(e: any): EsimQueryProfile {
  const pkg0 = Array.isArray(e?.packageList) ? e.packageList[0] : null;
  const rawDaily =
    e?.dailyHighspeedBytes ??
    e?.dailyVolume ??
    e?.dailyData ??
    pkg0?.dailyVolume ??
    null;

  return {
    esimTranNo: e?.esimTranNo ? String(e.esimTranNo) : null,
    orderNo: e?.orderNo ? String(e.orderNo) : null,
    iccid: e?.iccid ? String(e.iccid) : null,
    esimStatus: e?.esimStatus ? String(e.esimStatus) : null,
    smdpStatus: e?.smdpStatus ? String(e.smdpStatus) : null,
    expiredTime: parseProviderUtcDate(e?.expiredTime),
    activateTime: parseProviderUtcDate(e?.activateTime),
    totalVolume: toFiniteNumberOrNull(e?.totalVolume),
    orderUsage: toFiniteNumberOrNull(e?.orderUsage),
    totalDuration: toIntOrNull(e?.totalDuration ?? pkg0?.duration),
    durationUnit: typeof (e?.durationUnit ?? pkg0?.durationUnit) === 'string'
      ? String(e?.durationUnit ?? pkg0?.durationUnit).toUpperCase()
      : null,
    dataType: toIntOrNull(e?.dataType ?? pkg0?.dataType),
    supportTopUpType: toIntOrNull(e?.supportTopUpType ?? pkg0?.supportTopUpType),
    smsStatus: toIntOrNull(e?.smsStatus ?? pkg0?.smsStatus),
    locationCode: typeof pkg0?.locationCode === 'string' ? pkg0.locationCode : null,
    dailyHighspeedBytes: toFiniteNumberOrNull(rawDaily),
  };
}

/**
 * Query eSIM profile metadata via POST /esim/query.
 * Prefers esimTranNo (primary key); falls back to orderNo or iccid.
 * Missing fields remain null (never coerced to 0).
 */
export async function queryEsimProfiles(params: {
  esimTranNo?: string;
  orderNo?: string;
  iccid?: string;
  pageNum?: number;
  pageSize?: number;
}): Promise<{ success: boolean; errorCode?: string | null; profiles: EsimQueryProfile[] }> {
  const payload: Record<string, unknown> = {
    pager: {
      pageNum: params.pageNum ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  };
  if (params.esimTranNo) payload.esimTranNo = params.esimTranNo;
  if (params.orderNo) payload.orderNo = params.orderNo;
  if (params.iccid) payload.iccid = params.iccid;

  const res = await esimRequest<any>('/esim/query', payload);
  if (!res || res.success === false) {
    return {
      success: false,
      errorCode: res?.errorCode ?? 'QUERY_FAILED',
      profiles: [],
    };
  }

  const rawList: any[] =
    res.obj?.esimList ??
    res.obj?.records ??
    res.obj?.list ??
    (Array.isArray(res.obj) ? res.obj : []);

  return {
    success: true,
    errorCode: null,
    profiles: rawList.map(parseEsimQueryItem),
  };
}

/**
 * Batch query data usage via POST /esim/usage/query (up to 10 esimTranNo per request).
 * Per eSIM Access docs, usage updates every 2–3 hours (not real-time).
 */
export async function queryEsimUsageBatch(
  esimTranNoList: string[]
): Promise<{ success: boolean; errorCode?: string | null; items: EsimUsageQueryItem[] }> {
  const unique = Array.from(new Set(esimTranNoList.filter(Boolean))).slice(0, 10);
  if (unique.length === 0) {
    return { success: true, errorCode: null, items: [] };
  }

  const res = await esimRequest<any>('/esim/usage/query', {
    esimTranNoList: unique,
  });

  if (!res || res.success === false) {
    return {
      success: false,
      errorCode: res?.errorCode ?? 'USAGE_QUERY_FAILED',
      items: [],
    };
  }

  const list: any[] = res.obj?.esimUsageList ?? [];
  const items: EsimUsageQueryItem[] = list
    .filter((u) => u && u.esimTranNo)
    .map((u) => {
      const rawDaily =
        u.dailyHighspeedBytes ??
        u.dailyVolume ??
        u.dailyData ??
        u.dailyLimit ??
        null;
      return {
        esimTranNo: String(u.esimTranNo),
        dataUsage: toFiniteNumberOrNull(u.dataUsage),
        totalData: toFiniteNumberOrNull(u.totalData),
        lastUpdateTime: parseProviderUtcDate(u.lastUpdateTime),
        dailyHighspeedBytes: toFiniteNumberOrNull(rawDaily),
      };
    });

  return {
    success: true,
    errorCode: null,
    items,
  };
}

/**
 * Send an SMS directly to an installed eSIM via POST /esim/sendSms, addressed by esimTranNo.
 * No delivery receipt is provided by eSIM Access (only success flag).
 */
export async function sendEsimSms(params: {
  esimTranNo: string;
  message: string;
}): Promise<{ success: boolean; errorCode?: string | null; errorMsg?: string | null }> {
  const res = await esimRequest<any>('/esim/sendSms', {
    esimTranNo: params.esimTranNo,
    message: params.message,
  });
  return {
    success: Boolean(res?.success),
    errorCode: res?.errorCode ?? null,
    errorMsg: res?.errorMsg ?? null,
  };
}

/** Save webhook URL at eSIM Access via POST /webhook/save. */
export async function saveWebhookUrl(
  webhookUrl: string
): Promise<{ success: boolean; errorCode?: string | null; errorMsg?: string | null }> {
  const res = await esimRequest<any>('/webhook/save', { webhook: webhookUrl });
  return {
    success: Boolean(res?.success),
    errorCode: res?.errorCode ?? null,
    errorMsg: res?.errorMsg ?? null,
  };
}

/** Query currently configured webhook URL at eSIM Access via POST /webhook/query. */
export async function queryWebhookUrl(): Promise<{
  success: boolean;
  webhook: string;
  errorCode?: string | null;
}> {
  const res = await esimRequest<any>('/webhook/query', {});
  return {
    success: Boolean(res?.success),
    webhook: typeof res?.obj?.webhook === 'string' ? res.obj.webhook : '',
    errorCode: res?.errorCode ?? null,
  };
}

