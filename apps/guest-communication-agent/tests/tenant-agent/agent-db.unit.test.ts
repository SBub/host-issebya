import { describe, expect, it, vi } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import {
  fakeClient,
  type FakeQuery,
  type FakeResult,
  happyState,
  IDS,
  resolverFor,
  testSigningKey,
  THREE_NIGHT_QUOTE,
} from "./fake-agent-db";

const key = testSigningKey();
const ids = { tenantId: IDS.tenantId, conversationId: IDS.conversationId };

function storeFor(state = happyState()) {
  const tokens: string[] = [];
  const store = createAgentStore(ids, key, (token) => {
    tokens.push(token);
    return fakeClient(resolverFor(state));
  });
  return { store, tokens };
}

describe("createAgentStore check", () => {
  it("replies to the newest unanswered guest message on a chat unit", async () => {
    expect(await storeFor().store.check(IDS.messageId)).toEqual({ outcome: "reply" });
  });

  it("skips when chat is off or the unit is gone", async () => {
    expect(
      await storeFor({ ...happyState(), chatAvailable: false }).store.check(IDS.messageId),
    ).toEqual({ outcome: "skip", reason: "chat_off" });
    expect(await storeFor({ ...happyState(), unitId: null }).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "chat_off",
    });
  });

  it("skips when a newer guest message exists", async () => {
    const state = { ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" };
    expect(await storeFor(state).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "newer_message",
    });
  });

  it("skips when the message is answered or not visible", async () => {
    expect(await storeFor({ ...happyState(), answered: true }).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "already_answered",
    });
    expect(
      await storeFor({ ...happyState(), messageExists: false }).store.check(IDS.messageId),
    ).toEqual({ outcome: "skip", reason: "not_found" });
  });

  it("skips a message sent to the host before every other check", async () => {
    const state = { ...happyState(), toHost: true, chatAvailable: false, answered: true };
    expect(await storeFor(state).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "sent_to_host",
    });
  });

  it("throws on a database error so the step retries", async () => {
    const store = createAgentStore(ids, key, () =>
      fakeClient(() => ({ data: null, error: { message: "JWT expired" } })),
    );
    await expect(store.check(IDS.messageId)).rejects.toThrow(/JWT expired/);
  });
});

describe("createAgentStore tokens", () => {
  it("mints a fresh token for every call", async () => {
    vi.useFakeTimers();
    try {
      const { store, tokens } = storeFor();
      vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 0, 0));
      await store.check(IDS.messageId);
      vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 0, 5));
      await store.load();
      expect(tokens).toHaveLength(2);
      expect(tokens[0]).not.toBe(tokens[1]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createAgentStore load", () => {
  it("returns the unit facts and the thread oldest first", async () => {
    const context = await storeFor().store.load();
    expect(context.facts).toMatchObject({
      unitName: "Unit A",
      checkInTime: "15:00:00",
      propertyName: "Property A",
      timezone: "Europe/Lisbon",
    });
    expect(context.messages.map((m) => m.content)).toEqual(["Hello!", "What time is check-in?"]);
  });

  it("loads the facts of the conversation's own unit", async () => {
    // One guest, two units of one property, one conversation per unit (issue #44).
    const units: Record<string, { conversationId: string; name: string }> = {
      [IDS.unitId]: { conversationId: IDS.conversationId, name: "Sea View Apartment" },
      "00000000-0000-0000-0002-0000000000bb": {
        conversationId: "00000000-0000-0000-0004-0000000000bb",
        name: "Garden Apartment",
      },
    };
    const queries: FakeQuery[] = [];
    const base = resolverFor(happyState());
    const resolve = (query: FakeQuery): FakeResult => {
      queries.push(query);
      if (query.table === "conversation") {
        const unitId = Object.keys(units).find(
          (id) => units[id].conversationId === query.filters.id,
        );
        return {
          data: { property_id: IDS.propertyId, property_unit_id: unitId ?? null },
          error: null,
        };
      }
      if (query.table === "property_unit") {
        const answer = base(query);
        const unit = units[query.filters.id as string];
        return { data: { ...(answer.data as object), name: unit.name }, error: null };
      }
      return base(query);
    };
    const loadFor = (conversationId: string) =>
      createAgentStore({ tenantId: IDS.tenantId, conversationId }, key, () =>
        fakeClient(resolve),
      ).load();

    const garden = await loadFor("00000000-0000-0000-0004-0000000000bb");
    expect(garden.facts.unitName).toBe("Garden Apartment");
    expect(queries.find((query) => query.table === "property_unit")?.filters).toEqual({
      id: "00000000-0000-0000-0002-0000000000bb",
    });

    queries.length = 0;
    const seaView = await loadFor(IDS.conversationId);
    expect(seaView.facts.unitName).toBe("Sea View Apartment");
    expect(queries.find((query) => query.table === "property_unit")?.filters).toEqual({
      id: IDS.unitId,
    });
  });
});

