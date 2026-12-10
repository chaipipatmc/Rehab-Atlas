import { describe, expect, it, vi } from "vitest";

const like = vi.fn();
const upsert = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        like: (col: string, pattern: string) => like(table, col, pattern),
      }),
      upsert: (row: unknown, opts: unknown) => upsert(table, row, opts),
    }),
  }),
}));

const { getAgentConfig, setAgentEnabled } = await import("@/lib/agents/config");

describe("getAgentConfig", () => {
  it("reads every toggle in one query and keeps defaults for unset keys", async () => {
    like.mockResolvedValue({
      data: [
        { key: "agent_center_admin_enabled", value: "true" },
        { key: "agent_outreach_research_enabled", value: "false" },
        { key: "agent_data_verifier_enabled", value: true },
        { key: "agent_unknown_thing_enabled", value: "true" },
      ],
      error: null,
    });
    const cfg = await getAgentConfig();
    expect(like).toHaveBeenCalledTimes(1);
    expect(like).toHaveBeenCalledWith("site_settings", "key", "agent_%_enabled");
    expect(cfg.center_admin).toBe(true);
    expect(cfg.data_verifier).toBe(true);
    expect(cfg.outreach_research).toBe(false);
    expect(cfg.content_creator).toBe(false);
    expect("unknown_thing" in cfg).toBe(false);
    expect(cfg.referrer_outreach).toBe(false); // new 2026-12-08, default off
    expect(Object.keys(cfg)).toHaveLength(18);
  });

  it("falls back to all-off defaults when the query fails", async () => {
    like.mockRejectedValue(new Error("down"));
    const cfg = await getAgentConfig();
    expect(Object.values(cfg).every((v) => v === false)).toBe(true);
  });
});

describe("setAgentEnabled", () => {
  it("upserts the toggle with a fresh updated_at", async () => {
    upsert.mockResolvedValue({ error: null });
    const before = Date.now();
    await setAgentEnabled("content_creator", true);
    expect(upsert).toHaveBeenCalledTimes(1);
    const [table, row, opts] = upsert.mock.calls[0];
    expect(table).toBe("site_settings");
    expect(opts).toEqual({ onConflict: "key" });
    expect(row.key).toBe("agent_content_creator_enabled");
    expect(row.value).toBe("true");
    const ts = Date.parse(row.updated_at);
    expect(Number.isFinite(ts)).toBe(true);
    expect(ts).toBeGreaterThanOrEqual(before - 1000);
    expect(ts).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
