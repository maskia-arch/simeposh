import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildSignedEsimHeaders,
  parseProviderUtcDate,
} from '../lib/esimaccess/client';
import {
  buildSmsMessage,
  evaluateThresholds,
  formatSmsDate,
  formatSmsRemaining,
  resolveSmsLanguage,
  validateGsm7Sms,
  type SmsLang,
  type SmsTemplateId,
  type ThresholdKey,
} from '../lib/sms-alerts';
import {
  computeTokenExpiry,
  createUsageContextCookieValue,
  decryptUsageToken,
  encryptUsageToken,
  generateUsageToken,
  hashUsageToken,
  verifyUsageContextCookieValue,
} from '../lib/usage-token';
import { derivePublicEsimStatus } from '../lib/esim-profiles';
import { recommendTariff, type CalculatorOffer } from '../lib/calculator/recommend';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('Running Update 2 unit tests (Teil 0, A, B, C)...\n');

// ── Teil 0: HMAC-SHA256 Signing & UTC Date Parsing ──────────

test('HMAC-SHA256 RT-Signature matches exact eSIM Access Open API v1 spec', () => {
  const rawBody = JSON.stringify({ esimTranNoList: ['TR1234'] });
  const headers = buildSignedEsimHeaders(rawBody, {
    accessCode: 'TEST_ACCESS',
    secretKey: 'TEST_SECRET_KEY',
    timestamp: '1765200000000',
    requestId: 'req-uuid-1234',
  });
  assert.equal(headers['RT-AccessCode'], 'TEST_ACCESS');
  assert.equal(headers['RT-Timestamp'], '1765200000000');
  assert.equal(headers['RT-RequestID'], 'req-uuid-1234');
  const expectedSig = crypto
    .createHmac('sha256', 'TEST_SECRET_KEY')
    .update('1765200000000req-uuid-1234TEST_ACCESS' + rawBody)
    .digest('hex')
    .toLowerCase();
  assert.equal(headers['RT-Signature'], expectedSig);
});

test('parseProviderUtcDate handles +0000 offsets and invalid strings safely without throwing', () => {
  assert.equal(parseProviderUtcDate('2027-04-29T10:47:50+0000'), '2027-04-29T10:47:50.000Z');
  assert.equal(parseProviderUtcDate('invalid-date'), null);
  assert.equal(parseProviderUtcDate(null), null);
  assert.equal(parseProviderUtcDate(''), null);
});

// ── Teil A: Token Crypto, Expiry & Public Status ────────────

test('Usage token is >=12 Base62 chars, hashable, AES-GCM round-trip, and expires at expiredTime + 7d', () => {
  const tok = generateUsageToken();
  assert.ok(/^[0-9A-Za-z]{16}$/.test(tok), `Token must be 16 Base62 chars: ${tok}`);
  const h = hashUsageToken(tok);
  assert.equal(h.length, 64);
  const enc = encryptUsageToken(tok);
  assert.ok(!enc.includes(tok), 'Ciphertext must not contain plaintext token');
  assert.equal(decryptUsageToken(enc), tok);

  const exp = computeTokenExpiry('2026-12-10T12:00:00.000Z');
  assert.equal(exp, '2026-12-17T12:00:00.000Z');

  const cookie = createUsageContextCookieValue({
    orderId: '00000000-0000-0000-0000-000000000001',
    esimTranNo: 'TRAN0001',
    tokenHash: h,
  });
  const verified = verifyUsageContextCookieValue(cookie);
  assert.ok(verified && verified.esimTranNo === 'TRAN0001');
  assert.equal(verifyUsageContextCookieValue(cookie + 'tamper'), null);
});

