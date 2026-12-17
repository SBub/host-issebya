# The tenant agent searches the host's knowledge base by meaning

**ADW ID:** 55c1327f
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-40-adw-55c1327f-sdlc_planner-kb-embeddings-search-tool.md`
- `specs/patch/patch-adw-55c1327f-complete-step-14-docs.md`
- `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md`
- `specs/issue-149-adw-6cbb98d2-sdlc_planner-unit-secrets-without-parsing.md`

## Overview

Milestone M1.4 in `docs/design/multi-tenant.md` (D2, D4, D9). Only `kb_document` is embedded:
`openai/text-embedding-3-small` through OpenRouter, 1536 dimensions, input `title\n\nbody`
(`src/tenant-agent/embeddings.ts`). Unit facts go into the prompt in full, so the `property_unit`
embedding columns were dropped. The guest-reply agent finds entries with the
`search_knowledge_base` tool. A tenant's search never returns another tenant's entries.

## Flow

- Web save: `apps/web/src/lib/kb-events.ts` `notifyKbChanged` sends `kb/changed`, id
  `kb-<id>-<content_hash>-<updated_at digits>`, data `{ kb_document_id }`, after a successful
  create (`createKbAction`) or a saved update (`updateKbAction`). `updated_at` is the saved row's
  value exactly as PostgREST returned it, digits only, never parsed into a `Date`. The database
  bumps `updated_at` on every save, so a reverted edit (text changed back to an earlier hash) gets
  a new id, while a retried send of one save keeps its id. Nothing is sent on a conflict, an error
  or a delete. A send failure is logged with the kb id only and swallowed. The event name and data
  shape are shared with `src/tenant-agent/kb-events.ts` (change both together); the two ids
  intentionally differ.
- Function `embed-kb-entry` (`embed-kb-entry.ts`), `retries: 3`, concurrency 1 per
  `kb_document_id`. Invalid data returns `skipped/invalid`. Steps:
  - `lookup-tenant`: service role `kb_document_tenant`. Null means the entry was deleted:
    `skipped/not_found`.
  - `embed`: reads the entry with the tenant token. It skips with `up_to_date` when
    `embedded_hash = content_hash`, so a duplicate event costs no model call. It returns the hash
    and the vector, never the text or the token.
  - `save`: compare-and-set, `update ... where id = ... and content_hash = <hash>`. 0 rows is
    `stale`: the text changed meanwhile, and the newer event or the sweeper embeds it. 1 row is
    `embedded`.
- Function `kb-embedding-sweeper` (`kb-sweeper.ts`), cron `0 * * * *`: step `sweep-hour`
  (memoized, so a replay builds the same ids) gives the UTC hour as `YYYYMMDDHH` (`sweepHourUtc`);
  step `find-stale` (service role `stale_kb_documents`, ids, tenant and hash only, newest edit
  first so rows that keep failing cannot starve new ones); then `resend-kb-changed` sends each
  stale entry with id `kb-<id>-<content_hash>-sweep-<YYYYMMDDHH>` (`kbSweepEventId`). A lost event
  or a failed run is retried at the next sweep. After the migration it also backfills every
  existing row.
- Why the ids change: Inngest drops an event whose id it has seen in the last 24 hours. With one id
  per content hash, a run that failed its retries blocked the sweeper's re-send for 24 hours, and
  a reverted edit was dropped. Now the web id changes per save and the sweeper id per hour. A
  duplicate costs no model call: `embed` ends at `up_to_date` when `embedded_hash = content_hash`.
- Tool loop in `guest-reply`: see `tenant-agent-guest-reply.md`. `search-tool.ts`:
  `search_knowledge_base` takes only `{ query }` (1 to 500 characters); extra keys such as a
  `property_id` are stripped and never read. Each call runs in its own step
  (`runSearchKnowledgeBase`): it embeds the query and calls `AgentStore.searchKnowledgeBase`,
  which reads `property_id` and `property_unit_id` of the token's conversation under RLS (the
  server's source of truth, never the model) and calls `match_kb` with
  `exclude_private_shared: true` and `match_kb_private_shared` in parallel (issue #149). It returns
  `KbSearchResult { matches, privateShared }`: the matches the model may see, and the id and rank
  of each ticked whole-property entry that ranked inside the top results. A conversation without a
  unit gets `{ matches: [], privateShared: [] }` and no RPC is called. Results are
  `<entry title="...">` blocks, or `NO_MATCHING_ENTRIES_TEXT`. When `privateShared` is not empty,
  `PRIVATE_ENTRY_NOTICE` is appended after the blocks, or replaces `NO_MATCHING_ENTRIES_TEXT`, and
  the tool reports `privateTopMatch` when one has rank 1, so `guest-reply` withholds the reply and
  escalates; see `tenant-agent-other-unit-secrets.md`. The span gets `db.match_count` and
  `db.private_match_count`.

## Tokens

- The tenant token (`mintTenantToken` in `agent-token.ts`: `tenant_id`, no `conversation_id` key,
  no `sub`, `exp = iat + 300`) is used only by `kb-db.ts` (`createKbStore`) to read one entry and
  save its embedding. It may update only `embedding` and `embedded_hash`
  (`kb_document_write_guard`, see `supabase/app_docs/guest-conversation-agent-rls.md`).
- The conversation token (`mintAgentToken`) searches and has no write on `kb_document`.
- Both are minted inside each store call, never returned from a step, logged or put on a span.
- Service role in `src/tenant-agent/`: id-level reads only (`unanswered_guest_messages`,
  `stale_kb_documents`, `kb_document_tenant`).

## match_kb and the threshold

`public.match_kb(query_embedding, property_id, property_unit_id, match_count default 5,
min_similarity default 0.3, exclude_private_shared boolean default true)` is security invoker with no tenant filter: RLS decides. It returns
the entries of the property for the whole property or that unit, with an embedding and a cosine
similarity of at least `min_similarity`, ordered by distance then id; `match_count` is clamped to
1..20. 0.3 is the floor for text-embedding-3-small: unrelated short texts score about 0.1 to 0.2,
a matching question and entry about 0.35 to 0.7 (the same floor as the legacy `match_documents`).
Tune it with the D10 evals, not by guessing.

`exclude_private_shared` (issue #149, migration `20261217173805_match_kb_private_shared.sql`): when
true, the default, ticked whole-property rows (`secret` and `property_unit_id is null`) are never
returned, so a private shared entry never reaches the model. The agent passes it explicitly.

`public.match_kb_private_shared(query_embedding, property_id, property_unit_id, match_count
default 5, min_similarity default 0.3)` takes the same arguments minus the flag and returns only
`id` and `rank` (never title or body) of the ticked whole-property entries that would rank inside
the unfiltered top `match_count`. Rank counts every entry ranked above it, so rank 1 means the
entry would have been the top result. It is security invoker, so RLS limits it to the caller's
tenant.

## Why no vector index

An approximate index (HNSW, IVFFlat) finds the nearest rows across every tenant first and RLS
filters afterwards, so a tenant could get too few or zero results. v1 scans exactly within one
property using `kb_document_tenant_id_property_id_property_unit_id_idx`. Revisit past about 100k
rows with per-tenant partial indexes or pgvector iterative scans.

## Tests

- Unit tests under `tests/tenant-agent/`:
  - `agent-token`: the tenant token shape.
  - `kb-db`.
  - `embed-kb-entry`: happy path; an edit during embedding ends `stale`, then a second run
    `embedded`; deleted; up to date; a retry reuses `embed`; no token or text in step results;
    a duplicate `kb/changed` event makes no model call.
  - `kb-sweeper`: each stale entry is re-sent with an id of its own for the sweep hour; a still
    stale entry is retried at the next hour with a new id; the same hour keeps the same id;
    `sweepHourUtc` is the UTC hour as `YYYYMMDDHH`.
  - `search-tool`: a property id in the arguments is ignored; the private entry notice and
    `privateTopMatch` for a rank-1 match, the notice alone for a lower rank or no other match.
  - `agent-db`: `searchKnowledgeBase` passes `exclude_private_shared: true`, maps the private
    shared ids and ranks, and throws on a bad row from `match_kb_private_shared`.
  - `guest-reply`: a factual question calls the tool, at most 3 rounds, retry reuse.
  - `kb-isolation`: "The gate code is 4471." of tenant A never reaches tenant B's tool output,
    prompt, saved turn or reply.
- `tests/tenant-agent/kb-search.integration.test.ts` runs against the local stack and skips like
  `agent-token.integration.test.ts`. It also calls `match_kb` with `exclude_private_shared` and
  `match_kb_private_shared`.
- Web: `src/lib/kb-events.unit.test.ts` sends the `kb-<id>-<content_hash>-<updated_at digits>`
  id, the same id when one save is sent twice, and a new id for a reverted edit;
  `src/app/dashboard/kb/actions.unit.test.ts` passes the saved row's `updated_at`.
- pgTAP: `kb_embedding.test.sql`, `match_kb.test.sql`, `match_kb_private_shared.test.sql` and
  `property_unit_embedding_dropped.test.sql` (details in
  `supabase/app_docs/guest-conversation-agent-rls.md`). `kb_embedding.test.sql` also checks that
  `stale_kb_documents` lists the newest edit first.
- Manual check (owner, needs a dev server and an OpenRouter key): add "Parking: free spot behind
  the house", wait for `embed-kb-entry`, then ask as a guest "where can I park?".
- Manual check (owner, needs a dev server): set an invalid OpenRouter key, save an entry, let
  `embed-kb-entry` fail its retries, restore the key, invoke `kb-embedding-sweeper` from the
  Inngest dev UI: the entry is embedded within that sweep (`embedded_hash = content_hash`), not
  after 24 hours.
