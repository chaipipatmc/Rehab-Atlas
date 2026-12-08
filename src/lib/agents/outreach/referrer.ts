/**
 * Referrer outreach (CEO brief A, 2026-12-08; board "3 yes").
 *
 * Professional referrers (counsellors, clinics, EAPs) are invited to use
 * Rehab-Atlas as a free resource. Rules:
 *   - One agent_task (agent_type "referrer_outreach", entity_type
 *     "referral_partner") per partner. Nothing is sent until an admin approves
 *     that single task. referrer_outreach is NOT bulk-approvable.
 *   - An approved task sends exactly one email to one recipient, which must be
 *     the partner's stored address, only through sendOutreachEmail (exclusion,
 *     opt-out and the shared daily cap; fail-closed).
 *   - Sends are logged to outreach_emails with referral_partner_id (no
 *     pipeline), so they count toward the same daily cap as center emails.
 *   - Replies: an opt-out reply marks the partner [opted_out]; any other reply
 *     creates an admin-only task. This module never sends a reply on its own.
 *   - Center outreach_pipeline rows are never read or changed here.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { createAgentTask, logAgentAction } from "@/lib/agents/base";
import { isAgentEnabled } from "@/lib/agents/config";
import { getLatestInboundReply } from "./gmail";
import {
  isOptOutReply,
  OPTED_OUT_MARKER,
  OutreachBlockedError,
  sendOutreachEmail,
  withUnsubscribeFooter,
} from "./policy";

export const REFERRER_AGENT_TYPE = "referrer_outreach" as const;
export const REFERRER_ENTITY_TYPE = "referral_partner";
export const REFERRER_REPLY_ENTITY_TYPE = "referral_partner_reply";

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/**
 * Accepts exactly one address ("a@b.co" or "Name <a@b.co>") and returns it
 * lower-cased. Anything with several recipients or no valid address → null.
 */
export function parseSingleRecipient(value: string | null | undefined): string | null {
  const raw = (value || "").trim();
  if (!raw || /[,;]/.test(raw)) return null;
  const angle = raw.match(/<([^>]+)>/g);
  if (angle && angle.length !== 1) return null;
  const addr = (angle ? angle[0].slice(1, -1) : raw).trim();
  return EMAIL_RE.test(addr) ? addr.toLowerCase() : null;
}

interface ReferralPartnerRow {
  id: string;
  org_name: string;
  email: string;
  status: string;
  notes: string | null;
  thread_id: string | null;
  last_contacted_at: string | null;
  replied_at: string | null;
}

/**
 * Send one approved referrer email. Throws (nothing sent, nothing logged as
 * sent) when the draft is not addressed to exactly the partner's own address,
 * on any policy block, or when Gmail is unavailable.
 */
export async function sendApprovedReferrerEmail(
  partnerId: string,
  draft: { to_email: string; subject: string; body_text: string }
): Promise<true> {
  // Kill switch: /admin/agents → Referrer Outreach (default off).
  if (!(await isAgentEnabled(REFERRER_AGENT_TYPE))) {
    throw new OutreachBlockedError("referrer outreach is switched off in /admin/agents", "global");
  }
  const admin = createAdminClient();
  const { data: partner, error } = await admin
    .from("referral_partners")
    .select("id, org_name, email, status, notes, thread_id, last_contacted_at, replied_at")
    .eq("id", partnerId)
    .maybeSingle();
  if (error || !partner) throw new OutreachBlockedError("referral partner lookup failed (fail-closed)");
  const row = partner as unknown as ReferralPartnerRow;

  const to = parseSingleRecipient(draft.to_email);
  if (!to) throw new OutreachBlockedError("draft must have exactly one recipient");
  if (to !== parseSingleRecipient(row.email)) {
    throw new OutreachBlockedError("recipient does not match the referral partner's address");
  }
  if (row.status === "contacted" || row.last_contacted_at) {
    throw new OutreachBlockedError("referral partner already contacted (one email only)");
  }

  const result = await sendOutreachEmail({
    to,
    subject: draft.subject,
    bodyText: draft.body_text,
    referralPartnerId: row.id,
  });
  if (!result) {
    throw new Error("Gmail send unavailable (no credentials/access token) — email not sent");
  }

  const nowIso = new Date().toISOString();
  await admin.from("outreach_emails").insert({
    pipeline_id: null,
    referral_partner_id: row.id,
    direction: "outbound",
    gmail_message_id: result.messageId || null,
    gmail_thread_id: result.threadId || null,
    from_email: process.env.GMAIL_OUTREACH_EMAIL || "info@rehab-atlas.com",
    to_email: to,
    subject: draft.subject,
    body_text: withUnsubscribeFooter(draft.body_text),
    email_type: "initial_outreach",
    sent_at: nowIso,
  });

  await admin
    .from("referral_partners")
    .update({ status: "contacted", thread_id: result.threadId || null, last_contacted_at: nowIso })
    .eq("id", row.id);

  await logAgentAction({
    agent_type: REFERRER_AGENT_TYPE,
    action: "referrer_email_sent",
    details: { referral_partner_id: row.id, org_name: row.org_name, approved: true },
  });
  return true;
}