test('derivePublicEsimStatus maps active, not_installed, depleted, and expired accurately', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  assert.equal(
    derivePublicEsimStatus({
      providerStatus: 'GOT_RESOURCE',
      smdpStatus: 'RELEASED',
      activateTime: null,
      expiresAt: '2027-04-29T10:00:00Z',
      remainingBytes: 1000,
      totalBytes: 1000,
      now,
    }),
    'not_installed'
  );
  assert.equal(
    derivePublicEsimStatus({
      providerStatus: 'IN_USE',
      smdpStatus: 'ENABLED',
      activateTime: '2026-12-01T12:00:00Z',
      expiresAt: '2026-12-15T12:00:00Z',
      remainingBytes: 500,
      totalBytes: 1000,
      now,
    }),
    'active'
  );
  assert.equal(
    derivePublicEsimStatus({
      providerStatus: 'USED_UP',
      smdpStatus: 'ENABLED',
      activateTime: '2026-12-01T12:00:00Z',
      expiresAt: '2026-12-15T12:00:00Z',
      remainingBytes: 0,
      totalBytes: 1000,
      now,
    }),
    'depleted'
  );
  assert.equal(
    derivePublicEsimStatus({
      providerStatus: 'IN_USE',
      smdpStatus: 'ENABLED',
      activateTime: '2026-12-01T12:00:00Z',
      expiresAt: '2026-12-07T12:00:00Z',
      remainingBytes: 500,
      totalBytes: 1000,
      now,
    }),
    'expired'
  );
});

// ── Teil B (#12): Threshold Logic ───────────────────────────

const NOW = new Date('2026-12-10T12:00:00.000Z');
const FRESH_UPDATE = new Date('2026-12-10T10:00:00.000Z'); // 2h ago
const STALE_UPDATE = new Date('2026-12-09T11:00:00.000Z'); // 25h ago (>24h)
const GB = 1024 * 1024 * 1024;

test('Multi-day dataType 1: triggers vol_75 at 75% and vol_95 at 95%', () => {
  const r75 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 10,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 7.6 * GB,
    expiresAt: '2026-12-15T12:00:00Z',
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r75.selected, 'vol_75');
  assert.deepEqual(r75.superseded, []);

  const r95 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 10,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 9.6 * GB,
    expiresAt: '2026-12-15T12:00:00Z',
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r95.selected, 'vol_95');
  assert.deepEqual(r95.superseded, ['vol_75']);
});

test('Multi-day dataType 1: triggers time_90 at 90% and time_99 at 99% (~1.7h left on 7d)', () => {
  // 7d = 168h; 90% = 16.8h remaining; 99% = 1.68h remaining
  const r90 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 7,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 1 * GB,
    expiresAt: new Date(NOW.getTime() + 15 * 3600_000).toISOString(),
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r90.selected, 'time_90');

  const r99 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 7,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 1 * GB,
    expiresAt: new Date(NOW.getTime() + 1.5 * 3600_000).toISOString(),
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r99.selected, 'time_99');
  assert.deepEqual(r99.superseded, ['time_90']);
});

test('1-day tariff (totalDuration=1, DAY): ONLY day1_95 (template E) at 95%, NO 75% and NO time thresholds', () => {
  const r80 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 1,
    durationUnit: 'DAY',
    totalVolumeBytes: 1 * GB,
    dataUsedBytes: 0.8 * GB,
    expiresAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(), // 99.3% time elapsed!
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r80.selected, null, '1-day tariff must NOT fire 75% vol or 90%/99% time');

  const r95 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 1,
    durationUnit: 'DAY',
    totalVolumeBytes: 1 * GB,
    dataUsedBytes: 0.96 * GB,
    expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r95.selected, 'day1_95');
});

test('Unlimited / Day Pass (dataType 2..4): ONLY 90% and 99% time, NEVER volume thresholds', () => {
  for (const dt of [2, 3, 4]) {
    const rVolOnly = evaluateThresholds({
      now: NOW,
      dataType: dt,
      totalDuration: 7,
      durationUnit: 'DAY',
      totalVolumeBytes: 1 * GB,
      dataUsedBytes: 0.99 * GB,
      expiresAt: new Date(NOW.getTime() + 4 * 86400_000).toISOString(),
      lastUpdateTime: FRESH_UPDATE,
      esimProviderStatus: 'IN_USE',
      alreadyDoneThresholds: new Set(),
    });
    assert.equal(rVolOnly.selected, null, `dataType=${dt} must ignore volume thresholds`);

    const rTime = evaluateThresholds({
      now: NOW,
      dataType: dt,
      totalDuration: 7,
      durationUnit: 'DAY',
      totalVolumeBytes: 1 * GB,
      dataUsedBytes: 0.99 * GB,
      expiresAt: new Date(NOW.getTime() + 12 * 3600_000).toISOString(),
      lastUpdateTime: FRESH_UPDATE,
      esimProviderStatus: 'IN_USE',
      alreadyDoneThresholds: new Set(),
    });
    assert.equal(rTime.selected, 'time_90');
  }
});

