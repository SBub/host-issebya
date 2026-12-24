import { describe, expect, it, vi } from "vitest";
import { KB_CHANGED_EVENT, sweepHourUtc } from "@/tenant-agent/kb-events";
import { type KbChangedEvent, sweepStaleKbDocuments } from "@/tenant-agent/kb-sweeper";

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

async function sweptIds(sweepHour: string): Promise<string[]> {
  const send = vi.fn(async (_events: KbChangedEvent[]) => undefined);
  await sweepStaleKbDocuments({ sweepHour, findStale: async () => rows, send });
  const [events] = send.mock.calls[0] as [KbChangedEvent[]];
  return events.map((event) => event.id);
}

describe("sweepStaleKbDocuments", () => {
  it("re-sends each stale entry with an id of its own for the sweep hour", async () => {
    const send = vi.fn(async () => undefined);
    expect(
      await sweepStaleKbDocuments({ sweepHour: "2026121510", findStale: async () => rows, send }),
    ).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([
      {
        id: "kb-00000000-0000-0000-0006-00000000000a-aaa111-sweep-2026121510",
        name: KB_CHANGED_EVENT,
        data: { kb_document_id: rows[0]?.id },
      },
      {
        id: "kb-00000000-0000-0000-0006-00000000000b-bbb222-sweep-2026121510",
        name: KB_CHANGED_EVENT,
        data: { kb_document_id: rows[1]?.id },
      },
    ]);
  });

  it("retries a still stale entry at the next hour with a new id", async () => {
    const first = await sweptIds(sweepHourUtc(new Date("2026-12-15T10:59:59Z")));
    const next = await sweptIds(sweepHourUtc(new Date("2026-12-15T11:00:00Z")));
    expect(next[0]).not.toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
  });

  it("keeps the same id within one hour", async () => {
    const start = await sweptIds(sweepHourUtc(new Date("2026-12-15T10:00:00Z")));
    const end = await sweptIds(sweepHourUtc(new Date("2026-12-15T10:59:59.999Z")));
    expect(end).toEqual(start);
  });

  it("sends nothing when no entry is stale", async () => {
    const send = vi.fn(async () => undefined);
    expect(
      await sweepStaleKbDocuments({ sweepHour: "2026121510", findStale: async () => [], send }),
    ).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("carries ids only, never the tenant or any text", async () => {
    const send = vi.fn(async (_events: unknown[]) => undefined);
    await sweepStaleKbDocuments({ sweepHour: "2026121510", findStale: async () => rows, send });
    const [events] = send.mock.calls[0] as [{ data: Record<string, unknown> }[]];
    for (const event of events) {
      expect(Object.keys(event.data)).toEqual(["kb_document_id"]);
    }
  });
});

describe("sweepHourUtc", () => {
  it("is the UTC hour as YYYYMMDDHH", () => {
    expect(sweepHourUtc(new Date("2026-12-15T10:30:00Z"))).toBe("2026121510");
    expect(sweepHourUtc(new Date("2026-12-15T01:30:00+02:00"))).toBe("2026121423");
  });
});
