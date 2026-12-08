/**
 * Nightly pause of the every-30-minute crons (keep in sync with vercel.json).
 *
 * Why: the Supabase Free (Nano) instance stops answering most nights around
 * 16:00–22:00 UTC (23:00–05:00 Bangkok). The 30-minute agents only added
 * failing calls, retries and error logs in that window, so vercel.json runs
 * them as "0,30 0-15,22-23 * * *" (board decision 2026-12-08, P2).
 *
 * The system orchestrator must not report those agents as stalled because of
 * the planned pause, so their age is measured in "active" minutes only.
 */

/** Cron expression for the paused every-30-minute agents (vercel.json). */
export const NIGHT_PAUSED_CRON = "0,30 0-15,22-23 * * *";

/** vercel.json paths that use NIGHT_PAUSED_CRON. */
export const NIGHT_PAUSED_CRON_PATHS = [
  "/api/agents/outreach/orchestrator",
  "/api/agents/outreach/response",
  "/api/agents/content-orchestrator",
  "/api/agents/system-orchestrator",
] as const;

/** Pause window in UTC hours: [start, end). */
export const NIGHT_PAUSE_UTC = { startHour: 16, endHour: 22 } as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Minutes between `fromMs` and `toMs` that fall outside the daily pause
 * window. Used as the "age" of a night-paused agent's last run.
 */
export function activeMinutesBetween(
  fromMs: number,
  toMs: number,
  pause: { startHour: number; endHour: number } = NIGHT_PAUSE_UTC
): number {
  if (!(toMs > fromMs)) return 0;
  let paused = 0;
  // Walk the UTC days touched by [fromMs, toMs).
  const firstDay = Math.floor(fromMs / DAY_MS) * DAY_MS;
  for (let day = firstDay; day < toMs; day += DAY_MS) {
    const start = day + pause.startHour * HOUR_MS;
    const end = day + pause.endHour * HOUR_MS;
    const overlap = Math.min(end, toMs) - Math.max(start, fromMs);
    if (overlap > 0) paused += overlap;
  }
  return Math.round((toMs - fromMs - paused) / 60_000);
}
