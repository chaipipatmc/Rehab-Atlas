import { describe, expect, it, vi } from "vitest";
import {
  collectArticlePhotos,
  coverImageBlock,
  imageReadiness,
  inlineImageBlock,
  isBlockedImageText,
  placeInlineImages,
  requiredInlineImages,
  safeImageQueries,
  toArticlePhoto,
  trackUnsplashDownload,
  type FetchLike,
} from "@/lib/content/article-images";
import { draftRecommendation } from "@/lib/agents/content-creator";

// Mocked Unsplash results — fetch is injected, nothing hits the network.
function unsplashPhoto(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    description: null,
    alt_description: "calm sea at sunrise",
    urls: { regular: `https://images.unsplash.com/photo-${id}?w=1080` },
    user: { name: "Jane Doe", username: "janedoe" },
    links: {
      html: `https://unsplash.com/photos/${id}`,
      download_location: `https://api.unsplash.com/photos/${id}/download?ixid=abc`,
    },
    ...over,
  };
}

function mockFetch(byQuery: Record<string, unknown[]>) {
  const calls: string[] = [];
  const impl: FetchLike = vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("/download")) return { ok: true, json: async () => ({}) };
    const q = decodeURIComponent(new URL(url).searchParams.get("query") ?? "");
    return { ok: true, json: async () => ({ results: byQuery[q] ?? [] }) };
  });
  return { impl, calls };
}

const ARTICLE = [
  "Intro paragraph about families.",
  "",
  "## Section one",
  "Body one.",
  "",
  "{{IMAGE_1}}",
  "",
  "## Section two",
  "Body two.",
  "",
  "{{IMAGE_2}}",
  "",
  "## Section three",
  "Body three.",
  "",
  "{{IMAGE_3}}",
  "",
  "## Frequently Asked Questions",
  "### Is this a question?",
  "Yes, this is the answer text.",
].join("\n");

describe("inline images with alt + Unsplash credit", () => {
  it("places at least one inline image with alt text and a credit line", async () => {
    const { impl } = mockFetch({
      "forest path morning light": [unsplashPhoto("a1", { alt_description: "forest path in morning light" })],
      "calm sea horizon": [unsplashPhoto("b2")],
      "open notebook on wooden table": [unsplashPhoto("c3", { alt_description: "open notebook on a table" })],
    });
    const { cover, inline } = await collectArticlePhotos({
      queries: ["forest path morning light", "calm sea horizon", "open notebook on wooden table"],
      inlineTarget: 2,
      used: new Set(),
      accessKey: "test-key",
      fetchImpl: impl,
    });
    expect(cover?.id).toBe("a1");
    expect(inline).toHaveLength(2);

    const { content, placed } = placeInlineImages(ARTICLE, inline.map(inlineImageBlock));
    expect(placed).toBe(2);
    expect(content).not.toContain("{{IMAGE_");
    expect(content).toContain("![Calm sea at sunrise](https://images.unsplash.com/photo-b2?w=1080)");
    expect(content).toContain(
      "*Photo by [Jane Doe](https://unsplash.com/@janedoe?utm_source=rehab_atlas&utm_medium=referral) on [Unsplash](https://unsplash.com/?utm_source=rehab_atlas&utm_medium=referral)*",
    );
    // FAQ section stays free of images (FAQ JSON-LD).
    expect(content.split("## Frequently Asked Questions")[1]).not.toContain("![");

    const coverMd = coverImageBlock(cover!);
    expect(coverMd).toMatch(/^!\[featured\]\(https:\/\/images\.unsplash\.com\/photo-a1\?w=1080 "Forest path in morning light"\)/);
    expect(coverMd).toContain("*Cover photo by [Jane Doe]");
  });

  it("inserts before H2 headings when Claude left no placeholders", () => {
    const noPh = ARTICLE.replace(/\{\{IMAGE_\d\}\}/g, "");
    const photo = toArticlePhoto(unsplashPhoto("d4"), "calm sea horizon")!;
    const { content, placed } = placeInlineImages(noPh, [inlineImageBlock(photo), inlineImageBlock(photo)]);
    expect(placed).toBe(2);
    expect(content.indexOf("![")).toBeGreaterThan(content.indexOf("## Section one"));
    expect(content.split("## Frequently Asked Questions")[1]).not.toContain("![");
  });

  it("calls download_location for a used photo (API guideline)", async () => {
    const { impl, calls } = mockFetch({});
    const photo = toArticlePhoto(unsplashPhoto("e5"), "q")!;
    expect(await trackUnsplashDownload(photo, { accessKey: "test-key", fetchImpl: impl })).toBe(true);
    expect(calls).toEqual(["https://api.unsplash.com/photos/e5/download?ixid=abc"]);
  });

  it("requires 2 inline images for long articles", () => {
    expect(requiredInlineImages(900)).toBe(1);
    expect(requiredInlineImages(1600)).toBe(2);
  });
});

