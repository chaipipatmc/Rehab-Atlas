import { BlogList, blogListMetadata } from "../blog/blog-list";

// Tag-filtered / paginated article list. Reached through the /blog query
// rewrites in next.config.ts (the visitor still sees /blog?tag=…). Reading
// searchParams makes this route dynamic; the Supabase queries stay cached
// via unstable_cache in blog-list.tsx.
export const revalidate = 600;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;

export const metadata = blogListMetadata;

export default async function BlogSearchPage({
  searchParams,
}: {
  searchParams: Promise<{ tag?: string; page?: string }>;
}) {
  const params = await searchParams;
  return <BlogList params={params} />;
}
