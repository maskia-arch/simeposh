/**
 * Data volume estimation catalog for PureSim's Data Calculator.
 *
 * All consumption values are estimates (upper bound of typical ranges).
 * 1 GB = 1024 MB. Background data surcharge = +20% applied exactly once.
 */

export type UsageProfile = 'low' | 'mid' | 'high';
export type VideoQuality = 'low' | 'auto' | 'high';
export type ExtraUsageKey = 'video' | 'videocalls' | 'social' | 'navigation' | 'music';

export const MB_PER_GB = 1024;
export const BACKGROUND_MULTIPLIER = 1.2;
export const HEAVY_VIDEO_SHARE_THRESHOLD = 0.5;
export const HEAVY_UNLIMITED_PRICE_TOLERANCE = 1.15;

export const MIN_DAYS = 1;
export const MAX_DAYS = 180;
export const DEFAULT_DAYS = 7;
export const DAY_PRESETS = [3, 7, 14, 30] as const;

export const PROFILES: readonly UsageProfile[] = ['low', 'mid', 'high'] as const;
export const EXTRA_KEYS: readonly ExtraUsageKey[] = [
  'video',
  'videocalls',
  'social',
  'navigation',
  'music',
] as const;
export const VIDEO_QUALITIES: readonly VideoQuality[] = ['low', 'auto', 'high'] as const;

export const USAGE_RATES = {
  /** MB per chat message */
  messageMb: 0.01,
  /** MB per web page view */
  webPageMb: 2.6,
  /** MB per hour of navigation / maps */
  navigationMbPerHour: 10,
  /** MB per hour of social media */
  socialMbPerHour: 600,
  /** MB per hour of music streaming */
  musicMbPerHour: 72,
  /** MB per hour of video calls */
  videocallMbPerHour: 360,
  /** MB per hour of video streaming by quality setting */
  videoMbPerHour: {
    low: 170,
    auto: 500,
    high: 1000,
  } as const satisfies Record<VideoQuality, number>,
} as const;

export interface DailyBundle {
  messages: number;
  webPages: number;
  navigationMin: number;
  socialMin: number;
  musicMin: number;
  videoMin: number;
  videocallsMin: number;
}

/** Fixed daily usage bundles per profile (binding specification). */
export const PROFILE_BUNDLES: Readonly<Record<UsageProfile, DailyBundle>> = {
  low: {
    messages: 150,
    webPages: 10,
    navigationMin: 60,
    socialMin: 0,
    musicMin: 0,
    videoMin: 0,
    videocallsMin: 0,
  },
  mid: {
    messages: 150,
    webPages: 30,
    navigationMin: 60,
    socialMin: 60,
    musicMin: 60,
    videoMin: 0,
    videocallsMin: 0,
  },
  high: {
    messages: 150,
    webPages: 50,
    navigationMin: 60,
    socialMin: 60,
    musicMin: 60,
    videoMin: 60,
    videocallsMin: 30,
  },
} as const;

/** Maximum minutes applied by each extra-usage chip (only raises, never lowers). */
export const EXTRA_MAX_MINUTES: Readonly<Record<ExtraUsageKey, number>> = {
  video: 120,
  videocalls: 60,
  social: 120,
  navigation: 120,
  music: 120,
} as const;
