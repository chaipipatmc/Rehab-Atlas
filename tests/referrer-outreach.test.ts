/**
 * Referrer outreach queue (CEO brief A, 2026-12-08; board "3 yes").
 * - An approved referrer task sends exactly one email, to one recipient: the
 *   partner's own address, only through the outreach policy.
 * - Opted-out partner / daily cap reached / switch off → 409, nothing sent.
 * - No valid action token (and no admin session) → cannot act.
 * - Center outreach_pipeline is never read or changed.
 * - referrer_outreach can never be bulk-approved.
 * - An opt-out reply marks the partner [opted_out].
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
interface Op {
  table: string;
  op: "select" | "insert" | "update";
  payload?: unknown;
  filters: Record<string, unknown>;
}

const db: {
  ops: Op[];
  settings: Record<string, string>;
  partner: Row | null;
  partnerError: boolean;
  loggedCount: number;
  tasks: Row[];
} = { ops: [], settings: {}, partner: null, partnerError: false, loggedCount: 0, tasks: [] };

function from(table: string) {
  const op: Op = { table, op: "select", filters: {} };
  db.ops.push(op);
  const result = () => {
    if (table === "site_settings") {
      const key = String(op.filters.key);
      return { data: key in db.settings ? { value: db.settings[key] } : null, error: null };
    }
    if (table === "referral_partners" && op.op === "select") {
      if (db.partnerError) return { data: null, error: { message: "boom" } };
      return { data: db.partner, error: null };
    }
    if (table === "agent_tasks" && op.op === "select") {
      return { data: db.tasks.find((t) => t.id === op.filters.id) ?? null, error: null };
    }
    return { data: null, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    insert: (payload: unknown) => {
      op.op = "insert";
      op.payload = payload;
      return q;
    },
    update: (payload: unknown) => {
      op.op = "update";
      op.payload = payload;
      return q;
    },
    eq: (k: string, v: unknown) => {
      op.filters[k] = v;
      return q;
    },
    in: (k: string, v: unknown) => {
      op.filters[k] = v;
      return q;
    },
    not: () => q,
    gte: () => q,
    limit: () => q,
    order: () => q,
    maybeSingle: async () => result(),
    single: async () => result(),
    then: (resolve: (v: unknown) => void) =>
      resolve(table === "outreach_emails" && op.op === "select" ? { count: db.loggedCount, error: null } : result()),
  };
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/agents/outreach/gmail", () => ({
  sendEmail: vi.fn(async () => ({ messageId: "m-1", threadId: "thread-1" })),
  getDailySendCount: vi.fn(async () => 0),
  getLatestInboundReply: vi.fn(async () => null),
}));
vi.mock("@/lib/agents/base", () => ({
  logAgentAction: vi.fn(async () => {}),
  createAgentTask: vi.fn(async () => null),
  updateTaskStatus: vi.fn(async () => {}),
  findTaskByShortCode: vi.fn(async (code: string) => db.tasks.find((t) => t.action_token === code) ?? null),
  validateActionToken: vi.fn(() => null),
  getAppUrl: () => "https://rehab-atlas.test",
}));
vi.mock("@/lib/csrf", () => ({ validateOrigin: () => null }));
vi.mock("@/lib/email/send", () => ({ sendLeadForwardEmail: vi.fn() }));
vi.mock("@/lib/agents/notify", () => ({ sendEditRequestStatusEmail: vi.fn() }));
vi.mock("@/lib/agents/outreach/research", () => ({ sendApprovedOutreach: vi.fn() }));
vi.mock("@/lib/agents/outreach/agreement", () => ({ sendApprovedAgreement: vi.fn() }));
vi.mock("@/lib/agents/outreach/followup", () => ({ sendApprovedFollowUp: vi.fn() }));
vi.mock("@/lib/agents/outreach/activation", () => ({ sendApprovedActivationEmail: vi.fn() }));
vi.mock("@/lib/agents/follow-up", () => ({ sendApprovedFollowUpEmail: vi.fn(), abandonFollowUp: vi.fn() }));
vi.mock("@/lib/seo/indexnow", () => ({ pingIndexNow: vi.fn() }));
vi.mock("@/lib/edit-requests", () => ({ applyEditRequestChanges: vi.fn() }));

const gmail = await import("@/lib/agents/outreach/gmail");
const base = await import("@/lib/agents/base");
const referrer = await import("@/lib/agents/outreach/referrer");
const { OutreachBlockedError, OPTED_OUT_MARKER } = await import("@/lib/agents/outreach/policy");
const { isBulkApprovable, BULK_APPROVE_TYPES } = await import("@/lib/agents/bulk-policy");
const route = await import("@/app/api/agents/action/route");

const sendEmail = vi.mocked(gmail.sendEmail);
const getDailySendCount = vi.mocked(gmail.getDailySendCount);

const PARTNER_ID = "11111111-2222-4333-8444-555555555555";
const TASK_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const DRAFT = { to_email: "hello@counselling-example.org", subject: "A free resource", body_text: "Hi there" };

function partner(overrides: Row = {}): Row {
  return {
    id: PARTNER_ID,
    org_name: "Example Counselling",
    email: "hello@counselling-example.org",
    status: "queued",
    notes: null,
    source_url: "https://counselling-example.org",
    thread_id: null,
    last_contacted_at: null,
    replied_at: null,
    ...overrides,
  };
}

function task(overrides: Row = {}): Row {
  return {
    id: TASK_ID,
    agent_type: "referrer_outreach",
    entity_type: "referral_partner",
    entity_id: PARTNER_ID,
    status: "awaiting_owner",
    owner_decision: null,
    action_token: "SHORTCODE123",
    token_expires: new Date(Date.now() + 3600_000).toISOString(),
    checklist: { ...DRAFT },
    ...overrides,
  };
}

function formPost(token: string, decision = "approved") {
  const body = new URLSearchParams({ token, decision });
  return new Request("https://rehab-atlas.test/api/agents/action", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
}

const touchedPipeline = () => db.ops.some((o) => o.table === "outreach_pipeline");
const outboundLogs = () =>
  db.ops.filter((o) => o.table === "outreach_emails" && o.op === "insert" && (o.payload as Row).direction === "outbound");

beforeEach(() => {
  db.ops = [];
  db.settings = { agent_referrer_outreach_enabled: "true" };
  db.partner = partner();
  db.partnerError = false;
  db.loggedCount = 0;
  db.tasks = [task()];
  sendEmail.mockClear();
  getDailySendCount.mockReset();
  getDailySendCount.mockResolvedValue(0);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("parseSingleRecipient", () => {
  it("accepts exactly one address", () => {
    expect(referrer.parseSingleRecipient("Hello <Hello@Example.org>")).toBe("hello@example.org");
    expect(referrer.parseSingleRecipient("a@b.co")).toBe("a@b.co");
  });
  it("rejects several recipients or junk", () => {
    for (const v of ["a@b.co, c@d.co", "a@b.co; c@d.co", "<a@b.co> <c@d.co>", "not-an-email", "", null]) {
      expect(referrer.parseSingleRecipient(v)).toBeNull();
    }
  });
});

describe("sendApprovedReferrerEmail", () => {
  it("sends exactly one email to the partner's single address and logs it with referral_partner_id", async () => {
    await referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe("hello@counselling-example.org");
    const logs = outboundLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].payload).toMatchObject({ pipeline_id: null, referral_partner_id: PARTNER_ID, email_type: "initial_outreach" });
    const upd = db.ops.find((o) => o.table === "referral_partners" && o.op === "update");
    expect(upd?.payload).toMatchObject({ status: "contacted", thread_id: "thread-1" });
    expect(touchedPipeline()).toBe(false);
  });

  it("refuses a draft with several recipients or a different address", async () => {
    for (const to of ["hello@counselling-example.org, other@x.org", "someone-else@x.org"]) {
      await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, { ...DRAFT, to_email: to })).rejects.toBeInstanceOf(
        OutreachBlockedError
      );
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("opted-out partner (status or [opted_out] note) → blocked, nothing sent", async () => {
    for (const p of [partner({ status: "opted_out" }), partner({ notes: `${OPTED_OUT_MARKER} 2026-12-08` })]) {
      db.partner = p;
      await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT)).rejects.toBeInstanceOf(OutreachBlockedError);
    }
    expect(sendEmail).not.toHaveBeenCalled();
    expect(outboundLogs()).toHaveLength(0);
  });

  it("daily cap reached (shared with center emails) → blocked, nothing sent", async () => {
    db.loggedCount = 10;
    await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT)).rejects.toMatchObject({ scope: "global" });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("partner lookup error → fail closed", async () => {
    db.partnerError = true;
    await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT)).rejects.toBeInstanceOf(OutreachBlockedError);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("already contacted → no second email", async () => {
    db.partner = partner({ status: "contacted", last_contacted_at: "2026-12-08T01:00:00Z" });
    await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT)).rejects.toBeInstanceOf(OutreachBlockedError);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("switch off in /admin/agents → blocked, nothing sent", async () => {
    db.settings = {};
    await expect(referrer.sendApprovedReferrerEmail(PARTNER_ID, DRAFT)).rejects.toBeInstanceOf(OutreachBlockedError);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/agents/action for referrer_outreach", () => {
  it("valid short code + approve → exactly one email, center pipeline untouched", async () => {
    const res = await route.POST(formPost("SHORTCODE123"));
    expect(res.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(touchedPipeline()).toBe(false);
    expect(vi.mocked(base.updateTaskStatus)).toHaveBeenCalledWith(TASK_ID, "approved", expect.anything());
  });

  it("opted-out partner → 409 and nothing sent; task not marked approved", async () => {
    db.partner = partner({ status: "opted_out" });
    vi.mocked(base.updateTaskStatus).mockClear();
    const res = await route.POST(formPost("SHORTCODE123"));
    expect(res.status).toBe(409);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(vi.mocked(base.updateTaskStatus)).not.toHaveBeenCalled();
  });

  it("daily cap full → 409 and nothing sent", async () => {
    getDailySendCount.mockResolvedValue(10);
    const res = await route.POST(formPost("SHORTCODE123"));
    expect(res.status).toBe(409);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("no valid action token → cannot act", async () => {
    for (const token of ["WRONGCODE999", TASK_ID]) {
      const res = await route.POST(formPost(token));
      expect([401, 410]).toContain(res.status);
    }
    db.tasks = [task({ token_expires: new Date(Date.now() - 1000).toISOString() })];
    expect((await route.POST(formPost("SHORTCODE123"))).status).toBe(410);
    db.tasks = [task({ action_token: null, token_expires: null })];
    expect((await route.POST(formPost("SHORTCODE123"))).status).toBe(410);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("a referrer reply task never sends on approve", async () => {
    db.tasks = [task({ entity_type: "referral_partner_reply", checklist: { reply_excerpt: "hi" } })];
    const res = await route.POST(formPost("SHORTCODE123"));
    expect(res.status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("reject parks the partner and never touches the center pipeline", async () => {
    const res = await route.POST(formPost("SHORTCODE123", "rejected"));
    expect(res.status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
    const upd = db.ops.find((o) => o.table === "referral_partners" && o.op === "update");
    expect(upd?.payload).toMatchObject({ status: "declined" });
    expect(touchedPipeline()).toBe(false);
  });
});

describe("bulk approve", () => {
  it("referrer_outreach is never bulk-approvable", () => {
    expect(isBulkApprovable("referrer_outreach")).toBe(false);
    expect([...BULK_APPROVE_TYPES].sort()).toEqual(["content_admin", "outreach_research"]);
  });
});

describe("referrer replies", () => {
  const P = {
    id: PARTNER_ID,
    org_name: "Example Counselling",
    email: "hello@counselling-example.org",
    status: "contacted",
    notes: null,
    thread_id: "thread-1",
    last_contacted_at: "2026-12-08T01:00:00Z",
    replied_at: null,
  };
  const reply = (body: string) => ({ id: "r-1", from: "hello@counselling-example.org", subject: "Re: A free resource", body, date: "2026-12-08T05:00:00Z" });

  it("unsubscribe reply → status opted_out with [opted_out] note, no email sent", async () => {
    expect(await referrer.processReferrerReply(P, reply("Please unsubscribe us."))).toBe("opted_out");
    const upd = db.ops.find((o) => o.table === "referral_partners" && o.op === "update");
    expect(upd?.payload).toMatchObject({ status: "opted_out" });
    expect(String((upd?.payload as Row).notes)).toContain(OPTED_OUT_MARKER);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(touchedPipeline()).toBe(false);
  });

  it("other reply → status replied + admin-only task, no email sent", async () => {
    vi.mocked(base.createAgentTask).mockClear();
    expect(await referrer.processReferrerReply(P, reply("Thanks, tell me more."))).toBe("replied");
    expect(vi.mocked(base.createAgentTask)).toHaveBeenCalledWith(
      expect.objectContaining({ agent_type: "referrer_outreach", entity_type: "referral_partner_reply" })
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