test('Priority when multiple thresholds hit in one run: Vol-95 > Time-99 > Time-90 > Vol-75', () => {
  // Vol-95 vs Time-90 -> Vol-95 wins
  const r1 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 10,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 9.6 * GB,
    expiresAt: new Date(NOW.getTime() + 18 * 3600_000).toISOString(), // 92.5% time
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r1.selected, 'vol_95');
  assert.ok(r1.superseded.includes('time_90') && r1.superseded.includes('vol_75'));

  // Time-99 vs Vol-75 -> Time-99 wins
  const r2 = evaluateThresholds({
    now: NOW,
    dataType: 1,
    totalDuration: 10,
    durationUnit: 'DAY',
    totalVolumeBytes: 10 * GB,
    dataUsedBytes: 8.0 * GB,
    expiresAt: new Date(NOW.getTime() + 1.5 * 3600_000).toISOString(), // 99.4% time
    lastUpdateTime: FRESH_UPDATE,
    esimProviderStatus: 'IN_USE',
    alreadyDoneThresholds: new Set(),
  });
  assert.equal(r2.selected, 'time_99');
  assert.ok(r2.superseded.includes('time_90') && r2.superseded.includes('vol_75'));
});

test('Expired, not-installed, and stale (>24h) data trigger nothing', () => {
  // Expired
  assert.equal(
    evaluateThresholds({
      now: NOW,
      dataType: 1,
      totalDuration: 7,
      durationUnit: 'DAY',
      totalVolumeBytes: 10 * GB,
      dataUsedBytes: 9.8 * GB,
      expiresAt: new Date(NOW.getTime() - 60_000).toISOString(),
      lastUpdateTime: FRESH_UPDATE,
      esimProviderStatus: 'IN_USE',
      alreadyDoneThresholds: new Set(),
    }).selected,
    null
  );

  // Not installed
  assert.equal(
    evaluateThresholds({
      now: NOW,
      dataType: 1,
      totalDuration: 7,
      durationUnit: 'DAY',
      totalVolumeBytes: 10 * GB,
      dataUsedBytes: 9.8 * GB,
      expiresAt: new Date(NOW.getTime() + 3 * 86400_000).toISOString(),
      lastUpdateTime: FRESH_UPDATE,
      esimProviderStatus: 'GOT_RESOURCE',
      smdpStatus: 'RELEASED',
      alreadyDoneThresholds: new Set(),
    }).selected,
    null
  );

  // Stale volume (> 24h old)
  assert.equal(
    evaluateThresholds({
      now: NOW,
      dataType: 1,
      totalDuration: 10,
      durationUnit: 'DAY',
      totalVolumeBytes: 10 * GB,
      dataUsedBytes: 9.8 * GB,
      expiresAt: new Date(NOW.getTime() + 5 * 86400_000).toISOString(),
      lastUpdateTime: STALE_UPDATE,
      esimProviderStatus: 'IN_USE',
      alreadyDoneThresholds: new Set(),
    }).selected,
    null
  );
});

// ── Teil B (#15 & #16): Language, Dates, All Templates <= 160 & GSM-7 ──

test('Language rule: DE single country -> de; regions including DE & all other countries -> en', () => {
  assert.equal(resolveSmsLanguage('DE', ['DE']), 'de');
  assert.equal(resolveSmsLanguage('de', null), 'de');
  assert.equal(resolveSmsLanguage('DE', ['DE', 'FR', 'IT']), 'en');
  assert.equal(resolveSmsLanguage('EU', ['DE', 'FR']), 'en');
  assert.equal(resolveSmsLanguage('FR', ['FR']), 'en');
  assert.equal(resolveSmsLanguage('KZ', ['KZ']), 'en');
});

