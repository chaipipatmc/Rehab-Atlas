import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { fetchWithTimeout, SupabaseUnavailableError } from "@/lib/supabase/timeout";
import { loadCenterProfile } from "@/lib/centers/profile";

// 2026-12-08: while the Supabase REST API was down, every /centers/<slug>
// returned 404 because a failed query looked like "no such center". A
// timeout / 5xx must throw (keeps the cached page) and never become null.

const CENTER = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Test Center",
  slug: "test-center",
  city: null,
  country: null,
  organization_name: null,
  status: "published",
};

const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(init.signal?.reason ?? new DOMException("aborted", "AbortError"));
    });
  });

function clientWith(fetchImpl: typeof fetch) {
  return createClient("https://example.supabase.co", "anon-key-for-tests", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchImpl },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Content-Range": "0-0/*" },
  });
}

/** Healthy backend: center row for CENTER.slug, empty lists elsewhere. */
const healthyFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.includes("/centers?") && url.includes("slug=eq.test-center")) return json([CENTER]);
  return json([]);
};

describe("loadCenterProfile (outage contract)", () => {
  it("throws, not null, when Supabase never answers (timeout)", async () => {
    const supabase = clientWith(fetchWithTimeout(50, hangingFetch));
    await expect(loadCenterProfile(supabase, "test-center")).rejects.toBeInstanceOf(
      SupabaseUnavailableError
    );
  });

  it.each([503, 504, 522])("throws on gateway status %i", async (status) => {
    const supabase = clientWith(async () => json({ message: "upstream" }, status));
    await expect(loadCenterProfile(supabase, "test-center")).rejects.toBeInstanceOf(
      SupabaseUnavailableError
    );
  });

  it("throws when a secondary query (photos) fails, so a partial page is not cached", async () => {
    const supabase = clientWith(async (input) => {
      const url = String(input);
      if (url.includes("/center_photos")) return json({ message: "down" }, 503);
      return healthyFetch(input);
    });
    await expect(loadCenterProfile(supabase, "test-center")).rejects.toThrow();
  });

  it("returns null only when the database answered with no row", async () => {
    const supabase = clientWith(async () => json([]));
    await expect(loadCenterProfile(supabase, "missing")).resolves.toBeNull();
  });

  it("returns the profile when healthy", async () => {
    const data = await loadCenterProfile(clientWith(healthyFetch), "test-center");
    expect(data?.center.slug).toBe("test-center");
    expect(data?.photos).toEqual([]);
  });
});

// The page itself: a timeout must not reach notFound().
const notFound = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});
let pageFetch: typeof fetch = healthyFetch;

vi.mock("next/navigation", () => ({ notFound: () => notFound() }));
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/supabase/server", () => ({
  createPublicClient: () => clientWith(fetchWithTimeout(50, (i, n) => pageFetch(i, n))),
}));
vi.mock("@/components/centers/center-profile-view", () => ({
  CenterProfileView: () => null,
}));

describe("/centers/[slug] page during an outage", () => {
  beforeEach(() => {
    notFound.mockClear();
  });

  it("timeout → throws SupabaseUnavailableError, never notFound (404)", async () => {
    pageFetch = hangingFetch;
    const { default: Page } = await import("@/app/centers/[slug]/page");
    await expect(Page({ params: Promise.resolve({ slug: "test-center" }) })).rejects.toBeInstanceOf(
      SupabaseUnavailableError
    );
    expect(notFound).not.toHaveBeenCalled();
  });

  it("timeout in generateMetadata → throws (no cached 'Center Not Found' title)", async () => {
    pageFetch = hangingFetch;
    const { generateMetadata } = await import("@/app/centers/[slug]/page");
    await expect(
      generateMetadata({ params: Promise.resolve({ slug: "test-center" }) })
    ).rejects.toBeInstanceOf(SupabaseUnavailableError);
  });

  it("unknown slug with a healthy DB → notFound", async () => {
    pageFetch = async () => json([]);
    const { default: Page } = await import("@/app/centers/[slug]/page");
    await expect(Page({ params: Promise.resolve({ slug: "nope" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
    expect(notFound).toHaveBeenCalledTimes(1);
  });
});