/** Rejecting a referrer draft parks the partner; no email, no pipeline change. */
export async function declineReferrer(partnerId: string): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from("referral_partners")
    .update({ status: "declined" })
    .eq("id", partnerId)
    .in("status", ["new", "queued"]);
}

async function expireOpenReferrerTasks(partnerId: string): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from("agent_tasks")
    .update({ status: "expired", completed_at: new Date().toISOString() })
    .in("entity_type", [REFERRER_ENTITY_TYPE, REFERRER_REPLY_ENTITY_TYPE])
    .eq("entity_id", partnerId)
    .in("status", ["pending", "processing", "awaiting_owner"]);
}

/** Handle one inbound reply from a referrer thread. Never sends email. */
export async function processReferrerReply(
  partner: ReferralPartnerRow,
  reply: { id: string; from: string; subject: string; body: string; date: string }
): Promise<"opted_out" | "replied"> {
  const admin = createAdminClient();
  await admin.from("outreach_emails").insert({
    pipeline_id: null,
    referral_partner_id: partner.id,
    direction: "inbound",
    gmail_message_id: reply.id,
    gmail_thread_id: partner.thread_id,
    from_email: reply.from,
    to_email: process.env.GMAIL_OUTREACH_EMAIL || "info@rehab-atlas.com",
    subject: reply.subject,
    body_text: reply.body,
    email_type: "response",
    sent_at: reply.date,
  });

  const nowIso = new Date().toISOString();
  if (isOptOutReply(reply.body)) {
    await admin
      .from("referral_partners")
      .update({
        status: "opted_out",
        replied_at: nowIso,
        notes: `${OPTED_OUT_MARKER} ${nowIso} via reply${partner.notes ? `\n${partner.notes}` : ""}`,
      })
      .eq("id", partner.id);
    await expireOpenReferrerTasks(partner.id);
    await logAgentAction({
      agent_type: REFERRER_AGENT_TYPE,
      action: "referrer_opted_out",
      details: { referral_partner_id: partner.id, org_name: partner.org_name },
    });
    return "opted_out";
  }

  await admin.from("referral_partners").update({ status: "replied", replied_at: nowIso }).eq("id", partner.id);
  await createAgentTask({
    agent_type: REFERRER_AGENT_TYPE,
    entity_type: REFERRER_REPLY_ENTITY_TYPE,
    entity_id: partner.id,
    checklist: {
      org_name: partner.org_name,
      reply_from: reply.from,
      reply_subject: reply.subject,
      reply_excerpt: reply.body.slice(0, 1500),
      note: "Referrer replied. Answer manually from the outreach inbox; nothing is sent from this task.",
    },
    ai_summary: `Reply from referrer ${partner.org_name}`,
    ai_recommendation: "needs_info",
  });
  await logAgentAction({
    agent_type: REFERRER_AGENT_TYPE,
    action: "referrer_replied",
    details: { referral_partner_id: partner.id, org_name: partner.org_name },
  });
  return "replied";
}

/** Poll contacted referrer threads for new replies. Never sends email. */
export async function processReferrerReplies(): Promise<{ processed: number; optedOut: number }> {
  const admin = createAdminClient();
  const stats = { processed: 0, optedOut: 0 };
  const { data: partners, error } = await admin
    .from("referral_partners")
    .select("id, org_name, email, status, notes, thread_id, last_contacted_at, replied_at")
    .in("status", ["contacted", "replied"])
    .not("thread_id", "is", null)
    .limit(100);
  if (error || !partners?.length) return stats;

  for (const raw of partners) {
    const partner = raw as unknown as ReferralPartnerRow;
    if (!partner.thread_id) continue;
    const reply = await getLatestInboundReply(partner.thread_id);
    const since = partner.replied_at || partner.last_contacted_at;
    if (!reply || (since && new Date(reply.date) <= new Date(since))) continue;
    stats.processed++;
    if ((await processReferrerReply(partner, reply)) === "opted_out") stats.optedOut++;
  }
  return stats;
}
