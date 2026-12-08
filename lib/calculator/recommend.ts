/**
 * Pure, language-independent data usage estimation and tariff recommendation engine.
 *
 * Uses exact consumption values from `usage-catalog.ts` and strictly adheres to:
 * - 1 GB = 1024 MB
 * - Single +20% background data buffer (`mbProTag = sum * 1.20`)
 * - Display rounding: < 1 GB -> nearest 10 MB; >= 1 GB -> GB rounded to max 1 decimal (commercial)
 * - Travel Premium is NEVER recommended; only surfaced in alternatives matching volume & validity
 * - Unlimited is NEVER premium (only `unlimited_eco` or `unlimited_pro`)
 */

import {
  BACKGROUND_MULTIPLIER,
  EXTRA_MAX_MINUTES,
  HEAVY_VIDEO_SHARE_THRESHOLD,
  MAX_DAYS,
  MB_PER_GB,
  MIN_DAYS,
  PROFILE_BUNDLES,
  USAGE_RATES,
  type ExtraUsageKey,
  type UsageProfile,
  type VideoQuality,
} from './usage-catalog';

export type CalculatorOfferType =
  | 'travel_standard'
  | 'travel_premium'
  | 'unlimited_eco'
  | 'unlimited_pro';

export interface CalculatorTravelOffer {
  packageCode: string;
  type: 'travel_standard' | 'travel_premium';
  dataMb: number;
  validityDays: number;
  priceCents: number;
  chip: string | null;
  reloadable: boolean;
  url: string;
}

export interface CalculatorUnlimitedOffer {
  packageCode: string;
  type: 'unlimited_eco' | 'unlimited_pro';
  dailyMb: number;
  days: number;
  totalPriceCents: number;
  chip: string | null;
  reloadable: boolean;
  url: string;
}

export type CalculatorOffer = CalculatorTravelOffer | CalculatorUnlimitedOffer;

export interface UsageInput {
  days: number;
  profile: UsageProfile;
  extras?: readonly ExtraUsageKey[];
  videoQuality?: VideoQuality;
}

export interface UsageEstimate {
  days: number;
  baseDailyMb: number;
  mbPerDay: number;
  mbTotal: number;
  videoAndCallsMb: number;
  videoShare: number;
  isHeavyVideo: boolean;
  displayTotal: {
    unit: 'MB' | 'GB';
    value: number;
  };
  displayDaily: {
    unit: 'MB' | 'GB';
    value: number;
  };
}

export interface RecommendationResult {
  estimate: UsageEstimate;
  recommended: CalculatorOffer | null;
  alternatives: CalculatorOffer[];
}

export function isTravelOffer(offer: CalculatorOffer): offer is CalculatorTravelOffer {
  return offer.type === 'travel_standard' || offer.type === 'travel_premium';
}

export function isUnlimitedOffer(offer: CalculatorOffer): offer is CalculatorUnlimitedOffer {
  return offer.type === 'unlimited_eco' || offer.type === 'unlimited_pro';
}

export function getOfferTotalPriceCents(offer: CalculatorOffer): number {
  return isTravelOffer(offer) ? offer.priceCents : offer.totalPriceCents;
}

/**
 * Clamp trip duration to the valid integer range [1, 180].
 */
export function clampCalculatorDays(days: number): number {
  if (!Number.isFinite(days)) return 7;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(days)));
}

/**
 * Display volume rounding:
 * - 1 GB = 1024 MB
 * - Under 1 GB: rounded to nearest 10 MB (commercial rounding)
 * - At or above 1 GB: GB rounded to at most 1 decimal place (commercial rounding)
 */
export function roundDisplayVolume(mb: number): { unit: 'MB' | 'GB'; value: number } {
  const safeMb = Math.max(0, Number.isFinite(mb) ? mb : 0);
  if (safeMb < MB_PER_GB) {
    return {
      unit: 'MB',
      value: Math.round(safeMb / 10) * 10,
    };
  }
  return {
    unit: 'GB',
    value: Math.round((safeMb / MB_PER_GB) * 10) / 10,
  };
}

/**
 * Pure calculation of daily & total MB requirement from user inputs.
 */