describe("createAgentStore escalate", () => {
  it("records the question with the conversation token and returns its id", async () => {
    const queries: FakeQuery[] = [];
    const tokens: string[] = [];
    const resolve = resolverFor(happyState());
    const store = createAgentStore(ids, key, (token) => {
      tokens.push(token);
      return fakeClient((query) => {
        queries.push(query);
        return resolve(query);
      });
    });
    expect(await store.escalate(IDS.messageId, "Is there a sauna?")).toBe(IDS.questionId);
    expect(queries).toEqual([
      {
        table: "rpc:record_unanswered_question",
        filters: { message_id: IDS.messageId, question: "Is there a sauna?" },
      },
    ]);
    expect(tokens).toHaveLength(1);
  });

  it("throws on an error or a missing row so the step retries", async () => {
    const failing = createAgentStore(ids, key, () =>
      fakeClient(() => ({ data: null, error: { message: "message not found" } })),
    );
    await expect(failing.escalate(IDS.messageId, "Sauna?")).rejects.toThrow(/message not found/);
    const empty = createAgentStore(ids, key, () => fakeClient(() => ({ data: null, error: null })));
    await expect(empty.escalate(IDS.messageId, "Sauna?")).rejects.toThrow(/returned no row/);
  });
});

describe("createAgentStore isEscalated", () => {
  it("reads unanswered_question by message_id and maps a row to true, none to false", async () => {
    const queries: FakeQuery[] = [];
    const state = happyState();
    const resolve = resolverFor(state);
    const store = createAgentStore(ids, key, () =>
      fakeClient((query) => {
        queries.push(query);
        return resolve(query);
      }),
    );
    expect(await store.isEscalated(IDS.messageId)).toBe(false);
    state.escalated = true;
    expect(await store.isEscalated(IDS.messageId)).toBe(true);
    expect(queries).toEqual([
      { table: "unanswered_question", filters: { message_id: IDS.messageId } },
      { table: "unanswered_question", filters: { message_id: IDS.messageId } },
    ]);
  });

  it("throws on a database error so the step retries", async () => {
    const failing = createAgentStore(ids, key, () =>
      fakeClient(() => ({ data: null, error: { message: "permission denied" } })),
    );
    await expect(failing.isEscalated(IDS.messageId)).rejects.toThrow(/reading the escalation/);
  });
});

describe("createAgentStore plan limits", () => {
  function recording(resolve: (query: FakeQuery) => FakeResult) {
    const queries: FakeQuery[] = [];
    const store = createAgentStore(ids, key, () =>
      fakeClient((query) => {
        queries.push(query);
        return resolve(query);
      }),
    );
    return { store, queries };
  }

  it("reserves and releases through the rpcs with the message id", async () => {
    const h = recording(resolverFor(happyState()));
    expect(await h.store.reserveReply(IDS.messageId)).toEqual({
      status: "reserved",
      used: 1,
      included: 500,
    });
    expect(await h.store.releaseReply(IDS.messageId)).toBe(true);
    expect(h.queries).toEqual([
      { table: "rpc:reserve_reply", filters: { message_id: IDS.messageId } },
      { table: "rpc:release_reply", filters: { message_id: IDS.messageId } },
    ]);
  });

  it("throws on an unexpected reserve result or an error so the step retries", async () => {
    await expect(
      recording(() => ({ data: { status: "maybe" }, error: null })).store.reserveReply(
        IDS.messageId,
      ),
    ).rejects.toThrow(/unexpected result/);
    await expect(
      recording(() => ({ data: null, error: { message: "message not found" } })).store.reserveReply(
        IDS.messageId,
      ),
    ).rejects.toThrow(/reserving the reply failed: message not found/);
  });

  it("records an llm_call row of its own tenant", async () => {
    const h = recording(() => ({ data: null, error: null }));
    await h.store.recordLlmCall({
      conversationId: IDS.conversationId,
      runId: "run-1",
      purpose: "guest_reply",
      model: "test-model",
      inputTokens: 1,
      outputTokens: 2,
      costUsd: 0.5,
      status: "ok",
      error: null,
      startedAt: "2026-12-16T10:00:00.000Z",
      finishedAt: "2026-12-16T10:00:01.000Z",
    });
    expect(h.queries).toEqual([
      {
        table: "llm_call",
        filters: {},
        patch: {
          tenant_id: IDS.tenantId,
          conversation_id: IDS.conversationId,
          run_id: "run-1",
          purpose: "guest_reply",
          model: "test-model",
          input_tokens: 1,
          output_tokens: 2,
          cost_usd: 0.5,
          status: "ok",
          error: null,
          started_at: "2026-12-16T10:00:00.000Z",
          finished_at: "2026-12-16T10:00:01.000Z",
        },
      },
    ]);
  });
});

