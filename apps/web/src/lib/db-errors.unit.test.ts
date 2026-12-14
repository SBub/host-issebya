import { describe, expect, it } from "vitest";
import { dbErrorText, isDuplicateUnitName } from "@/lib/db-errors";

describe("isDuplicateUnitName", () => {
  it("matches 23505 on property_unit_property_id_name_key", () => {
    expect(
      isDuplicateUnitName({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "property_unit_property_id_name_key"',
      }),
    ).toBe(true);
  });

  it("does not match 23505 on another constraint", () => {
    expect(
      isDuplicateUnitName({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "property_unit_ical_export_token_key"',
      }),
    ).toBe(false);
  });

  it("does not match another code or no error", () => {
    expect(
      isDuplicateUnitName({ code: "23503", message: '"property_unit_property_id_name_key"' }),
    ).toBe(false);
    expect(isDuplicateUnitName(null)).toBe(false);
  });
});

describe("dbErrorText", () => {
  it("names check violations, permission errors and anything else", () => {
    expect(dbErrorText({ code: "23514", message: "bad zone" })).toContain("bad zone");
    expect(dbErrorText({ code: "42501", message: "rls" })).toBe("You are not allowed to do this.");
    expect(dbErrorText({ code: "XX000", message: "boom" })).toBe("Could not save: boom");
  });
});
