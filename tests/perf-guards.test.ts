import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BLOG_SEARCH_PATH,
  CENTERS_SEARCH_PATH,
  CENTER_FILTER_KEYS,
  listingRewrites,
} from "../src/lib/listing-rewrites";
import { articleImageSources } from "../src/lib/images";

// Guards for the 2026-12-11 performance audit:
// - deploys prerendered hundreds of pages against Supabase and saturated the DB
// - /centers and /blog were rendered per request (searchParams) and never cached
// - the header queried Supabase from every visitor's browser on every page
// - article images were full-size Unsplash JPEGs

const ROOT = process.cwd();
const APP = join(ROOT, "src", "app");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

describe("build does not prerender DB-backed dynamic pages", () => {
  // Static lists that need no DB call to compute their params.
  const ALLOWED_NON_EMPTY = new Set(["rehab/[condition]/page.tsx"]);
  const pages = walk(APP).filter((f) => f.endsWith(`${sep}page.tsx`));

  it.each(
    pages
      .filter((f) => readFileSync(f, "utf8").includes("function generateStaticParams"))
      .map((f) => [relative(APP, f).split(sep).join("/"), f]),
  )("%s generateStaticParams returns [] (ISR on first request)", (rel, file) => {
    if (ALLOWED_NON_EMPTY.has(rel)) return;
    const src = readFileSync(file, "utf8");
    const body = src.slice(src.indexOf("function generateStaticParams"));
    const fn = body.slice(0, body.indexOf("\n}\n") + 2);
    expect(fn.replace(/\s+/g, " ")).toMatch(/\{ return \[\]; \}$/);
    expect(fn).not.toMatch(/await|\.from\(/);
  });

  it("caps static generation concurrency in next.config.ts", () => {
    const cfg = read("next.config.ts");
    expect(cfg).toMatch(/cpus:\s*\d/);
    expect(cfg).toMatch(/staticGenerationMaxConcurrency:\s*\d/);
  });
});

describe("/centers and /blog stay static; filters go to *-search routes", () => {
  it.each([["src/app/centers/page.tsx"], ["src/app/blog/page.tsx"]])(
    "%s does not read searchParams and exports revalidate",
    (p) => {
      const src = read(p);
      expect(src).not.toMatch(/searchParams/);
      expect(src).toMatch(/export const revalidate\s*=/);
    },
  );

  it("rewrites every centers filter key and page to /centers-search", () => {
    const rules = listingRewrites().filter((r) => r.source === "/centers");
    const keys = rules.map((r) => r.has[0].key).sort();
    expect(keys).toEqual([...CENTER_FILTER_KEYS, "page"].sort());
    for (const r of rules) expect(r.destination).toBe(CENTERS_SEARCH_PATH);
  });

  it("rewrites blog tag and page to /blog-search", () => {
    const rules = listingRewrites().filter((r) => r.source === "/blog");
    expect(rules.map((r) => r.has[0].key).sort()).toEqual(["page", "tag"]);
    for (const r of rules) expect(r.destination).toBe(BLOG_SEARCH_PATH);
  });

  it("registers the rewrites as beforeFiles (so they beat the static page)", () => {
    expect(read("next.config.ts")).toMatch(/beforeFiles:\s*listingRewrites\(\)/);
  });

  it("keeps the internal search routes out of robots", () => {
    const robots = read("src/app/robots.ts");
    expect(robots).toContain(`"${CENTERS_SEARCH_PATH}"`);
    expect(robots).toContain(`"${BLOG_SEARCH_PATH}"`);
  });
});

describe("header does not query Supabase from the browser for countries", () => {
  it("has no centers query in header.tsx", () => {
    expect(read("src/components/layout/header.tsx")).not.toMatch(/\.from\(\s*["']centers["']/);
  });

  it("root layout passes server-cached countries to the header", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toMatch(/getNavCountries\(\)/);
    expect(layout).toMatch(/<Header countries=\{navCountries\} \/>/);
  });
});

describe("fonts", () => {
  it("loads at most 3 Noto Serif weights", () => {
    const layout = read("src/app/layout.tsx");
    const m = layout.match(/Noto_Serif\(\{[\s\S]*?weight:\s*\[([^\]]*)\]/);
    expect(m).not.toBeNull();
    const weights = m![1].split(",").map((s) => s.trim()).filter(Boolean);
    expect(weights.length).toBeLessThanOrEqual(3);
  });
});

describe("articleImageSources", () => {
  it("sizes Unsplash URLs and adds a srcset", () => {
    const r = articleImageSources(
      "https://images.unsplash.com/photo-123?ixid=abc&w=1080&h=720&q=80",
    );
    const src = new URL(r.src);
    expect(src.searchParams.get("w")).toBe("800");
    expect(src.searchParams.get("auto")).toBe("format");
    expect(src.searchParams.get("h")).toBeNull();
    expect(src.searchParams.get("ixid")).toBe("abc");
    expect(r.srcSet?.split(", ").length).toBe(3);
    expect(r.srcSet).toMatch(/w=480.* 480w/);
    expect(r.sizes).toBeTruthy();
  });

  it("leaves other hosts and bad URLs untouched", () => {
    expect(articleImageSources("https://example.com/a.jpg")).toEqual({ src: "https://example.com/a.jpg" });
    expect(articleImageSources("not a url")).toEqual({ src: "not a url" });
    expect(articleImageSources(undefined)).toEqual({ src: "" });
    expect(articleImageSources("http://images.unsplash.com/x")).toEqual({ src: "http://images.unsplash.com/x" });
  });
});
