import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));

const {
  SupabaseUnavailableError,
  fetchWithTimeout,
  isBuildSupabaseDown,
  isUnavailableStatus,
  resetBuildCircuit,
  throwIfUnavailable,
} = await import("@/lib/supabase/timeout");
const { allowBuildFallback, withBuildFallback } = await import("@/lib/supabase/build-fallback");

const BUILD = "phase-production-build";
const RUNTIME = "phase-production-server";

afterEach(() => {
  resetBuildCircuit();
  vi.restoreAllMocks();
});

describe("isUnavailableStatus", () => {
  it("covers transport and gateway failures only", () => {
    for (const s of [0, 502, 503, 504, 520, 522, 530]) expect(isUnavailableStatus(s)).toBe(true);
    for (const s of [200, 201, 400, 401, 404, 406, 500, undefined]) expect(isUnavailableStatus(s)).toBe(false);
  });

  it("throwIfUnavailable throws on a gateway 504 (would otherwise cache a 404)", () => {
    expect(() => throwIfUnavailable({ status: 504, error: { message: "x" } }, "t")).toThrow(SupabaseUnavailableError);
    expect(() => throwIfUnavailable({ status: 200 }, "t")).not.toThrow();
  });
});

describe("build circuit breaker", () => {
  it("after one failure during build, later calls fail at once without fetching", async () => {
    const failing = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const f = fetchWithTimeout(1_000, failing, BUILD);
    await expect(f("https://x.invalid/a")).rejects.toThrow();
    expect(isBuildSupabaseDown()).toBe(true);
    await expect(f("https://x.invalid/b")).rejects.toThrow(/earlier in this build/);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("trips on a gateway 522 response during build", async () => {
    const gw: typeof fetch = async () => new Response("", { status: 522 });
    const res = await fetchWithTimeout(1_000, gw, BUILD)("https://x.invalid/");
    expect(res.status).toBe(522);
    expect(isBuildSupabaseDown()).toBe(true);
  });

  it("never trips outside the build", async () => {
    const failing: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const ok = vi.fn<typeof fetch>(async () => new Response("ok"));
    await expect(fetchWithTimeout(1_000, failing, RUNTIME)("https://x.invalid/")).rejects.toThrow();
    expect(isBuildSupabaseDown()).toBe(false);
    await fetchWithTimeout(1_000, ok, RUNTIME)("https://x.invalid/");
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("does not trip when the caller aborted on purpose", async () => {
    const hanging: typeof fetch = (_i, init) =>
      new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const ctrl = new AbortController();
    const p = fetchWithTimeout(10_000, hanging, BUILD)("https://x.invalid/", { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toThrow();
    expect(isBuildSupabaseDown()).toBe(false);
  });
});

describe("allowBuildFallback", () => {
  it("allows an empty render only during the build", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(allowBuildFallback("home", BUILD)).resolves.toBe(true);
    await expect(allowBuildFallback("home", RUNTIME)).resolves.toBe(false);
    await expect(allowBuildFallback("home", undefined)).resolves.toBe(false);
  });
});

describe("withBuildFallback (static /centers and /blog)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const down = async (): Promise<number[]> => {
    throw new SupabaseUnavailableError("t");
  };

  it("returns the empty value on an outage during the build", async () => {
    vi.stubEnv("NEXT_PHASE", BUILD);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(withBuildFallback(down, [], "t")).resolves.toEqual([]);
  });

  it("rethrows at runtime so ISR keeps the last good copy", async () => {
    vi.stubEnv("NEXT_PHASE", RUNTIME);
    await expect(withBuildFallback(down, [], "t")).rejects.toBeInstanceOf(SupabaseUnavailableError);
  });

  it("rethrows other errors even during the build", async () => {
    vi.stubEnv("NEXT_PHASE", BUILD);
    const boom = async (): Promise<number[]> => {
      throw new Error("bug");
    };
    await expect(withBuildFallback(boom, [], "t")).rejects.toThrow("bug");
  });

  it("passes data through when Supabase answers", async () => {
    vi.stubEnv("NEXT_PHASE", BUILD);
    await expect(withBuildFallback(async () => [1, 2], [], "t")).resolves.toEqual([1, 2]);
  });
});
