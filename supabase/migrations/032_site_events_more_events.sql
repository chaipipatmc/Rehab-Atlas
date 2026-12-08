-- Allow two more aggregate funnel events in site_events (written by
-- /api/pageview, see TRACKED_EVENTS in src/lib/pageview.ts):
--   assessment_start        opened /assessment (once per browser session)
--   inquiry_submit_attempt  pressed submit on the inquiry form (incl. failures)
-- Counts only: the table still stores just (event, path, country, created_at);
-- no session id, IP, user agent or visitor-entered text.
--
-- Apply BEFORE deploying the code that sends these events; until then the
-- inserts fail the CHECK and are dropped (fire-and-forget, no user impact).
--
-- Rollback (only after removing the events from TRACKED_EVENTS; rows with the
-- new events must be deleted first or the old CHECK cannot be re-added —
-- deleting rows needs board approval):
--   ALTER TABLE public.site_events DROP CONSTRAINT IF EXISTS site_events_event_check;
--   ALTER TABLE public.site_events ADD CONSTRAINT site_events_event_check
--     CHECK (event IN ('cta_assessment_click', 'assessment_step1_start'));

ALTER TABLE public.site_events DROP CONSTRAINT IF EXISTS site_events_event_check;
ALTER TABLE public.site_events ADD CONSTRAINT site_events_event_check
  CHECK (event IN (
    'cta_assessment_click',
    'assessment_step1_start',
    'assessment_start',
    'inquiry_submit_attempt'
  ));
