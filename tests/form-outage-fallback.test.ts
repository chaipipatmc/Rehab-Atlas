import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DRAFT_TTL_MS,
  classifySubmit,
  clearDraft,
  loadDraft,
  saveDraft,
} from "@/lib/submit-fallback";
import {
  isUnavailableError,
  serviceUnavailableResponse,
} from "@/lib/supabase/unavailable-response";

// When Supabase is down the assessment / inquiry forms must say so clearly
// and keep the visitor's answers on their own device for a retry.

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("classifySubmit", () => {
  it("treats a thrown fetch and gateway statuses as 'unavailable' (retry later)", () => {
    expect(classifySubmit(null)).toBe("unavailable");
    for (const s of [502, 503, 504, 522]) expect(classifySubmit(s)).toBe("unavailable");
  });
  it("keeps validation / rate-limit / server bugs as 'rejected'", () => {
    for (const s of [400, 403, 429, 500]) expect(classifySubmit(s)).toBe("rejected");
  });
  it("2xx is ok", () => {
    expect(classifySubmit(200)).toBe("ok");
  });
});

describe("on-device draft", () => {
  it("round-trips, expires after 24h, and clears", () => {
    const st = memoryStorage();
    const t0 = 1_000_000;
    expect(saveDraft(st, "k", { name: "A" }, t0)).toBe(true);
    expect(loadDraft<{ name: string }>(st, "k", t0 + 1000)?.payload.name).toBe("A");
    expect(loadDraft(st, "k", t0 + DRAFT_TTL_MS + 1)).toBeNull();
    expect(st.map.has("k")).toBe(false); // expired draft removed
    saveDraft(st, "k", { name: "B" }, t0);
    clearDraft(st, "k");
    expect(loadDraft(st, "k", t0)).toBeNull();
  });
  it("never throws when storage is missing or blocked", () => {
    expect(saveDraft(null, "k", {})).toBe(false);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    expect(saveDraft(blocked, "k", {})).toBe(false);
    expect(loadDraft(blocked, "k")).toBeNull();
  });
});

describe("serviceUnavailableResponse", () => {
  it("is a 503 with a stable code and Retry-After", async () => {
    const res = serviceUnavailableResponse();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("120");
    const body = await res.json();
    expect(body.code).toBe("service_unavailable");
    expect(body.retryable).toBe(true);
  });
  it("recognises transport errors but not code bugs", () => {
    expect(isUnavailableError(new DOMException("t", "TimeoutError"))).toBe(true);
    expect(isUnavailableError(new TypeError("fetch failed"))).toBe(true);
    expect(isUnavailableError(new TypeError("x is not a function"))).toBe(false);
    expect(isUnavailableError(new Error("boom"))).toBe(false);
  });
});

// /api/leads with the database down → 503 (not a generic 500).
const insert = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ insert }) }),
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ success: true }),
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/lib/csrf", () => ({ validateOrigin: () => null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@/lib/email/send", () => ({ sendAdminNotification: vi.fn(async () => {}) }));

const LEAD = {
  name: "Test Visitor",
  email: "visitor@example.com",
  concern: "Looking for help for a family member",
  consent: true,
  request_call: false,
};

function leadRequest() {
  return new Request("https://rehab-atlas.com/api/leads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(LEAD),
  });
}

describe("POST /api/leads during an outage", () => {
  beforeEach(() => {
    insert.mockReset();
    // The route logs the failure; vitest's console capture chokes on a logged
    // DOMException, so keep the expected error logs out of the reporter.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("answers 503 service_unavailable when the insert gets no answer (status 0)", async () => {
    insert.mockResolvedValue({ status: 0, error: { message: "AbortError: timeout" } });
    const { POST } = await import("@/app/api/leads/route");
    const res = await POST(leadRequest());
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("service_unavailable");
  });

  it("answers 503 when the insert throws a timeout", async () => {
    insert.mockImplementation(async () => {
      throw new DOMException("deadline", "TimeoutError");
    });
    const { POST } = await import("@/app/api/leads/route");
    const res = await POST(leadRequest());
    expect(res.status).toBe(503);
  });

  it("keeps 500 for a real insert error (not an outage)", async () => {
    insert.mockResolvedValue({ status: 400, error: { message: "bad column" } });
    const { POST } = await import("@/app/api/leads/route");
    const res = await POST(leadRequest());
    expect(res.status).toBe(500);
  });

  it("succeeds when the insert works", async () => {
    insert.mockResolvedValue({ status: 201, error: null });
    const { POST } = await import("@/app/api/leads/route");
    const res = await POST(leadRequest());
    expect(res.status).toBe(200);
  });
});
