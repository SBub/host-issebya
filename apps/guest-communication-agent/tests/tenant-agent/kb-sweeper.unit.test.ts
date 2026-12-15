import { describe, expect, it, vi } from "vitest";
import { KB_CHANGED_EVENT, kbChangedEventId } from "@/tenant-agent/kb-events";
import { sweepStaleKbDocuments } from "@/tenant-agent/kb-sweeper";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));

const rows = [
  {
    id: "00000000-0000-0000-0006-00000000000a",
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    content_hash: "aaa111",
  },
  {
    id: "00000000-0000-0000-0006-00000000000b",
    tenant_id: "00000000-0000-0000-0000-00000000000b",
    content_hash: "bbb222",
  },
];

describe("sweepStaleKbDocuments", () => {
  it("repairs a lost event: re-sends exactly the event the dashboard would have sent", async () => {
    const send = vi.fn(async () => undefined);
    expect(await sweepStaleKbDocuments({ findStale: async () => rows, send })).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([
      {
        id: "kb-00000000-0000-0000-0006-00000000000a-aaa111",
        name: KB_CHANGED_EVENT,
        data: { kb_document_id: rows[0]?.id },
      },
      {
        id: "kb-00000000-0000-0000-0006-00000000000b-bbb222",
        name: KB_CHANGED_EVENT,
        data: { kb_document_id: rows[1]?.id },
      },
    ]);
    expect(kbChangedEventId(rows[0]?.id as string, "aaa111")).toBe(
      "kb-00000000-0000-0000-0006-00000000000a-aaa111",
    );
  });

  it("sends nothing when no entry is stale", async () => {
    const send = vi.fn(async () => undefined);
    expect(await sweepStaleKbDocuments({ findStale: async () => [], send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("carries ids only, never the tenant or any text", async () => {
    const send = vi.fn(async (_events: unknown[]) => undefined);
    await sweepStaleKbDocuments({ findStale: async () => rows, send });
    const [events] = send.mock.calls[0] as [{ data: Record<string, unknown> }[]];
    for (const event of events) {
      expect(Object.keys(event.data)).toEqual(["kb_document_id"]);
    }
  });
});
