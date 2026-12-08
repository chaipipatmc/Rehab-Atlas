import { NextResponse } from "next/server";
import { SupabaseUnavailableError, isUnavailableStatus } from "./timeout";

/**
 * Shared "the database is temporarily unreachable" answer for public form
 * routes (/api/assessment, /api/leads).
 *
 * Why: during the nightly Supabase outages (2026-11-25 onward, and the
 * 2026-12-06..08 REST outage) these routes answered a generic 500 "error" and
 * the visitor had no idea whether to retry. A 503 with a stable `code` lets the
 * client keep the answers on the visitor's device and offer a retry.
 */
export const SERVICE_UNAVAILABLE_CODE = "service_unavailable" as const;

export const SERVICE_UNAVAILABLE_MESSAGE =
  "Our system is temporarily unavailable. Your answers are saved on this device — please try again in a few minutes.";

/** Seconds suggested to the client before retrying. */
export const RETRY_AFTER_S = 120;

export function serviceUnavailableResponse(): NextResponse {
  return NextResponse.json(
    {
      error: SERVICE_UNAVAILABLE_MESSAGE,
      code: SERVICE_UNAVAILABLE_CODE,
      retryable: true,
    },
    { status: 503, headers: { "Retry-After": String(RETRY_AFTER_S) } }
  );
}

/** True when a supabase-js result means "Supabase did not answer". */
export function isUnavailableResult(
  result: { status?: number } | null | undefined
): boolean {
  return Boolean(result && isUnavailableStatus(result.status));
}

/**
 * True when a thrown error is a transport failure (our fetch deadline, an
 * abort, a network error) rather than a bug in our own code.
 */
export function isUnavailableError(error: unknown): boolean {
  if (error instanceof SupabaseUnavailableError) return true;
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  if (name === "TimeoutError" || name === "AbortError") return true;
  const message = (error as { message?: unknown }).message;
  return (
    name === "TypeError" &&
    typeof message === "string" &&
    /fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND/i.test(message)
  );
}
