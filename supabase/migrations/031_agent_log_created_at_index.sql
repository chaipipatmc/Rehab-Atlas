-- Index agent_log by created_at alone.
--
-- Why: the system orchestrator (every 30 min) reads
--   SELECT agent_type, created_at FROM agent_log ORDER BY created_at DESC LIMIT 500
-- (src/lib/agents/system-orchestrator.ts). With only (agent_type, created_at)
-- indexed this is a seq scan + sort of ~35k rows, avg 183 ms over 14k calls
-- (pg_stat_statements, 2026-12-08) — the most expensive app query. A
-- created_at index turns it into an index scan of 500 rows.
--
-- Additive and idempotent; no data is changed. ~35k rows (14 MB table), so the
-- build is sub-second. Plain CREATE INDEX (not CONCURRENTLY) so it can run
-- inside the migration transaction; apply while the DB is healthy (daytime
-- Bangkok), not in the 16:00–22:00 UTC window.
--
-- Rollback:
--   DROP INDEX IF EXISTS public.idx_agent_log_created_at;

CREATE INDEX IF NOT EXISTS idx_agent_log_created_at
  ON public.agent_log (created_at DESC);
