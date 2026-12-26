import { inngest } from "@/lib/inngest";
import { ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";
import {
  KB_CHANGED_EVENT,
  type KbChangedData,
  kbSweepEventId,
  sweepHourUtc,
} from "@/tenant-agent/kb-events";

// Dual write repair for embeddings (issue #40, D2): the dashboard saves an entry before it sends
// kb/changed, so a lost send or a failed embed run leaves the entry stale. Every hour this
// re-sends the event of each entry whose embedded_hash lags its content_hash, with an id of its
// own per hour (not the dashboard's), so a failed run is retried at the next sweep instead of
// after Inngest's 24 hour dedupe window (see kbSweepEventId). stale_kb_documents returns the
// newest edits first.

export interface StaleKbDocument {
  id: string;
  tenant_id: string;
  content_hash: string;
}

export interface KbChangedEvent {
  id: string;
  name: typeof KB_CHANGED_EVENT;
  data: KbChangedData;
}

function toKbChangedEvent(row: StaleKbDocument, sweepHour: string): KbChangedEvent {
  return {
    id: kbSweepEventId(row.id, row.content_hash, sweepHour),
    name: KB_CHANGED_EVENT,
    data: { kb_document_id: row.id },
  };
}

export async function sweepStaleKbDocuments({
  sweepHour,
  findStale,
  send,
}: {
  sweepHour: string;
  findStale: () => Promise<StaleKbDocument[]>;
  send: (events: KbChangedEvent[]) => Promise<unknown>;
}): Promise<number> {
  const rows = await findStale();
  if (rows.length === 0) {
    return 0;
  }
  await send(rows.map((row) => toKbChangedEvent(row, sweepHour)));
  return rows.length;
}

// Service role, ids and hashes only (see sweeper.ts).
async function findStaleKbDocuments(maxRows?: number): Promise<StaleKbDocument[]> {
  const { data, error } = await createAdminClient().rpc(
    "stale_kb_documents",
    maxRows === undefined ? {} : { max_rows: maxRows },
  );
  if (error) {
    throw new Error(`[tenant-agent] stale_kb_documents failed: ${error.message}`);
  }
  return (data ?? []) as StaleKbDocument[];
}

export const kbEmbeddingSweeperFunction = inngest.createFunction(
  {
    id: "kb-embedding-sweeper",
    triggers: scheduledTriggers("kb-embedding-sweeper", "0 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: async () => (await findStaleKbDocuments(1)).length > 0,
      idle: { resent: 0 },
      work: async () => {
        // A memoized step, so a replay builds the same ids.
        const sweepHour = await step.run("sweep-hour", () => sweepHourUtc(new Date()));
        const resent = await sweepStaleKbDocuments({
          sweepHour,
          findStale: () => step.run("find-stale", () => findStaleKbDocuments()),
          send: (events) => step.sendEvent("resend-kb-changed", events),
        });
        return { resent };
      },
    }),
);
