import type { SupabaseClient } from "@supabase/supabase-js";
import { type DbError, dbErrorText } from "@/lib/db-errors";
import { failOnDbError } from "@/lib/supabase/db-failure";

// Listing photos of a unit (issue #256). The browser uploads the file straight to the public
// unit-photos bucket with the host's session, at <tenant_id>/<unit_id>/<uuid>.<ext>; a server
// action then writes the public.unit_photo row. The database decides everything that matters:
// the storage policies (members, own units only), the path CHECK, the 20-photo limit and the
// position of a new photo. Nothing here filters by tenant: RLS does.

export const UNIT_PHOTO_BUCKET = "unit-photos";
export const MAX_UNIT_PHOTOS = 20;
export const MAX_UNIT_PHOTO_BYTES = 5 * 1024 * 1024;
export const ALT_TEXT_MAX = 200;

const UNIT_PHOTO_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export const PHOTO_TYPE_TEXT = "Choose a JPEG, PNG or WebP image.";
export const PHOTO_SIZE_TEXT = "A photo can be at most 5 MB.";
export const PHOTO_LIMIT_TEXT = `A unit can have at most ${MAX_UNIT_PHOTOS} photos.`;
export const PHOTO_MISSING_TEXT = "The upload did not finish. Please try again.";
export const PHOTO_PATH_TEXT = "This upload does not belong to this unit.";
export const ALT_TEXT_TOO_LONG_TEXT = `Alt text can be at most ${ALT_TEXT_MAX} characters.`;
export const PHOTO_DELETE_CONFIRM_TEXT =
  "Delete this photo? Guests will no longer see it on the unit's page.";

// The error text for a file the bucket would refuse, or null when it is fine.
export function validatePhotoFile(file: { type: string; size: number }): string | null {
  if (!(file.type in UNIT_PHOTO_TYPES)) {
    return PHOTO_TYPE_TEXT;
  }
  if (file.size > MAX_UNIT_PHOTO_BYTES) {
    return PHOTO_SIZE_TEXT;
  }
  return null;
}

export function unitPhotoFolder(tenantId: string, unitId: string): string {
  return `${tenantId}/${unitId}`;
}

// The object path of a new photo in `folder`, named by a fresh uuid. Call validatePhotoFile first.
export function newUnitPhotoPath(folder: string, id: string, type: string): string {
  const extension = UNIT_PHOTO_TYPES[type];
  if (!extension) {
    throw new Error(`Not a photo type: ${type}`);
  }
  return `${folder}/${id}.${extension}`;
}

const FILE_NAME_PATTERN = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

// The same rule as the unit_photo_path_check constraint: exactly <tenant>/<unit>/<uuid>.<ext>,
// lower-case hex.
export function isUnitPhotoPathFor(path: string, tenantId: string, unitId: string): boolean {
  const prefix = `${unitPhotoFolder(tenantId, unitId)}/`;
  return path.startsWith(prefix) && FILE_NAME_PATTERN.test(path.slice(prefix.length));
}

