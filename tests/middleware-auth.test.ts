import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import {
  DEADLINE_EXCEEDED,
  gateFor,
  isTransportFailure,
  withDeadline,
} from "@/lib/supabase/middleware-guard";

// Fake Supabase client: each test sets how getUser / profiles answer.
const fake = {
  getUser: vi.fn(),
  profile: vi.fn(),
};

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: () => fake.getUser() },
    from: () => ({
      select: () => ({ eq: () => ({ single: () => fake.profile() }) }),
    }),
  }),
}));

const { middleware } = await import("@/middleware");

function req(path: string) {
  return new NextRequest(new URL(path, "https://rehab-atlas.com"));
}

const signedIn = { data: { user: { id: "u1" } }, error: null };
const signedOut = { data: { user: null }, error: null };
const authDown = {
  data: { user: null },
  error: new AuthRetryableFetchError("The operation was aborted due to timeout", 0),
};

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon";
  fake.getUser.mockReset();
  fake.profile.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("middleware-guard helpers", () => {
  it("gateFor maps admin and partner paths only", () => {
    expect(gateFor("/admin")).toBe("admin");
    expect(gateFor("/admin/agents")).toBe("admin");
    expect(gateFor("/partner/join")).toBe("partner");
    expect(gateFor("/auth/login")).toBeNull();
    expect(gateFor("/account")).toBeNull();
  });

  it("isTransportFailure tells outages from real auth answers", () => {
    expect(isTransportFailure(authDown.error)).toBe(true);
    expect(isTransportFailure({ message: "x" }, 0)).toBe(true);
    expect(isTransportFailure(new Error("Auth session missing!"))).toBe(false);
    expect(isTransportFailure(null, 200)).toBe(false);
  });

  it("withDeadline returns the marker when the promise is too slow", async () => {
    const never = new Promise<string>(() => {});
    await expect(withDeadline(never, 20)).resolves.toBe(DEADLINE_EXCEEDED);
    await expect(withDeadline(Promise.resolve("ok"), 1_000)).resolves.toBe("ok");
  });
});

describe("middleware admin gate", () => {
  it("lets an admin through", async () => {
    fake.getUser.mockResolvedValue(signedIn);
    fake.profile.mockResolvedValue({ data: { role: "admin" }, error: null, status: 200 });
    const res = await middleware(req("/admin/agents"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("sends a signed-out visitor to the login page", async () => {
    fake.getUser.mockResolvedValue(signedOut);
    const res = await middleware(req("/admin/agents"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/auth/login?redirect=%2Fadmin%2Fagents");
  });

  it("sends a non-admin home", async () => {
    fake.getUser.mockResolvedValue(signedIn);
    fake.profile.mockResolvedValue({ data: { role: "user" }, error: null, status: 200 });
    const res = await middleware(req("/admin"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/");
  });

  it("answers 503 (not a login redirect, not a pass) when auth is unreachable", async () => {
    fake.getUser.mockResolvedValue(authDown);
    const res = await middleware(req("/admin/agents"));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(fake.profile).not.toHaveBeenCalled();
  });

  it("answers 503 when the role lookup is unreachable", async () => {
    fake.getUser.mockResolvedValue(signedIn);
    fake.profile.mockResolvedValue({ data: null, error: { message: "TimeoutError" }, status: 0 });
    const res = await middleware(req("/admin"));
    expect(res.status).toBe(503);
  });

  it("answers 503 within the budget when Supabase hangs", async () => {
    vi.useFakeTimers();
    fake.getUser.mockReturnValue(new Promise(() => {}));
    const pending = middleware(req("/admin"));
    await vi.advanceTimersByTimeAsync(12_000);
    const res = await pending;
    expect(res.status).toBe(503);
  });

  it("does not block the login page when auth is unreachable", async () => {
    fake.getUser.mockResolvedValue(authDown);
    const res = await middleware(req("/auth/login"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("keeps partner gating (partner and admin allowed)", async () => {
    fake.getUser.mockResolvedValue(signedIn);
    fake.profile.mockResolvedValue({ data: { role: "partner" }, error: null, status: 200 });
    expect((await middleware(req("/partner"))).status).toBe(200);
    fake.profile.mockResolvedValue({ data: { role: "user" }, error: null, status: 200 });
    expect((await middleware(req("/partner"))).status).toBe(307);
  });
});
