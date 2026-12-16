# Chore: record the knowledge-base entry embeddings in the offline eval usage and cost totals

## Metadata

issue_number: `98`
adw_id: `e25ed1d7`
issue_json: `{"number":98,"title":"tech debt: The usage and cost totals leave out the embedding of knowledge-base entries. `fixture-store.ts` `emb","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/97 (run `8a76ab25`) ... make `embedOnce` record its paid embedding calls ... extend the smoke test ... add a line to `app_docs/tenant-agent-offline-evals.md` (Cost section) ... Original issue: #61"}`

## Chore Description

The tenant agent's offline eval suite (`apps/guest-communication-agent/evals/tenant-agent/`) reports
usage and cost totals (`sumUsage` in `runner.ts`, printed by `formatReport` in `report.ts` as the
"Usage: ... embedding calls" and "Cost:" lines). `sumUsage` sums `run.llmCalls`, which only holds
what the agent loop records through `store.recordLlmCall`: the guest-reply model calls
(`guest-reply.ts`) and the guest-query embeddings (`search-tool.ts`, via `withLlmCallRecord`).

The fixture store (`fixture-store.ts`, `createFixtureStore`) embeds every knowledge-base entry
visible to the case's unit the first time `searchKnowledgeBase` runs, through `embedOnce`, which
calls `embedEntry` (in online mode `createCachedEmbedText()`, the real paid `embedText` behind a
disk cache) and never records anything. On a cold cache (first local run, or a CI run after the
`actions/cache` key changes) these KB-entry embeddings are real paid calls, but the report's
embedding-call count and cost leave them out, and the app doc's Cost figures ("96 embedding calls",
"about USD 0.14") are query embeddings only.

Fix: make `embedOnce` record one `LlmCallRecord` with `purpose: "embedding"` for every call it
really makes (not for the in-run memoised repeats), into `recorded.llmCalls`, by wrapping the
`embedEntry` call in the same `withLlmCallRecord` helper production uses for KB entries
(`src/tenant-agent/embed-kb-entry.ts`) and query embeddings (`src/tenant-agent/search-tool.ts`).
`sumUsage` then counts them with no change. Disk-cache hits from `createCachedEmbedText` already
return `inputTokens: 0, costUsd: 0`, so a warm run still costs zero for them (they count as
embedding calls at $0, exactly like warm query embeddings already do). Then update the smoke test's
expected embedding-call count and document the behaviour in the app doc's Cost section.

Target workspace: `apps/guest-communication-agent` (only). No `supabase/` change, no `apps/web`
change, no UI.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - ADW profile: commands, filter rule (`--filter=./apps/guest-communication-agent`), protected actions (never run `yarn workspace guest-communication-agent eval`, it costs money).
- `AGENTS.md` - repo conventions (yarn only, conventional commits, lefthook).
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions: comment only genuine landmines, no narrative comments.
- `apps/guest-communication-agent/ENGINEERING.md` - workspace deep dive (read for context on llm_call recording).
- `docs/conditional-docs.md` - the index; its entry for `tenant-agent-offline-evals.md` matches this chore (eval suite usage/cost). No new entry needed: no new doc is added.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - the feature doc; its "Usage and cost totals" bullet (around line 98) and "## Cost" section (around line 117) must say KB-entry embeddings are included.
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - context on how `match_kb` and KB embeddings work in production (read only).
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts` - the change: `embedOnce` in `createFixtureStore` must record its calls; `FixtureStoreParams` gains `runId`.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - `runCase` passes the new `runId` to `createFixtureStore`; `sumUsage` already sums every `purpose: "embedding"` record in `run.llmCalls` and needs no change.
- `apps/guest-communication-agent/evals/tenant-agent/embedding.ts` - `createCachedEmbedText` (cache hit returns `inputTokens: 0, costUsd: 0`) and `keywordEmbedText` (offline: `inputTokens: null, costUsd: 0`, model `eval/keyword`). Read only.
- `apps/guest-communication-agent/src/tenant-agent/llm-calls.ts` - `LlmCallRecord`, `withLlmCallRecord` (records an ok row with usage, or an error row then rethrows; goes through `recordLlmCallSafely`). Read only, reused.
- `apps/guest-communication-agent/src/tenant-agent/embed-kb-entry.ts` and `src/tenant-agent/search-tool.ts` - the production pattern to copy (`{ conversationId, runId, purpose: "embedding", model: EMBEDDING_MODEL }` base and the usage mapper). Read only.
- `apps/guest-communication-agent/src/tenant-agent/embeddings.ts` - `EmbeddingResult`, `EMBEDDING_MODEL`. Read only.
- `apps/guest-communication-agent/evals/tenant-agent/fixtures/one-room.ts` (6 property-wide KB entries in `casa-azul`) and `fixtures/sparse-kb.ts` (1 property-wide entry in `quinta`) - determine the new expected counts in the smoke test.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - the offline smoke test; its "sums the usage of every model and embedding call" test asserts `embeddingCalls: 4` and must change; a new focused fixture-store test goes here too.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Record KB-entry embeddings in the fixture store

- In `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts`:
  - Import `withLlmCallRecord` from `@/tenant-agent/llm-calls` (keep the existing `LlmCallRecord` type import) and `EMBEDDING_MODEL` from `@/tenant-agent/embeddings` (next to `EmbeddingResult` and `kbEmbeddingInput`).
  - Add `runId: string` to `FixtureStoreParams` and destructure it in `createFixtureStore`.
  - Change `embedOnce` so the not-memoised branch makes the call through `withLlmCallRecord`, recording into `recorded.llmCalls`:
    ```ts
    function embedOnce(text: string): Promise<number[]> {
      let embedding = entryEmbeddings.get(text);
      if (!embedding) {
        embedding = withLlmCallRecord(
          { conversationId: null, runId, purpose: "embedding", model: EMBEDDING_MODEL },
          async (record) => {
            recorded.llmCalls.push(record);
          },
          () => embedEntry(text),
          (result) => ({
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: null,
            costUsd: result.costUsd,
          }),
        ).then((result) => result.embedding);
        entryEmbeddings.set(text, embedding);
      }
      return embedding;
    }
    ```
    The promise is created and stored in the map synchronously, so two concurrent lookups of the same text in one run still make (and record) one call. `conversationId: null` mirrors production `embed-kb-entry.ts` (a KB entry embedding belongs to no conversation). On a throw `withLlmCallRecord` records an `error`/`timeout` row and rethrows, which keeps today's failure behaviour (the search fails, the run records an error).
  - Add no comment unless a genuine landmine (per workspace `AGENTS.md`); at most a one-line note on `embedOnce` that each real call is recorded as an `embedding` llm call so the report's totals include KB entries, cache hits at $0.

### 2. Pass the run id from the runner

- In `apps/guest-communication-agent/evals/tenant-agent/runner.ts` `runCase`, compute `const runId = \`eval-${evalCase.id}-${repeat}\``once, pass`runId`to`createFixtureStore`, and reuse it for the existing `runId:`argument of`runGuestReply` (replacing the duplicated template literal there).
- Do not change `sumUsage`: it already counts every `purpose === "embedding"` record as an embedding call and sums its tokens and cost.

