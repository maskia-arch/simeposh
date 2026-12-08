import { runHourlyVolumeAlertJob, runTimeAlertJob } from '@/lib/sms-alerts';

declare global {
  // eslint-disable-next-line no-var
  var __puresimUsageAlertsStarted: boolean | undefined;
}

const ONE_HOUR_MS = 60 * 60 * 1000;
const FIFTEEN_MIN_MS = 15 * 60 * 1000;

/**
 * Starts the autonomous in-process background schedulers for:
 *  - Hourly usage/query batch sync + volume alert check
 *  - 15-minute local expiry/time alert check (0 API calls)
 * Both acquire distributed PostgreSQL job_locks so parallel instances never collide.
 */
export function startUsageAlertSchedulers(): void {
  if (globalThis.__puresimUsageAlertsStarted) return;
  globalThis.__puresimUsageAlertsStarted = true;

  // Delay initial run slightly after server boot so startup stays fast
  setTimeout(() => {
    void runTimeAlertJob().catch((err) =>
      console.warn('[usage-alerts-scheduler] time job warning:', (err as Error).message)
    );
  }, 60_000).unref?.();

  setInterval(() => {
    void runTimeAlertJob().catch((err) =>
      console.warn('[usage-alerts-scheduler] time job warning:', (err as Error).message)
    );
  }, FIFTEEN_MIN_MS).unref?.();

  setInterval(() => {
    void runHourlyVolumeAlertJob().catch((err) =>
      console.warn('[usage-alerts-scheduler] volume job warning:', (err as Error).message)
    );
  }, ONE_HOUR_MS).unref?.();
}
