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

console.log('Running Data Calculator unit tests (recommend.ts – Fix 1 Unlimited throttle logic)...\n');

// ── 1. Exact usage calculations & 20% buffer exactly once ──────────────────
test('Wenig (low), 7 days: 37.5 MB base -> 45 MB/day (x1.20 once) -> 315 MB -> displays 320 MB', () => {
  const est = calculateUsage({ days: 7, profile: 'low' });
  assert.equal(est.baseDailyMb, 37.5);
  assert.equal(est.mbPerDay, 45);
  assert.equal(est.mbTotal, 315);
  assert.deepEqual(est.displayTotal, { unit: 'MB', value: 320 });
  assert.equal(est.needsPro, false);
});

test('Normal (mid), 7 days: 761.5 MB base -> 913.8 MB/day -> 6396.6 MB -> displays 6.2 GB (daily 910 MB)', () => {
  const est = calculateUsage({ days: 7, profile: 'mid' });
  assert.equal(est.baseDailyMb, 761.5);
  assert.ok(Math.abs(est.mbPerDay - 913.8) < 1e-9);
  assert.ok(Math.abs(est.mbTotal - 6396.6) < 1e-9);
  assert.deepEqual(est.displayDaily, { unit: 'MB', value: 910 });
  assert.deepEqual(est.displayTotal, { unit: 'GB', value: 6.2 });
  assert.equal(est.needsPro, false);
});

