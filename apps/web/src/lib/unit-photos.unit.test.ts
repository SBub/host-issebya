import { describe, expect, it, vi } from "vitest";
import {
  MAX_UNIT_PHOTO_BYTES,
  PHOTO_LIMIT_TEXT,
  PHOTO_MISSING_TEXT,
  PHOTO_SIZE_TEXT,
  PHOTO_TYPE_TEXT,
  deleteUnitPhoto,
  gridPhotos,
  isLoopbackUrl,
  isUnitPhotoPathFor,
  moveUnitPhoto,
  newUnitPhotoPath,
  photoGridLayout,
  photoMoveNeighbour,
  publicPhotos,
  registerUploadedPhoto,
  showAllPhotosButton,
  unitPhotoErrorText,
  unitPhotoFolder,
  unitPhotoPaths,
  unitPhotoPublicUrl,
  validatePhotoFile,
} from "@/lib/unit-photos";
import { fakeSupabase, ok, type FakeCall } from "@/testing/fake-supabase";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const OTHER_TENANT = "00000000-0000-0000-0000-00000000000b";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const OTHER_UNIT = "00000000-0000-0000-0002-00000000000b";
const FILE_ID = "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
const FOLDER = `${TENANT_ID}/${UNIT_ID}`;
const PATH = `${FOLDER}/${FILE_ID}.jpg`;

const storageCalls = (calls: FakeCall[]) =>
  calls.filter((call) => call.table.startsWith("storage:"));

describe("validatePhotoFile", () => {
  it("accepts JPEG, PNG and WebP up to exactly 5 MB", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      expect(validatePhotoFile({ type, size: 1000 })).toBeNull();
    }
    expect(validatePhotoFile({ type: "image/png", size: MAX_UNIT_PHOTO_BYTES })).toBeNull();
  });

  it("refuses a larger file and other types", () => {
    expect(validatePhotoFile({ type: "image/png", size: MAX_UNIT_PHOTO_BYTES + 1 })).toBe(
      PHOTO_SIZE_TEXT,
    );
    for (const type of ["image/gif", "image/svg+xml", "image/heic", ""]) {
      expect(validatePhotoFile({ type, size: 10 })).toBe(PHOTO_TYPE_TEXT);
    }
  });
});