test('SMS date formats: DE Europe/Berlin "12.12. 18:00 Uhr", EN UTC "12 Dec 18:00 UTC"', () => {
  // 2026-12-12T17:00:00Z = 18:00 CET (Europe/Berlin) and 17:00 UTC
  const d = new Date('2026-12-12T17:00:00Z');
  assert.equal(formatSmsDate(d, 'de'), '12.12. 18:00 Uhr');
  assert.equal(formatSmsDate(d, 'en'), '12 Dec 17:00 UTC');
  assert.equal(formatSmsRemaining(2.3 * GB, 'de'), '2,3 GB');
  assert.equal(formatSmsRemaining(2.3 * GB, 'en'), '2.3 GB');
  assert.equal(formatSmsRemaining(450 * 1024 * 1024, 'de'), '450 MB');
});

test('All SMS variants (A–E, DE/EN, Unlimited, non-renewable, C=1d/18d) are <=160 septets & strict GSM-7', () => {
  const templates: SmsTemplateId[] = ['A', 'B', 'C', 'D', 'E'];
  const langs: SmsLang[] = ['de', 'en'];
  const token16 = 'AbCdEfGh12345678';
  const maxDate = new Date('2026-12-28T23:59:00Z');

  for (const lang of langs) {
    for (const template of templates) {
      for (const isUnlimited of [false, true]) {
        for (const renewable of [true, false]) {
          for (const remainingDays of [1, 18]) {
            const msg = buildSmsMessage({
              template,
              lang,
              remainingBytes: 999 * 1024 * 1024, // "999 MB" worst-case short/long
              remainingDays,
              expiresAt: maxDate,
              token: token16,
              isUnlimited,
              renewable,
            });
            assert.equal(
              msg.valid,
              true,
              `Invalid SMS (${lang}/${template}/unl=${isUnlimited}/ren=${renewable}/d=${remainingDays}): ${msg.reason} -> "${msg.text}"`
            );
            assert.ok(
              msg.septets <= 160,
              `SMS too long (${msg.septets} > 160): "${msg.text}"`
            );
            if (isUnlimited && template !== 'E') {
              assert.ok(!msg.text.includes('noch ca.') && !msg.text.includes('left.'), `Unlimited should omit remaining: "${msg.text}"`);
            }
            if (template === 'C' && remainingDays === 1) {
              assert.ok(
                lang === 'de' ? msg.text.includes('in 1 Tag ab') : msg.text.includes('in 1 day'),
                `Singular day failed: "${msg.text}"`
              );
            }
          }
        }
      }
    }
  }

  // Verify GSM-7 validator rejects forbidden characters
  assert.equal(validateGsm7Sms('Preis: 5 €').valid, false);
  assert.equal(validateGsm7Sms('Test – Test').valid, false);
  assert.equal(validateGsm7Sms('≈ 2 GB').valid, false);
  assert.equal(validateGsm7Sms('Hello 🚀').valid, false);
  assert.equal(validateGsm7Sms('A'.repeat(161)).valid, false);
});

// ── Teil C (#14): Bogus JP Eco ~999 GB filtered out ─────────

test('Calculator recommendTariff ignores implausible dailyMb (~999 GB data error)', () => {
  const offers: CalculatorOffer[] = [
    {
      packageCode: 'JP_BOGUS_999GB',
      type: 'unlimited_eco',
      dailyMb: 999 * 1024, // 1,022,976 MB bogus provider value
      days: 7,
      totalPriceCents: 100, // artificially ultra-cheap!
      chip: '5G',
      reloadable: false,
      url: '/unlimited/japan',
    },
    {
      packageCode: 'JP_REAL_ECO_500MB',
      type: 'unlimited_eco',
      dailyMb: 500,
      days: 7,
      totalPriceCents: 499,
      chip: '5G',
      reloadable: true,
      url: '/unlimited/japan',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'mid', extras: [], videoQuality: 'auto' }, offers);
  assert.equal(res.recommended?.packageCode, 'JP_REAL_ECO_500MB');
});

console.log(`\n✅ All ${passed} Update 2 unit tests passed!\n`);
