import { describe, expect, it } from "vitest";
import { CONFLICT_TEXT, STALE_FORM_TEXT } from "@/lib/optimistic-update";
import { INITIAL_FORM_STATE, formView, nextFormState } from "@/lib/form-state";

const LOADED = { name: "Loft", max_guests: "2" };
const OTHER = { name: "Loft", max_guests: "3" };
const MINE = { name: "Loft", max_guests: "9" };

describe("formView", () => {
  it("shows the props before any action", () => {
    const view = formView(INITIAL_FORM_STATE, LOADED, "v1");
    expect(view).toEqual({
      values: LOADED,
      updatedAt: "v1",
      shown: INITIAL_FORM_STATE,
      key: "0:v1",
    });
  });

  it("keeps the user's input and the loaded version on a plain conflict", () => {
    const conflict = nextFormState(INITIAL_FORM_STATE, {
      status: "conflict",
      message: CONFLICT_TEXT,
      values: MINE,
      updatedAt: "v1",
    });
    const view = formView(conflict, LOADED, "v1");
    expect(view.values).toEqual(MINE);
    expect(view.updatedAt).toBe("v1");
    expect(view.shown.message).toBe(CONFLICT_TEXT);
  });

  it("shows the other save's values and version after Reload, message hidden", () => {
    const conflict = nextFormState(INITIAL_FORM_STATE, {
      status: "conflict",
      message: CONFLICT_TEXT,
      values: MINE,
      updatedAt: "v1",
    });
    const before = formView(conflict, LOADED, "v1");
    const after = formView(conflict, OTHER, "v2");
    expect(after.values).toEqual(OTHER);
    expect(after.updatedAt).toBe("v2");
    expect(after.shown.message).toBeUndefined();
    expect(after.key).not.toBe(before.key);
  });

  it("keeps Saved. and the new version while the props still lag behind", () => {
    const saved = nextFormState(INITIAL_FORM_STATE, {
      status: "saved",
      message: "Saved.",
      values: MINE,
      updatedAt: "v2",
    });
    const view = formView(saved, LOADED, "v1");
    expect(view.values).toEqual(MINE);
    expect(view.updatedAt).toBe("v2");
    expect(view.shown.message).toBe("Saved.");
  });

  it("falls back to the props version for a stale form error", () => {
    const stale = nextFormState(INITIAL_FORM_STATE, {
      status: "error",
      message: STALE_FORM_TEXT,
      values: MINE,
    });
    const view = formView(stale, LOADED, "v1");
    expect(view.updatedAt).toBe("v1");
    expect(view.values).toEqual(MINE);
    expect(view.shown.message).toBe(STALE_FORM_TEXT);
  });

  it("has no version on a create form and keeps the input after an error", () => {
    const error = nextFormState(INITIAL_FORM_STATE, {
      status: "error",
      message: "Name is required.",
      values: { name: "" },
    });
    const view = formView(error, { name: "x" });
    expect(view.updatedAt).toBeUndefined();
    expect(view.values).toEqual({ name: "" });
    expect(view.key).toBe("1:");
  });
});
