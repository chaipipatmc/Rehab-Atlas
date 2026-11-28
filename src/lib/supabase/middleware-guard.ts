import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { isUnavailableStatus } from "./timeout";

/**
 * Upper bound for the whole auth step in middleware (session refresh +
 * getUser + role lookup). Vercel stops middleware that has not returned an
 * initial response within 25s and shows a bare 504; on 2026-11-28 21:21 BKK
 * every /admin request died that way while Supabase was not answering,
 * because supabase-js retries a refresh-token call for up to 30s.
 */
export const MIDDLEWARE_AUTH_BUDGET_MS = 12_000;

export const DEADLINE_EXCEEDED = Symbol("deadline-exceeded");

/** Resolve with the promise's value, or DEADLINE_EXCEEDED after `ms`. */
export function withDeadline<T>(
  promise: Promise<T>,
  ms: number
): Promise<T | typeof DEADLINE_EXCEEDED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
    timer = setTimeout(() => resolve(DEADLINE_EXCEEDED), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * True when Supabase could not be reached (timeout, DNS, connection reset),
 * as opposed to a real answer such as "no session" or "invalid token".
 * Auth reports this as AuthRetryableFetchError, PostgREST as status 0.
 */
export function isTransportFailure(
  error: unknown,
  status?: number
): boolean {
  if (isUnavailableStatus(status)) return true;
  return isAuthRetryableFetchError(error);
}

/** Paths whose access depends on the user's role. */
export function gateFor(pathname: string): "admin" | "partner" | null {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "admin";
  if (pathname === "/partner" || pathname.startsWith("/partner/"))
    return "partner";
  return null;
}

/**
 * Fail-closed answer for gated pages while Supabase is unreachable: a fast
 * 503 that says what is going on, instead of a 25s hang and a bare 504, and
 * instead of a redirect to the login page (the user is often still signed
 * in, and logging in again would not help).
 */
export function unavailableResponse(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Temporarily unavailable</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1f2937;background:#fff}a{color:#2563eb}</style></head><body><h1>Temporarily unavailable</h1><p>We cannot reach the account service right now, so this page cannot check your sign-in. Your account is fine.</p><p>Please try again in a few minutes. <a href="">Retry</a></p></body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "retry-after": "60",
    },
  });
}
