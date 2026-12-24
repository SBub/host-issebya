import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/tenant-agent/kb-events.ts receives this event with
// the same name and data shape; change both together. Its kb-embedding-sweeper re-sends with its
// own id per hour, so the two ids intentionally differ.
export const KB_CHANGED_EVENT = "kb/changed";

// LANDMINE: Inngest drops an event whose id it has seen in the last 24 hours. The id is
// `kb-<id>-<content_hash>-<updated_at digits>`: updatedAt is the saved row's updated_at exactly
// as PostgREST returned it, digits only, never parsed into a Date (it would lose microseconds).
// The database bumps it on every save, so a reverted edit gets a new id and is not dropped, while
// a retried send of one save keeps its id.
function kbChangedEventId(kbDocumentId: string, contentHash: string, updatedAt: string): string {
  return `kb-${kbDocumentId}-${contentHash}-${updatedAt.replace(/\D/g, "")}`;
}

export type KbChangedEvent = {
  id: string;
  name: typeof KB_CHANGED_EVENT;
  data: { kb_document_id: string };
};

type SavedKbEntry = { id: string; contentHash: string; updatedAt: string };

// Built at call time so env is read per call (INNGEST_EVENT_KEY in production, INNGEST_DEV=1
// locally) and `next build` passes without env.
async function defaultSend(event: KbChangedEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}

// Tells the agent a knowledge base entry was saved so it re-embeds it. The hash and updated_at
// come from the saved row, never from the browser. A failed send is logged with the id only and
// swallowed: the entry is already saved and the agent's hourly sweeper re-sends the event with
// its own id.
export async function notifyKbChanged(
  entry: SavedKbEntry,
  send: (event: KbChangedEvent) => Promise<unknown> = defaultSend,
): Promise<void> {
  const event: KbChangedEvent = {
    id: kbChangedEventId(entry.id, entry.contentHash, entry.updatedAt),
    name: KB_CHANGED_EVENT,
    data: { kb_document_id: entry.id },
  };
  try {
    await send(event);
  } catch (err) {
    console.error("[kb-events] could not send the kb/changed event", {
      kb_document_id: entry.id,
      error: err instanceof Error ? err.name : "unknown",
    });
  }
}
