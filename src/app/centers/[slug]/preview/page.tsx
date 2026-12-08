import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { loadCenterProfile } from "@/lib/centers/profile";
import { CenterProfileView } from "@/components/centers/center-profile-view";

/**
 * Admin / partner preview of a center profile, including unpublished
 * centers. Moved off the public page (which used `?preview=1`) because
 * reading cookies + searchParams there made every public profile render
 * dynamically and disabled ISR.
 *
 * Dynamic and cookie-bound by design; never indexed.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata: Metadata = {
  title: "Center preview",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ slug: string }>;
}

type CookieClient = Awaited<ReturnType<typeof createClient>>;

async function canPreview(supabase: CookieClient, centerSlug: string): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, center_id")
    .eq("id", user.id)
    .single();
  if (!profile) return false;
  // Admins can preview any center
  if (profile.role === "admin") return true;
  // Partners can preview their own center
  if (profile.role === "partner" && profile.center_id) {
    const { data: center } = await supabase
      .from("centers")
      .select("slug")
      .eq("id", profile.center_id)
      .single();
    return center?.slug === centerSlug;
  }
  return false;
}

export default async function CenterPreviewPage({ params }: PageProps) {
  const { slug } = await params;
  const supabase = await createClient();
  const allowed = await canPreview(supabase, slug);
  // Not signed in / not allowed: same as the public page (published only).
  const data = await loadCenterProfile(supabase, slug, { includeUnpublished: allowed });
  if (!data) notFound();
  return <CenterProfileView data={data} isPreview={allowed} />;
}