test('Viel (high, auto), 14 days: 1493.5 MB base -> 1792.2 MB/day -> displays 1.8 GB/day, 24.5 GB total, needsPro=true', () => {
  const est = calculateUsage({ days: 14, profile: 'high', videoQuality: 'auto' });
  assert.equal(est.baseDailyMb, 1493.5);
  assert.ok(Math.abs(est.mbPerDay - 1792.2) < 1e-9);
  assert.deepEqual(est.displayDaily, { unit: 'GB', value: 1.8 });
  assert.deepEqual(est.displayTotal, { unit: 'GB', value: 24.5 });
  assert.equal(est.needsPro, true);
  assert.equal(est.isHighQualityVideo, false);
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

test('Extra chips raise categories to max minutes and never lower existing values', () => {
  const baseMid = calculateUsage({ days: 7, profile: 'mid' });
  const withNav = calculateUsage({ days: 7, profile: 'mid', extras: ['navigation'] });
  const withSocial = calculateUsage({ days: 7, profile: 'mid', extras: ['social'] });
  const withVideo = calculateUsage({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' });

  assert.ok(Math.abs(withNav.baseDailyMb - (baseMid.baseDailyMb + 10)) < 1e-9);
  assert.ok(Math.abs(withSocial.baseDailyMb - (baseMid.baseDailyMb + 600)) < 1e-9);
  assert.ok(Math.abs(withVideo.baseDailyMb - (baseMid.baseDailyMb + 1000)) < 1e-9);
  assert.equal(withVideo.needsPro, true);

  const baseHigh = calculateUsage({ days: 7, profile: 'high', videoQuality: 'low' });
  const allExtras = calculateUsage({
    days: 7,
    profile: 'high',
    videoQuality: 'low',
    extras: ['video', 'videocalls', 'social', 'navigation', 'music'],
  });
  assert.ok(allExtras.mbPerDay > baseHigh.mbPerDay);
});

// ── 2. Realistic DE sample offers matching live catalog ────────────────────
const DE_OFFERS: CalculatorOffer[] = [
  {
    packageCode: 'DE_1GB_7D_STD',
    type: 'travel_standard',
    dataMb: 1 * MB_PER_GB,
    validityDays: 7,
    priceCents: 109,
    chip: '5G',
    reloadable: true,
    url: '/tariffs/DE_1GB_7D_STD',
  },
  {
    packageCode: 'DE_1GB_7D_PREM',
    type: 'travel_premium',
    dataMb: 1 * MB_PER_GB,
    validityDays: 7,
    priceCents: 249,
    chip: '2 Netze',
    reloadable: true,
    url: '/tariffs/DE_1GB_7D_PREM',
  },
  {
    packageCode: 'DE_10GB_30D_STD',
    type: 'travel_standard',
    dataMb: 10 * MB_PER_GB,
    validityDays: 30,
    priceCents: 789,
    chip: '5G',
    reloadable: true,
    url: '/tariffs/DE_10GB_30D_STD',
  },
  {
    packageCode: 'DE_20GB_30D_STD',
    type: 'travel_standard',
    dataMb: 20 * MB_PER_GB,
    validityDays: 30,
    priceCents: 1399,
    chip: '5G',
    reloadable: true,
    url: '/tariffs/DE_20GB_30D_STD',
  },
  {
    packageCode: 'DE_50GB_30D_STD',
    type: 'travel_standard',
    dataMb: 50 * MB_PER_GB,
    validityDays: 30,
    priceCents: 3129,
    chip: '5G',
    reloadable: true,
    url: '/tariffs/DE_50GB_30D_STD',
  },
  {
    packageCode: 'DE_ECO_500MB',
    type: 'unlimited_eco',
    dailyMb: 500,
    days: 7,
    totalPriceCents: 380,
    chip: '5G',
    reloadable: true,
    url: '/unlimited/germany',
  },
  {
    packageCode: 'DE_ECO_1GB',
    type: 'unlimited_eco',
    dailyMb: 1 * MB_PER_GB,
    days: 7,
    totalPriceCents: 638,
    chip: '5G',
    reloadable: true,
    url: '/unlimited/germany',
  },
  {
    packageCode: 'DE_PRO_1GB',
    type: 'unlimited_pro',
    dailyMb: 1 * MB_PER_GB,
    days: 7,
    totalPriceCents: 766,
    chip: '5G',
    reloadable: true,
    url: '/unlimited/germany',
  },
  {
    packageCode: 'DE_PRO_2GB',
    type: 'unlimited_pro',
    dailyMb: 2 * MB_PER_GB,
    days: 7,
    totalPriceCents: 1475,
    chip: '5G',
    reloadable: true,
    url: '/unlimited/germany',
  },
  {
    packageCode: 'DE_PRO_3GB',
    type: 'unlimited_pro',
    dailyMb: 3 * MB_PER_GB,
    days: 7,
    totalPriceCents: 2054,
    chip: '5G',
    reloadable: true,
    url: '/unlimited/germany',
  },
];

// ── 3. New Unlimited throttle-based rules (Abnahme #4–#11, #15) ────────────
test('DE 7d Wenig (320 MB): Travel Standard 1 GB (109c) wins because cheaper & sufficient, Premium twin in alternatives', () => {
  const res = recommendTariff({ days: 7, profile: 'low' }, DE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_1GB_7D_STD');
  assert.equal(res.isSaverTip, false);
  assert.equal(res.recommendationReason, null);
  assert.ok(res.alternatives.some((a) => a.packageCode === 'DE_1GB_7D_PREM' && a.chip === '2 Netze'));
});

test('Without video/videocalls (DE 7d Normal): cheapest Unlimited Eco 500 MB/d (380c) with Spartipp + Eco 1 GB more_highspeed alt', () => {
  const res = recommendTariff({ days: 7, profile: 'mid' }, DE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_ECO_500MB');
  assert.equal(res.isSaverTip, true);
  assert.equal(res.recommendationReason, 'eco_throttle');
  const fullAlt = res.alternativeItems.find((a) => a.offer.packageCode === 'DE_ECO_1GB');
  assert.equal(fullAlt?.hint, 'more_highspeed');
});

test('Social Media or Music chip without video -> still cheapest Unlimited Eco', () => {
  const resSocial = recommendTariff({ days: 7, profile: 'mid', extras: ['social'] }, DE_OFFERS);
  assert.equal(resSocial.recommended?.packageCode, 'DE_ECO_500MB');
  assert.equal(resSocial.recommendationReason, 'eco_throttle');

  const resMusic = recommendTariff({ days: 7, profile: 'mid', extras: ['music'] }, DE_OFFERS);
  assert.equal(resMusic.recommended?.packageCode, 'DE_ECO_500MB');
  assert.equal(resMusic.recommendationReason, 'eco_throttle');
});

test('Video Data Saver / Automatic -> cheapest Unlimited Pro regardless of dailyMb, Eco in alternatives with warning', () => {
  for (const q of ['low', 'auto'] as const) {
    const res = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: q }, DE_OFFERS);
    assert.equal(res.recommended?.packageCode, 'DE_PRO_1GB');
    assert.equal(res.recommendationReason, 'pro_throttle');
    assert.equal(res.isSaverTip, true);
    const ecoAlt = res.alternativeItems.find((a) => a.offer.type === 'unlimited_eco');
    assert.equal(ecoAlt?.hint, 'eco_video_warning');
  }
});

test('Videocalls chip -> cheapest Unlimited Pro', () => {
  const res = recommendTariff({ days: 7, profile: 'mid', extras: ['videocalls'] }, DE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_PRO_1GB');
  assert.equal(res.recommendationReason, 'pro_throttle');
  assert.ok(res.alternativeItems.some((a) => a.offer.type === 'unlimited_eco' && a.hint === 'eco_video_warning'));
});

test('Viel (high) profile -> cheapest Unlimited Pro 1 GB/d (766c) with Spartipp', () => {
  const res = recommendTariff({ days: 7, profile: 'high' }, DE_OFFERS);
  assert.equal(res.recommended?.packageCode, 'DE_PRO_1GB');
  assert.equal(res.recommendationReason, 'pro_throttle');
  assert.equal(res.isSaverTip, true);
  assert.ok(res.alternativeItems.some((a) => a.offer.packageCode === 'DE_PRO_2GB' && a.hint === 'more_highspeed'));
});

test('Video High Quality (3.2 GB/d > max Pro 3 GB/d) -> largest Pro (3 GB/d, 2054c) with highQualityExceedsDaily=true, never Eco', () => {
  const res = recommendTariff(
    { days: 7, profile: 'mid', extras: ['video'], videoQuality: 'high' },
    DE_OFFERS
  );
  assert.equal(res.recommended?.packageCode, 'DE_PRO_3GB');
  assert.equal(res.recommendationReason, 'pro_high_quality');
  assert.equal(res.highQualityExceedsDaily, true);
  assert.equal(res.isSaverTip, false);
});

test('Video High Quality when a Pro covers daily need (2.3 GB/d <= Pro 3 GB/d): picks cheapest covering Pro; Travel beats Pro if >1.15x cheaper', () => {
  // high profile with videoQuality='high': base = 1993.5 -> mbPerDay = 2392.2 MB (2.34 GB) <= 3072 MB (Pro 3 GB)
  const unlOnly = DE_OFFERS.filter((o) => o.type.startsWith('unlimited'));
  const resUnl = recommendTariff({ days: 7, profile: 'high', videoQuality: 'high' }, unlOnly);
  assert.equal(resUnl.recommended?.packageCode, 'DE_PRO_3GB');
  assert.equal(resUnl.recommendationReason, 'pro_high_quality');
  assert.equal(resUnl.highQualityExceedsDaily, false);

  // With DE_OFFERS: 16.4 GB fits in Travel 20 GB (1399c), which is much cheaper than Pro 3 GB (2054c > 1399*1.15)
  const resAll = recommendTariff({ days: 7, profile: 'high', videoQuality: 'high' }, DE_OFFERS);
  assert.equal(resAll.recommended?.packageCode, 'DE_20GB_30D_STD');
  assert.equal(resAll.alternatives[0]?.packageCode, 'DE_PRO_3GB');
});

test('Cheapest by totalPriceCents, NOT smallest dailyMb (TH case: Pro 3 GB 2312c < Pro 2 GB 2441c)', () => {
  const thOffers: CalculatorOffer[] = [
    {
      packageCode: 'TH_PRO_2GB_EXPENSIVE',
      type: 'unlimited_pro',
      dailyMb: 2 * MB_PER_GB,
      days: 7,
      totalPriceCents: 2441,
      chip: '5G',
      reloadable: true,
      url: '/unlimited/thailand',
    },
    {
      packageCode: 'TH_PRO_3GB_CHEAPER',
      type: 'unlimited_pro',
      dailyMb: 3 * MB_PER_GB,
      days: 7,
      totalPriceCents: 2312,
      chip: '5G',
      reloadable: true,
      url: '/unlimited/thailand',
    },
  ];
  const res = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' }, thOffers);
  assert.equal(res.recommended?.packageCode, 'TH_PRO_3GB_CHEAPER');
});

test('Rule 5: No Pro at destination -> fitting Travel Standard wins before Eco fallback', () => {
  const noProOffers = DE_OFFERS.filter((o) => o.type !== 'unlimited_pro');
  const res = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' }, noProOffers);
  assert.equal(res.recommended?.packageCode, 'DE_20GB_30D_STD');
  assert.equal(res.recommendationReason, null);
});

test('Rule 5: No Pro and no fitting Travel Standard -> Eco fallback with eco_fallback_warning', () => {
  const onlyEco = DE_OFFERS.filter((o) => o.type === 'unlimited_eco');
  const res = recommendTariff({ days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' }, onlyEco);
  assert.equal(res.recommended?.packageCode, 'DE_ECO_500MB');
  assert.equal(res.recommendationReason, 'eco_fallback_warning');
  assert.equal(res.isSaverTip, false);
});

test('Travel cheaper and sufficient beyond 1.15x factor -> Travel Standard wins even in Pro scenario', () => {
  const cheapTravelVsPro: CalculatorOffer[] = [
    {
      packageCode: 'CHEAP_TRAVEL_20GB',
      type: 'travel_standard',
      dataMb: 20 * MB_PER_GB,
      validityDays: 30,
      priceCents: 500,
      chip: null,
      reloadable: true,
      url: '/tariffs/CHEAP_TRAVEL_20GB',
    },
    {
      packageCode: 'PRICY_PRO_1GB',
      type: 'unlimited_pro',
      dailyMb: 1 * MB_PER_GB,
      days: 7,
      totalPriceCents: 600, // 600 > 500 * 1.15 (575)
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
  ];
  const res = recommendTariff(
    { days: 7, profile: 'mid', extras: ['video'], videoQuality: 'auto' },
    cheapTravelVsPro
  );
  assert.equal(res.recommended?.packageCode, 'CHEAP_TRAVEL_20GB');
  assert.equal(res.alternatives[0]?.packageCode, 'PRICY_PRO_1GB');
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

test('Days longer than longest Travel validity (60 days vs 30d Travel) -> selects Unlimited', () => {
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
      dailyMb: 500,
      days: 60,
      totalPriceCents: 2999,
      chip: null,
      reloadable: true,
      url: '/unlimited/germany',
    },
  ];
  const res = recommendTariff({ days: 60, profile: 'mid' }, offers60);
  assert.equal(res.recommended?.packageCode, 'UNL_ECO_60D');
});

console.log(`\n✅ All ${passed} unit tests passed!`);
