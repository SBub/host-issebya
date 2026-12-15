import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { KB_CHANGED_EVENT, type KbChangedData, kbChangedEventId } from "@/tenant-agent/kb-events";

// Dual write repair for embeddings (issue #40, D2): the dashboard saves an entry before it sends
// kb/changed, so a lost send leaves the entry stale. Every hour this re-sends the event of each
// entry whose embedded_hash lags its content_hash, with the id the dashboard would have used;
// Inngest drops the ones that already arrived.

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

function toKbChangedEvent(row: StaleKbDocument): KbChangedEvent {
  return {
    id: kbChangedEventId(row.id, row.content_hash),
    name: KB_CHANGED_EVENT,
    data: { kb_document_id: row.id },
  };
}

export async function sweepStaleKbDocuments({
  findStale,
  send,
}: {
  findStale: () => Promise<StaleKbDocument[]>;
  send: (events: KbChangedEvent[]) => Promise<unknown>;
}): Promise<number> {
  const rows = await findStale();
  if (rows.length === 0) {
    return 0;
  }
  await send(rows.map(toKbChangedEvent));
  return rows.length;
}

// Service role, ids and hashes only (see sweeper.ts).
async function findStaleKbDocuments(): Promise<StaleKbDocument[]> {
  const { data, error } = await createAdminClient().rpc("stale_kb_documents");
  if (error) {
    throw new Error(`[tenant-agent] stale_kb_documents failed: ${error.message}`);
  }
  return (data ?? []) as StaleKbDocument[];
}

export const kbEmbeddingSweeperFunction = inngest.createFunction(
  { id: "kb-embedding-sweeper", triggers: [{ cron: "0 * * * *" }] },
  async ({ step }) => {
    const resent = await sweepStaleKbDocuments({
      findStale: () => step.run("find-stale", findStaleKbDocuments),
      send: (events) => step.sendEvent("resend-kb-changed", events),
    });
    return { resent };
  },
);
