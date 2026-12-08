/**
 * Pure, language-independent data usage estimation and tariff recommendation engine.
 *
 * Uses exact consumption values from `usage-catalog.ts` and strictly adheres to:
 * - 1 GB = 1024 MB
 * - Single +20% background data buffer (`mbPerDay = sum * 1.20`)
 * - Display rounding: < 1 GB -> nearest 10 MB; >= 1 GB -> GB rounded to max 1 decimal (commercial)
 * - Unlimited throttle-based selection (no 50% threshold):
 *   1. No video & no videocalls -> cheapest Unlimited Eco (regardless of daily volume)
 *   2. Video in Data Saver / Auto, or Videocalls chip, or Heavy profile -> cheapest Unlimited Pro (regardless of daily volume)
 *   3. Video in High Quality -> cheapest Pro covering daily need, else Pro with largest daily volume (never Eco fallback when Pro exists)
 *   4. Always cheapest by total price in cents (never smallest daily volume first)
 *   5. No Pro available for (2)/(3) -> fitting Travel Standard first, else Eco with clear throttle warning
 * - Travel Standard vs Unlimited candidate: total price comparison (factor 1.15 for Pro scenarios)
 * - Travel Premium is NEVER recommended; only surfaced in alternatives matching volume & validity
 * - Unlimited is NEVER premium (only `unlimited_eco` or `unlimited_pro`)
 */

import {
  BACKGROUND_MULTIPLIER,
  EXTRA_MAX_MINUTES,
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
  hasVideo: boolean;
  hasVideocalls: boolean;
  isHighQualityVideo: boolean;
  needsPro: boolean;
  displayTotal: {
    unit: 'MB' | 'GB';
    value: number;
  };
  displayDaily: {
    unit: 'MB' | 'GB';
    value: number;
  };
}

export type RecommendationReason =
  | 'eco_throttle'
  | 'pro_throttle'
  | 'pro_high_quality'
  | 'eco_fallback_warning'
  | null;

export type AlternativeHint = 'more_highspeed' | 'eco_video_warning' | null;

export interface RecommendedAlternative {
  offer: CalculatorOffer;
  hint: AlternativeHint;
}

export interface RecommendationResult {
  estimate: UsageEstimate;
  recommended: CalculatorOffer | null;
  isSaverTip: boolean;
  recommendationReason: RecommendationReason;
  highQualityExceedsDaily: boolean;
  alternatives: CalculatorOffer[];
  alternativeItems: RecommendedAlternative[];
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
  const hasVideo = videoMin > 0;
  const hasVideocalls = videocallsMin > 0;
  const isHighQualityVideo = hasVideo && quality === 'high';
  const needsPro = hasVideo || hasVideocalls;

  return {
    days,
    baseDailyMb,
    mbPerDay,
    mbTotal,
    videoAndCallsMb,
    hasVideo,
    hasVideocalls,
    isHighQualityVideo,
    needsPro,
    displayTotal: roundDisplayVolume(mbTotal),
    displayDaily: roundDisplayVolume(mbPerDay),
  };
}

/**
 * Always cheapest by total price in cents first; on exact price tie, larger daily highspeed wins.
 */
function sortUnlimitedByCheapestPrice(
  a: CalculatorUnlimitedOffer,
  b: CalculatorUnlimitedOffer
): number {
  if (a.totalPriceCents !== b.totalPriceCents) {
    return a.totalPriceCents - b.totalPriceCents;
  }
  if (a.dailyMb !== b.dailyMb) {
    return b.dailyMb - a.dailyMb;
  }
  return a.packageCode.localeCompare(b.packageCode);
}

/**
 * Pure, deterministic recommendation engine.
 */
