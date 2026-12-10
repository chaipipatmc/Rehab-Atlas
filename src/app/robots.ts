import type { MetadataRoute } from "next";

import { BASE_URL } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin/",
          "/partner/",
          "/account/",
          "/api/",
          "/auth/",
          // Internal rewrite targets for /centers?… and /blog?… (duplicates).
          "/centers-search",
          "/blog-search",
        ],
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
