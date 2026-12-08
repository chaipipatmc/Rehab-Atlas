-- Referrer outreach queue (CEO brief A, 2026-12-08; board "3 yes").
--
-- 1) referral_partners: professional referrers (counsellors, clinics, EAPs)
--    we may invite to use Rehab-Atlas as a free resource. Organisation
--    contact addresses only (no personal emails unless the site publishes it
--    as the main contact). Admin-only via RLS; the app uses the service role.
-- 2) outreach_emails can log a referrer email: pipeline_id becomes nullable
--    and referral_partner_id is added, so referrer sends count toward the same
--    daily cap (site_settings.outreach_daily_email_limit) as center emails.
-- 3) agent_tasks.agent_type allows 'referrer_outreach'.
--    Values = live constraint (read from pg_constraint 2026-12-08) + new type.
--
-- No rows are inserted here. The Growth team loads drafts later, one
-- agent_task per partner; each is approved one by one (no bulk approve).
--
-- Rollback (needs the board: dropping the table/column deletes data):
--   -- only after: SELECT count(*) FROM outreach_emails WHERE pipeline_id IS NULL; -> 0
--   ALTER TABLE outreach_emails DROP CONSTRAINT IF EXISTS outreach_emails_owner_check;
--   DROP INDEX IF EXISTS idx_outreach_emails_referral_partner;
--   ALTER TABLE outreach_emails DROP COLUMN IF EXISTS referral_partner_id;
--   ALTER TABLE outreach_emails ALTER COLUMN pipeline_id SET NOT NULL;
--   -- only after: SELECT count(*) FROM agent_tasks WHERE agent_type = 'referrer_outreach'; -> 0
--   ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_agent_type_check;
--   ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_agent_type_check
--     CHECK (agent_type IN (
--       'center_admin', 'content_admin', 'follow_up', 'lead_verify',
--       'outreach_research', 'outreach_followup', 'outreach_response',
--       'outreach_agreement', 'outreach_activation', 'outreach_orchestrator',
--       'content_creator', 'content_scheduler', 'content_planner',
--       'data_verifier'
--     ));
--   DROP TABLE IF EXISTS referral_partners;

CREATE TABLE IF NOT EXISTS referral_partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_name text NOT NULL,
  partner_type text,
  country text,
  city text,
  email text NOT NULL,
  source_url text,
  notes text,
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'queued', 'contacted', 'replied', 'opted_out', 'excluded', 'declined')),
  thread_id text,
  last_contacted_at timestamptz,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_referral_partners_email ON referral_partners (lower(email));
CREATE INDEX IF NOT EXISTS idx_referral_partners_status ON referral_partners (status);

DROP TRIGGER IF EXISTS referral_partners_updated_at ON referral_partners;
CREATE TRIGGER referral_partners_updated_at
  BEFORE UPDATE ON referral_partners
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE referral_partners ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage referral partners" ON referral_partners;
CREATE POLICY "Admins manage referral partners" ON referral_partners
  FOR ALL
  USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin'));

ALTER TABLE outreach_emails ALTER COLUMN pipeline_id DROP NOT NULL;
ALTER TABLE outreach_emails
  ADD COLUMN IF NOT EXISTS referral_partner_id uuid REFERENCES referral_partners(id) ON DELETE CASCADE;
ALTER TABLE outreach_emails DROP CONSTRAINT IF EXISTS outreach_emails_owner_check;
ALTER TABLE outreach_emails
  ADD CONSTRAINT outreach_emails_owner_check
  CHECK (pipeline_id IS NOT NULL OR referral_partner_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_outreach_emails_referral_partner
  ON outreach_emails (referral_partner_id) WHERE referral_partner_id IS NOT NULL;

ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_agent_type_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_agent_type_check
  CHECK (agent_type IN (
    'center_admin', 'content_admin', 'follow_up', 'lead_verify',
    'outreach_research', 'outreach_followup', 'outreach_response',
    'outreach_agreement', 'outreach_activation', 'outreach_orchestrator',
    'content_creator', 'content_scheduler', 'content_planner',
    'data_verifier', 'referrer_outreach'
  ));
