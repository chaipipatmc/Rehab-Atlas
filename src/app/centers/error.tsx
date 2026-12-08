"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Clock } from "lucide-react";

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Error boundary for /centers and /centers/[slug].
 *
 * These pages only throw when Supabase did not answer and there was no
 * cached copy to serve (see loadCenterProfile / throwIfUnavailable). Tell
 * the visitor it is temporary — a center that exists must never look like a
 * 404 — and point them at pages that keep working from cache.
 */
export default function CentersError({ error, reset }: ErrorProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="bg-surface min-h-[60vh] flex items-center justify-center px-6">
      <div className="max-w-md w-full text-center py-16">
        <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-6">
          <Clock className="h-7 w-7 text-primary" />
        </div>

        <h1 className="text-headline-lg font-semibold text-foreground">
          Temporarily unavailable
        </h1>

        <p className="mt-3 text-sm text-muted-foreground leading-relaxed max-w-sm mx-auto">
          Our center directory is having a short technical problem. Nothing is
          wrong with the center you were looking for — please try again in a
          few minutes.
        </p>

        {error.digest && (
          <p className="mt-2 text-xs text-muted-foreground/60">
            Error ID: {error.digest}
          </p>
        )}

        <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
          <Button
            onClick={reset}
            className="rounded-full gradient-primary text-white hover:opacity-90 transition-opacity duration-300"
          >
            Try Again
          </Button>
          <Button
            variant="outline"
            className="rounded-full ghost-border border-0 hover:bg-surface-container transition-colors duration-300"
            asChild
          >
            <Link href="/blog">Read our guides</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
