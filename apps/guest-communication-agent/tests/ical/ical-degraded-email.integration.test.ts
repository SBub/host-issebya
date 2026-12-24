import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hostIcalFeedFailingEmail } from "@/outbox/emails";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// A feed degraded for 24 hours queues the failing-feed email (issue #155) through the service role
// RPCs against the local stack. The test owns its tenant (fixture-tenant.ts, whose owner has a
// test.local address) and deletes every row it queued after each case.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[ical-degraded-email.integration] skipped: ${skipReason}`);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(skipReason !== null)("a degraded iCal feed against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  let fixture: FixtureTenant;
  let feedIds: string[] = [];

  function serviceClient(): SupabaseClient {
    return createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function createFeed(): Promise<string> {
    const id = randomUUID();
    const { error } = await serviceClient()
      .from("ical_feed")
      .insert({
        id,
        tenant_id: fixture.tenantId,
        property_unit_id: fixture.unitId,
        source: "airbnb",
        url: `https://calendar.example.test/${randomUUID()}.ics`,
      });
    expect(error).toBeNull();
    feedIds.push(id);
    return id;
  }

  async function applyDegraded(feedId: string): Promise<void> {
    const service = serviceClient();
    const { data: feed, error: readError } = await service
      .from("ical_feed")
      .select("sync_version")
      .eq("id", feedId)
      .single();
    expect(readError).toBeNull();
    const { data, error } = await service.rpc("sync_blocked_dates", {
      feed_id: feedId,
      events: [],
      etag: null,
      content_hash: null,
      expected_version: (feed as { sync_version: number }).sync_version,
      keep_uids: [],
      unreadable_events: 1,
    });
    expect(error).toBeNull();
    expect(data).toEqual([{ status: "applied", upserted: 0, deleted: 0, conflicts: 0, echoes: 0 }]);
  }

  async function backdateDegraded(feedId: string, ms: number): Promise<void> {
    const { error } = await serviceClient()
      .from("ical_feed")
      .update({ degraded_since: new Date(Date.now() - ms).toISOString() })
      .eq("id", feedId);
    expect(error).toBeNull();
  }

  async function failingRows(feedId: string): Promise<{ dedupe_key: string }[]> {
    const { data, error } = await serviceClient()
      .from("outbox")
      .select("dedupe_key")
      .eq("tenant_id", fixture.tenantId)
      .eq("kind", "host_ical_feed_failing")
      .contains("payload", { ical_feed_id: feedId });
    expect(error).toBeNull();
    return data ?? [];
  }

  function utcDate(): string {
    return new Date().toISOString().slice(0, 10);
  }

  beforeAll(async () => {
    fixture = await createFixtureTenant(serviceClient(), ready);
  });

  afterEach(async () => {
    const service = serviceClient();
    expect(
      (await service.from("outbox").delete().eq("tenant_id", fixture.tenantId)).error,
    ).toBeNull();
    if (feedIds.length > 0) {
      expect((await service.from("ical_feed").delete().in("id", feedIds)).error).toBeNull();
      feedIds = [];
    }
  });

  afterAll(async () => {
    if (!fixture) {
      return;
    }
    const service = serviceClient();
    await deleteFixture(service, {
      tenantIds: [fixture.tenantId],
      userIds: [fixture.host.userId],
    });
    const { count, error } = await service
      .from("outbox")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", fixture.tenantId);
    expect(error).toBeNull();
    expect(count).toBe(0);
  });

  it("queues one failing-feed email per UTC day once the feed is degraded for 24 hours", async () => {
    const feedId = await createFeed();
    await applyDegraded(feedId);
    await backdateDegraded(feedId, DAY_MS + HOUR_MS);
    await applyDegraded(feedId);
    expect(await failingRows(feedId)).toEqual([
      { dedupe_key: `ical-failing-${feedId}-${utcDate()}` },
    ]);
    await applyDegraded(feedId);
    expect(await failingRows(feedId)).toHaveLength(1);
  });

  it("gives the email context degraded_since and renders the degraded wording", async () => {
    const feedId = await createFeed();
    await applyDegraded(feedId);
    await backdateDegraded(feedId, DAY_MS + HOUR_MS);
    const { data, error } = await serviceClient().rpc("outbox_ical_feed_failing_email", {
      ical_feed_id: feedId,
    });
    expect(error).toBeNull();
    const row = (
      data as {
        recipients: string[];
        tenant_name: string;
        unit_id: string;
        unit_name: string;
        source: string;
        feed_host: string | null;
        last_error: string | null;
        failing_since: string;
        consecutive_failures: number;
        degraded_since: string | null;
      }[]
    )[0];
    expect(row?.degraded_since).not.toBeNull();
    expect(row?.recipients).toEqual([fixture.host.email]);
    const email = hostIcalFeedFailingEmail(
      {
        recipients: row?.recipients ?? [],
        tenantName: row?.tenant_name ?? "",
        unitId: row?.unit_id ?? "",
        unitName: row?.unit_name ?? "",
        source: row?.source ?? "",
        feedHost: row?.feed_host ?? null,
        lastError: row?.last_error ?? null,
        failingSince: row?.failing_since ?? "",
        consecutiveFailures: row?.consecutive_failures ?? 0,
        degradedSince: row?.degraded_since ?? null,
      },
      "https://app.test",
    );
    expect(email.subject).toBe(
      `Some events in a calendar for ${row?.unit_name} could not be read for 24 hours`,
    );
    expect(email.text).not.toContain("calendar.example.test/");
  });

  it("queues no email for a feed degraded for less than 24 hours", async () => {
    const feedId = await createFeed();
    await applyDegraded(feedId);
    await applyDegraded(feedId);
    expect(await failingRows(feedId)).toEqual([]);
  });
});
