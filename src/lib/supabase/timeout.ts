/**
 * Upper bounds for every Supabase HTTP call (PostgREST, Auth, Storage).
 *
 * Why: supabase-js uses the platform fetch with no deadline. When the
 * Supabase API stops answering (seen in production 2026-11-25..27: a daily
 * multi-hour window where no request from Vercel got a response), every
 * render/route waited until the Vercel function limit (300s / 60s) and the
 * logs filled with "Task timed out". A bounded fetch turns that hang into a
 * fast error: ISR pages keep serving the last good copy, API routes answer,
 * and we stop paying for 300s of idle compute per request.
 *
 * Values are per HTTP request, well above normal latency (p99 < 1s for the
 * queries these clients run) so they only trip when the backend is stuck.
 */
export const SUPABASE_TIMEOUT_MS = {
  /** Public ISR pages (cookieless client). */
  public: 8_000,
  /** Cookie-bound client for request-scoped pages/routes and middleware. */
  request: 10_000,
  /**
   * Middleware (/admin, /partner, /account, /auth). Vercel kills middleware
   * that has not answered within 25s, and supabase-js retries a refresh-token
   * call for up to 30s, so each call gets a short deadline and the whole
   * auth step is capped by MIDDLEWARE_AUTH_BUDGET_MS (middleware-guard.ts).
   */
  middleware: 5_000,
  /** Service-role client default (agents, admin APIs, crons). */
  admin: 25_000,
  /** Fire-and-forget tracking endpoints (e.g. /api/pageview). */
  tracking: 4_000,
  /**
   * Public form submits (/api/assessment, /api/leads). The visitor is waiting
   * on the button, so give up after 10s per call and answer 503 instead of
   * holding them for the 25s service-role default.
   */
  publicSubmit: 10_000,
} as const;

/**
 * `next build` prerenders hundreds of pages with ~30 workers at once, which
 * makes the small Supabase instance answer slowly (a build failed on the 8s
 * page deadline, 2026-11-28). Runtime deadlines protect live requests; at
 * build time a slow answer is fine, so use a generous floor instead (below
 * Next's 60s per-page limit).
 */
export const BUILD_TIMEOUT_FLOOR_MS = 40_000;

export function isBuildPhase(
  phase: string | undefined = process.env.NEXT_PHASE
): boolean {
  return phase === "phase-production-build";
}

export function effectiveTimeoutMs(
  timeoutMs: number,
  phase: string | undefined = process.env.NEXT_PHASE
): number {
  return isBuildPhase(phase)
    ? Math.max(timeoutMs, BUILD_TIMEOUT_FLOOR_MS)
    : timeoutMs;
}

/**
 * Build-time circuit breaker. When Supabase is down during `next build`
 * (2026-11-28 22:00 BKK: the whole instance stopped answering), every query
 * waited for the build floor and pages blew Next's 60s-per-page limit, so the
 * build failed and no fix could ship. After the first transport failure in a
 * build worker, later Supabase calls in that worker fail at once; pages then
 * use their build fallback (see build-fallback.ts) and refresh at runtime.
 * The floor (40s) stays under the 60s page limit so the first failure itself
 * cannot time the page out. Never active outside the build.
 */
let buildSupabaseDown = false;

/**
 * HTTP statuses that mean "Supabase did not answer", not "the query failed":
 * 0 = transport failure (PostgREST's own code), 502/503/504 = gateway, and
 * 520–530 = Cloudflare could not reach the origin (seen as 522/504/503 on
 * every endpoint during the 2026-11-27 night outage).
 */
export function isUnavailableStatus(status: number | undefined): boolean {
  if (status === undefined) return false;
  return (
    status === 0 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 530)
  );
}

export function isBuildSupabaseDown(): boolean {
  return buildSupabaseDown;
}

/** Test hook. */
export function resetBuildCircuit(): void {
  buildSupabaseDown = false;
}

/**
 * Wrap fetch so each request aborts after `timeoutMs`, while still honouring
 * any AbortSignal the caller (supabase-js) already passed.
 */
export function fetchWithTimeout(
  timeoutMs: number,
  baseFetch: typeof fetch = fetch,
  phase?: string
): typeof fetch {
  return async (input, init) => {
    const building = isBuildPhase(phase ?? process.env.NEXT_PHASE);
    if (building && buildSupabaseDown) {
      throw new DOMException(
        "Supabase unreachable earlier in this build",
        "TimeoutError"
      );
    }
    const timeoutSignal = AbortSignal.timeout(
      effectiveTimeoutMs(timeoutMs, phase ?? process.env.NEXT_PHASE)
    );
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    try {
      const res = await baseFetch(input, { ...init, signal });
      if (building && isUnavailableStatus(res.status)) buildSupabaseDown = true;
      return res;
    } catch (err) {
      // Trip only on our own deadline or a network failure, not on an abort
      // the caller asked for.
      if (building && !init?.signal?.aborted) buildSupabaseDown = true;
      throw err;
    }
  };
}

/** Thrown when Supabase could not be reached (timeout / network failure). */
export class SupabaseUnavailableError extends Error {
  constructor(context: string, cause?: string) {
    super(`Supabase unavailable (${context})${cause ? `: ${cause}` : ""}`);
    this.name = "SupabaseUnavailableError";
  }
}

/**
 * Short, non-sensitive reason from a PostgREST transport error, e.g.
 * "AbortError/TimeoutError" vs "TypeError: fetch failed" — enough to tell a
 * deadline from a connection failure in the logs. Never includes URLs/keys.
 */
export function transportReason(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== "string") return undefined;
  return message.replace(/https?:\/\/\S+/g, "<url>").slice(0, 120);
}

/**
 * PostgREST reports transport failures (abort, DNS, connection reset) as
 * `status: 0` instead of throwing; the gateway answers 502/503/504/52x when
 * the database is down. Both are treated as unavailable. On ISR pages we must throw in that case:
 * a thrown render keeps the previously cached page, whereas rendering with
 * empty data would cache an empty page (or a 404) for the whole revalidate
 * window.
 */
export function throwIfUnavailable(
  result: { status?: number; error?: unknown } | null | undefined,
  context: string
): void {
  if (result && isUnavailableStatus(result.status)) {
    throw new SupabaseUnavailableError(context, transportReason(result.error));
  }
}
