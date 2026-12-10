# RehabAtlas — Project Instructions

@AGENTS.md
@CONTENT_STRATEGY.md

## Project Overview

RehabAtlas is a global rehab center discovery and referral marketplace. Users browse centers, complete AI assessments, and submit inquiries — all routed through RehabAtlas admin (never directly to centers).

> **Note:** The `lisa/` folder is a separate personal project (LINE bot "Lisa" that manages the owner's Google Calendar) — a standalone Next.js app deployed as its own Vercel project (Root Directory = `lisa`) with its own separate Supabase project ("Lisa") — fully independent from RehabAtlas infrastructure. It is not part of the RehabAtlas product; see [lisa/README.md](lisa/README.md).

## Tech Stack

- **Framework:** Next.js 16.2 (App Router, TypeScript, Turbopack)
- **Database + Auth:** Supabase (PostgreSQL + Supabase Auth + Storage)
- **UI:** Tailwind CSS v4 + shadcn/ui v4 (uses @base-ui/react, NOT Radix)
- **Design System:** "The Quiet Authority" — Noto Serif + Inter, teal palette (#45636b), no hard borders, glassmorphism nav
- **AI:** Template-based matching by default; Claude API (`@anthropic-ai/sdk`, `claude-sonnet-5` for generation, `claude-haiku-4-5` for dedup judging) optional when ANTHROPIC_API_KEY is set
- **Email:** Resend (transactional) + Gmail API (outreach via info@rehab-atlas.com)
- **E-Signature:** PandaDoc (partnership agreements)
- **Images:** Unsplash API (blog featured + inline images)
- **Deployment:** Vercel (Pro plan)

## Critical Business Rules

1. **ALL inquiries go to RehabAtlas admin only** — never directly to centers
2. **Admin controls lead routing** — must review before forwarding
3. **No commission / pricing in partner-facing comms (current policy, as of 2026-05-17)** — do **not** mention commission, referral fees, pricing tiers, or launch-campaign discounts in any outreach, follow-up, onboarding, or agreement messaging to centers. Platform is pre-traffic; partnership is positioned as free listing + admin-vetted leads + author backlinks only. Commission structure will be re-introduced later in writing once real referral volume exists; any future fees are forward-only, never retroactive.
4. **Commission DB schema retained but dormant** — `centers.commission_*`, `lead_forwards.commission_*`, and the `commission_reports` table stay in place for future use. Do not drop these columns or populate them in new flows for now.
5. **Partner edits require admin approval** — partners cannot directly modify their listing (including staff changes)
6. **Blog has two sources** — RehabAtlas editorial (AI-generated) + partner-submitted (with backlink to center profile)
7. **Lead outcome tracking** — partners mark forwarded leads as admitted/not_admitted (operational signal only; no commission attached at this stage)

## User Roles

| Role | Access | Avatar |
|------|--------|--------|
| `user` | Browse, assess, inquire, save favorites | Gray |
| `partner` | Manage own center (edit, photos, blog), all changes need approval | Green |
| `admin` | Full access: centers, leads, users, content, settings | Teal gradient |

## Key Architecture Decisions

- Server Components by default; Client Components only for interactive parts
- **Public SEO pages use `createPublicClient()`** (cookieless, `src/lib/supabase/server.ts`) — the cookie-bound `createClient()` forces dynamic rendering and silently disables ISR. Only pages that read the user (auth, saved state, preview) use the cookie client.
- **Single-source modules:** `src/lib/conditions.ts` (the 10 condition pillars — slugs, labels, descriptions, `treatment_focus` filters; consumed by `/rehab/[condition]`, city pages, city × condition pages, and `sitemap.ts` so they cannot drift) and `src/lib/site.ts` (`BASE_URL` for all canonicals/OG/JSON-LD — never hardcode domains in pages)
- **Image optimizer allowlist:** `next/image` remotePatterns restricted to Supabase storage + Unsplash + Pexels. DB-sourced image URLs must pass `unoptimized={!canOptimizeImage(url)}` (`src/lib/images.ts`) so unknown hosts render instead of throwing
- **Assessment UX:** answers persist to localStorage (24h TTL, cleared on submit) in `use-assessment.ts`; `/api/assessment/match-count` powers the pre-email-gate "N matching centers" teaser
- **Platform settings:** `/admin/settings` persists to `site_settings` under `platform_*` keys via `/api/admin/settings`; mailers resolve the admin recipient + notification toggles through `src/lib/settings.ts` (env `ADMIN_EMAIL` is the fallback)
- **Analytics:** Vercel Web Analytics (cookieless) always on; GA4 + Meta Pixel remain consent-gated
- Service role for leads table (client never inserts directly)
- Admin center/content mutations go through API routes (`/api/admin/centers`, `/api/admin/content`), not direct browser Supabase
- URL-param filters on directory (shareable, bookmarkable). `/centers` and `/blog` are static ISR; any filter / `page` query is rewritten (next.config `beforeFiles`, keys in `src/lib/listing-rewrites.ts`) to the dynamic `/centers-search` / `/blog-search` routes, which share `centers-directory.tsx` / `blog-list.tsx`
- Header country dropdown comes from `getNavCountries()` (server, `unstable_cache` 1h) via the root layout — never query Supabase from the header in the browser
- Build caps: `experimental.cpus: 2` + `staticGenerationMaxConcurrency: 4`; new public `[param]` pages must return `[]` from `generateStaticParams` (tests/perf-guards.test.ts)
- Middleware skips auth when Supabase URL is not configured
- Photos stored in Supabase Storage `center-photos` bucket
- Blog featured images embedded as `![featured](url)` in markdown content
- **Comparison pages:** SEO-friendly slug routing at `/compare/[a]-vs-[b]` (separator `-vs-`, supports 2-3 centers). No pairs pre-rendered at build (`generateStaticParams` returns `[]`); every pair is ISR — rendered on first request, cached 24h. Legacy `/compare?ids=` retained for saved-list flow. Each page emits FAQPage + ItemList JSON-LD for AI search citation.
- **Family-first content default:** Content Creator agent writes for the family member doing the research by default (~70% of rehab inquiries come from families, not patients themselves). Categories `family-recognition`, `family-decision`, `family-during-after` are explicit family-perspective queues.
- **Programmatic City × Condition pages:** `/rehab-in/[country]/[city]` (city hub) and `/rehab-in/[country]/[city]/[condition]` (e.g., "Alcohol Rehab in Chiang Mai"). ISR 24h, rendered on first request (`generateStaticParams` returns `[]` — build-time prerendering saturated Supabase on every deploy, 2026-12-11). URLs only emitted when ≥1 center matches. Sitemap mirrors the same logic.
- **AISO (AI Search Optimization) on blog posts:** Blog posts auto-extract FAQ sections (parsing `## Frequently Asked Questions` + `### Question` blocks) and emit FAQPage JSON-LD. Editorial articles also include `reviewedBy` schema (Rehab-Atlas Clinical Review Team) to boost E-E-A-T for YMYL content and increase quoting by ChatGPT/Claude/Perplexity.
- **Conversion attribution:** Visitors' UTM params + referrer + landing path are captured client-side on first hit via `TrafficSourceCapture` in the root layout (logic in `src/lib/traffic-source.ts`, sessionStorage, first-capture-wins). The assessment payload attaches the captured `_source` and persists it inside `assessments.answers->'_source'`. The classifier maps known AI domains (ChatGPT, Claude, Perplexity, Gemini, Copilot, You.com, Phind) to `channel="ai_referral"` so blog/Google/AI conversion can be split in SQL. Blog post CTAs are pillar-aware (`src/lib/pillars.ts`) and tag the assessment URL with `utm_source=blog&utm_medium=article_cta&utm_campaign=<pillar-slug>`.

## Security

- **Rate limiting:** Supabase-backed limiter (`src/lib/rate-limit.ts` + `rate_limits` table + atomic `rate_limit_hit` RPC, migration 028) on all public APIs — leads (10/hr), assessment (5/hr), contact (5/hr), partner-request (3/hr). Shared across serverless instances (the old in-memory Map reset per instance on Vercel); in-memory kept only as fallback
- **CSRF:** Origin/Referer header validation (`src/lib/csrf.ts`) on all state-changing POST routes
- **Security headers:** X-Frame-Options DENY, HSTS, X-Content-Type-Options nosniff, Referrer-Policy, Permissions-Policy (in `next.config.ts`)
- **Input validation:** Zod schemas with enum constraints, max lengths, phone format validation
- **Upload validation:** MIME type + file extension whitelist, UUID validation on center_id, 10MB size limit
- **Error handling:** Generic error messages returned to client; detailed errors logged server-side only
- **TypeScript:** Strict mode, no `ignoreBuildErrors` — all type errors must be resolved before deploy
- **Session signing:** Assessment session cookies are HMAC-signed to prevent forgery
- **AI optional:** Assessment matching works with templates by default; Claude API enhances explanations when configured

### Guardrails enforced in code (run `npm run lint` + `npm test` before every commit)

Mistakes that already happened are blocked by lint rules (`eslint.config.mjs`, local rules in `eslint-rules/rehab.mjs`) and tests (`tests/`, vitest). The lint message says how to fix the root cause — follow it; do not add `eslint-disable`. Need a real exception? Add a file-scoped override in `eslint.config.mjs` with a one-line reason.

- Secrets: no hard-coded keys/JWTs or literal fallbacks for secret env vars; compare secrets only via `safeEqual()` / `verifyCronSecret()` / `verifyWebhookSecret()` (`src/lib/secrets.ts`, trims env); never log env values, tokens or raw HTTP bodies (`summarizeHttpError()` in `src/lib/http-error.ts`)
- Outreach: only `sendOutreachEmail()` (`policy.ts`) may reach the raw Gmail sender — exclusions (The Hills), opt-out, unsubscribe footer, fail-closed daily cap; tested in `tests/outreach-policy.test.ts`. Partner copy has no commission/pricing and no individual persona (`tests/outreach-copy.test.ts`)
- Single entry points: `createResendClient()`, `postAgentAction()` / `parseAgentActionRequest()` for `/api/agents/action`, `signAssessmentSession()` / `verifyAssessmentSession()`, `applyEditRequestChanges()`
- Leads inserted only in `src/app/api/**`; no service-role client in `"use client"` files; no hard-coded site domain in pages/components (`BASE_URL`)
- Scripts read keys with `requireEnv()` (`scripts/lib/require-env.cjs`), never literals

## AI Agent System

17 toggleable agents automate workflows (registry of record: `DEFAULT_CONFIG` / `getAgentConfig()` in `src/lib/agents/config.ts`). Each can be toggled on/off at `/admin/agents`. When OFF = manual mode. When ON = agents process events → email owner for approval. Content Dedup runs inline inside other agents and has no toggle, so the tables below list 18 rows.

### Internal Agents
| Agent | Trigger | What It Does |
|-------|---------|-------------|
| **Center Admin** | DB webhook on `centers` + `center_edit_requests` | Checks completeness (15-point checklist), AI reviews quality |
| **Data Verifier** | Daily cron (02:30 UTC / 09:30 Bangkok) | Cross-checks each center's facts (name, address, phone, services) against its official website via Claude, and verifies each photo two ways (site URL/hash match + Claude Vision plausibility). Flags `suspicious` photos and field mismatches for one-click admin review — never auto-deletes. |
| **Content Admin** | DB webhook on `pages` (draft) | Reviews word count, SEO, medical accuracy, promotion level |
| **Lead Verify** | DB webhook on `leads` (new) | Validates lead, AI match analysis (commission check disabled while pricing is deferred) |
| **Follow-up** | Daily cron (09:00 Bangkok) | Sends reminders for stale drafts/incomplete profiles |
| **System Orchestrator** | Every 10 min cron | Read-only health watcher — compares each agent's last run against its expected cadence, writes a health snapshot to `site_settings` |
| **Daily Brief** | Daily cron (01:00 UTC / 08:00 Bangkok) | Pushes one LINE Flex card to the owner (`src/lib/daily-brief.ts` + `/api/agents/daily-brief`): yesterday's assessments, leads (urgent flagged), partner replies (with sentiment), center page views, plus a needs-action footer (unforwarded leads, pending partner edits). `?preview=1` returns metrics + Flex JSON without sending. Page views come from `center_analytics` because Vercel Web Analytics is not enabled on the project. No toggle; silently no-ops when LINE env vars are missing. |

### Outreach Pipeline Agents (`src/lib/agents/outreach/`)
| Agent | Trigger | What It Does |
|-------|---------|-------------|
| **Research & Outreach** (persona "The Rehab-Atlas Team") | Orchestrator | Scrapes center websites, drafts personalized outreach emails via Claude AI |
| **Follow-up** | Daily cron | Auto-sends Day 3/7/14 follow-ups to unresponsive centers |
| **Response Handler** | Every 15 min cron | Detects Gmail replies, analyzes sentiment, auto-onboards positive responses |
| **Agreement** | Pipeline stage | Prepares PandaDoc agreements for admin approval before e-signature |
| **Activation** | PandaDoc webhook | Activates partner in DB after both parties sign (commission fields not written under current pricing-deferred policy) |
| **Master Orchestrator** | Every 30 min cron | Coordinates all outreach agents, advances pipeline stages |

### Content Agent
| Agent | Trigger | What It Does |
|-------|---------|-------------|
| **Content Creator** | Daily cron (weekdays, 1 PM Bangkok) | Auto-researches rehab topics, writes 1500-2000 word SEO articles with Unsplash images, auto-links to condition + country hubs, **runs dedup auto-rewrite loop (up to 2 retries) before saving**, saves as draft for admin approval. **Generation uses structured outputs** (`output_config.format` json_schema) so article JSON can never fail parsing — the old regex+`JSON.parse` path discarded ~95% of paid generations (July 2026, ~$100). **Every run logs a `run_completed`/`run_skipped_*` row to `agent_log`** so the orchestrator's stall gate backs off even when all saves fail, and failed API calls log `article_generation_failed`. **Daily cost circuit-breaker:** max 12 generation attempts per UTC day (successes from `api_usage` + failures from `agent_log`; tunable via `agent_content_creator_setting_daily_generation_cap`) |
| **Content Planner** | Monthly cron (25th, 07:00 UTC) **+ content-orchestrator safety net** (any 30-min tick where the *current* month has no calendar — self-heals missed/crashed runs like July 2026) | Plans 2-3 topics per weekday via Claude into `content_calendar`. **Auto-approves the calendar by default** so the creator can draft immediately (`site_settings: agent_content_planner_setting_auto_approve = "false"` to require manual approval); admin can still edit topics at `/admin/content-calendar`. Orchestrator steps (planner/creator/auto-approve/scheduler) are individually try/caught so one failure can't silently kill the whole tick |
| **Content Auto-Approve** | **Unconditional content-orchestrator step (every 30-min tick)** + after each creator cron run (even zero-draft runs) | Approves drafts passing quality gates (≥800 words, featured image, meta fields, ≥4 tags, ≥2 H2s, FAQ section with 3+ questions) plus a final dedup re-check. Must never be gated on "new drafts written" — that deadlocked the pipeline when the pool filled with unapproved drafts (pool full → creator skipped → auto-approve never ran → scheduler starved; fixed 2026-07-12) |
| **Content Dedup** | Inline (creator + auto-approve + planner) | Two-tier duplicate detection on `pages.title`: Postgres `pg_trgm` similarity ≥ 0.6 → hard flag without Claude; ≥ 0.35 → Claude Haiku semantic judge against top-5 candidates; < 0.35 → clear. Verdict persisted on `pages.dedup_status/closest_slug/reasoning/retry_count/checked_at`. Admin override resets to `overridden` and exempts the draft from re-checking |
| **Content Scheduler** | Daily cron (11:00 UTC) | Publishes ~3 approved articles/day with category rotation, pings IndexNow |
| **Content Orchestrator** | Every 30 min cron | Supervisor — detects stalls (missing calendar, low draft pool, no publishing) and kicks planner/creator/auto-approve/scheduler; each step individually try/caught |

Architecture: `src/lib/agents/` (logic) + `src/app/api/agents/` (routes) + `src/app/admin/agents/` (dashboard)

Key tables: `agent_tasks` (task queue), `agent_follow_ups` (sequences), `agent_log` (audit), `site_settings` (toggles), `outreach_pipeline`, `outreach_emails`, `outreach_blog_counts`, `commission_reports`

Notifications: Email (Resend) + LINE Messaging API push to the owner (`src/lib/line.ts`, env `LINE_CHANNEL_ACCESS_TOKEN` + `LINE_OWNER_USER_ID`; LINE Notify is discontinued and kept only as a fallback) + Gmail API (outreach emails via info@rehab-atlas.com). Owner approves/rejects via dashboard or email action links (HMAC-signed, 24h TTL).

## Database Schema

Tables: `centers`, `center_photos`, `center_faqs`, `profiles`, `center_edit_requests`, `assessments`, `leads`, `lead_forwards`, `pages`, `site_faqs`, `center_staff`, `center_analytics`, `agent_tasks`, `agent_follow_ups`, `agent_log`, `site_settings`, `outreach_pipeline`, `outreach_emails`, `outreach_blog_counts`, `commission_reports`

**Data Verifier columns** (migration 025): `centers.data_verification_status` (`unverified` | `verified` | `issues_found` | `no_website`), `centers.data_verification_issues` (jsonb cache of last run's field checks + photo summary), reuses `centers.last_verified`. `center_photos.verification_status` (`unverified` | `verified` | `suspicious`), `center_photos.source_url` (URL on official site that matched, if any), `center_photos.last_verified_at`, `center_photos.verification_notes`.

Key center fields: `commission_type`, `commission_rate`, `commission_fixed_amount` *(dormant — see business rule 3)*, `agreement_status`, `contract_start`, `contract_end`, `account_manager`

Lead forward fields: `partner_status` (pending/admitted/not_admitted), `treatment_fee`, `commission_rate`, `commission_amount` *(commission_* fields dormant — see business rule 3)*

Blog author fields on `pages`: `author_type` (rehabatlas/partner), `author_name`, `author_center_id`, `submitted_by`

## Email Notifications

**Transactional (Resend):** Sent to ADMIN_EMAIL (chaipipat.mc@gmail.com) on:
- New inquiry/lead submitted
- Partner verification request
- Partner blog submission
- Lead forwarded to center (sent to center's inquiry_email)
- Agent task notifications (approval needed)
- Partner activation confirmation

**Outreach (Gmail API via info@rehab-atlas.com):**
- Personalized outreach emails to rehab centers (persona: "The Rehab-Atlas Team" — `src/lib/agents/outreach/persona.ts`; individual names are lint-blocked)
- Follow-up emails (Day 3, 7, 14)
- Win-back replies for negative responses
- Partner onboarding credentials
- Agreement notification emails
- All outreach CC'd to info@rehab-atlas.com

## File Structure Convention

- Public pages: `src/app/` (page.tsx = server component)
- Admin pages: `src/app/admin/` (protected by role check)
- Partner pages: `src/app/partner/` (protected by role + center_id check)
- User pages: `src/app/account/` (protected by auth)
- API routes: `src/app/api/`
- Components: `src/components/` (ui/, layout/, centers/, admin/, leads/, shared/)
- Lib: `src/lib/` (supabase/, matching/, email/, agents/, agents/outreach/, constants, validators, utils)
- Outreach agents: `src/lib/agents/outreach/` (gmail.ts, esign.ts, research.ts, followup.ts, response-handler.ts, agreement.ts, activation.ts, orchestrator.ts, templates/)
- Content agent: `src/lib/agents/content-creator.ts`

## Important: When making changes

1. Always update this CLAUDE.md if architecture or business rules change
2. Update PRD file if features are added/removed
3. Update README.md if setup steps change
4. Keep AGENTS.md as-is (Next.js version warning)
