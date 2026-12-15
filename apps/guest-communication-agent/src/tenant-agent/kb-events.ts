import { z } from "zod";

// LANDMINE: apps/web/src/lib/kb-events.ts sends this event with the same name and data shape.
// Change both together. The ids are deliberately different (see kbSweepEventId).
export const KB_CHANGED_EVENT = "kb/changed";

// LANDMINE: Inngest drops an event whose id it has seen in the last 24 hours, so the id must
// change for every attempt that should run. One id per entry, text and sweep hour
// (`kb-<id>-<content_hash>-sweep-<YYYYMMDDHH>`, UTC) lets the next hourly sweep retry a failed
// run. Duplicates are made harmless by embed-kb-entry (concurrency 1 per entry and its
// up_to_date skip), not by the id.
export function kbSweepEventId(
  kbDocumentId: string,
  contentHash: string,
  sweepHour: string,
): string {
  return `kb-${kbDocumentId}-${contentHash}-sweep-${sweepHour}`;
}

// YYYYMMDDHH of `at` in UTC.
export function sweepHourUtc(at: Date): string {
  return at.toISOString().slice(0, 13).replace(/\D/g, "");
}

export const kbChangedDataSchema = z.object({ kb_document_id: z.guid() });

export type KbChangedData = z.infer<typeof kbChangedDataSchema>;