export function recommendTariff(
  input: UsageInput,
  offers: readonly CalculatorOffer[]
): RecommendationResult {
  const estimate = calculateUsage(input);

  // 1. Travel candidates: strictly `travel_standard`, never `travel_premium`, must cover total volume & validity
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

  // 2. Unlimited pools partitioned by type and sorted strictly by cheapest totalPriceCents
  // Filter out implausible dailyMb (>= 500,000 MB, e.g. ~999 GB provider data error)
  const validUnlimited = offers.filter(
    (o): o is CalculatorUnlimitedOffer =>
      isUnlimitedOffer(o) &&
      typeof o.dailyMb === 'number' &&
      o.dailyMb > 0 &&
      o.dailyMb < 500_000 &&
      typeof o.totalPriceCents === 'number' &&
      o.totalPriceCents > 0
  );

  const ecoOffers = validUnlimited
    .filter((o) => o.type === 'unlimited_eco')
    .sort(sortUnlimitedByCheapestPrice);
  const proOffers = validUnlimited
    .filter((o) => o.type === 'unlimited_pro')
    .sort(sortUnlimitedByCheapestPrice);

  let bestUnlimited: CalculatorUnlimitedOffer | null = null;
  let highQualityExceedsDaily = false;
  let isEcoFallback = false;

  if (!estimate.needsPro) {
    // Rule 1: No video & no videocalls -> cheapest Unlimited Eco regardless of dailyMb
    bestUnlimited = ecoOffers[0] ?? proOffers[0] ?? null;
  } else if (!estimate.isHighQualityVideo) {
    // Rule 2: Video (low/auto) or Videocalls or Heavy profile -> cheapest Unlimited Pro regardless of dailyMb
    if (proOffers.length > 0) {
      bestUnlimited = proOffers[0];
    }
  } else {
    // Rule 3: Video in High Quality -> cheapest Pro covering daily need; else largest Pro; never Eco when Pro exists
    if (proOffers.length > 0) {
      const fittingPro = proOffers.filter((o) => o.dailyMb >= estimate.mbPerDay);
      if (fittingPro.length > 0) {
        bestUnlimited = fittingPro[0];
      } else {
        const largestPro = [...proOffers].sort((a, b) => {
          if (b.dailyMb !== a.dailyMb) return b.dailyMb - a.dailyMb;
          if (a.totalPriceCents !== b.totalPriceCents) return a.totalPriceCents - b.totalPriceCents;
          return a.packageCode.localeCompare(b.packageCode);
        })[0];
        bestUnlimited = largestPro;
        highQualityExceedsDaily = true;
      }
    }
  }

  // 3. Decision: Compare Travel Standard vs Unlimited candidate (Rule 5 fallback when no Pro exists)
  let recommended: CalculatorOffer | null = null;
  let runnerUp: CalculatorOffer | null = null;

  if (bestTravel && bestUnlimited) {
    if (estimate.needsPro) {
      // Pro scenario: prefer Unlimited Pro as long as totalPriceCents <= 1.15 * travelPriceCents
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
      recommended = bestTravel;
      runnerUp = bestUnlimited;
    }
  } else if (bestTravel) {
    // Covers Rule 5 when no Pro exists at destination: fitting Travel Standard wins before Eco fallback
    recommended = bestTravel;
  } else if (bestUnlimited) {
    recommended = bestUnlimited;
  } else if (estimate.needsPro && proOffers.length === 0 && ecoOffers.length > 0) {
    // Rule 5 fallback: neither Pro nor fitting Travel Standard available -> cheapest Eco with throttle warning
    recommended = ecoOffers[0];
    isEcoFallback = true;
  }

  // 4. Reason & Saver-Tip metadata
  let recommendationReason: RecommendationReason = null;
  let isSaverTip = false;

  if (recommended && isUnlimitedOffer(recommended)) {
    if (isEcoFallback) {
      recommendationReason = 'eco_fallback_warning';
    } else if (estimate.isHighQualityVideo) {
      recommendationReason = 'pro_high_quality';
    } else if (recommended.type === 'unlimited_pro') {
      recommendationReason = 'pro_throttle';
    } else {
      recommendationReason = 'eco_throttle';
    }

    isSaverTip =
      !isEcoFallback &&
      !estimate.isHighQualityVideo &&
      recommended.dailyMb < estimate.mbPerDay;
  }

  // 5. Alternatives under "Other options"
  const alternativeItems: RecommendedAlternative[] = [];
  const seenCodes = new Set<string>();
  if (recommended) seenCodes.add(recommended.packageCode);

  const pushAlternative = (offer: CalculatorOffer | null | undefined, hint: AlternativeHint) => {
    if (!offer || alternativeItems.length >= 3) return;
    if (seenCodes.has(offer.packageCode)) return;
    seenCodes.add(offer.packageCode);
    alternativeItems.push({ offer, hint });
  };

  if (recommended && isUnlimitedOffer(recommended)) {
    // A) Cheapest Unlimited of same type whose dailyMb fully covers daily need ("more highspeed per day")
    const sameTypePool = recommended.type === 'unlimited_pro' ? proOffers : ecoOffers;
    const fullHighspeedSameType = sameTypePool.find(
      (o) => o.dailyMb >= estimate.mbPerDay && o.packageCode !== recommended.packageCode
    );
    pushAlternative(fullHighspeedSameType, 'more_highspeed');

    // B) When Pro is recommended: show fitting Eco with clear throttle video/videocalls warning
    if (recommended.type === 'unlimited_pro' && ecoOffers.length > 0) {
      pushAlternative(ecoOffers[0], 'eco_video_warning');
    }

    // C) Runner-up (Travel Standard) if present
    pushAlternative(runnerUp, null);
  } else if (recommended && isTravelOffer(recommended)) {
    // Runner-up (Unlimited)
    pushAlternative(runnerUp, null);

    // Matching Travel Premium twin (same volume & validity, NEVER recommended)
    const matchingPremiums = offers
      .filter(
        (o): o is CalculatorTravelOffer =>
          o.type === 'travel_premium' &&
          o.dataMb === recommended.dataMb &&
          o.validityDays === recommended.validityDays &&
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
    pushAlternative(matchingPremiums[0], null);
  }

  return {
    estimate,
    recommended,
    isSaverTip,
    recommendationReason,
    highQualityExceedsDaily,
    alternatives: alternativeItems.map((item) => item.offer),
    alternativeItems,
  };
}
