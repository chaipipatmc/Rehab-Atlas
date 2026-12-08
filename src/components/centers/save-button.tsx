"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Heart } from "lucide-react";

interface SaveButtonProps {
  centerId: string;
  initialSaved?: boolean;
}

/** Supabase auth cookies are named "sb-<project>-auth-token[.N]". */
function hasSupabaseSession(): boolean {
  try {
    return document.cookie.split(";").some((c) => /^\s*sb-[^=]*-auth-token/.test(c));
  } catch {
    return false;
  }
}

export function SaveButton({ centerId, initialSaved = false }: SaveButtonProps) {
  const [saved, setSaved] = useState(initialSaved);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  // The profile page is a cached, cookieless render, so the signed-in
  // visitor's saved state is looked up here. Anonymous visitors (no auth
  // cookie) make no request.
  useEffect(() => {
    if (!hasSupabaseSession()) return;
    let cancelled = false;
    fetch("/api/saved-centers")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { center_ids?: string[] } | null) => {
        if (!cancelled && data?.center_ids?.includes(centerId)) setSaved(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [centerId]);

  async function handleToggle() {
    startTransition(async () => {
      try {
        const res = await fetch("/api/saved-centers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ center_id: centerId }),
        });

        if (res.status === 401) {
          router.push(
            `/auth/login?redirect=${encodeURIComponent(window.location.pathname)}`
          );
          return;
        }

        if (res.ok) {
          const data = await res.json();
          setSaved(data.saved);
        }
      } catch (err) {
        console.error("Failed to toggle save:", err);
      }
    });
  }

  return (
    <button
      onClick={handleToggle}
      disabled={isPending}
      aria-label={saved ? "Unsave center" : "Save center"}
      className="inline-flex items-center justify-center h-10 w-10 rounded-full bg-surface-container-low hover:bg-surface-container-high transition-colors duration-300 disabled:opacity-50"
    >
      <Heart
        className={`h-5 w-5 transition-colors duration-300 ${
          saved
            ? "fill-rose-500 text-rose-500"
            : "text-muted-foreground"
        }`}
      />
    </button>
  );
}
