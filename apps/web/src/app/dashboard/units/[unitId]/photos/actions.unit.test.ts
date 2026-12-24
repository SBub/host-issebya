import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { NOT_FOUND_TEXT } from "@/lib/optimistic-update";
import { ALT_TEXT_TOO_LONG_TEXT, PHOTO_LIMIT_TEXT, PHOTO_PATH_TEXT } from "@/lib/unit-photos";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const OTHER_UNIT = "00000000-0000-0000-0002-00000000000b";
const PHOTO_ID = "00000000-0000-0000-00f0-000000000001";
const PATH = `${TENANT_ID}/${UNIT_ID}/6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f.png`;

const state = vi.hoisted(() => ({ client: null as unknown }));
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { addUnitPhotoAction, deleteUnitPhotoAction, moveUnitPhotoAction, updateUnitPhotoAltAction } =
  await import("@/app/dashboard/units/[unitId]/photos/actions");

function script(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

const LIMIT = { code: "23514", message: "a unit has at most 20 photos (unit_photo_limit)" };

// The unit is readable; the photo insert answers `insert`.
function unitWith(insert: { data: unknown; error: { code?: string; message: string } | null }) {
  return script((call) => {
    if (call.table === "property_unit") return ok({ id: UNIT_ID, tenant_id: TENANT_ID });
    if (call.table === "unit_photo") return insert;
    return ok([]);
  });
}

function altForm(value: string): FormData {
  const data = new FormData();
  data.set("alt_text", value);
  return data;
}

describe("photo actions", () => {
  beforeEach(() => {
    state.client = null;
    revalidatePath.mockClear();
  });

  it("is a 404 for a bad unit id, before any query", async () => {
    const calls = script(() => ok(null));
    await expect(addUnitPhotoAction("nope", PATH, null)).rejects.toThrow("NOT_FOUND");
    await expect(moveUnitPhotoAction("nope", PHOTO_ID, "up")).rejects.toThrow("NOT_FOUND");
    await expect(deleteUnitPhotoAction(UNIT_ID, "nope")).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("registers an uploaded photo and revalidates the unit and stay pages", async () => {
    const calls = unitWith(ok(null));
    expect(await addUnitPhotoAction(UNIT_ID, PATH, "  ")).toEqual({ ok: true });
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      tenant_id: TENANT_ID,
      property_unit_id: UNIT_ID,
      storage_path: PATH,
      alt_text: null,
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/units/${UNIT_ID}`);
    expect(revalidatePath).toHaveBeenCalledWith(`/stay/${UNIT_ID}`);
  });

  it("removes the object and says so when the limit refuses the row", async () => {
    const calls = unitWith({ data: null, error: LIMIT });
    expect(await addUnitPhotoAction(UNIT_ID, PATH, null)).toEqual({
      ok: false,
      message: PHOTO_LIMIT_TEXT,
    });
    expect(calls.find((call) => call.table === "storage:unit-photos")?.payload).toEqual([PATH]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a path of another unit without inserting or removing", async () => {
    const calls = unitWith(ok(null));
    const result = await addUnitPhotoAction(
      UNIT_ID,
      `${TENANT_ID}/${OTHER_UNIT}/6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f.png`,
      null,
    );
    expect(result).toEqual({ ok: false, message: PHOTO_PATH_TEXT });
    expect(calls.map((call) => call.table)).toEqual(["property_unit"]);
  });

  it("is not found when the unit is not readable", async () => {
    const calls = script(() => ok(null));
    expect(await addUnitPhotoAction(UNIT_ID, PATH, null)).toEqual({
      ok: false,
      message: NOT_FOUND_TEXT,
    });
    expect(calls.some((call) => call.table === "unit_photo")).toBe(false);
  });

  it("says not found when moving an unknown photo", async () => {
    script(() => ({ data: null, error: { code: "P0002", message: "photo not found" } }));
    expect(await moveUnitPhotoAction(UNIT_ID, PHOTO_ID, "up")).toEqual({
      ok: false,
      message: NOT_FOUND_TEXT,
    });
  });

  it("moves a photo through move_unit_photo", async () => {
    const calls = script(() => ok(true));
    expect(await moveUnitPhotoAction(UNIT_ID, PHOTO_ID, "down")).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({
      table: "rpc:move_unit_photo",
      payload: { photo_id: PHOTO_ID, direction: "down" },
    });
  });

  it("throws on any other move error", async () => {
    script(() => ({ data: null, error: { code: "XX000", message: "boom" } }));
    await expect(moveUnitPhotoAction(UNIT_ID, PHOTO_ID, "up")).rejects.toThrow(
      "Could not move the photo: boom",
    );
  });

  it("refuses alt text over 200 characters without a database call", async () => {
    const calls = script(() => ok([{ id: PHOTO_ID }]));
    const result = await updateUnitPhotoAltAction(
      UNIT_ID,
      PHOTO_ID,
      INITIAL_FORM_STATE,
      altForm("a".repeat(201)),
    );
    expect(result).toMatchObject({ status: "error", message: ALT_TEXT_TOO_LONG_TEXT });
    expect(calls).toEqual([]);
  });

  it("saves trimmed alt text, and an empty one as null", async () => {
    const calls = script(() => ok([{ id: PHOTO_ID }]));
    const saved = await updateUnitPhotoAltAction(
      UNIT_ID,
      PHOTO_ID,
      INITIAL_FORM_STATE,
      altForm(` ${"a".repeat(200)} `),
    );
    expect(saved).toMatchObject({ status: "saved" });
    expect(calls[0]?.payload).toEqual({ alt_text: "a".repeat(200) });
    expect(calls[0]?.filters).toEqual([
      ["id", PHOTO_ID],
      ["property_unit_id", UNIT_ID],
    ]);
    await updateUnitPhotoAltAction(UNIT_ID, PHOTO_ID, INITIAL_FORM_STATE, altForm(""));
    expect(calls[1]?.payload).toEqual({ alt_text: null });
  });

  it("deletes the row, then the object", async () => {
    const calls = script((call) =>
      call.table === "unit_photo" ? ok([{ storage_path: PATH }]) : ok([]),
    );
    expect(await deleteUnitPhotoAction(UNIT_ID, PHOTO_ID)).toEqual({ ok: true });
    expect(calls.map((call) => call.table)).toEqual(["unit_photo", "storage:unit-photos"]);
  });

  it("says not found when the delete removes no row", async () => {
    script(() => ok([]));
    expect(await deleteUnitPhotoAction(UNIT_ID, PHOTO_ID)).toEqual({
      ok: false,
      message: NOT_FOUND_TEXT,
    });
  });
});
