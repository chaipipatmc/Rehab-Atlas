/**
 * Image optimization allowlist helper.
 *
 * next.config.ts restricts the image optimizer to known hosts (Supabase
 * storage, Unsplash, Pexels) so the optimizer can't be used as an open proxy.
 * Center photos are normally in Supabase storage, but imported/unclaimed
 * listings can reference arbitrary external hosts — for those we render
 * next/image with `unoptimized` so they still display instead of throwing.
 */
// Center photos we host ourselves under public/images/ (e.g. re-hosted
// copies of images that used to be hotlinked from a center's website).
// Stored in the DB as absolute https://rehab-atlas.com/images/... URLs so
// server-side consumers (data verifier, vision checks) can fetch them; the
// optimizer allowlist in next.config.ts only covers this /images/ path.
const OWN_IMAGE_HOSTS = new Set(["rehab-atlas.com", "www.rehab-atlas.com"]);
export const OWN_IMAGE_PATH_PREFIX = "/images/";

export function canOptimizeImage(url: string | null | undefined): boolean {
  if (!url) return false;
  if (url.startsWith(OWN_IMAGE_PATH_PREFIX)) return true;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    if (OWN_IMAGE_HOSTS.has(host)) {
      return parsed.protocol === "https:" && parsed.pathname.startsWith(OWN_IMAGE_PATH_PREFIX);
    }
    return (
      host.endsWith(".supabase.co") ||
      host === "images.unsplash.com" ||
      host === "images.pexels.com"
    );
  } catch {
    return false;
  }
}

// Article body images come from markdown as raw Unsplash URLs (often
// ?w=1080 or no size at all, ~120 KB JPEG) but display at ~380 px on mobile
// and ≤720 px in the max-w-3xl article column. Unsplash's CDN resizes and
// converts on its own, so we size the URL and give the browser a srcset
// instead of routing them through the Next image optimizer.
const UNSPLASH_ARTICLE_WIDTHS = [480, 800, 1200] as const;
export const ARTICLE_IMAGE_SIZES = "(max-width: 768px) calc(100vw - 2rem), 720px";

function unsplashAtWidth(url: URL, width: number): string {
  const u = new URL(url.toString());
  u.searchParams.set("w", String(width));
  u.searchParams.set("auto", "format");
  u.searchParams.set("q", "70");
  u.searchParams.set("fit", "max");
  u.searchParams.delete("h");
  u.searchParams.delete("dpr");
  return u.toString();
}

export function articleImageSources(
  src: string | undefined | null,
): { src: string; srcSet?: string; sizes?: string } {
  if (!src) return { src: "" };
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return { src };
  }
  if (url.protocol !== "https:" || url.hostname !== "images.unsplash.com") return { src };
  return {
    src: unsplashAtWidth(url, 800),
    srcSet: UNSPLASH_ARTICLE_WIDTHS.map((w) => `${unsplashAtWidth(url, w)} ${w}w`).join(", "),
    sizes: ARTICLE_IMAGE_SIZES,
  };
}
