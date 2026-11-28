import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SUPABASE_TIMEOUT_MS, fetchWithTimeout } from "@/lib/supabase/timeout";
import {
  DEADLINE_EXCEEDED,
  MIDDLEWARE_AUTH_BUDGET_MS,
  gateFor,
  isTransportFailure,
  unavailableResponse,
  withDeadline,
} from "@/lib/supabase/middleware-guard";

type AuthOutcome =
  | { kind: "ok"; userId: string | null; role: string | null }
  | { kind: "unavailable"; reason: string };

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  // Skip auth checks if Supabase is not configured
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl || !supabaseUrl.startsWith("http")) {
    return supabaseResponse;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: fetchWithTimeout(SUPABASE_TIMEOUT_MS.middleware) },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const pathname = request.nextUrl.pathname;
  const gate = gateFor(pathname);

  // Refresh session (+ role lookup on gated paths), bounded as a whole so a
  // stuck Supabase can never push middleware past Vercel's 25s cutoff.
  const authStep = async (): Promise<AuthOutcome> => {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error && isTransportFailure(error)) {
      return { kind: "unavailable", reason: `auth: ${error.message}` };
    }
    if (!user || !gate) {
      return { kind: "ok", userId: user?.id ?? null, role: null };
    }
    const {
      data: profile,
      error: profileError,
      status,
    } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (isTransportFailure(profileError, status)) {
      return { kind: "unavailable", reason: `profiles: ${profileError?.message ?? "status 0"}` };
    }
    return { kind: "ok", userId: user.id, role: profile?.role ?? null };
  };

  let outcome: AuthOutcome;
  try {
    const raced = await withDeadline(authStep(), MIDDLEWARE_AUTH_BUDGET_MS);
    outcome =
      raced === DEADLINE_EXCEEDED
        ? { kind: "unavailable", reason: `deadline ${MIDDLEWARE_AUTH_BUDGET_MS}ms` }
        : raced;
  } catch (err) {
    outcome = {
      kind: "unavailable",
      reason: err instanceof Error ? err.name : "unknown error",
    };
  }

  if (outcome.kind === "unavailable") {
    console.error(`[middleware] Supabase unavailable on ${pathname} (${outcome.reason})`);
    // Gated pages fail closed with a clear 503. Everything else (login page,
    // account, auth callbacks) carries on: those pages do their own checks,
    // and the login form talks to Supabase from the browser.
    return gate ? unavailableResponse() : NextResponse.next({ request });
  }

  if (gate) {
    if (!outcome.userId) {
      const url = request.nextUrl.clone();
      url.pathname = "/auth/login";
      url.searchParams.set("redirect", pathname);
      return NextResponse.redirect(url);
    }

    const allowed =
      gate === "admin"
        ? outcome.role === "admin"
        : outcome.role === "partner" || outcome.role === "admin";
    if (!allowed) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }
  }

  return supabaseResponse;
}

// Only run middleware on routes that actually need auth gating or session
// refresh. The previous catch-all matcher ran on every public page (/, /blog,
// /centers, etc.) and touched cookies on every response, which makes Vercel
// treat the response as personalized and refuse to cache it (Cache-Control:
// private, no-cache, no-store). That single line killed ISR + edge caching
// across the entire public site.
//
// Routes listed below all need the user object for gating or for the auth
// flow itself. Everything else (public marketing, blog, directory) skips
// the middleware and is cacheable at the edge.
export const config = {
  matcher: [
    "/admin/:path*",
    "/partner/:path*",
    "/account/:path*",
    "/auth/:path*",
  ],
};
