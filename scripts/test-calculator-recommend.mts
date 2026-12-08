import assert from 'node:assert/strict';
import {
  calculateUsage,
  recommendTariff,
  roundDisplayVolume,
  type CalculatorOffer,
} from '../lib/calculator/recommend.ts';
import { MB_PER_GB } from '../lib/calculator/usage-catalog.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Running Data Calculator unit tests (recommend.ts)...\n');

// ── 1. Exact usage calculations & 20% buffer exactly once ──────────────────
test('Wenig (low), 7 days: 37.5 MB base -> 45 MB/day (x1.20 once) -> 315 MB -> displays 320 MB', () => {
  const est = calculateUsage({ days: 7, profile: 'low' });
  assert.equal(est.baseDailyMb, 37.5);
  assert.equal(est.mbPerDay, 45);
  assert.equal(est.mbTotal, 315);
  assert.deepEqual(est.displayTotal, { unit: 'MB', value: 320 });
  assert.equal(est.isHeavyVideo, false);
});

test('Normal (mid), 7 days: 761.5 MB base -> 913.8 MB/day -> 6396.6 MB -> displays 6.2 GB (daily 910 MB)', () => {
  const est = calculateUsage({ days: 7, profile: 'mid' });
  assert.equal(est.baseDailyMb, 761.5);
  assert.ok(Math.abs(est.mbPerDay - 913.8) < 1e-9);
  assert.ok(Math.abs(est.mbTotal - 6396.6) < 1e-9);
  assert.deepEqual(est.displayDaily, { unit: 'MB', value: 910 });
  assert.deepEqual(est.displayTotal, { unit: 'GB', value: 6.2 });
  assert.equal(est.isHeavyVideo, false);
});

test('Viel (high, auto), 14 days: 1493.5 MB base -> 1792.2 MB/day -> displays 1.8 GB/day, 24.5 GB total', () => {
  const est = calculateUsage({ days: 14, profile: 'high', videoQuality: 'auto' });
  assert.equal(est.baseDailyMb, 1493.5);
  assert.ok(Math.abs(est.mbPerDay - 1792.2) < 1e-9);
  assert.deepEqual(est.displayDaily, { unit: 'GB', value: 1.8 });
  assert.deepEqual(est.displayTotal, { unit: 'GB', value: 24.5 });
  assert.equal(est.isHeavyVideo, false); // 680 / 1493.5 = 45.5% < 50%
});

test('20% background buffer is applied strictly once (never twice)', () => {
  const est = calculateUsage({ days: 1, profile: 'low' });
  assert.equal(est.mbPerDay / est.baseDailyMb, 1.2);
  assert.equal(est.mbTotal / est.baseDailyMb, 1.2);
  assert.notEqual(est.mbTotal, est.baseDailyMb * 1.44);
});

test('Display rounding: 1 GB = 1024 MB, < 1 GB nearest 10 MB, >= 1 GB max 1 decimal commercial', () => {
  assert.deepEqual(roundDisplayVolume(315), { unit: 'MB', value: 320 });
  assert.deepEqual(roundDisplayVolume(314), { unit: 'MB', value: 310 });
  assert.deepEqual(roundDisplayVolume(1023), { unit: 'MB', value: 1020 });
  assert.deepEqual(roundDisplayVolume(1024), { unit: 'GB', value: 1 });
  assert.deepEqual(roundDisplayVolume(1024 * 6.2466), { unit: 'GB', value: 6.2 });
  assert.deepEqual(roundDisplayVolume(1024 * 1.7501), { unit: 'GB', value: 1.8 });
});

