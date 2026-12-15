import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/tenant-agent/kb-events.ts receives this event and
// its kb-embedding-sweeper re-sends it with the same name and id rule. Change both together: a
// different id breaks the dedupe between this send and the sweeper.
export const KB_CHANGED_EVENT = "kb/changed";

function kbChangedEventId(kbDocumentId: string, contentHash: string): string {
  return `kb-${kbDocumentId}-${contentHash}`;
}

export type KbChangedEvent = {
  id: string;
  name: typeof KB_CHANGED_EVENT;
  data: { kb_document_id: string };
};

type SavedKbEntry = { id: string; contentHash: string };

// Built at call time so env is read per call (INNGEST_EVENT_KEY in production, INNGEST_DEV=1
// locally) and `next build` passes without env.
async function defaultSend(event: KbChangedEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}

// Tells the agent a knowledge base entry was saved so it re-embeds it. The hash comes from the
// saved row, never from the browser. A failed send is logged with the id only and swallowed: the
// entry is already saved and the agent's hourly sweeper re-sends its event.
export async function notifyKbChanged(
  entry: SavedKbEntry,
  send: (event: KbChangedEvent) => Promise<unknown> = defaultSend,
): Promise<void> {
  const event: KbChangedEvent = {
    id: kbChangedEventId(entry.id, entry.contentHash),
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
