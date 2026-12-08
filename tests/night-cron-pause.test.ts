import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  NIGHT_PAUSED_CRON,
  NIGHT_PAUSED_CRON_PATHS,
  activeMinutesBetween,
} from "@/lib/agents/cron-schedule";
import { TRACKED_EVENTS } from "@/lib/pageview";

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const vercel = JSON.parse(readFileSync(root("vercel.json"), "utf8")) as {
  crons: Array<{ path: string; schedule: string }>;
};

describe("vercel.json night pause (P2, 2026-12-08)", () => {
  it("runs the 30-minute agents only outside 16:00–22:00 UTC", () => {
    for (const path of NIGHT_PAUSED_CRON_PATHS) {
      const cron = vercel.crons.find((c) => c.path === path);
      expect(cron?.schedule, path).toBe(NIGHT_PAUSED_CRON);
    }
  });

  it("leaves no every-30-minute cron running all night", () => {
    expect(vercel.crons.filter((c) => c.schedule.startsWith("*/"))).toEqual([]);
  });
});

const at = (iso: string) => Date.parse(iso);

describe("activeMinutesBetween", () => {
  it("counts plain daytime gaps normally", () => {
    expect(activeMinutesBetween(at("2026-12-08T10:00:00Z"), at("2026-12-08T10:30:00Z"))).toBe(30);
  });
  it("skips the pause: last run 15:30, checked at 22:00 → 30 active minutes", () => {
    expect(activeMinutesBetween(at("2026-12-08T15:30:00Z"), at("2026-12-08T22:00:00Z"))).toBe(30);
  });
  it("still sees a real stall across the pause", () => {
    // last run 12:00, checked 23:00 next to the pause: 4h before + 1h after
    expect(activeMinutesBetween(at("2026-12-08T12:00:00Z"), at("2026-12-08T23:00:00Z"))).toBe(300);
  });
  it("handles multi-day gaps (18 active hours per day)", () => {
    expect(activeMinutesBetween(at("2026-12-06T00:00:00Z"), at("2026-12-08T00:00:00Z"))).toBe(
      2 * 18 * 60
    );
  });
  it("returns 0 for inverted ranges", () => {
    expect(activeMinutesBetween(at("2026-12-08T10:00:00Z"), at("2026-12-08T09:00:00Z"))).toBe(0);
  });
});

describe("site_events migration covers every tracked event", () => {
  it("032 CHECK lists all TRACKED_EVENTS", () => {
    const sql = readFileSync(root("supabase/migrations/032_site_events_more_events.sql"), "utf8");
    const addCheck = sql.slice(sql.lastIndexOf("ADD CONSTRAINT"));
    for (const e of TRACKED_EVENTS) expect(addCheck).toContain(`'${e}'`);
  });
});
