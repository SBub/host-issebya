import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import type { PropertyValue, UnitValue } from "@/lib/form-values";
import { createProperty, createUnit, deleteUnit } from "@/lib/host-content";
import {
  MAX_UNIT_PHOTO_BYTES,
  UNIT_PHOTO_BUCKET,
  newUnitPhotoPath,
  registerUploadedPhoto,
  removeUnitPhotoObjects,
  unitPhotoFolder,
  unitPhotoPaths,
  unitPhotoPublicUrl,
} from "@/lib/unit-photos";
import { loadUnitPhotos } from "@/lib/unit-photo-loader";
import { cleanupFixture, localServiceClient, trackUser } from "./fixture-tenant";
import { anonClient, localSupabase, loginWithOtp, skipOrFail } from "./local-supabase";

// Unit photos (issue #256) through the real Storage API and sessions: the bucket limits, the
// storage policies (another tenant cannot upload into or list a folder), the public URL for anon,
// the object existence check of the row and the removal of an object whose row is refused. Calls
// the lib functions directly; the server actions need Next cookies.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping unit photos integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping unit photos integration test: no local service role key in yarn supabase status -o env",
  );
}

const PROPERTY: PropertyValue = { name: "Photo House", address: null, timezone: "Europe/Lisbon" };

const UNIT: UnitValue = {
  name: "Photo Loft",
  type: "apartment",
  description: null,
  max_guests: 2,
  nightly_price_cents: 10000,
  currency: "EUR",
  check_in_time: null,
  check_out_time: null,
  amenities: [],
  house_rules: null,
  chat_enabled: false,
};

// A 1x1 transparent PNG.
const PNG = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 96, 248, 95, 15, 0, 2, 135,
  1, 128, 235, 71, 186, 146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

function createdId(result: { status: string; id?: string }): string {
  if (result.status !== "created" || !result.id) {
    throw new Error(`expected created, got ${JSON.stringify(result)}`);
  }
  return result.id;
}

async function listNames(client: SupabaseClient, folder: string): Promise<string[]> {
  const { data, error } = await client.storage.from(UNIT_PHOTO_BUCKET).list(folder);
  expect(error).toBeNull();
  return (data ?? []).map((object) => object.name);
}

