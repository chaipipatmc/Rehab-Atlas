import { BlogList, blogListMetadata } from "./blog-list";

// Static ISR: page 1 of all articles is served from the CDN and refreshed
// every 10 min. ?tag= / ?page= URLs are rewritten to /blog-search in
// next.config.ts, which stays dynamic.
export const revalidate = 600;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;

export const metadata = blogListMetadata;

export default function BlogPage() {
  return <BlogList params={{}} />;
}