describe("paths", () => {
  it("builds the path in the unit's folder with the type's extension", () => {
    expect(unitPhotoFolder(TENANT_ID, UNIT_ID)).toBe(FOLDER);
    expect(newUnitPhotoPath(FOLDER, FILE_ID, "image/jpeg")).toBe(PATH);
    expect(newUnitPhotoPath(FOLDER, FILE_ID, "image/png")).toBe(`${FOLDER}/${FILE_ID}.png`);
    expect(newUnitPhotoPath(FOLDER, FILE_ID, "image/webp")).toBe(`${FOLDER}/${FILE_ID}.webp`);
    expect(() => newUnitPhotoPath(FOLDER, FILE_ID, "image/gif")).toThrow();
  });

  it("accepts only an exact path of the tenant and unit", () => {
    expect(isUnitPhotoPathFor(PATH, TENANT_ID, UNIT_ID)).toBe(true);
    expect(isUnitPhotoPathFor(PATH, OTHER_TENANT, UNIT_ID)).toBe(false);
    expect(isUnitPhotoPathFor(PATH, TENANT_ID, OTHER_UNIT)).toBe(false);
    expect(isUnitPhotoPathFor(`${FOLDER}/${FILE_ID}.gif`, TENANT_ID, UNIT_ID)).toBe(false);
    expect(isUnitPhotoPathFor(`${FOLDER}/${FILE_ID.toUpperCase()}.jpg`, TENANT_ID, UNIT_ID)).toBe(
      false,
    );
    expect(isUnitPhotoPathFor(`${FOLDER}/x/${FILE_ID}.jpg`, TENANT_ID, UNIT_ID)).toBe(false);
    expect(isUnitPhotoPathFor(`${FOLDER}/../${FILE_ID}.jpg`, TENANT_ID, UNIT_ID)).toBe(false);
  });

  it("builds the public URL with or without a trailing slash", () => {
    const expected = `http://127.0.0.1:54531/storage/v1/object/public/unit-photos/${PATH}`;
    expect(unitPhotoPublicUrl("http://127.0.0.1:54531", PATH)).toBe(expected);
    expect(unitPhotoPublicUrl("http://127.0.0.1:54531/", PATH)).toBe(expected);
  });

  it("detects loopback hosts", () => {
    expect(isLoopbackUrl("http://127.0.0.1:54531/x")).toBe(true);
    expect(isLoopbackUrl("http://localhost:54531/x")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:54531/x")).toBe(true);
    expect(isLoopbackUrl("https://abc.supabase.co/x")).toBe(false);
    expect(isLoopbackUrl("not a url")).toBe(false);
  });
});

describe("photoMoveNeighbour", () => {
  const photos = [
    { id: "c", position: 4 },
    { id: "a", position: 0 },
    { id: "b", position: 2 },
  ];

  it("has no neighbour above the cover or below the last photo", () => {
    expect(photoMoveNeighbour(photos, "a", "up")).toBeNull();
    expect(photoMoveNeighbour(photos, "c", "down")).toBeNull();
  });

  it("finds the neighbours of a middle photo in position order, gaps included", () => {
    expect(photoMoveNeighbour(photos, "b", "up")).toBe("a");
    expect(photoMoveNeighbour(photos, "b", "down")).toBe("c");
  });

  it("has no neighbour for an unknown id", () => {
    expect(photoMoveNeighbour(photos, "zz", "up")).toBeNull();
  });
});

describe("grid", () => {
  it("chooses the layout by count", () => {
    expect([0, 1, 2, 3, 4, 5, 12].map(photoGridLayout)).toEqual([
      "none",
      "single",
      "pair",
      "trio",
      "quad",
      "full",
      "full",
    ]);
  });

  it("shows at most five photos in the grid", () => {
    expect(gridPhotos([1, 2, 3, 4, 5, 6, 7])).toEqual([1, 2, 3, 4, 5]);
    expect(gridPhotos([1, 2])).toEqual([1, 2]);
  });

  it("offers Show all photos from two photos", () => {
    expect(showAllPhotosButton(1)).toBe(false);
    expect(showAllPhotosButton(2)).toBe(true);
  });

  it("maps public rows to URLs and fallback alt texts", () => {
    const photos = publicPhotos(
      [
        { id: "1", storage_path: PATH, alt_text: "Terrace" },
        { id: "2", storage_path: PATH, alt_text: null },
      ],
      "https://abc.supabase.co",
      "Sea View",
    );
    expect(photos).toEqual([
      {
        id: "1",
        url: `https://abc.supabase.co/storage/v1/object/public/unit-photos/${PATH}`,
        alt: "Terrace",
        unoptimized: false,
      },
      {
        id: "2",
        url: `https://abc.supabase.co/storage/v1/object/public/unit-photos/${PATH}`,
        alt: "Sea View photo 2",
        unoptimized: false,
      },
    ]);
    const [local] = publicPhotos(
      [{ id: "1", storage_path: PATH, alt_text: null }],
      "http://127.0.0.1:54531",
      "Sea View",
    );
    expect(local).toMatchObject({ alt: "Sea View photo 1", unoptimized: true });
  });
});

describe("unitPhotoErrorText", () => {
  it("maps the limit and the missing object", () => {
    expect(
      unitPhotoErrorText({
        code: "23514",
        message: "a unit has at most 20 photos (unit_photo_limit)",
      }),
    ).toBe(PHOTO_LIMIT_TEXT);
    expect(
      unitPhotoErrorText({ code: "23514", message: "not in bucket (unit_photo_object_missing)" }),
    ).toBe(PHOTO_MISSING_TEXT);
    expect(unitPhotoErrorText({ code: "42501", message: "nope" })).toBe(
      "You are not allowed to do this.",
    );
  });
});

describe("registerUploadedPhoto", () => {
  const unit = { id: UNIT_ID, tenant_id: TENANT_ID };

  it("inserts the row with tenant_id from the unit and keeps the object", async () => {
    const { client, calls } = fakeSupabase(() => ok(null));
    expect(await registerUploadedPhoto(client, unit, PATH, "Terrace")).toEqual({
      status: "created",
    });
    expect(calls[0]).toMatchObject({
      table: "unit_photo",
      op: "insert",
      payload: {
        tenant_id: TENANT_ID,
        property_unit_id: UNIT_ID,
        storage_path: PATH,
        alt_text: "Terrace",
      },
    });
    expect(storageCalls(calls)).toEqual([]);
  });

  it("removes the uploaded object when the insert is refused", async () => {
    const limit = { code: "23514", message: "a unit has at most 20 photos (unit_photo_limit)" };
    const { client, calls } = fakeSupabase((call) =>
      call.table === "unit_photo" ? { data: null, error: limit } : ok([]),
    );
    expect(await registerUploadedPhoto(client, unit, PATH, null)).toEqual({
      status: "error",
      error: limit,
    });
    expect(storageCalls(calls)).toEqual([
      { table: "storage:unit-photos", op: "delete", payload: [PATH], filters: [] },
    ]);
  });

  it("keeps the object of a path that is already a registered photo", async () => {
    const duplicate = {
      code: "23505",
      message: 'duplicate key value violates unique constraint "unit_photo_storage_path_key"',
    };
    const { client, calls } = fakeSupabase(() => ({ data: null, error: duplicate }));
    expect((await registerUploadedPhoto(client, unit, PATH, null)).status).toBe("error");
    expect(storageCalls(calls)).toEqual([]);
  });

  it("inserts and removes nothing for a path of another unit", async () => {
    const { client, calls } = fakeSupabase(() => ok(null));
    const path = `${TENANT_ID}/${OTHER_UNIT}/${FILE_ID}.jpg`;
    expect(await registerUploadedPhoto(client, unit, path, null)).toEqual({ status: "bad_path" });
    expect(calls).toEqual([]);
  });
});

describe("photo writes", () => {
  it("maps move results", async () => {
    const moved = fakeSupabase(() => ok(true));
    expect(await moveUnitPhoto(moved.client, FILE_ID, "up")).toEqual({ status: "moved" });
    expect(moved.calls[0]).toMatchObject({
      table: "rpc:move_unit_photo",
      payload: { photo_id: FILE_ID, direction: "up" },
    });
    expect(await moveUnitPhoto(fakeSupabase(() => ok(false)).client, FILE_ID, "down")).toEqual({
      status: "unchanged",
    });
    const missing = fakeSupabase(() => ({
      data: null,
      error: { code: "P0002", message: "photo not found" },
    }));
    expect(await moveUnitPhoto(missing.client, FILE_ID, "up")).toEqual({ status: "not_found" });
  });

  it("deletes the row of the unit, then its object", async () => {
    const { client, calls } = fakeSupabase((call) =>
      call.table === "unit_photo" ? ok([{ storage_path: PATH }]) : ok([]),
    );
    expect(await deleteUnitPhoto(client, UNIT_ID, FILE_ID)).toEqual({ status: "saved" });
    expect(calls.map((call) => `${call.table} ${call.op}`)).toEqual([
      "unit_photo delete",
      "storage:unit-photos delete",
    ]);
    expect(calls[0]?.filters).toEqual([
      ["id", FILE_ID],
      ["property_unit_id", UNIT_ID],
    ]);
    expect(calls[1]?.payload).toEqual([PATH]);
  });

  it("removes no object when no row was deleted", async () => {
    const { client, calls } = fakeSupabase(() => ok([]));
    expect(await deleteUnitPhoto(client, UNIT_ID, FILE_ID)).toEqual({ status: "not_found" });
    expect(storageCalls(calls)).toEqual([]);
  });

  it("reads the unit's object paths, or none when the read fails", async () => {
    const read = fakeSupabase(() => ok([{ storage_path: PATH }]));
    expect(await unitPhotoPaths(read.client, UNIT_ID)).toEqual([PATH]);
    const failed = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    expect(await unitPhotoPaths(failed.client, UNIT_ID)).toEqual([]);
  });
});
