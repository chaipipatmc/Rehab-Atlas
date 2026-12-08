import type { SupabaseClient } from "@supabase/supabase-js";
import { SupabaseUnavailableError, throwIfUnavailable } from "@/lib/supabase/timeout";

/**
 * Data loader for the center profile page (/centers/[slug]) and its admin /
 * partner preview (/centers/[slug]/preview).
 *
 * Contract (the reason this module exists):
 * - returns `null` ONLY when the database answered and there is no such
 *   (published) center → the page may call notFound();
 * - THROWS when Supabase did not answer (timeout, 5xx/52x) or any query
 *   errored. On an ISR page a thrown render keeps the last good copy, and
 *   unstable_cache keeps the last good data; a null here would cache a 404
 *   for a live center (seen 2026-12-08: every profile 404'd during the REST
 *   outage).
 *
 * The result is plain JSON so it can be stored by unstable_cache.
 */

export interface SimilarCenter {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  country: string | null;
}

export interface CenterProfileData {
  center: Record<string, unknown> & { id: string; name: string; slug: string };
  photos: Array<Record<string, unknown> & { id: string; url: string; alt_text: string | null }>;
  faqs: Array<Record<string, unknown>>;
  staff: Array<Record<string, unknown>>;
  siblingCenters: SimilarCenter[];
  similarForComparison: SimilarCenter[];
}

type QueryResult = { status?: number; error?: unknown; data?: unknown };

/** Throw on unavailable (keeps cache) and on any other query error. */
function ensureOk(result: QueryResult, context: string): void {
  throwIfUnavailable(result, context);
  if (result.error) {
    const message = (result.error as { message?: unknown }).message;
    throw new SupabaseUnavailableError(
      `${context} (query error)`,
      typeof message === "string" ? message.slice(0, 120) : undefined
    );
  }
}

const SIMILAR_COLUMNS = "id, name, slug, city, country";

export async function loadCenterProfile(
  supabase: SupabaseClient,
  slug: string,
  options: { includeUnpublished?: boolean } = {}
): Promise<CenterProfileData | null> {
  let query = supabase.from("centers").select("*").eq("slug", slug);
  if (!options.includeUnpublished) query = query.eq("status", "published");
  const centerRes = await query.maybeSingle();
  ensureOk(centerRes, "center profile");
  const center = centerRes.data as CenterProfileData["center"] | null;
  if (!center) return null;

  // Photos, FAQs, staff and sibling locations only depend on the center row.
  const orgName = (center.organization_name as string | null) ?? null;
  const [photosRes, faqsRes, staffRes, siblingsRes] = await Promise.all([
    supabase.from("center_photos").select("*").eq("center_id", center.id).order("sort_order"),
    supabase.from("center_faqs").select("*").eq("center_id", center.id).order("sort_order"),
    supabase.from("center_staff").select("*").eq("center_id", center.id).order("sort_order"),
    orgName
      ? supabase
          .from("centers")
          .select(SIMILAR_COLUMNS)
          .eq("organization_name", orgName)
          .eq("status", "published")
          .neq("id", center.id)
          .order("name")
      : Promise.resolve({ data: [], error: null, status: 200 }),
  ]);
  ensureOk(photosRes, "center photos");
  ensureOk(faqsRes, "center faqs");
  ensureOk(staffRes, "center staff");
  ensureOk(siblingsRes, "center siblings");

  // Similar centers for /compare links — prefer same city, then top up with
  // same-country centers so we show 3 suggestions when available.
  const similarForComparison: SimilarCenter[] = [];
  const country = center.country as string | null;
  const city = center.city as string | null;
  if (country) {
    if (city) {
      const sameCityRes = await supabase
        .from("centers")
        .select(SIMILAR_COLUMNS)
        .eq("country", country)
        .eq("city", city)
        .eq("status", "published")
        .neq("id", center.id)
        .order("is_featured", { ascending: false })
        .order("editorial_overall", { ascending: false, nullsFirst: false })
        .order("rating", { ascending: false, nullsFirst: false })
        .limit(3);
      ensureOk(sameCityRes, "similar centers (city)");
      similarForComparison.push(...((sameCityRes.data ?? []) as SimilarCenter[]));
    }
    if (similarForComparison.length < 3) {
      const seenIds = new Set(similarForComparison.map((c) => c.id));
      seenIds.add(center.id);
      const sameCountryRes = await supabase
        .from("centers")
        .select(SIMILAR_COLUMNS)
        .eq("country", country)
        .eq("status", "published")
        .neq("id", center.id)
        .order("is_featured", { ascending: false })
        .order("editorial_overall", { ascending: false, nullsFirst: false })
        .order("rating", { ascending: false, nullsFirst: false })
        .limit(6);
      ensureOk(sameCountryRes, "similar centers (country)");
      for (const c of (sameCountryRes.data ?? []) as SimilarCenter[]) {
        if (similarForComparison.length >= 3) break;
        if (seenIds.has(c.id)) continue;
        similarForComparison.push(c);
      }
    }
  }

  return {
    center,
    photos: (photosRes.data ?? []) as CenterProfileData["photos"],
    faqs: (faqsRes.data ?? []) as CenterProfileData["faqs"],
    staff: (staffRes.data ?? []) as CenterProfileData["staff"],
    siblingCenters: (siblingsRes.data ?? []) as SimilarCenter[],
    similarForComparison,
  };
}
