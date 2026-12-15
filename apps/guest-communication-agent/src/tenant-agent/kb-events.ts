import { z } from "zod";

// LANDMINE: apps/web/src/lib/kb-events.ts sends this event with the same name and id rule.
// Change both together: a different id breaks the dedupe between the web send and the sweeper.
export const KB_CHANGED_EVENT = "kb/changed";

// One id per text version: a save that changes neither title nor body repeats the id and is
// deduped, a new text gets a new id.
export function kbChangedEventId(kbDocumentId: string, contentHash: string): string {
  return `kb-${kbDocumentId}-${contentHash}`;
}

export const kbChangedDataSchema = z.object({ kb_document_id: z.guid() });

export type KbChangedData = z.infer<typeof kbChangedDataSchema>;