export function unitPhotoPublicUrl(supabaseUrl: string, path: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${UNIT_PHOTO_BUCKET}/${path}`;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Next 16's image optimizer refuses loopback upstreams, so the local stack's photos are passed to
// next/image unoptimized; hosted URLs go through the optimizer.
export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export type MoveDirection = "up" | "down";

// The photo `id` would swap with (photos in any order, sorted by position here), or null when it
// is already first (up) or last (down), or unknown.
export function photoMoveNeighbour(
  photos: { id: string; position: number }[],
  id: string,
  direction: MoveDirection,
): string | null {
  const sorted = [...photos].sort((a, b) => a.position - b.position);
  const index = sorted.findIndex((photo) => photo.id === id);
  if (index === -1) {
    return null;
  }
  const other = sorted[direction === "up" ? index - 1 : index + 1];
  return other ? other.id : null;
}

export type PhotoGridLayout = "none" | "single" | "pair" | "trio" | "quad" | "full";

// The stay page grid by photo count: the cover alone, two columns, the cover with two stacked on
// the right, a 2x2, or (5 or more) the cover on the left and a 2x2 of the next four on the right.
export function photoGridLayout(count: number): PhotoGridLayout {
  if (count <= 0) return "none";
  if (count === 1) return "single";
  if (count === 2) return "pair";
  if (count === 3) return "trio";
  if (count === 4) return "quad";
  return "full";
}

export function gridPhotos<T>(photos: T[]): T[] {
  return photos.slice(0, 5);
}

export function showAllPhotosButton(count: number): boolean {
  return count >= 2;
}

const LIMIT_MARKER = "unit_photo_limit";
const MISSING_MARKER = "unit_photo_object_missing";

export function unitPhotoErrorText(error: DbError): string {
  if (error.message.includes(LIMIT_MARKER)) {
    return PHOTO_LIMIT_TEXT;
  }
  if (error.message.includes(MISSING_MARKER)) {
    return PHOTO_MISSING_TEXT;
  }
  return dbErrorText(error);
}

// The storage_path UNIQUE refusal: the path is already a registered photo, so its object is live
// and must never be removed. supabase/tests/unit_photo.test.sql pins the constraint name.
function isDuplicatePath(error: DbError): boolean {
  return error.code === "23505" && error.message.includes('"unit_photo_storage_path_key"');
}

export type UnitPhotoRow = {
  id: string;
  storage_path: string;
  position: number;
  alt_text: string | null;
};

const COLUMNS = "id, storage_path, position, alt_text";

export async function loadUnitPhotos(
  supabase: SupabaseClient,
  unitId: string,
): Promise<UnitPhotoRow[]> {
  const { data, error, status } = await supabase
    .from("unit_photo")
    .select(COLUMNS)
    .eq("property_unit_id", unitId)
    .order("position");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the photos");
  }
  return (data ?? []) as UnitPhotoRow[];
}

export type PublicPhoto = { id: string; url: string; alt: string; unoptimized: boolean };

// The stay page photos from get_public_unit_photos rows (already in position order).
export function publicPhotos(
  rows: Omit<UnitPhotoRow, "position">[],
  supabaseUrl: string,
  unitName: string,
): PublicPhoto[] {
  return rows.map((row, index) => {
    const url = unitPhotoPublicUrl(supabaseUrl, row.storage_path);
    return {
      id: row.id,
      url,
      alt: row.alt_text ?? `${unitName} photo ${index + 1}`,
      unoptimized: isLoopbackUrl(url),
    };
  });
}

// Best effort, never throws: an object left behind is an orphan, never a broken photo.
export async function removeUnitPhotoObjects(
  supabase: SupabaseClient,
  paths: string[],
): Promise<void> {
  if (paths.length === 0) {
    return;
  }
  try {
    await supabase.storage.from(UNIT_PHOTO_BUCKET).remove(paths);
  } catch {
    // Left as an orphan.
  }
}

type RegisterResult =
  { status: "created" } | { status: "bad_path" } | { status: "error"; error: DbError };

// Writes the row of a photo the browser has uploaded. `unit` was read under RLS; tenant_id comes
// from it, never from the browser. On a refused insert the uploaded object is removed, except
// when the path is already a registered photo (its object is live).
export async function registerUploadedPhoto(
  supabase: SupabaseClient,
  unit: { id: string; tenant_id: string },
  path: string,
  altText: string | null,
): Promise<RegisterResult> {
  if (!isUnitPhotoPathFor(path, unit.tenant_id, unit.id)) {
    return { status: "bad_path" };
  }
  const { error } = await supabase.from("unit_photo").insert({
    tenant_id: unit.tenant_id,
    property_unit_id: unit.id,
    storage_path: path,
    alt_text: altText,
  });
  if (error) {
    if (!isDuplicatePath(error)) {
      await removeUnitPhotoObjects(supabase, [path]);
    }
    return { status: "error", error };
  }
  return { status: "created" };
}

type MoveResult =
  | { status: "moved" }
  | { status: "unchanged" }
  | { status: "not_found" }
  | { status: "error"; error: DbError; httpStatus?: number };

export async function moveUnitPhoto(
  supabase: SupabaseClient,
  photoId: string,
  direction: MoveDirection,
): Promise<MoveResult> {
  const { data, error, status } = await supabase.rpc("move_unit_photo", {
    photo_id: photoId,
    direction,
  });
  if (error) {
    return error.code === "P0002"
      ? { status: "not_found" }
      : { status: "error", error, httpStatus: status };
  }
  return data === true ? { status: "moved" } : { status: "unchanged" };
}

type WriteResult =
  { status: "saved" } | { status: "not_found" } | { status: "error"; error: DbError };

// Only a photo of `unitId`: RLS scopes to the tenant, not the unit.
export async function updateUnitPhotoAlt(
  supabase: SupabaseClient,
  unitId: string,
  photoId: string,
  altText: string | null,
): Promise<WriteResult> {
  const { data, error } = await supabase
    .from("unit_photo")
    .update({ alt_text: altText })
    .eq("id", photoId)
    .eq("property_unit_id", unitId)
    .select("id");
  if (error) {
    return { status: "error", error };
  }
  return (data ?? []).length > 0 ? { status: "saved" } : { status: "not_found" };
}

// The row first, then the object: a row gone with its object left is an orphan, never the reverse.
export async function deleteUnitPhoto(
  supabase: SupabaseClient,
  unitId: string,
  photoId: string,
): Promise<WriteResult> {
  const { data, error } = await supabase
    .from("unit_photo")
    .delete()
    .eq("id", photoId)
    .eq("property_unit_id", unitId)
    .select("storage_path");
  if (error) {
    return { status: "error", error };
  }
  const rows = (data ?? []) as { storage_path: string }[];
  if (rows.length === 0) {
    return { status: "not_found" };
  }
  await removeUnitPhotoObjects(
    supabase,
    rows.map((row) => row.storage_path),
  );
  return { status: "saved" };
}

// The object paths of a unit's photos, read before the unit is deleted (the rows cascade, the
// objects do not). Empty when the read fails: the cleanup is best effort.
export async function unitPhotoPaths(supabase: SupabaseClient, unitId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("unit_photo")
    .select("storage_path")
    .eq("property_unit_id", unitId);
  if (error || !Array.isArray(data)) {
    return [];
  }
  return (data as { storage_path?: unknown }[])
    .map((row) => row.storage_path)
    .filter((path): path is string => typeof path === "string");
}
