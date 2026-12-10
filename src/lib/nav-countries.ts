import { unstable_cache } from "next/cache";
import { createPublicClient } from "@/lib/supabase/server";
import { throwIfUnavailable } from "@/lib/supabase/timeout";

// Countries for the header "Centers" dropdown. Fetched on the server and
// cached (perf 2026-12-11) — the header used to query Supabase from every
// visitor's browser on every page load (centers?select=country + preflight).
const getCachedNavCountries = unstable_cache(
  async (): Promise<string[]> => {
    const supabase = createPublicClient();
    const res = await supabase
      .from("centers")
      .select("country")
      .eq("status", "published")
      .not("country", "is", null);
    // Throw on timeout so an empty list is never cached for the whole hour.
    throwIfUnavailable(res, "nav countries");
    if (res.error) throw new Error(`nav countries: ${res.error.message}`);
    return [...new Set((res.data ?? []).map((c) => c.country as string | null).filter(Boolean))].sort() as string[];
  },
  ["nav-countries-v1"],
  { revalidate: 3600, tags: ["centers"] },
);

// The root layout wraps every page: a Supabase failure must never break the
// render, so fall back to no dropdown (the plain Centers link still works).
export async function getNavCountries(): Promise<string[]> {
  try {
    return await getCachedNavCountries();
  } catch {
    return [];
  }
}
