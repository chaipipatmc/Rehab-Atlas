/**
 * Content Creator Agent — Cron endpoint
 * Runs daily to generate SEO blog article drafts.
 * Supports "fill" mode to batch-draft articles until pool reaches target.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { verifyWebhookSecret, verifyCronSecret } from "@/lib/agents/base";
import { createArticleDraft } from "@/lib/agents/content-creator";
import { autoApproveContent } from "@/lib/agents/content-auto-approve";

export const maxDuration = 300;


export async function POST(request: Request) {
  const isCron = verifyCronSecret(request);
  const isWebhook = verifyWebhookSecret(request);

  if (!isCron && !isWebhook) {
    // Admin manual trigger
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
    if (profile?.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  try {

    // One capped call per run (articles_per_run, pool_target). No fill loop:
    // drafts wait for a human in /admin, so there is no reason to batch.
    const result = await createArticleDraft({ skipWeekendCheck: !isCron });
    const totalWritten = result.written;
    const poolSize = result.poolSize;

    // Auto-approve pending drafts even when no new articles were written —
    // gating this on written > 0 deadlocks the pipeline when the pool is
    // already full of unapproved drafts.
    await autoApproveContent();

    return NextResponse.json({
      success: totalWritten > 0,
      articles_drafted: totalWritten,
      pool_size: poolSize,
    });
  } catch (err) {
    console.error("Content Creator error:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return POST(request);
}