export function calculateUsage(input: UsageInput): UsageEstimate {
  const days = clampCalculatorDays(input.days);
  const base = PROFILE_BUNDLES[input.profile] ?? PROFILE_BUNDLES.mid;
  const extrasSet = new Set<ExtraUsageKey>(input.extras ?? []);
  const quality: VideoQuality = input.videoQuality ?? 'auto';

  const navigationMin = extrasSet.has('navigation')
    ? Math.max(base.navigationMin, EXTRA_MAX_MINUTES.navigation)
    : base.navigationMin;
  const socialMin = extrasSet.has('social')
    ? Math.max(base.socialMin, EXTRA_MAX_MINUTES.social)
    : base.socialMin;
  const musicMin = extrasSet.has('music')
    ? Math.max(base.musicMin, EXTRA_MAX_MINUTES.music)
    : base.musicMin;
  const videoMin = extrasSet.has('video')
    ? Math.max(base.videoMin, EXTRA_MAX_MINUTES.video)
    : base.videoMin;
  const videocallsMin = extrasSet.has('videocalls')
    ? Math.max(base.videocallsMin, EXTRA_MAX_MINUTES.videocalls)
    : base.videocallsMin;

  const messagingMb = base.messages * USAGE_RATES.messageMb;
  const webMb = base.webPages * USAGE_RATES.webPageMb;
  const navigationMb = (navigationMin / 60) * USAGE_RATES.navigationMbPerHour;
  const socialMb = (socialMin / 60) * USAGE_RATES.socialMbPerHour;
  const musicMb = (musicMin / 60) * USAGE_RATES.musicMbPerHour;
  const videoRate = USAGE_RATES.videoMbPerHour[quality] ?? USAGE_RATES.videoMbPerHour.auto;
  const videoMb = (videoMin / 60) * videoRate;
  const videocallsMb = (videocallsMin / 60) * USAGE_RATES.videocallMbPerHour;

  const baseDailyMb =
    messagingMb + webMb + navigationMb + socialMb + musicMb + videoMb + videocallsMb;

  // Apply +20% background data buffer exactly once
  const mbPerDay = baseDailyMb * BACKGROUND_MULTIPLIER;
  const mbTotal = mbPerDay * days;

  const videoAndCallsMb = videoMb + videocallsMb;
  const videoShare = baseDailyMb > 0 ? videoAndCallsMb / baseDailyMb : 0;
  const isHeavyVideo = videoShare >= HEAVY_VIDEO_SHARE_THRESHOLD;

  return {
    days,
    baseDailyMb,
    mbPerDay,
    mbTotal,
    videoAndCallsMb,
    videoShare,
    isHeavyVideo,
    displayTotal: roundDisplayVolume(mbTotal),
    displayDaily: roundDisplayVolume(mbPerDay),
  };
}

/**
 * Pure, deterministic recommendation engine.
 */