describe.skipIf(!env || !service)("unit photos against local Supabase", () => {
  const createdUsers: string[] = [];
  const createdEmails: string[] = [];
  const createdTenants: string[] = [];
  // The objects outlive the tenant (rows cascade, objects do not): afterAll removes them first.
  let cleanup: { client: SupabaseClient; folder: string } | null = null;

  afterAll(async () => {
    if (!service) return;
    if (cleanup) {
      const names = await listNames(cleanup.client, cleanup.folder);
      if (names.length > 0) {
        await cleanup.client.storage
          .from(UNIT_PHOTO_BUCKET)
          .remove(names.map((name) => `${cleanup!.folder}/${name}`));
      }
      expect(await listNames(cleanup.client, cleanup.folder)).toEqual([]);
    }
    const leftovers = await cleanupFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
      emails: createdEmails,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  async function host(label: string): Promise<{ client: SupabaseClient; tenantId: string }> {
    const email = `photo-${label}-${randomUUID()}@test.local`;
    createdEmails.push(email);
    const client = await loginWithOtp(env!, email);
    createdUsers.push(await trackUser(client));
    const tenant = await client.rpc("create_tenant", { name: `Photo Host ${label}` });
    expect(tenant.error).toBeNull();
    createdTenants.push(tenant.data as string);
    return { client, tenantId: tenant.data as string };
  }

  it("enforces the bucket, the policies and the row checks", async () => {
    if (!env) return;

    const a = await host("a");
    const userA = createdUsers[createdUsers.length - 1];
    const propertyId = createdId(await createProperty(a.client, userA, PROPERTY));
    const unitId = createdId(await createUnit(a.client, propertyId, UNIT));
    const unit = { id: unitId, tenant_id: a.tenantId };
    const folder = unitPhotoFolder(a.tenantId, unitId);
    cleanup = { client: a.client, folder };
    const bucket = a.client.storage.from(UNIT_PHOTO_BUCKET);
    const upload = (client: SupabaseClient, path: string, body: Buffer, type = "image/png") =>
      client.storage
        .from(UNIT_PHOTO_BUCKET)
        .upload(path, body, { contentType: type, upsert: false });

    // Host A uploads into its unit's folder and registers the photo.
    const first = newUnitPhotoPath(folder, randomUUID(), "image/png");
    expect((await upload(a.client, first, PNG)).error).toBeNull();
    expect(await registerUploadedPhoto(a.client, unit, first, "A tiny square")).toEqual({
      status: "created",
    });
    const photos = await loadUnitPhotos(a.client, unitId);
    expect(photos.map((photo) => [photo.storage_path, photo.position])).toEqual([[first, 0]]);

    // Anyone fetches the file by its public URL.
    const response = await fetch(unitPhotoPublicUrl(env.url, first));
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);

    // The bucket refuses a file over 5 MB and a type other than JPEG, PNG or WebP.
    const big = Buffer.alloc(MAX_UNIT_PHOTO_BYTES + 1);
    expect(
      (await upload(a.client, newUnitPhotoPath(folder, randomUUID(), "image/png"), big)).error,
    ).not.toBeNull();
    expect(
      (await upload(a.client, `${folder}/${randomUUID()}.png`, Buffer.from("hello"), "text/plain"))
        .error,
    ).not.toBeNull();

    // Host B can neither upload into nor list host A's folder.
    const b = await host("b");
    expect(
      (await upload(b.client, newUnitPhotoPath(folder, randomUUID(), "image/png"), PNG)).error,
    ).not.toBeNull();
    expect(await listNames(b.client, folder)).toEqual([]);
    expect(await listNames(anonClient(env), folder)).toEqual([]);

    // A row for an object that was never uploaded is refused and leaves no row.
    const never = newUnitPhotoPath(folder, randomUUID(), "image/png");
    const missing = await registerUploadedPhoto(a.client, unit, never, null);
    expect(missing.status).toBe("error");
    if (missing.status === "error") {
      expect(missing.error.message).toContain("unit_photo_object_missing");
    }

    // A refused row (alt text over 200 characters) removes the uploaded object.
    const orphan = newUnitPhotoPath(folder, randomUUID(), "image/png");
    expect((await upload(a.client, orphan, PNG)).error).toBeNull();
    const refused = await registerUploadedPhoto(a.client, unit, orphan, "a".repeat(201));
    expect(refused.status).toBe("error");
    const names = await listNames(a.client, folder);
    expect(names).toContain(first.split("/").pop());
    expect(names).not.toContain(orphan.split("/").pop());

    // Registering a live photo's path twice is refused and keeps its object.
    expect((await registerUploadedPhoto(a.client, unit, first, null)).status).toBe("error");
    expect(await listNames(a.client, folder)).toContain(first.split("/").pop());
    expect((await loadUnitPhotos(a.client, unitId)).map((photo) => photo.storage_path)).toEqual([
      first,
    ]);

    // Anon reads the photo rows of the public unit through the RPC.
    const publicRows = await anonClient(env).rpc("get_public_unit_photos", { unit_id: unitId });
    expect(publicRows.error).toBeNull();
    expect(publicRows.data).toEqual([
      { id: photos[0]?.id, storage_path: first, position: 0, alt_text: "A tiny square" },
    ]);

    expect((await bucket.list(folder)).error).toBeNull();

    // Deleting the unit cascades the rows; the cleanup after it removes the objects (as
    // deleteUnitAction does).
    const paths = await unitPhotoPaths(a.client, unitId);
    expect(paths).toEqual([first]);
    expect((await deleteUnit(a.client, unitId)).status).toBe("deleted");
    await removeUnitPhotoObjects(a.client, paths);
    expect(await listNames(service!, folder)).toEqual([]);
    expect((await fetch(unitPhotoPublicUrl(env.url, first))).status).not.toBe(200);
  });
});
