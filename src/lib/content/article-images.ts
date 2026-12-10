/**
 * Article images for the content creator (board decision 2026-12-10: every
 * draft needs a cover image plus at least one inline image).
 *
 * Source: Unsplash API only (free, Unsplash License). Per the API guidelines we
 * hotlink `urls.regular`, credit the photographer + Unsplash with UTM links and
 * hit `links.download_location` when a photo is used. Never pull images from
 * other centers' sites or news sites, and never use paid image generation.
 *
 * Safety: queries are generic visual scenes (nature, hands, notebooks, the sea,
 * a path, a family walking seen from behind). Every query and every returned
 * photo's description/alt/tags is checked against IMAGE_BLOCKLIST so a draft
 * never carries an identifiable patient or someone suffering, drugs/needles/
 * paraphernalia, disturbing scenes, center logos/signage, or anything tied to
 * The Hills.
 *
 * Pure helpers + an injectable fetch so tests never hit the network.
 */

export type FetchLike = (input: string, init?: { headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export interface ArticlePhoto {
  id: string;
  url: string;
  alt: string;
  photographerName: string;
  photographerUrl: string;
  photoPageUrl: string;
  downloadLocation: string | null;
  query: string;
}

export const IMAGE_SOURCE = "Unsplash API";
export const IMAGE_LICENSE = "Unsplash License (https://unsplash.com/license)";
const UTM = "utm_source=rehab_atlas&utm_medium=referral";

// Matched case-insensitively on word boundaries against the search query and
// the photo's description, alt_description and tag titles.
export const IMAGE_BLOCKLIST: string[] = [
  // identifiable / suffering people, clinical settings
  "patient", "patients", "hospital", "clinic", "ward", "icu", "ambulance", "doctor", "nurse",
  "sick", "illness", "ill", "suffering", "crying", "cry", "cries", "tears", "tearful",
  "depressed", "depression", "sad", "sadness", "grief", "grieving", "despair", "lonely",
  "pain", "injured", "injury", "wound", "head in hands", "head in her hands", "head in his hands",
  "hospital bed", "lying in bed", "portrait", "face", "faces", "selfie", "headshot", "close-up", "closeup",
  // drugs, needles, paraphernalia, alcohol
  "drug", "drugs", "pill", "pills", "tablet", "tablets", "capsule", "capsules", "medicine",
  "medication", "medications", "prescription", "syringe", "syringes", "needle", "needles",
  "injection", "inject", "heroin", "cocaine", "meth", "methamphetamine", "opioid", "opioids",
  "fentanyl", "ketamine", "kratom", "marijuana", "cannabis", "weed", "joint", "bong", "powder",
  "smoking", "smoke", "cigarette", "cigarettes", "vape", "vaping", "alcohol", "alcoholic",
  "beer", "wine", "whiskey", "whisky", "vodka", "liquor", "cocktail", "drunk", "hangover",
  "bottle", "bottles", "addict", "addiction", "overdose",
  // disturbing scenes
  "blood", "bloody", "death", "dead", "funeral", "grave", "cemetery", "suicide", "self-harm",
  "gun", "weapon", "violence", "violent", "abuse", "prison", "jail", "handcuffs", "police",
  "protest", "news", "newspaper",
  // logos, signage, centers, brands
  "logo", "logos", "sign", "signs", "signage", "signboard", "billboard", "storefront", "brand",
  "trademark", "rehab", "rehabilitation", "treatment center", "treatment centre",
  // The Hills (never)
  "the hills", "hills rehab", "chiang mai",
];

const BLOCK_RE = new RegExp(
  `(?:^|[^a-z0-9])(?:${IMAGE_BLOCKLIST.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")})(?=$|[^a-z0-9])`,
  "i",
);

/** True when the text mentions anything on the image blocklist. */
export function isBlockedImageText(text: string | null | undefined): boolean {
  if (!text) return false;
  return BLOCK_RE.test(text);
}

// Generic, safe visual scenes. Used when Claude's queries are blocked or
// return nothing.
export const SAFE_IMAGE_QUERIES: Record<string, string[]> = {
  default: [
    "calm sea horizon",
    "forest path morning light",
    "open notebook on wooden table",
    "family walking on beach from behind",
    "sunrise over mountains",
    "two people holding hands",
    "quiet garden bench",
    "hands holding warm cup",
  ],
  "international-treatment": ["tropical beach calm water", "mountain landscape mist", "palm trees sunset", "airplane window clouds"],
  "practical-guides": ["open notebook on wooden table", "planner and pen on desk", "packed suitcase", "laptop and coffee on table"],
  "family-support": ["family walking on beach from behind", "two people holding hands", "parent and child walking in park from behind"],
  "family-recognition": ["empty kitchen table morning light", "rainy window", "two coffee cups on table"],
  "family-decision": ["two people holding hands", "path through forest", "open notebook on wooden table"],
  "family-during-after": ["family walking on beach from behind", "sunrise over sea", "garden in bloom"],
  "recovery-guides": ["sunrise over mountains", "forest path morning light", "running shoes on trail"],
  "mental-health": ["calm lake reflection", "quiet garden bench", "sunlight through trees"],
};

/** Claude's queries that pass the blocklist, then the safe generic scenes. */
export function safeImageQueries(claudeQueries: string[], category: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (q: string) => {
    const k = q.trim().toLowerCase();
    if (!k || seen.has(k) || isBlockedImageText(k)) return;
    seen.add(k);
    out.push(q.trim());
  };
  for (const q of claudeQueries.slice(0, 5)) if (typeof q === "string") push(q);
  for (const q of SAFE_IMAGE_QUERIES[category] ?? []) push(q);
  for (const q of SAFE_IMAGE_QUERIES.default) push(q);
  return out;
}

/** Strip characters that break markdown image/link syntax. */
export function markdownSafe(s: string | null | undefined, fallback: string, max = 120): string {
  const cleaned = (s || "")
    .replace(/[[\]()\n\r"*_`<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return cleaned || fallback;
}

function photoText(p: Record<string, unknown>): string {
  const tags = Array.isArray(p.tags)
    ? (p.tags as Array<Record<string, unknown>>).map((t) => String(t?.title ?? "")).join(" ")
    : "";
  return [p.description, p.alt_description, tags].filter(Boolean).join(" | ");
}

/** Map one Unsplash search result to an ArticlePhoto, or null if unusable/blocked. */
export function toArticlePhoto(raw: unknown, query: string): ArticlePhoto | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  // Unsplash+ (premium) and sponsored photos are not free under the Unsplash License.
  if (p.premium === true || p.plus === true || p.sponsorship) return null;
  if (isBlockedImageText(photoText(p))) return null;
  const urls = p.urls as Record<string, string> | undefined;
  const user = p.user as Record<string, unknown> | undefined;
  const links = p.links as Record<string, string> | undefined;
  const url = urls?.regular;
  const id = typeof p.id === "string" ? p.id : null;
  const username = typeof user?.username === "string" ? user.username : null;
  if (!url || !id || !username || !/^https:\/\/images\.unsplash\.com\//.test(url)) return null;
  const altRaw = (p.alt_description as string) || (p.description as string) || query;
  const alt = markdownSafe(altRaw.charAt(0).toUpperCase() + altRaw.slice(1), query);
  return {
    id,
    url,
    alt,
    photographerName: markdownSafe((user?.name as string) || username, username, 80),
    photographerUrl: `https://unsplash.com/@${encodeURIComponent(username)}?${UTM}`,
    photoPageUrl: links?.html ? `${links.html}?${UTM}` : `https://unsplash.com/photos/${encodeURIComponent(id)}?${UTM}`,
    downloadLocation: links?.download_location ?? null,
    query,
  };
}

/** Photo ID used for de-duplication across articles. */
export function unsplashPhotoKey(url: string): string {
  const m = url.match(/images\.unsplash\.com\/photo-([^?/]+)/);
  return m ? m[1] : url;
}

/** Search Unsplash (one request) and return up to `count` safe, unused photos. */
export async function searchUnsplashPhotos(
  query: string,
  count: number,
  used: Set<string>,
  opts: { accessKey: string; fetchImpl?: FetchLike },
): Promise<ArticlePhoto[]> {
  const f = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const out: ArticlePhoto[] = [];
  try {
    const res = await f(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&orientation=landscape&content_filter=high&per_page=20&page=1`,
      { headers: { Authorization: `Client-ID ${opts.accessKey}`, "Accept-Version": "v1" } },
    );
    if (!res.ok) return out;
    const data = (await res.json()) as { results?: unknown[] };
    for (const raw of data.results ?? []) {
      if (out.length >= count) break;
      const photo = toArticlePhoto(raw, query);
      if (!photo) continue;
      const key = unsplashPhotoKey(photo.url);
      if (used.has(key) || used.has(photo.id)) continue;
      used.add(key);
      used.add(photo.id);
      out.push(photo);
    }
  } catch {
    // network error → caller falls back to the next query
  }
  return out;
}

/** Unsplash API guideline: trigger a download event when a photo is used. */
export async function trackUnsplashDownload(
  photo: ArticlePhoto,
  opts: { accessKey: string; fetchImpl?: FetchLike },
): Promise<boolean> {
  if (!photo.downloadLocation || !/^https:\/\/api\.unsplash\.com\//.test(photo.downloadLocation)) return false;
  const f = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  try {
    const res = await f(photo.downloadLocation, { headers: { Authorization: `Client-ID ${opts.accessKey}`, "Accept-Version": "v1" } });
    return res.ok;
  } catch {
    return false;
  }
}

/** "Photo by <name> on Unsplash" with the UTM links Unsplash requires. */
export function unsplashCredit(photo: ArticlePhoto, prefix = "Photo"): string {
  return `*${prefix} by [${photo.photographerName}](${photo.photographerUrl}) on [Unsplash](https://unsplash.com/?${UTM})*`;
}

/** Inline image block: image line + credit line (both skipped by the auto-linker). */
export function inlineImageBlock(photo: ArticlePhoto): string {
  return `![${photo.alt}](${photo.url})\n${unsplashCredit(photo)}`;
}

/** Cover: the `![featured](url "alt")` marker the blog renderer extracts, plus its credit. */
export function coverImageBlock(photo: ArticlePhoto): string {
  return `![featured](${photo.url} "${photo.alt}")\n\n${unsplashCredit(photo, "Cover photo")}`;
}

/** Inline images required: 1, or 2 for long articles (> ~1,200 words). */
export function requiredInlineImages(wordCount: number): number {
  return wordCount > 1200 ? 2 : 1;
}

const FAQ_HEADING = /^##\s+(?:Frequently\s+Asked\s+Questions|FAQs?)\s*$/im;

/**
 * Put inline image blocks into the article. Uses {{IMAGE_n}} placeholders
 * first; if there are fewer usable placeholders than blocks, inserts the rest
 * before H2 headings (spread out, never in the opening or the FAQ section, so
 * FAQ JSON-LD stays clean). Leftover placeholders are removed.
 */
export function placeInlineImages(content: string, blocks: string[]): { content: string; placed: number } {
  let text = content;
  let placed = 0;
  const faqIdx = () => {
    const m = FAQ_HEADING.exec(text);
    return m ? m.index : Infinity;
  };
  for (let i = 1; i <= 6; i++) {
    const ph = `{{IMAGE_${i}}}`;
    while (text.includes(ph)) {
      const at = text.indexOf(ph);
      if (placed < blocks.length && at < faqIdx()) {
        text = text.slice(0, at) + `\n${blocks[placed]}\n` + text.slice(at + ph.length);
        placed++;
      } else {
        text = text.slice(0, at) + text.slice(at + ph.length);
      }
    }
  }
  if (placed < blocks.length) {
    const limit = faqIdx();
    const h2: number[] = [];
    const re = /^## /gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) if (m.index > 0 && m.index < limit) h2.push(m.index);
    // Skip the first H2 (keeps the intro clean) when there are enough headings.
    const slots = h2.length > blocks.length - placed ? h2.slice(1) : h2;
    const need = Math.min(blocks.length - placed, slots.length);
    const chosen: number[] = [];
    for (let k = 0; k < need; k++) chosen.push(slots[Math.floor((k * slots.length) / need)]);
    // Insert from the end so earlier offsets stay valid.
    const toInsert = chosen.map((pos, k) => ({ pos, block: blocks[placed + k] })).reverse();
    for (const { pos, block } of toInsert) {
      text = text.slice(0, pos) + `${block}\n\n` + text.slice(pos);
    }
    placed += need;
  }
  return { content: text.replace(/\n{3,}/g, "\n\n"), placed };
}

export interface ImageReadiness {
  ready: boolean;
  issues: string[];
}

/** A draft without a cover or without the required inline images is not ready. */
export function imageReadiness(opts: { hasCover: boolean; inlinePlaced: number; inlineRequired: number }): ImageReadiness {
  const issues: string[] = [];
  if (!opts.hasCover) issues.push("missing images: no cover image");
  if (opts.inlinePlaced < opts.inlineRequired) {
    issues.push(`missing images: ${opts.inlinePlaced}/${opts.inlineRequired} inline image(s)`);
  }
  return { ready: issues.length === 0, issues };
}

/**
 * Find the cover + inline photos for an article. Tries each safe query in
 * order (one Unsplash request each, capped) until it has 1 cover + `inlineTarget`.
 */
export async function collectArticlePhotos(opts: {
  queries: string[];
  inlineTarget: number;
  used: Set<string>;
  accessKey: string | null | undefined;
  fetchImpl?: FetchLike;
  maxRequests?: number;
}): Promise<{ cover: ArticlePhoto | null; inline: ArticlePhoto[] }> {
  if (!opts.accessKey) return { cover: null, inline: [] };
  const want = 1 + opts.inlineTarget;
  const photos: ArticlePhoto[] = [];
  let requests = 0;
  for (const q of opts.queries) {
    if (photos.length >= want || requests >= (opts.maxRequests ?? 8)) break;
    requests++;
    const found = await searchUnsplashPhotos(q, 1, opts.used, { accessKey: opts.accessKey, fetchImpl: opts.fetchImpl });
    photos.push(...found);
  }
  return { cover: photos[0] ?? null, inline: photos.slice(1) };
}
