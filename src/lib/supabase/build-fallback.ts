import { unstable_cache } from "next/cache";
import { SupabaseUnavailableError, isBuildPhase } from "./timeout";

/**
 * Revalidate interval for a page that had to be prerendered without data
 * because Supabase was down during `next build`.
 */
export const BUILD_FALLBACK_REVALIDATE_S = 60;

// unstable_cache shrinks the revalidate interval of the page being
// prerendered to its own `revalidate` (Next only ever lowers it), so calling
// this once makes the fallback copy refresh after ~60s instead of after the
// page's normal 10 min / 1 h / 24 h.
const shortenPageRevalidate = unstable_cache(
  async () => true,
  ["supabase-build-fallback"],
  { revalidate: BUILD_FALLBACK_REVALIDATE_S }
);

/**
 * Call where a page would throw SupabaseUnavailableError. Returns true when
 * the page may render without data instead: only during `next build`, so a
 * DB outage cannot fail the deploy. The prerendered copy then lives ~60s and
 * is regenerated on demand; at runtime a failed regeneration throws and keeps
 * serving the last copy, as before. Returns false outside the build (caller
 * must throw).
 *
 * Use only on routes that are not param pages that could call notFound():
 * an empty render must never turn into a cached 404.
 */
export async function allowBuildFallback(
  context: string,
  phase: string | undefined = process.env.NEXT_PHASE
): Promise<boolean> {
  if (!isBuildPhase(phase)) return false;
  console.warn(
    `[build] Supabase unavailable (${context}); prerendering without data, revalidate ${BUILD_FALLBACK_REVALIDATE_S}s`
  );
  await shortenPageRevalidate();
  return true;
}

/**
 * Run a cached loader that throws SupabaseUnavailableError on an outage.
 * During `next build` an outage yields `empty` (via allowBuildFallback) so a
 * statically prerendered list page (/centers, /blog) cannot fail the deploy;
 * at runtime the error is rethrown so ISR keeps serving the last good copy.
 */
export async function withBuildFallback<T>(
  load: () => Promise<T>,
  empty: T,
  context: string
): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof SupabaseUnavailableError && (await allowBuildFallback(context))) {
      return empty;
    }
    throw err;
  }
}
