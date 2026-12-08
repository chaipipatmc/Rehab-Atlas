import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Guards for two production regressions seen 2026-12-08:
// 1) Public dynamic-segment pages without generateStaticParams were rendered
//    dynamically on every request (Cache-Control: private, no-store) even though
//    they export `revalidate`.
// 2) A root app/loading.tsx wrapped every page in a streaming Suspense shell, so
//    notFound() ran after the 200 status was sent (soft 404 on unknown slugs).

const APP = join(process.cwd(), "src", "app");
const PRIVATE_SEGMENTS = new Set(["admin", "partner", "account", "api", "auth", "preview"]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const pages = walk(APP).filter((f) => f.endsWith(`${sep}page.tsx`));

function segments(file: string): string[] {
  return relative(APP, file).split(sep).slice(0, -1);
}

const publicDynamicPages = pages.filter((f) => {
  const segs = segments(f);
  return segs.some((s) => s.startsWith("[")) && !segs.some((s) => PRIVATE_SEGMENTS.has(s));
});

describe("public dynamic routes are ISR, not per-request dynamic", () => {
  it("finds the expected public dynamic routes", () => {
    const rel = publicDynamicPages.map((f) => relative(APP, f).split(sep).join("/"));
    for (const expected of [
      "centers/[slug]/page.tsx",
      "blog/[slug]/page.tsx",
      "rehab-in/[country]/page.tsx",
      "pages/[slug]/page.tsx",
    ]) {
      expect(rel).toContain(expected);
    }
  });

  it.each(publicDynamicPages.map((f) => [relative(APP, f), f]))(
    "%s exports revalidate and generateStaticParams",
    (_rel, file) => {
      const src = readFileSync(file, "utf8");
      expect(src).toMatch(/export const revalidate\s*=/);
      expect(src).toMatch(/export (async )?function generateStaticParams\s*\(/);
      expect(src).not.toMatch(/export const dynamic\s*=\s*["']force-dynamic["']/);
    },
  );
});

describe("no streaming loading shell above public pages that call notFound()", () => {
  it("has no root app/loading.tsx", () => {
    expect(existsSync(join(APP, "loading.tsx"))).toBe(false);
  });

  it("no loading.tsx sits above a public page that calls notFound()", () => {
    const loadings = walk(APP)
      .filter((f) => f.endsWith(`${sep}loading.tsx`))
      .map((f) => relative(APP, f).split(sep).slice(0, -1).join("/"));
    const offenders: string[] = [];
    for (const page of pages) {
      const segs = segments(page);
      if (segs.some((s) => PRIVATE_SEGMENTS.has(s))) continue;
      if (!/notFound\(\)/.test(readFileSync(page, "utf8"))) continue;
      const dir = segs.join("/");
      for (const l of loadings) {
        if (l === "" || dir === l || dir.startsWith(`${l}/`)) offenders.push(`${l || "(root)"} -> ${dir}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