// ── 2. Extra chips only raise, never lower ─────────────────────────────────
test('Extra chips raise categories to max minutes and never lower existing values', () => {
  const baseMid = calculateUsage({ days: 7, profile: 'mid' });
  const withNav = calculateUsage({ days: 7, profile: 'mid', extras: ['navigation'] });
  const withSocial = calculateUsage({ days: 7, profile: 'mid', extras: ['social'] });
  const withVideo = calculateUsage({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' });

  // Navigation rises from 60 min (10 MB) to 120 min (20 MB) => +10 MB base => +12 MB/day
  assert.ok(Math.abs(withNav.baseDailyMb - (baseMid.baseDailyMb + 10)) < 1e-9);
  // Social rises from 60 min (600 MB) to 120 min (1200 MB) => +600 MB base
  assert.ok(Math.abs(withSocial.baseDailyMb - (baseMid.baseDailyMb + 600)) < 1e-9);
  // Video rises from 0 to 120 min (1000 MB @ auto) => video share = 1000 / 1761.5 = 56.8% => schwer!
  assert.ok(Math.abs(withVideo.baseDailyMb - (baseMid.baseDailyMb + 1000)) < 1e-9);
  assert.equal(withVideo.isHeavyVideo, true);

  // Adding every extra chip on high profile must never decrease usage
  const baseHigh = calculateUsage({ days: 7, profile: 'high', videoQuality: 'low' });
  const allExtras = calculateUsage({
    days: 7,
    profile: 'high',
    videoQuality: 'low',
    extras: ['video', 'videocalls', 'social', 'navigation', 'music'],
  });
  assert.ok(allExtras.mbPerDay > baseHigh.mbPerDay);
});

// ── 3. Offer selection scenarios ───────────────────────────────────────────
const DE_SAMPLE_OFFERS: CalculatorOffer[] = [
  {
    packageCode: 'DE_1GB_7D_STD',
    type: 'travel_standard',
    dataMb: 1 * MB_PER_GB,
    validityDays: 7,
    priceCents: 189,
    chip: null,
    reloadable: true,
    url: '/tariffs/DE_1GB_7D_STD',
  },
  {
    packageCode: 'DE_1GB_7D_PREM',
    type: 'travel_premium',
    dataMb: 1 * MB_PER_GB,
    validityDays: 7,
    priceCents: 289,
    chip: '2 Netze',
    reloadable: true,
    url: '/tariffs/DE_1GB_7D_PREM',
  },
  {
    packageCode: 'DE_10GB_30D_STD',
    type: 'travel_standard',
    dataMb: 10 * MB_PER_GB,
    validityDays: 30,
    priceCents: 699,
    chip: null,
    reloadable: true,
    url: '/tariffs/DE_10GB_30D_STD',
  },
  {
    packageCode: 'DE_10GB_30D_PREM',
    type: 'travel_premium',
    dataMb: 10 * MB_PER_GB,
    validityDays: 30,
    priceCents: 999,
    chip: '2 Netze',
    reloadable: true,
    url: '/tariffs/DE_10GB_30D_PREM',
  },
  {
    packageCode: 'DE_UNL_ECO_1GB',
    type: 'unlimited_eco',
    dailyMb: 1 * MB_PER_GB,
    days: 7,
    totalPriceCents: 389,
    chip: null,
    reloadable: true,
    url: '/unlimited/germany',
  },
  {
    packageCode: 'DE_UNL_PRO_2GB',
    type: 'unlimited_pro',
    dailyMb: 2 * MB_PER_GB,
    days: 7,
    totalPriceCents: 649,
    chip: null,
    reloadable: true,
    url: '/unlimited/germany',
  },
];

test('Reference DE 7 days Normal: recommends Unlimited Eco 1 GB/day (389c < 699c Travel 10GB)', () => {
  const res = recommendTariff({ days: 7, profile: 'mid' }, DE_SAMPLE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_UNL_ECO_1GB');
  assert.equal(res.alternatives.length, 2);
  assert.equal(res.alternatives[0].packageCode, 'DE_10GB_30D_STD');
  assert.equal(res.alternatives[1].packageCode, 'DE_10GB_30D_PREM');
});

test('Reference DE 7 days Wenig (320 MB): recommends Travel Standard 1 GB, with Travel Premium twin in alternatives', () => {
  const res = recommendTariff({ days: 7, profile: 'low' }, DE_SAMPLE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_1GB_7D_STD');
  assert.ok(res.alternatives.some((a) => a.packageCode === 'DE_UNL_ECO_1GB'));
  assert.ok(res.alternatives.some((a) => a.packageCode === 'DE_1GB_7D_PREM' && a.chip === '2 Netze'));
});

test('No tariff fits -> recommended is null, alternatives empty', () => {
  const tinyOffers: CalculatorOffer[] = [
    {
      packageCode: 'SMALL_1GB_3D',
      type: 'travel_standard',
      dataMb: 1024,
      validityDays: 3,
      priceCents: 199,
      chip: null,
      reloadable: false,
      url: '/tariffs/SMALL_1GB_3D',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'mid' }, tinyOffers);
  assert.equal(res.recommended, null);
  assert.equal(res.alternatives.length, 0);
});

test('Only Travel available -> recommends cheapest fitting Travel Standard', () => {
  const onlyTravel = DE_SAMPLE_OFFERS.filter((o) => o.type.startsWith('travel'));
  const res = recommendTariff({ days: 7, profile: 'mid' }, onlyTravel);
  assert.equal(res.recommended?.packageCode, 'DE_10GB_30D_STD');
  assert.equal(res.alternatives.length, 1);
  assert.equal(res.alternatives[0].packageCode, 'DE_10GB_30D_PREM');
});

test('Only Unlimited available -> recommends cheapest fitting Unlimited', () => {
  const onlyUnl = DE_SAMPLE_OFFERS.filter((o) => o.type.startsWith('unlimited'));
  const res = recommendTariff({ days: 7, profile: 'mid' }, onlyUnl);
  assert.equal(res.recommended?.packageCode, 'DE_UNL_ECO_1GB');
  assert.equal(res.alternatives.length, 1);
  assert.equal(res.alternatives[0].packageCode, 'DE_UNL_PRO_2GB');
});

test('Exact price tie (non-heavy): deterministic recommendation with the other as alternative', () => {
  const tieOffers: CalculatorOffer[] = [
    {
      packageCode: 'TRAVEL_TIE',
      type: 'travel_standard',
      dataMb: 10 * MB_PER_GB,
      validityDays: 30,
      priceCents: 500,
      chip: null,
      reloadable: true,
      url: '/tariffs/TRAVEL_TIE',
    },
    {
      packageCode: 'UNL_TIE',
      type: 'unlimited_eco',
      dailyMb: 1 * MB_PER_GB,
      days: 7,
      totalPriceCents: 500,
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'mid' }, tieOffers);
  assert.equal(res.recommended?.packageCode, 'TRAVEL_TIE');
  assert.equal(res.alternatives[0]?.packageCode, 'UNL_TIE');
});

test('Days longer than longest Travel validity (e.g. 60 days vs 30d Travel) -> selects Unlimited', () => {
  const offers60: CalculatorOffer[] = [
    {
      packageCode: 'TRAVEL_30D_50GB',
      type: 'travel_standard',
      dataMb: 50 * MB_PER_GB,
      validityDays: 30,
      priceCents: 1999,
      chip: null,
      reloadable: true,
      url: '/tariffs/TRAVEL_30D_50GB',
    },
    {
      packageCode: 'UNL_ECO_60D',
      type: 'unlimited_eco',
      dailyMb: 1 * MB_PER_GB,
      days: 60,
      totalPriceCents: 2999,
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
  ];
  const res = recommendTariff({ days: 60, profile: 'mid' }, offers60);
  assert.equal(res.recommended?.packageCode, 'UNL_ECO_60D');
  assert.equal(res.alternatives.length, 0);
});

test('Heavy video/calls (schwer >= 50%) prefers Unlimited Pro and allows up to 1.15x Travel price', () => {
  // mid + extra video (auto): video = 1000 MB, base = 1761.5 MB (56.8% -> schwer), mbPerDay = 2113.8 MB, 7d = 14796.6 MB (14.5 GB)
  const heavyOffers: CalculatorOffer[] = [
    {
      packageCode: 'TRAVEL_20GB_30D',
      type: 'travel_standard',
      dataMb: 20 * MB_PER_GB,
      validityDays: 30,
      priceCents: 1000,
      chip: null,
      reloadable: true,
      url: '/tariffs/TRAVEL_20GB_30D',
    },
    {
      packageCode: 'UNL_ECO_3GB',
      type: 'unlimited_eco',
      dailyMb: 3 * MB_PER_GB,
      days: 7,
      totalPriceCents: 800,
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
    {
      packageCode: 'UNL_PRO_3GB',
      type: 'unlimited_pro',
      dailyMb: 3 * MB_PER_GB,
      days: 7,
      totalPriceCents: 1150, // exactly 1.15x Travel (1000)
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
  ];

  // Exactly 1.15x -> Unlimited Pro wins over both Eco and Travel
  const res1 = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' }, heavyOffers);
  assert.equal(res1.estimate.isHeavyVideo, true);
  assert.equal(res1.recommended?.packageCode, 'UNL_PRO_3GB');
  assert.equal(res1.alternatives[0]?.packageCode, 'TRAVEL_20GB_30D');

  // At 1.16x (1160 vs 1000) -> Travel wins, Pro becomes alternative
  const pricierPro: CalculatorOffer[] = heavyOffers.map((o) =>
    o.packageCode === 'UNL_PRO_3GB' ? { ...o, totalPriceCents: 1160 } : o
  );
  const res2 = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' }, pricierPro);
  assert.equal(res2.recommended?.packageCode, 'TRAVEL_20GB_30D');
  assert.equal(res2.alternatives[0]?.packageCode, 'UNL_PRO_3GB');
});

test('Travel Premium is NEVER recommended even if it is the only fitting offer', () => {
  const onlyPrem: CalculatorOffer[] = [
    {
      packageCode: 'ONLY_PREM_10GB',
      type: 'travel_premium',
      dataMb: 10 * MB_PER_GB,
      validityDays: 30,
      priceCents: 399,
      chip: '2 Netze',
      reloadable: true,
      url: '/tariffs/ONLY_PREM_10GB',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'mid' }, onlyPrem);
  assert.equal(res.recommended, null);
  assert.equal(res.alternatives.length, 0);
});

test('Travel Premium with different volume/validity does NOT appear as alternative', () => {
  const mismatchedPrem: CalculatorOffer[] = [
    {
      packageCode: 'STD_1GB_7D',
      type: 'travel_standard',
      dataMb: 1 * MB_PER_GB,
      validityDays: 7,
      priceCents: 189,
      chip: null,
      reloadable: true,
      url: '/tariffs/STD_1GB_7D',
    },
    {
      packageCode: 'PREM_3GB_15D',
      type: 'travel_premium',
      dataMb: 3 * MB_PER_GB,
      validityDays: 15,
      priceCents: 449,
      chip: '2 Netze',
      reloadable: true,
      url: '/tariffs/PREM_3GB_15D',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'low' }, mismatchedPrem);
  assert.equal(res.recommended?.packageCode, 'STD_1GB_7D');
  assert.equal(res.alternatives.length, 0);
});

console.log(`\n✅ All ${passed} unit tests passed!`);