describe("createAgentStore availability and quote", () => {
  function recording(state = happyState()) {
    const queries: FakeQuery[] = [];
    const resolve = resolverFor(state);
    const store = createAgentStore(ids, key, () =>
      fakeClient((query) => {
        queries.push(query);
        return resolve(query);
      }),
    );
    return { store, queries };
  }

  it("checks the conversation's unit with the given dates", async () => {
    const h = recording({
      ...happyState(),
      availability: {
        available: false,
        overlapping: [{ start_date: "2027-02-04", end_date: "2027-02-06" }],
        calendar_synced_at: null,
        feed_count: 2,
        calendar_degraded: true,
      },
    });
    expect(await h.store.checkAvailability("2027-02-03", "2027-02-06")).toEqual({
      ok: true,
      available: false,
      overlapping: [{ start: "2027-02-04", end: "2027-02-06" }],
      calendarSyncedAt: null,
      feedCount: 2,
      calendarDegraded: true,
    });
    expect(h.queries).toEqual([
      { table: "conversation", filters: { id: IDS.conversationId } },
      {
        table: "rpc:check_availability",
        filters: { unit_id: IDS.unitId, check_in: "2027-02-03", check_out: "2027-02-06" },
      },
    ]);
  });

  it("quotes the conversation's unit with the given dates and guests", async () => {
    const h = recording();
    expect(await h.store.quoteStay("2027-02-03", "2027-02-06", 2)).toMatchObject({
      ok: true,
      nights: 3,
      totalCents: 30000,
      currency: "EUR",
      nightly: [
        { date: "2027-02-03", priceCents: 10000, period: null },
        { date: "2027-02-04", priceCents: 10000, period: null },
        { date: "2027-02-05", priceCents: 10000, period: null },
      ],
    });
    expect(h.queries.at(-1)).toEqual({
      table: "rpc:quote_stay",
      filters: {
        unit_id: IDS.unitId,
        check_in: "2027-02-03",
        check_out: "2027-02-06",
        guests: 2,
      },
    });
  });

  it("maps the seasonal period of each night", async () => {
    const quote = {
      nights: 2,
      nightly: [
        { date: "2027-02-19", price_cents: 6500, period: null },
        { date: "2027-02-20", price_cents: 9000, period: "Carnival" },
      ],
      total_cents: 15500,
      currency: "EUR",
    };
    const result = await recording({ ...happyState(), quote }).store.quoteStay(
      "2027-02-19",
      "2027-02-21",
      2,
    );
    expect(result).toMatchObject({
      ok: true,
      nightly: [
        { date: "2027-02-19", priceCents: 6500, period: null },
        { date: "2027-02-20", priceCents: 9000, period: "Carnival" },
      ],
    });
  });

  it("refuses a nightly row without period as an unexpected result", async () => {
    const quote = {
      nights: 1,
      nightly: [{ date: "2027-02-03", price_cents: 10000 }],
      total_cents: 10000,
      currency: "EUR",
    };
    await expect(
      recording({ ...happyState(), quote }).store.quoteStay("2027-02-03", "2027-02-04", 2),
    ).rejects.toThrow(/quote_stay returned an unexpected result/);
  });

  it("maps an error code to a refusal", async () => {
    expect(
      await recording({ ...happyState(), quote: { error: "too_many_guests" } }).store.quoteStay(
        "2027-02-03",
        "2027-02-06",
        9,
      ),
    ).toEqual({ ok: false, error: "too_many_guests" });
    expect(
      await recording({
        ...happyState(),
        availability: { error: "in_the_past" },
      }).store.checkAvailability("2026-01-01", "2026-01-03"),
    ).toEqual({ ok: false, error: "in_the_past" });
  });

  it("throws on an unknown shape or code so the step retries", async () => {
    await expect(
      recording({ ...happyState(), quote: { error: "sold_out" } }).store.quoteStay(
        "2027-02-03",
        "2027-02-06",
        2,
      ),
    ).rejects.toThrow(/quote_stay returned an unexpected result/);
    await expect(
      recording({ ...happyState(), availability: { available: "yes" } }).store.checkAvailability(
        "2027-02-03",
        "2027-02-06",
      ),
    ).rejects.toThrow(/check_availability returned an unexpected result/);
    const withoutDegraded = {
      available: true,
      overlapping: [],
      calendar_synced_at: null,
      feed_count: 1,
    };
    await expect(
      recording({ ...happyState(), availability: withoutDegraded }).store.checkAvailability(
        "2027-02-03",
        "2027-02-06",
      ),
    ).rejects.toThrow(/check_availability returned an unexpected result/);
    await expect(
      recording({
        ...happyState(),
        quote: { ...THREE_NIGHT_QUOTE, total_cents: 300.5 },
      }).store.quoteStay("2027-02-03", "2027-02-06", 2),
    ).rejects.toThrow(/unexpected result/);
  });

  it("throws without an rpc when the conversation has no unit", async () => {
    const h = recording({ ...happyState(), unitId: null });
    await expect(h.store.checkAvailability("2027-02-03", "2027-02-06")).rejects.toThrow(
      /the conversation has no unit/,
    );
    await expect(h.store.quoteStay("2027-02-03", "2027-02-06", 2)).rejects.toThrow(
      /the conversation has no unit/,
    );
    expect(h.queries.some((query) => query.table.startsWith("rpc:"))).toBe(false);
  });

  it("asks unit_bookable for the conversation's unit", async () => {
    const h = recording({ ...happyState(), bookable: true });
    expect(await h.store.unitBookable()).toEqual({ unitId: IDS.unitId, bookable: true });
    expect(h.queries.at(-1)).toEqual({
      table: "rpc:unit_bookable",
      filters: { unit_id: IDS.unitId },
    });
  });

  it("throws on an error or a non-boolean, so the step retries", async () => {
    await expect(
      recording({ ...happyState(), bookableError: "boom" }).store.unitBookable(),
    ).rejects.toThrow(/bookable/);
    await expect(
      recording({ ...happyState(), bookable: "yes" }).store.unitBookable(),
    ).rejects.toThrow(/unit_bookable returned an unexpected result/);
  });

  it("asks unit_booking_horizon for the conversation's unit", async () => {
    const h = recording({ ...happyState(), horizon: "2027-03-16" });
    expect(await h.store.bookingHorizon()).toBe("2027-03-16");
    expect(h.queries.at(-1)).toEqual({
      table: "rpc:unit_booking_horizon",
      filters: { unit_id: IDS.unitId },
    });
  });

  it("throws on an error of unit_booking_horizon, so the step retries", async () => {
    await expect(
      recording({ ...happyState(), horizonError: "boom" }).store.bookingHorizon(),
    ).rejects.toThrow(/booking horizon/);
  });

  it.each([[null], [42], ["2027-02-30"], ["16/03/2027"]])(
    "throws on the horizon %j, so the step retries",
    async (horizon) => {
      await expect(recording({ ...happyState(), horizon }).store.bookingHorizon()).rejects.toThrow(
        /unit_booking_horizon returned an unexpected result/,
      );
    },
  );

  it("reads the guest's confirmed stays through conversation_guest_stays", async () => {
    const h = recording({
      ...happyState(),
      guestStays: [
        { check_in: "2027-03-10", check_out: "2027-03-14" },
        { check_in: "2027-05-01", check_out: "2027-05-03" },
      ],
    });
    expect(await h.store.guestStays()).toEqual([
      { checkIn: "2027-03-10", checkOut: "2027-03-14" },
      { checkIn: "2027-05-01", checkOut: "2027-05-03" },
    ]);
    expect(h.queries.at(-1)?.table).toBe("rpc:conversation_guest_stays");
  });

  it("throws on an error of conversation_guest_stays, so the step retries", async () => {
    await expect(
      recording({ ...happyState(), guestStaysError: "boom" }).store.guestStays(),
    ).rejects.toThrow(/guest's stays/);
  });

  it.each([
    [null],
    [{ check_in: "2027-03-10" }],
    [[{ check_in: "2027-03-10", check_out: "14/03/2027" }]],
    [[null]],
  ])("throws on the guest stays %j, so the step retries", async (guestStays) => {
    await expect(recording({ ...happyState(), guestStays }).store.guestStays()).rejects.toThrow(
      /conversation_guest_stays returned an unexpected result/,
    );
  });
});

describe("createAgentStore searchKnowledgeBase", () => {
  function recordingStore(state: Parameters<typeof resolverFor>[0]) {
    const queries: FakeQuery[] = [];
    const base = resolverFor(state);
    const store = createAgentStore(ids, key, () =>
      fakeClient((query) => {
        queries.push(query);
        return base(query);
      }),
    );
    return { store, queries };
  }

  it("excludes private shared entries explicitly and maps their ids and ranks", async () => {
    const { store, queries } = recordingStore({
      ...happyState(),
      kbMatches: [{ id: "kb-1", title: "Parking", body: "In the yard.", similarity: 0.6 }],
      kbPrivateShared: [{ id: "kb-private", rank: 1 }],
    });
    expect(await store.searchKnowledgeBase([0.1, 0.2])).toEqual({
      matches: [{ id: "kb-1", title: "Parking", body: "In the yard.", similarity: 0.6 }],
      privateShared: [{ id: "kb-private", rank: 1 }],
    });
    const match = queries.find((query) => query.table === "rpc:match_kb");
    const privateShared = queries.find((query) => query.table === "rpc:match_kb_private_shared");
    expect(match?.filters).toEqual({
      query_embedding: "[0.1,0.2]",
      property_id: IDS.propertyId,
      property_unit_id: IDS.unitId,
      exclude_private_shared: true,
    });
    expect(privateShared?.filters).toEqual({
      query_embedding: "[0.1,0.2]",
      property_id: IDS.propertyId,
      property_unit_id: IDS.unitId,
    });
  });

  it("returns nothing and calls no rpc without a unit", async () => {
    const { store, queries } = recordingStore({ ...happyState(), unitId: null });
    expect(await store.searchKnowledgeBase([0.1])).toEqual({ matches: [], privateShared: [] });
    expect(queries.some((query) => query.table.startsWith("rpc:"))).toBe(false);
  });

  it("throws on an error or a bad row from match_kb_private_shared", async () => {
    const failing = createAgentStore(ids, key, () =>
      fakeClient((query) =>
        query.table === "rpc:match_kb_private_shared"
          ? { data: null, error: { message: "boom" } }
          : resolverFor(happyState())(query),
      ),
    );
    await expect(failing.searchKnowledgeBase([0.1])).rejects.toThrow(/host-only/);
    const bad = recordingStore({
      ...happyState(),
      kbPrivateShared: [{ id: "kb-private", rank: 1.5 }],
    });
    await expect(bad.store.searchKnowledgeBase([0.1])).rejects.toThrow(/bad row/);
  });
});

describe("createAgentStore readSecretSources", () => {
  it("maps the tenant's units and only its ticked unit-scoped entries", async () => {
    const queries: FakeQuery[] = [];
    const base = resolverFor({
      ...happyState(),
      secretUnits: [{ id: IDS.unitId, property_id: IDS.propertyId, name: "Apartment 1A" }],
      secretEntries: [
        {
          id: "00000000-0000-0000-0006-0000000000f1",
          property_id: IDS.propertyId,
          property_unit_id: IDS.unitId,
          body: "Apartment 1A: code 5813.",
        },
        {
          id: "00000000-0000-0000-0006-0000000000f2",
          property_id: IDS.propertyId,
          property_unit_id: null,
          body: "Key boxes: 1A 5813, 1B 6047.",
        },
      ],
    });
    const store = createAgentStore(ids, key, () =>
      fakeClient((query) => {
        queries.push(query);
        return base(query);
      }),
    );

    expect(await store.readSecretSources()).toEqual({
      ownUnitId: IDS.unitId,
      units: [{ id: IDS.unitId, propertyId: IDS.propertyId, name: "Apartment 1A" }],
      entries: [
        {
          id: "00000000-0000-0000-0006-0000000000f1",
          propertyId: IDS.propertyId,
          unitId: IDS.unitId,
          body: "Apartment 1A: code 5813.",
        },
      ],
    });
    expect(queries.find((query) => query.table === "kb_document")?.filters).toEqual({
      secret: true,
      "not.property_unit_id": "is.null",
    });
    expect(queries.find((query) => query.table === "property_unit")?.filters).toEqual({});
  });

  it("throws on a read error or a conversation without a unit", async () => {
    const failing = createAgentStore(ids, key, () =>
      fakeClient((query) =>
        query.table === "kb_document"
          ? { data: null, error: { message: "boom" } }
          : resolverFor(happyState())(query),
      ),
    );
    await expect(failing.readSecretSources()).rejects.toThrow(/reading the secret entries/);
    await expect(
      storeFor({ ...happyState(), unitId: null }).store.readSecretSources(),
    ).rejects.toThrow(/the conversation has no unit/);
  });
});
