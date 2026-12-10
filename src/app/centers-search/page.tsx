import { CentersDirectory, centersMetadata } from "../centers/centers-directory";

// Filtered / paginated directory. Reached through the /centers query rewrites
// in next.config.ts (the visitor still sees /centers?…). Reading searchParams
// makes this route dynamic; the Supabase queries stay cached via
// unstable_cache in centers-directory.tsx.
export const revalidate = 1800;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;

export const metadata = centersMetadata;

interface PageProps {
  searchParams: Promise<Record<string, string | undefined>>;
}

export default async function CentersSearchPage({ searchParams }: PageProps) {
  const params = await searchParams;
  return <CentersDirectory params={params} />;
}
