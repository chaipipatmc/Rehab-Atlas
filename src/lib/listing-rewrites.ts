// Query-string rewrites that keep the unfiltered /centers and /blog pages
// static (ISR, served from the CDN) while filtered / paginated URLs still
// render per request. Imported by next.config.ts — keep this file free of
// path aliases and React imports.
//
// /centers?country=x  → /centers-search?country=x  (dynamic)
// /blog?tag=x&page=2  → /blog-search?tag=x&page=2  (dynamic)
// /centers, /blog, /blog?utm_source=… → static page (unknown params ignored)

// Filter keys the directory understands. Anything else in the URL is ignored
// so it cannot fan out the cache key.
export const CENTER_FILTER_KEYS = [
  "search",
  "country",
  "treatment_focus",
  "condition",
  "setting_type",
  "insurance",
  "who_we_treat",
  "treatment_methods",
  "languages",
  "amenities",
  "approaches",
  "activities",
  "accommodations",
  "has_detox",
  "sort",
] as const;

export const BLOG_FILTER_KEYS = ["tag"] as const;

export const CENTERS_SEARCH_PATH = "/centers-search";
export const BLOG_SEARCH_PATH = "/blog-search";

type QueryRewrite = {
  source: string;
  destination: string;
  has: { type: "query"; key: string }[];
};

function rewritesFor(source: string, destination: string, keys: readonly string[]): QueryRewrite[] {
  return [...keys, "page"].map((key) => ({
    source,
    destination,
    has: [{ type: "query", key }],
  }));
}

export function listingRewrites(): QueryRewrite[] {
  return [
    ...rewritesFor("/centers", CENTERS_SEARCH_PATH, CENTER_FILTER_KEYS),
    ...rewritesFor("/blog", BLOG_SEARCH_PATH, BLOG_FILTER_KEYS),
  ];
}
