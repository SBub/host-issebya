# Feature: Host emails show a preview of the guest's message

## Metadata

issue_number: `314`
adw_id: `8b085ce2`
issue_json: ``{"number":314,"title":"Host emails: show a preview of the guest's message instead of 'New message from the guest'","body":"## Why\n\nThe host emails for guest messages on the Free plan are not useful. The owner received the digest \"2 guests are waiting for your answer\" with:\n\n```\nSea View Apartment, waiting 12 hours: New message from the guest\nSea View Apartment, waiting 11 hours: New message from the guest\nAnswer in your Inbox\n```\n\nA direct message (no assistant, Free plan) gets the fixed question text \"New message from the guest\" (`20261223115704_free_plan_guest_messaging.sql`), and `emails.ts` deliberately never puts the guest's words in an email. The owner decided (2026-12-24) to change that: **show a preview of the guest's message** instead of the repeated fixed line, so the host knows what is asked without opening the app.\n\n## Scope\n\n- **Digest (`host_questions_waiting`) and the single email (`host_new_question`):** for a direct item, show the guest's **latest** message in that conversation as a preview, read at send time: plain text, whitespace collapsed, cut to 140 characters at a word boundary with \"...\" when longer. Format: `Sea View Apartment, waiting 12 hours: \"Is there parking near the flat?\"`. Agent questions keep the agent's question text as today.\n- If the conversation has no guest message any more (deleted), fall back to the current fixed text.\n- **Link each line to its conversation** in the new two-pane inbox (`/dashboard/inbox/<conversationId>`) in the HTML version; keep \"Answer in your Inbox\" at the end.\n- Read the preview in the existing service-role RPCs that build the email context (`outbox_questions_waiting_email`, `outbox_host_question_email`) with an additive migration (`create or replace`, same signatures and grants), or in the worker, whichever keeps one query per email. Never log the preview text.\n- Keep escaping: the preview goes through `escapeHtml` in HTML and is plain in text.\n- Update the comments that say \"never the guest's message text\", and the docs (`apps/web/app_docs/host-inbox.md`, `supabase/app_docs/unanswered-question-inbox.md`) to record the new rule and its reason: the host needs to see the question; the preview is short and only goes to the tenant's own members.\n- Tests: email builders (preview, truncation at 140 with a word boundary, HTML escaping of `<script>`, fallback text, per-line links), and the RPC against the local stack (returns the latest guest message of the right conversation only, never another tenant's).\n\n## Out of scope\n\nNo change to when emails are sent, to the reminder schedule, or to the fixed question text stored in `unanswered_question` (the inbox shows the thread anyway).\n\n## Acceptance\n\n- The digest for two direct messages lists each with its own quoted preview and a link to its conversation.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Feature Description

Hosts on the Free plan answer guests themselves. The two emails that tell them about a guest message (the immediate `host_new_question` and the `host_questions_waiting` digest) say only that there is a message. After this change both show a short quoted preview of the guest's latest message, and each line of the HTML digest links to its conversation in the inbox. Agent questions keep the agent's question text.

## User Story

As a host on the Free plan
I want to see what the guest wrote in the email
So that I know what is asked, and how urgent it is, without opening the app

## Problem Statement

A direct item (`unanswered_question.direct`) stores the fixed question "New message from the guest". The digest prints it once per item, so every line reads the same, and the single email shows no content. No line leads to its own conversation.

## Solution Statement

- **Database:** one migration replaces the two email context readers with `create or replace`, keeping arguments, return columns and grants. For a direct item they also read the latest guest message of that item's conversation, so each email still needs one query.
- **Worker:** `emails.ts` builds the preview (collapse whitespace, cut, quote) and links each digest line to its conversation. `outbox-db.ts` maps the new fields.
- **Docs and comments:** record the new rule and its reason.

### Facts found in the code

- `outbox_host_question_email` returns a fixed table that includes `direct`. Postgres refuses `create or replace` when the return columns change, so no column can be added to it.
- The production `hostNewQuestionEmail` ignores `question` when `direct` is true. The meaning of `question` can therefore change for direct items without breaking old code.
- `outbox_questions_waiting_email` returns `questions jsonb`. The production worker reads `question`, `unit_name` and `created_at` by name, so extra keys are compatible.
- `unanswered_question_message_fkey` is `on delete cascade`: deleting the message that opened an item deletes the item. The missing message fallback is therefore a safety net, not a common path. Deleting a later message makes the previous one the latest.
- A guest message of spaces only is valid (`free_plan_guest_messages.test.sql`), so a preview can be empty.
- The index `message_guest_conversation_id_created_at_idx` (`conversation_id, created_at` where `role = 'guest'`) already serves the lookup. No new index.

### Decisions the implementer must keep

1. **Single email:** for a direct item `outbox_host_question_email.question` is the latest guest message, or null when there is none. For an agent question it stays `q.question`. Do not drop and recreate the function.
2. **Digest:** `question` keeps its stored text for every item. Each element gains `conversation_id` and `guest_message` (null for an agent question, or when there is no guest message). Never put the guest's text in the digest's `question`: after a rollback the old worker would print it uncut.
3. **Only direct items carry guest text.** An agent question's guest message is never returned.
4. **Latest** means `order by m.created_at desc, m.id desc limit 1` among `role = 'guest'` rows with the item's `tenant_id` and `conversation_id`.
5. **The cut lives in TypeScript,** in one helper used by both builders. SQL returns the raw message.
6. **At most 140 characters of the message, then "..."**. The dots are not counted in the 140. Characters are code points, so an emoji is never split into broken halves. A first word longer than 140 is cut at 140.
7. **An empty preview uses the fallback,** the same as a missing message: the digest prints the stored fixed text without quotes, the single email prints only "A guest sent you a message about <unit>."
8. **The whole digest line is the link** in HTML, for agent questions too. The plain text version has no per-line links.
9. **Nothing logs the preview.** Add no log line and put no message text in an error, in the outbox payload or in `last_error`.

### SQL design

```sql
-- outbox_host_question_email: only this select column changes
case
  when q.direct then (
    select m.content
    from public.message m
    where m.tenant_id = q.tenant_id
      and m.conversation_id = q.conversation_id
      and m.role = 'guest'
    order by m.created_at desc, m.id desc
    limit 1
  )
  else q.question
end,

-- outbox_questions_waiting_email: two keys added to jsonb_build_object
'conversation_id', q.conversation_id,
'guest_message', case when q.direct then ( /* the same subquery */ ) end
```

### Builder design

```ts
const PREVIEW_MAX = 140;

// One line of plain text, or null when nothing is left to show.
function messagePreview(message: string | null): string | null {
  const text = (message ?? "").replace(/\s+/g, " ").trim();
  if (!text) {
    return null;
  }
  const chars = Array.from(text);
  if (chars.length <= PREVIEW_MAX) {
    return `"${text}"`;
  }
  const head = chars.slice(0, PREVIEW_MAX).join("");
  // The cut already falls between two words when the next character is a space.
  const lastSpace = chars[PREVIEW_MAX] === " " ? -1 : head.lastIndexOf(" ");
  return `"${(lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()}..."`;
}
```

Expected digest for two direct messages (text version):

```
Sea View Apartment, waiting 12 hours: "Is there parking near the flat?"
Sea View Apartment, waiting 11 hours: "Can we check in at 13:00?"

Answer in your Inbox: https://app.test/dashboard/inbox
```

Expected single email (text version):

```
A guest sent you a message about Sea View Apartment.

Message: "Is there parking near the flat?"

Answer it in your inbox: https://app.test/dashboard/inbox
```

## Relevant Files

Use these files to implement the feature:

- `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: conventions, migration rules and comment rules.
- `docs/design/multi-tenant.md` (D4 service role scope, D6 outbox, D9 inbox): the decisions this touches. It does not say what the email body holds, so it needs no edit.
- `apps/guest-communication-agent/src/outbox/emails.ts`: contexts, `escapeHtml`, `htmlPage`, `hostNewQuestionEmail`, `hostQuestionsWaitingEmail` and the two comments to change.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`: `hostQuestionEmailContext` and `questionsWaitingEmailContext`.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts`: calls the builders. Read only, no change expected.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`, `outbox-db.unit.test.ts`, `process-outbox.unit.test.ts`: tests and typed fixtures to extend.
- `supabase/migrations/20261223095217_host_questions_waiting_reminder.sql`: current `outbox_questions_waiting_email`. Copy from it, never edit it.
- `supabase/migrations/20261223115704_free_plan_guest_messaging.sql`: current `outbox_host_question_email` and the direct items. Copy from it, never edit it.
- `supabase/tests/host_questions_waiting.test.sql`: one assertion compares a whole digest element and must gain the two keys.
- `supabase/tests/free_plan_guest_messages.test.sql`, `supabase/tests/outbox.test.sql`: existing coverage of the readers. They must stay green unchanged.
- `apps/web/src/lib/routes.ts`: `inboxConversationPath`, the route the links must match. Read only: the agent app cannot import from the web app.
- `docs/conditional-docs.md`: matched entries are the next four documents.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: describes both emails and says they never hold the guest's text.
- `apps/web/app_docs/host-inbox.md`: direct items and reminder emails.
- `supabase/app_docs/unanswered-question-inbox.md`: direct items and the digest reader.
- `supabase/app_docs/backward-compatible-migrations.md`: the lint and the `old-code-new-schema` job.

### New Files

- `supabase/migrations/<timestamp>_host_email_message_preview.sql`: the two replaced readers. Create it with `yarn supabase migration new host_email_message_preview`.
- `supabase/tests/host_email_message_preview.test.sql`: pgTAP for the preview source and its isolation.

## Implementation Plan

### Phase 1: Foundation

Replace the two readers in a new migration and prove with pgTAP that they return the right message.

### Phase 2: Core Implementation

Add the preview helper and the per-line links to the email builders, and map the new fields in `outbox-db.ts`.

### Phase 3: Integration

The worker's flow, schedule, dedupe keys and skips do not change. Update the docs and comments that state the old rule.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the migration

- Run `yarn supabase migration new host_email_message_preview`. The timestamp must sort after `20261224163359`.
- Start with a short header comment: what changes, issue #314, and that both functions keep their arguments, return columns and grants.
- `create or replace` both functions. Copy each full body from the migration named in Relevant Files and change only what "SQL design" shows. Keep `language sql`, `stable`, `security definer` and `set search_path = ''`.
- Qualify every column: both functions have parameters or output columns named like table columns.
- Rewrite both `comment on function` texts. Say what `question` or `guest_message` holds for a direct item, when it is null, and that it goes only to the tenant's own members.
- Repeat the `revoke all ... from public, anon, authenticated` and `grant execute ... to service_role` lines for both, so the file shows the grants.
- Run `yarn lint:migrations`. No `squawk-ignore` is needed.

### 2. Write the pgTAP tests

- Create `supabase/tests/host_email_message_preview.test.sql` with `begin; select plan(n); select tests.seed_two_tenants();`, ending in `select * from finish(); rollback;`. Both seeded tenants must be on Free.
- `now()` is constant in the transaction, so insert guest messages as the superuser with explicit, distinct `created_at` values later than the seeded ones. Clear the seeded questions of both tenants first.
- Setup: conversation A, a second conversation of tenant A for guest `...d2` (as in `host_questions_waiting.test.sql`), and conversation B. Give B the newest message of all.
- Call the readers as `service_role` (`set_config('role', 'service_role', true)`) and assert:
  - the digest of tenant A has two elements, each with its own `conversation_id` and its own latest `guest_message`, and nothing of tenant B;
  - `question` of a direct element is still "New message from the guest";
  - a host message newer than the guest's is not returned;
  - `outbox_host_question_email` returns the latest guest message as `question` for each direct item;
  - after deleting the latest guest message (one that did not open the item), both readers return the previous one;
  - an agent question (`direct` false) has a null `guest_message` in the digest and its own text in the single reader.
- In `supabase/tests/host_questions_waiting.test.sql`, add `conversation_id` and a null `guest_message` to the expected object of "a deleted unit gives a null unit name". Weaken nothing.

### 3. Change the email builders

- In `apps/guest-communication-agent/src/outbox/emails.ts`:
  - `HostQuestionContext.question` becomes `string | null`. Comment: the agent's question; for a direct item the guest's latest message, null when there is none.
  - Each `HostQuestionsWaitingContext.questions` element gains `conversationId: string` and `guestMessage: string | null` (null for an agent question).
  - Add `messagePreview` as in "Builder design".
  - `hostNewQuestionEmail`: for a direct item, add the paragraph `Message: <preview>` when there is a preview. Subject, first sentence, agent wording and inbox link do not change.
  - `hostQuestionsWaitingEmail`: each line ends with `messagePreview(guestMessage) ?? question`. In HTML each line is `<p><a href="<base>/dashboard/inbox/<conversationId>">line</a></p>`.
  - Let `htmlPage` accept a paragraph that is either a string or `{ text, link }`, so escaping of text and `href` stays in one place. Other callers do not change.
  - Replace both "never the guest's message text" comments with the new rule, stated once at `messagePreview` and referenced from the other place: a short preview of a direct message is allowed because the host needs to see the question and the email goes only to the tenant's own members; never log it.
  - Leave the comment above `guestHostAnswerEmail` as it is: the guest email still has no message text.

### 4. Map the new fields

- In `apps/guest-communication-agent/src/outbox/outbox-db.ts`: type `question` as `string | null` in `hostQuestionEmailContext`; read `conversation_id` and `guest_message` in `questionsWaitingEmailContext`.
- Error messages keep only the function name and the database error.

### 5. Extend the unit tests

- `emails.unit.test.ts`:
  - Replace "says a guest sent a message for a direct item, without any question text", which asserts the old rule. The new test asserts the exact text with the quoted preview, and still no "Question:" and no "assistant".
  - Direct item with null, and with a message of spaces only: today's text, no quotes, no "Message:".
  - Digest with two direct messages: exact text, and in HTML each line inside a link to its own conversation, with "Answer in your Inbox" last.
  - Digest fallback: null `guestMessage` prints "New message from the guest" without quotes, still linked.
  - Agent question in the digest: text as today, unquoted, linked to its conversation.
  - Preview table: newlines, tabs and repeated spaces collapse to one space; exactly 140 characters is not cut; 141 or more is cut at the last full word with "..."; a word that ends exactly at 140 is kept; one word of 200 characters is cut at 140; an emoji at the cut is not broken.
  - Escaping: `<script>alert("x")</script>` is raw in the text version and escaped in HTML, in both emails, with no `<script>` in `html`.
- `outbox-db.unit.test.ts`: the digest mapping test gains the two fields, one element direct and one not. Add a test that `hostQuestionEmailContext` keeps a null `question` for a direct row.
- `process-outbox.unit.test.ts`: add the new fields to the typed fixtures.

### 6. Update the docs

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`:
  - The `host_new_question` section: the direct item text with its preview, instead of "Neither ever holds the guest's text".
  - The digest paragraph: `conversation_id`, `guest_message`, the line format and the per-line link.
  - "Recipients and links": the preview rule and its reason. The guest email still never holds the message text.
  - "Remaining gap": `host_new_question` joins the emails whose body can change between two attempts, because a newer guest message changes the preview. The effect is the one already described there.
  - "Tests": the new pgTAP file and the new builder cases.
- `apps/web/app_docs/host-inbox.md`, "Direct items" and "Reminder emails": the stored question stays the fixed text, the emails show a preview of the latest guest message, and why.
- `supabase/app_docs/unanswered-question-inbox.md`, "Direct items" and the digest reader: replace "so it never holds the guest's words" with the new rule and its reason, and name the migration.
- `docs/conditional-docs.md`: in the existing entry of `outbox-email-notifications.md` add "When changing the guest message preview in host emails (`messagePreview`)"; in the entry of `unanswered-question-inbox.md` add `outbox_host_question_email` next to `outbox_questions_waiting_email`.

### 7. Browser coverage

- None. The change is in email bodies, a workspace ADW may not start, and `apps/web` gets only a doc edit. The builder tests assert the exact text and HTML.

### 8. Validate

- Run every command in `Validation Commands` and fix what fails.

## Testing Strategy

### Unit Tests

Vitest in `apps/guest-communication-agent/tests/outbox/`: the builders (preview, cut, escaping, fallback, links) and the row mapping. No provider or database is called.

### Test Coverage

- `emails.unit.test.ts` (unit): catches a missing, uncut or unescaped preview, a wrong fallback and a line that links to the wrong conversation. Fails today: no preview or per-line link exists.
- `outbox-db.unit.test.ts` (unit): catches a new field dropped between the RPC and the builder. Fails today: the fields are not mapped.
- `host_email_message_preview.test.sql` (pgTAP, local stack): catches a message from another conversation or tenant, an older message, a host message, and guest text returned for an agent question. Fails today: the readers return no message.
- `host_questions_waiting.test.sql` (pgTAP): pins the exact digest element, including a null `guest_message` for an agent question.
- No new Vitest integration test: pgTAP already runs the same functions as `service_role` on the same local database.

### Edge Cases

- Message of exactly 140 characters, 141 characters, and one long word or URL.
- Newlines, tabs, repeated spaces, and a message of spaces only.
- Quotes, `&`, `<script>` and emoji in the message.
- Two conversations of one tenant about the same unit.
- A host message newer than the guest's.
- The latest guest message deleted.
- A deleted unit ("Deleted unit" in the line) with a preview.
- Direct and agent items in one digest (after a plan change).
- More than 10 open items: still 10 lines.

## Acceptance Criteria

- The digest for two direct messages lists each with its own quoted preview and, in HTML, a link to `/dashboard/inbox/<its conversation id>`.
- "Answer in your Inbox" is still the last link of the digest.
- The single email for a direct item shows the quoted preview of the guest's latest message.
- A preview has at most 140 characters of the message, ends at a word boundary, and has "..." only when it was cut.
- Agent questions show the agent's question text exactly as today.
- A direct item without a guest message, or with only spaces, shows today's fixed text.
- Neither reader returns a message of another conversation or tenant.
- Both functions keep their arguments, return columns and service role only grants. `yarn lint:migrations` passes with no ignore comment.
- No log line, error text or outbox payload holds the preview.
- No comment or doc still says that host emails never hold the guest's text.
- Schedule, dedupe keys and the stored question text are unchanged.
- Typecheck, lint, format, knip, unit tests, pgTAP and build pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the context types and every fixture agree.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint rules.
- `yarn prettier --check .`: formatting, docs included.
- `yarn knip`: no dead code or unused export.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: builders, mapping and worker.
- `yarn turbo run build --filter=./apps/guest-communication-agent`: the app still builds.
- `yarn lint:migrations`: the new migration follows the backward compatibility rules.
- `yarn supabase start`: the local database (reuses a running one, leave it running).
- `yarn supabase db reset`: every migration applies from zero, local only.
- `yarn supabase test db`: all pgTAP tests, the new file included.
- `yarn check:em-dash`: no em-dash. It reads tracked files only, so run it after `git add`.

## Notes

- **Expected failure in the release pull request.** `old-code-new-schema` runs the tests of `main` against the new schema. `host_questions_waiting.test.sql` on `main` compares a whole digest element, so its test "a deleted unit gives a null unit name" fails there because of the two added keys. Production code still works, since it reads the keys by name. This is case 4 in `supabase/app_docs/backward-compatible-migrations.md`: there is no bypass, so the owner decides. Name it in the pull request description.
- The per-line link applies to the digest only. The single email has one item and keeps its "Open your inbox" link.
- After an upgrade from Free, a direct item can still be open while the assistant answers newer messages. The preview then shows the newest guest message of the conversation, as the issue asks.
- The preview is the guest's own text, so a mail client may turn a URL in the plain text version into a link. In HTML the whole line already links to the inbox.
- No new dependency and no new environment variable.
