/**
 * Outreach Response Handler API
 * Receives Gmail push notifications or polling results for inbound replies.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isAgentEnabled } from "@/lib/agents/config";
import { verifyWebhookSecret, verifyCronSecret } from "@/lib/agents/base";
import { processInboundReplies } from "@/lib/agents/outreach/response-handler";
import { processReferrerReplies } from "@/lib/agents/outreach/referrer";

// POST: Handle Gmail push notification or trigger manual scan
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

  const enabled = await isAgentEnabled("outreach_response");
  if (!enabled) return NextResponse.json({ skipped: true, reason: "Response agent disabled" });

  const stats = await processInboundReplies();
  const referrers = await processReferrerReplies();
  return NextResponse.json({ success: true, stats, referrers });
}
