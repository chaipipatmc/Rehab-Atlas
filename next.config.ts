import type { NextConfig } from "next";
import { listingRewrites } from "./src/lib/listing-rewrites";

const nextConfig: NextConfig = {
  experimental: {
    // Cap build-time static generation (perf 2026-12-11). Vercel build boxes
    // spawned ~29 workers that each hit Supabase at once, saturating the small
    // DB during every deploy. 2 workers × 4 pages = at most 8 concurrent
    // renders; dynamic-segment pages are ISR (render on first request).
    cpus: 2,
    staticGenerationMaxConcurrency: 4,
  },
  images: {
    // Restrict the optimizer to known hosts — a "**" wildcard lets anyone use
    // /_next/image as an open proxy. Unknown hosts render with `unoptimized`
    // via canOptimizeImage() in src/lib/images.ts.
    remotePatterns: [
      { protocol: "https", hostname: "*.supabase.co" },
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "images.pexels.com" },
      // Center photos re-hosted in public/images/ (absolute URLs in the DB).
      { protocol: "https", hostname: "rehab-atlas.com", pathname: "/images/**" },
    ],
    formats: ["image/avif", "image/webp"],
    // Keep optimized variants for 31 days (perf 2026-12-11). Source photos
    // rarely change (new uploads get new URLs); a short TTL meant frequent
    // re-optimization, and during a re-optimization the audit saw the raw
    // 1.2 MB original served for a 384 px thumbnail.
    minimumCacheTTL: 2678400,
  },
  async rewrites() {
    return {
      // beforeFiles so a filtered /centers?… or /blog?… URL reaches the dynamic
      // *-search route instead of the static page file (see listing-rewrites).
      beforeFiles: listingRewrites(),
      afterFiles: [],
      fallback: [],
    };
  },
  async redirects() {
    return [
      {
        // www serves the full site as a duplicate host and Google indexed
        // both — 301 everything to the apex domain (matches BASE_URL).
        source: "/:path*",
        has: [{ type: "host", value: "www.rehab-atlas.com" }],
        destination: "https://rehab-atlas.com/:path*",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-XSS-Protection", value: "1; mode=block" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