describe("missing images → needs_info", () => {
  it("no access key / no results → no cover, not ready, needs_info", async () => {
    const none = await collectArticlePhotos({ queries: ["calm sea horizon"], inlineTarget: 2, used: new Set(), accessKey: null });
    expect(none.cover).toBeNull();
    const { impl } = mockFetch({});
    const empty = await collectArticlePhotos({ queries: ["calm sea horizon"], inlineTarget: 2, used: new Set(), accessKey: "k", fetchImpl: impl });
    expect(empty.cover).toBeNull();
    const check = imageReadiness({ hasCover: false, inlinePlaced: 0, inlineRequired: 2 });
    expect(check.ready).toBe(false);
    expect(check.issues.join(" ")).toContain("missing images");
    expect(draftRecommendation([], check)).toBe("needs_info");
  });

  it("cover but no inline image → needs_info", () => {
    const check = imageReadiness({ hasCover: true, inlinePlaced: 0, inlineRequired: 1 });
    expect(check.issues).toEqual(["missing images: 0/1 inline image(s)"]);
    expect(draftRecommendation([], check)).toBe("needs_info");
  });

  it("cover + required inline and no claim issues → approve", () => {
    const check = imageReadiness({ hasCover: true, inlinePlaced: 2, inlineRequired: 2 });
    expect(draftRecommendation([], check)).toBe("approve");
    expect(draftRecommendation(["price/currency figure"], check)).toBe("needs_info");
  });
});

describe("image blocklist", () => {
  it("blocks distressing, drug, clinical, logo and The Hills content", () => {
    for (const t of [
      "woman crying on a bed",
      "pills spilling from a bottle",
      "syringe on a table",
      "patient in hospital bed",
      "man with head in his hands",
      "rehab center signage",
      "company logo on wall",
      "The Hills resort",
      "glass of whiskey",
      "portrait of a young man",
    ]) {
      expect(isBlockedImageText(t), t).toBe(true);
    }
    for (const t of ["calm sea horizon", "forest path morning light", "rolling green hill", "family walking toward the sea"]) {
      expect(isBlockedImageText(t), t).toBe(false);
    }
  });

  it("drops blocked Claude queries and falls back to safe scenes", () => {
    const q = safeImageQueries(["sad patient taking pills", "forest path morning light"], "family-support");
    expect(q[0]).toBe("forest path morning light");
    expect(q.some((x) => /patient|pills/.test(x))).toBe(false);
    expect(q.length).toBeGreaterThan(3);
  });

  it("skips Unsplash results whose description/alt/tags are blocked, plus Unsplash+ and sponsored", async () => {
    const { impl } = mockFetch({
      "calm sea horizon": [
        unsplashPhoto("bad1", { alt_description: "person holding pills" }),
        unsplashPhoto("bad2", { description: "Clinic logo on glass door" }),
        unsplashPhoto("bad3", { tags: [{ title: "syringe" }] }),
        unsplashPhoto("plus1", { premium: true }),
        unsplashPhoto("ad1", { sponsorship: { sponsor: {} } }),
        unsplashPhoto("ok1"),
      ],
    });
    const { cover } = await collectArticlePhotos({ queries: ["calm sea horizon"], inlineTarget: 0, used: new Set(), accessKey: "k", fetchImpl: impl });
    expect(cover?.id).toBe("ok1");
  });

  it("rejects non-Unsplash image hosts", () => {
    expect(toArticlePhoto(unsplashPhoto("x", { urls: { regular: "https://example.com/a.jpg" } }), "q")).toBeNull();
  });
});
