# Tenant Agent Availability and Quote Tools

**Specifications:**

- specs/issue-95-adw-85b387e2-sdlc_planner-availability-quote-agent-tools.md

## Overview

The tenant guest agent answers "is it free?" and "how much?" from the database instead of guessing. Two read-only tools, `check_availability` and `get_quote`, call SQL functions that merge imported calendar blocks and price stays in integer cents. The public unit page shows the busy days of the next six months.

## How it works

The migration `supabase/migrations/20261216203321_availability_quote.sql` adds the functions. Availability is the merged set of `daterange(start, end, '[)')` ranges of `blocked_date`, so a check-out day and the next check-in day never overlap. Dates are the property's local dates (`property.timezone`).

- `public.check_availability(unit_id, check_in, check_out)`: returns `{available, overlapping, calendar_synced_at, feed_count}` as jsonb, or `{"error": code}`.
- `public.quote_stay(unit_id, check_in, check_out, guests)`: returns nights, per-night rows, `total_cents` (bigint) and `currency`, or `{"error": code}`.
- `public.unit_busy_ranges`: merged busy ranges of a unit, window at most 366 days.
- `public.public_busy_days` and `public.public_calendar_synced_at`: anonymous, dates only (no ids, no feed source), window at most 186 days.
- Error codes: `invalid_dates`, `check_out_not_after_check_in`, `in_the_past`, `too_far_ahead`, and for quotes `invalid_guests`, `too_many_guests`. A caller without access (or a unit that does not exist) gets SQL error `42501`.
- Access: a member of the unit's tenant, or an agent token whose conversation is on that unit. A tenant token (no conversation id) has no access.

Agent side:

- `src/tenant-agent/availability-tool.ts`: `check_availability` tool, `isCalendarStale` (a feed that never succeeded, or the oldest success older than 6 hours, when the unit has feeds) and the text sent back to the model. A stale calendar tells the model to call `escalate_to_host` and not to say whether dates are free.
- `src/tenant-agent/quote-tool.ts`: `get_quote` tool and its formatter. A quote ends with "the host will confirm"; booking is not possible in the chat yet.
- `src/tenant-agent/stay-dates.ts`: `stayDatesSchema` (real ISO dates only, an extra `unitId` is stripped) and `buildDateTable`, the table of today and the next 14 days with weekdays in the property zone, used to resolve "next weekend".
- `src/tenant-agent/agent-db.ts`: `checkAvailability` and `quoteStay` read the unit from the conversation row under RLS. The model never supplies a unit id.
- `src/tenant-agent/prompt.ts`: rules to never state availability or a stay price without calling the tools in this turn, to ask when dates or guests are missing, and to repeat exact dates.
- `src/tenant-agent/guest-reply.ts`, `reply-model.ts`: dispatch both tools. One reply is still one reservation and one `usage_event`.
- `src/judges/inputs.ts`: results of both tools count as evidence for the groundedness judge, like search results.
- `src/lib/local-date.ts`: `addDays`, `todayIn`, `isIsoDate`, `weekdayOf`, shared with the iCal sync.

Web side: `apps/web/src/lib/busy-calendar.ts` builds the month grids and `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` renders them under the chat on `/stay/[unitId]`, with "Calendar last updated <time>" when known.

## How to Use

1. A guest asks about dates in the unit chat, giving the dates and number of guests.
2. The agent calls both tools and replies with the exact dates, availability and total, and says the host will confirm.
3. If dates or guests are missing, the agent asks for them and calls no tool.
4. If the calendar is stale, the agent says it cannot confirm and escalates to the host.

## Configuration

None. The 6 hour staleness limit is `STALE_AFTER_MS` in `availability-tool.ts`.

## Testing

- pgTAP: `supabase/tests/{unit_busy_ranges,check_availability,quote_stay,availability_isolation,public_busy_days}.test.sql` (`yarn supabase test db`).
- Vitest unit tests in `tests/tenant-agent/`, `tests/lib/local-date.unit.test.ts` and `apps/web` (`busy-calendar.unit.test.ts`, the stay page test).
- Offline evals: the `availability` category in `evals/tenant-agent/cases/availability.ts`, using an in-memory mirror of the SQL rules in `fixture-store.ts` and the new `tools_called` / `tools_not_called` checks. Only the offline smoke test runs in CI; the real-model eval costs money.

## Notes

- Most of the change is in `apps/guest-communication-agent`; it also touches `supabase/` and `apps/web`.
- `evals/baseline.json` has no `availability` row until the owner runs the eval with `--update-baseline`; `--check` skips rows missing on one side.
- The stay page computes "today" in UTC because `get_public_unit` does not return the time zone, so "past" days may be off by one around midnight. The functions themselves use the property zone.
- Extension points: M4 adds `booking` rows (hold or confirmed) to `private.unit_busy_ranges_raw`; M3.3 adds seasonal prices inside `quote_stay`. Public signatures stay.
