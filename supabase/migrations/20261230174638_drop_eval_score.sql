-- Drop the online eval score table and the SQL functions of our own online eval pipeline (owner
-- decision 2026-12-30). Online evals now run in PostHog AI
-- observability on the reply traces (apps/guest-communication-agent/app_docs/
-- tenant-agent-online-evals.md); the sampler, the scorer and eval:online-report are gone from the
-- code, so nothing reads or writes these objects any more.
--
-- Dropped:
--   public.eval_online_report(timestamptz, text, text)
--   public.eval_budget_today(timestamptz)
--   public.eval_reply_candidates(text, text, integer, integer, timestamptz, uuid)
--   private.eval_sample_bucket(uuid)
--   public.eval_score, with its indexes, constraints, policy, grants and its two triggers
--     (eval_score_tenant_id_immutable, eval_score_before_insert)
--   private.eval_score_before_insert(), the function of that trigger
--
-- Kept: public.eval_candidate, its answer trigger, private.redact_contact_details,
-- tenant.eval_consent and public.set_eval_consent (the consent and candidate flow); the
-- eval_judge purpose of llm_call, which the offline judge calls use; the indexes
-- llm_call_eval_judge_started_at_idx and message_assistant_created_at_idx and the constraint
-- llm_call_tenant_id_id_key, which cost nothing to keep and are left for a later cleanup.
--
-- LANDMINE, release window: this breaks the rule "no DROP in the same release as the code that
-- stops using the old shape" (AGENTS.md), on purpose. main (v0.3.0) still runs the
-- online-eval-sampler cron every hour, and the release applies this migration a few minutes
-- before the new agent build is live. A sampler run inside that window fails on the missing
-- public.eval_reply_candidates and only logs an Inngest function error: no guest reply, host
-- screen or payment uses these objects, and the score data is platform monitoring only. A
-- rollback of the agent to v0.3.0 brings the failing hourly sampler back until it is deployed
-- forward again. The CI job old-code-new-schema fails on this migration: main's pgTAP files
-- eval_score.test.sql and eval_reply_candidates.test.sql abort on the missing objects, and main's
-- online-evals integration test reads eval_score. Those are behaviour tests, so they cannot go
-- into supabase/tests/n1-known-schema-checks.txt.
--
-- Data: the rows of eval_score are deleted with the table. They were sampled judge verdicts of
-- the old pipeline, ids and verdicts only, no message text.
--
-- No cascade: an object that still depends on one of these makes the migration fail instead of
-- dropping it silently.

-- squawk-ignore ban-drop-function -- unused since v0.4.0, owner accepts the release window above
drop function public.eval_online_report(timestamptz, text, text);

-- squawk-ignore ban-drop-function -- unused since v0.4.0, owner accepts the release window above
drop function public.eval_budget_today(timestamptz);

-- squawk-ignore ban-drop-function -- unused since v0.4.0, owner accepts the release window above
drop function public.eval_reply_candidates(text, text, integer, integer, timestamptz, uuid);

-- squawk-ignore ban-drop-function -- unused since v0.4.0, owner accepts the release window above
drop function private.eval_sample_bucket(uuid);

-- squawk-ignore ban-drop-table -- unused since v0.4.0, owner accepts the release window above
drop table public.eval_score;

-- squawk-ignore ban-drop-function -- unused since v0.4.0, owner accepts the release window above
drop function private.eval_score_before_insert();
