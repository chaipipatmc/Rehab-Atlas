import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canOptimizeImage } from "../src/lib/images";

// Center photos re-hosted under public/images/centers/ (2026-12-11: The Hills
// photos were hotlinked from the center's own website and were the /centers LCP).

describe("canOptimizeImage for self-hosted /images/ photos", () => {
  it("allows our own /images/ path (absolute https or relative)", () => {
    expect(canOptimizeImage("https://rehab-atlas.com/images/centers/the-hills/pool.webp")).toBe(true);
    expect(canOptimizeImage("/images/centers/the-hills/pool.webp")).toBe(true);
  });

  it("does not open the optimizer to other paths on our host", () => {
    expect(canOptimizeImage("https://rehab-atlas.com/api/anything")).toBe(false);
    expect(canOptimizeImage("http://rehab-atlas.com/images/x.webp")).toBe(false);
    expect(canOptimizeImage("https://thehillsrehabchiangmai.com/wp-content/uploads/x.webp")).toBe(false);
  });

  it("keeps the existing allowlist", () => {
    expect(canOptimizeImage("https://abc.supabase.co/storage/v1/object/public/center-photos/x.jpg")).toBe(true);
    expect(canOptimizeImage("https://images.unsplash.com/photo-1")).toBe(true);
  });
});

describe("self-hosted center photos stay small", () => {
  const dir = join(process.cwd(), "public", "images", "centers");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else files.push(f);
    }
  };
  walk(dir);

  it("has the re-hosted files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((f) => [f]))("%s is webp, ≤200 KB, no spaces in name", (f) => {
    expect(f.endsWith(".webp")).toBe(true);
    expect(f).not.toMatch(/\s/);
    expect(statSync(f).size).toBeLessThanOrEqual(200 * 1024);
  });
});
