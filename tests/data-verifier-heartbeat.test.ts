import { beforeEach, describe, expect, it, vi } from "vitest";

const logAgentAction = vi.fn(async () => {});
vi.mock("@/lib/agents/base", () => ({ logAgentAction, createAgentTask: vi.fn() }));
vi.mock("@/lib/agents/notify", () => ({ sendAgentEmail: vi.fn(), sendLineNotify: vi.fn() }));
vi.mock("@/lib/agents/config", () => ({
  isAgentEnabled: vi.fn(async () => true),
  getAgentSettingNumber: vi.fn(async (_a: string, _k: string, d: number) => d),
}));
// pickCentersToVerify: no published center is due for a re-check.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "order"]) q[m] = () => q;
      q.limit = async () => ({ data: [], error: null, status: 200 });
      return q;
    },
  }),
}));

const { runDataVerifier } = await import("@/lib/agents/data-verifier");

beforeEach(() => logAgentAction.mockClear());

describe("runDataVerifier heartbeat", () => {
  it("logs no_centers_due when nothing needs a re-check", async () => {
    const res = await runDataVerifier();
    expect(res).toMatchObject({ enabled: true, processed: 0, flagged: 0 });
    expect(logAgentAction).toHaveBeenCalledWith(
      expect.objectContaining({ agent_type: "data_verifier", action: "no_centers_due" })
    );
  });
});