### 3. Update and extend the smoke test

- In `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`, "sums the usage of every model and embedding call": change `embeddingCalls: 4` to `embeddingCalls: 18`. Derivation (write it as a short inline comment next to the number): 4 query embeddings (wifi x2, hair dryer x2; the gate code case does not search) plus the KB entries each searching run embeds once: `one-room`/`casa-azul` has 6 entries (2 wifi runs = 12), `sparse-kb`/`quinta` has 1 (2 dryer runs = 2); 4 + 12 + 2 = 18. `inputTokens`, `outputTokens` and `costUsd` stay as they are (offline keyword embeddings have `inputTokens: null`, `costUsd: 0`). Verify the 6 and 1 counts against the fixtures before writing the number.
- Add a new `describe("createFixtureStore", ...)` block (import `createFixtureStore` alongside the existing `fixture-store` imports) with one test: build a store over `FIXTURES["one-room"]`, `casa-azul`, `room`, `thread: []`, any question, `runId: "run-1"`, `minSimilarity: 0`, `now: () => EVAL_NOW`, and an `embedEntry` stub that returns `{ embedding: keywordEmbedding(value), model: "test/embed", inputTokens: 7, costUsd: 0.0001 }` and counts its calls. Call `store.searchKnowledgeBase(keywordEmbedding("wifi"))` twice. Expect: the stub was called 6 times (memoised across the two searches); `recorded.llmCalls` has 6 records, each with `purpose: "embedding"`, `runId: "run-1"`, `conversationId: null`, `model: "test/embed"`, `inputTokens: 7`, `costUsd: 0.0001`, `status: "ok"`. Optionally a second case where the stub throws for one entry: the search rejects and that entry's record has `status: "error"`.

### 4. Document it

- In `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`:
  - The "Usage and cost totals" bullet (around line 98): say embedding calls include the guest-query embeddings and the KB-entry embeddings the fixture store makes (each visible entry once per case run).
  - The "## Cost" section: add a line saying KB-entry embedding is included in the embedding-call count and the cost; on a cold cache those calls are paid and show in the cost, on a warm cache (`evals/.cache/embeddings/`) they count as calls at $0. State that the baseline-run figures above ("96 embedding calls", "about USD 0.14") predate this and count query embeddings only, so the next full run reports a higher embedding-call count. Do not invent a new figure (the paid suite is never run in this chore).
- No em-dashes. `docs/conditional-docs.md` needs no change (no new doc; the existing entry still fits).

### 5. Validate

- Run every command in `Validation Commands` below, in order, and fix any failure without weakening a rule, type or test.

## Test Coverage

- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`, "sums the usage of every model and embedding call" (Vitest unit, `*.unit.test.ts`): the expected `embeddingCalls` becomes 18; today the suite reports 4, so the test fails without the change and catches any future regression that drops KB-entry embeddings from the totals.
- New `createFixtureStore` test in the same file (Vitest unit): proves each real KB-entry embedding is recorded once with its model, tokens and cost from the `EmbeddingResult` (the offline smoke run cannot show cost, since keyword embeddings are free) and that memoised repeats in one run record nothing.
- The paid eval (`yarn workspace guest-communication-agent eval`) is not run: it costs money and the profile forbids it in the test phase. The doc change needs no test.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `runId` param and `withLlmCallRecord` usage type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules on the changed eval and test files.
- `yarn prettier --check .` - formatting, including the app doc.
- `yarn knip` - no unused export or import introduced.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the smoke test with the new count and the new fixture-store test pass (integration tests may skip without the local stack; that is expected).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.

## Notes

- Counting choice: a run's "embedding calls" counts every embedding call the run makes, cache hits included at $0, which is how query embeddings are already counted (`search-tool.ts` records every `embedText` call, cached or not). KB entries are memoised per case run (the store is created per run), so a full run counts each visible entry once per searching case run.
- Recording into `recorded.llmCalls` (rather than a separate `kbEmbeddingCalls` field) keeps `sumUsage`, `CaseRun` and the report JSON shape unchanged, and matches production, where KB-entry embeddings are `llm_call` rows with `purpose: "embedding"` too.
- No database, web, E2E or browser review: the change is eval tooling and docs in one workspace.
- Commit scope: `guest-communication-agent` (e.g. `chore(guest-communication-agent): count KB entry embeddings in eval usage and cost`).
