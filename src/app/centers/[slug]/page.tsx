import { notFound } from "next/navigation";
import { unstable_cache } from "next/cache";
import type { Metadata } from "next";
import { createPublicClient } from "@/lib/supabase/server";
import { BASE_URL } from "@/lib/site";
import { loadCenterProfile } from "@/lib/centers/profile";
import { CenterProfileView } from "@/components/centers/center-profile-view";

interface PageProps {
  params: Promise<{ slug: string }>;
}

// ISR: public, cookieless render (no searchParams, no auth) so the page is
// cached at the edge for 10 min. Admin/partner preview of unpublished
// centers lives at /centers/[slug]/preview (dynamic, cookie-bound).
//
// DB outage behaviour (2026-12-08, every profile returned 404 while the
// Supabase REST API was down): loadCenterProfile throws when Supabase does
// not answer instead of returning null, so
//   1) a stale ISR copy keeps being served (failed revalidation keeps it),
//   2) unstable_cache keeps serving the last good data for the slug,
//   3) with neither, the centers error boundary shows a "temporarily
//      unavailable" page (HTTP 500) — never notFound()/404.
export const revalidate = 600;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;
export const dynamicParams = true;

// No paths at build time, but declaring generateStaticParams makes this an
// ISR route: each slug is rendered on first request and then cached
// (revalidate above). Without it Next renders the route dynamically on every
// request (Cache-Control: private, no-store), seen in production 2026-12-08.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [];
}

const getPublishedCenterProfile = unstable_cache(
  async (slug: string) =>
    loadCenterProfile(createPublicClient(), slug, { includeUnpublished: false }),
  ["center-profile-v1"],
  { revalidate: 600, tags: ["centers"] }
);

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  // Same cached call as the page body (deduped), and it throws on outage, so
  // a "Center Not Found" title is never cached for a live center.
  const data = await getPublishedCenterProfile(slug);
  if (!data) return { title: "Center Not Found" };

  const center = data.center;
  const city = center.city as string | null;
  const country = center.country as string | null;
  const location = [city, country].filter(Boolean).join(", ");
  const description =
    (center.short_description as string | null) ||
    `Learn about ${center.name} rehab center in ${location}. View treatment programs, pricing, and more.`;

  // Suppress scraped photos in OpenGraph for unclaimed listings — they're
  // not curated and can include logos/badges/decorative images.
  const primaryPhoto = center.is_unclaimed ? null : (data.photos[0] ?? null);

  return {
    title: `${center.name} — ${location}`,
    description,
    // Self-canonical strips query params from indexing
    alternates: {
      canonical: `${BASE_URL}/centers/${slug}`,
    },
    openGraph: {
      type: "website",
      ...(primaryPhoto
        ? {
            images: [
              {
                url: primaryPhoto.url,
                width: 1200,
                height: 630,
                alt: primaryPhoto.alt_text || center.name,
              },
            ],
          }
        : {}),
    },
  };
}

export default async function CenterProfilePage({ params }: PageProps) {
  const { slug } = await params;
  const data = await getPublishedCenterProfile(slug);
  // null = the database answered and this slug is not a published center.
  if (!data) notFound();
  return <CenterProfileView data={data} />;
}
