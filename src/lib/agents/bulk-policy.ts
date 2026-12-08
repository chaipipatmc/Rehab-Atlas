/**
 * Which agent task types may be approved in bulk (/api/agents/bulk-action).
 *
 * Only types whose side effect the bulk route implements are listed.
 * Everything else — in particular referrer_outreach (board 2026-12-08:
 * approve referrer emails one at a time) — must be approved individually.
 */
export const BULK_APPROVE_TYPES: ReadonlySet<string> = new Set(["outreach_research", "content_admin"]);

export function isBulkApprovable(agentType: string): boolean {
  return BULK_APPROVE_TYPES.has(agentType);
}