export function recommendTariff(
  input: UsageInput,
  offers: readonly CalculatorOffer[]
): RecommendationResult {
  const estimate = calculateUsage(input);

  // 1. Travel candidates: strictly `travel_standard`, never `travel_premium`, never daily volume
  const travelCandidates: CalculatorTravelOffer[] = offers
    .filter(
      (o): o is CalculatorTravelOffer =>
        o.type === 'travel_standard' &&
        typeof o.validityDays === 'number' &&
        o.validityDays >= estimate.days &&
        typeof o.dataMb === 'number' &&
        o.dataMb >= estimate.mbTotal &&
        typeof o.priceCents === 'number' &&
        o.priceCents > 0
    )
    .sort((a, b) => {
      if (a.priceCents !== b.priceCents) return a.priceCents - b.priceCents;
      if (a.dataMb !== b.dataMb) return a.dataMb - b.dataMb;
      if (a.validityDays !== b.validityDays) return a.validityDays - b.validityDays;
      return a.packageCode.localeCompare(b.packageCode);
    });

  const bestTravel = travelCandidates[0] ?? null;

  // 2. Unlimited candidates: `unlimited_eco` or `unlimited_pro` with dailyMb >= mbPerDay
  const unlimitedCandidates: CalculatorUnlimitedOffer[] = offers.filter(
    (o): o is CalculatorUnlimitedOffer =>
      isUnlimitedOffer(o) &&
      typeof o.dailyMb === 'number' &&
      o.dailyMb >= estimate.mbPerDay &&
      typeof o.totalPriceCents === 'number' &&
      o.totalPriceCents > 0
  );

  const sortUnlimited = (a: CalculatorUnlimitedOffer, b: CalculatorUnlimitedOffer): number => {
    if (a.totalPriceCents !== b.totalPriceCents) {
      return a.totalPriceCents - b.totalPriceCents;
    }
    if (a.type !== b.type) {
      return a.type === 'unlimited_pro' ? -1 : 1;
    }
    if (a.dailyMb !== b.dailyMb) return a.dailyMb - b.dailyMb;
    return a.packageCode.localeCompare(b.packageCode);
  };

  const proCandidates = unlimitedCandidates
    .filter((o) => o.type === 'unlimited_pro')
    .sort(sortUnlimited);
  const ecoCandidates = unlimitedCandidates
    .filter((o) => o.type === 'unlimited_eco')
    .sort(sortUnlimited);

  let bestUnlimited: CalculatorUnlimitedOffer | null = null;
  if (estimate.isHeavyVideo) {
    bestUnlimited = proCandidates[0] ?? ecoCandidates[0] ?? null;
  } else {
    const allSorted = [...unlimitedCandidates].sort(sortUnlimited);
    bestUnlimited = allSorted[0] ?? null;
  }

  // 3. Decision: Travel vs Unlimited
  let recommended: CalculatorOffer | null = null;
  let runnerUp: CalculatorOffer | null = null;

  if (bestTravel && bestUnlimited) {
    if (estimate.isHeavyVideo) {
      // Heavy video/calls: prefer Unlimited as long as totalPriceCents <= 1.15 * travelPriceCents
      // Integer arithmetic: totalPriceCents * 100 <= priceCents * 115
      if (bestUnlimited.totalPriceCents * 100 <= bestTravel.priceCents * 115) {
        recommended = bestUnlimited;
        runnerUp = bestTravel;
      } else {
        recommended = bestTravel;
        runnerUp = bestUnlimited;
      }
    } else if (bestUnlimited.totalPriceCents < bestTravel.priceCents) {
      recommended = bestUnlimited;
      runnerUp = bestTravel;
    } else {
      // Lower price wins; on exact tie prefer Travel Standard (no daily speed throttle)
      recommended = bestTravel;
      runnerUp = bestUnlimited;
    }
  } else if (bestTravel) {
    recommended = bestTravel;
  } else if (bestUnlimited) {
    recommended = bestUnlimited;
  }

  // 4. Alternatives (at most 2, never duplicating recommended)
  const alternatives: CalculatorOffer[] = [];
  const seenCodes = new Set<string>();
  if (recommended) seenCodes.add(recommended.packageCode);

  const pushAlternative = (offer: CalculatorOffer | null | undefined) => {
    if (!offer || alternatives.length >= 2) return;
    if (seenCodes.has(offer.packageCode)) return;
    seenCodes.add(offer.packageCode);
    alternatives.push(offer);
  };

  // Alternative 1: runner-up between Travel and Unlimited
  pushAlternative(runnerUp);

  // Travel Premium twin: ONLY for same volume & validity as bestTravel, NEVER recommended
  if (bestTravel) {
    const matchingPremiums = offers
      .filter(
        (o): o is CalculatorTravelOffer =>
          o.type === 'travel_premium' &&
          o.dataMb === bestTravel.dataMb &&
          o.validityDays === bestTravel.validityDays &&
          typeof o.priceCents === 'number' &&
          o.priceCents > 0
      )
      .sort((a, b) => {
        const aHasChip = a.chip ? 0 : 1;
        const bHasChip = b.chip ? 0 : 1;
        if (aHasChip !== bHasChip) return aHasChip - bHasChip;
        if (a.priceCents !== b.priceCents) return a.priceCents - b.priceCents;
        return a.packageCode.localeCompare(b.packageCode);
      });
    pushAlternative(matchingPremiums[0]);
  }

  // Optional second alternative if slot remains: opposite Unlimited tier (Pro <-> Eco)
  if (alternatives.length < 2 && recommended && isUnlimitedOffer(recommended)) {
    if (recommended.type === 'unlimited_eco') {
      pushAlternative(proCandidates[0]);
    } else {
      pushAlternative(ecoCandidates[0]);
    }
  }

  return {
    estimate,
    recommended,
    alternatives,
  };
}
