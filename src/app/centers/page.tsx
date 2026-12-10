import { CentersDirectory, centersMetadata } from "./centers-directory";

// Static ISR: the unfiltered directory is served from the CDN and refreshed
// every 30 min. Filtered / paginated URLs (/centers?country=…, ?page=2) are
// rewritten to /centers-search in next.config.ts, which stays dynamic.
export const revalidate = 1800;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;

export const metadata = centersMetadata;

export default function CentersPage() {
  return <CentersDirectory params={{}} />;
}
