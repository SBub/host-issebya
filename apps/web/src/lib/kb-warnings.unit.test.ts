import { describe, expect, it } from "vitest";
import { MIXED_UNIT_CODES_WARNING, mixedUnitCodesWarning } from "@/lib/kb-warnings";

const UNITS = [
  { id: "unit-1a", name: "Apartment 1A" },
  { id: "unit-1b", name: "Apartment 1B" },
  { id: "unit-2a", name: "Apartment 2A" },
];

const KEY_BOXES = "Key boxes: Apartment 1A 5813, Apartment 1B 6047, 2A 7239.";

describe("mixedUnitCodesWarning", () => {
  it("warns about a whole-property entry with several units' codes", () => {
    expect(mixedUnitCodesWarning({ body: KEY_BOXES, appliesTo: "", units: UNITS })).toBe(
      MIXED_UNIT_CODES_WARNING,
    );
  });

  it("stays quiet for the same text in one unit's entry", () => {
    expect(
      mixedUnitCodesWarning({ body: KEY_BOXES, appliesTo: "unit-1a", units: UNITS }),
    ).toBeNull();
  });

  it("stays quiet for two units without code-like text", () => {
    expect(
      mixedUnitCodesWarning({
        body: "1A faces the garden, 1B faces the street.",
        appliesTo: "",
        units: UNITS,
      }),
    ).toBeNull();
  });

  it("stays quiet for one unit with a code", () => {
    expect(
      mixedUnitCodesWarning({ body: "Apartment 1A: code 5813.", appliesTo: "", units: UNITS }),
    ).toBeNull();
  });

  it("does not count unit name numbers as codes", () => {
    const rooms = [
      { id: "room-101", name: "Room 101" },
      { id: "room-102", name: "Room 102" },
    ];
    expect(
      mixedUnitCodesWarning({
        body: "Room 101 and Room 102 share a bathroom.",
        appliesTo: "",
        units: rooms,
      }),
    ).toBeNull();
  });

  it("finds a keyword with diacritics and units by distinctive word", () => {
    expect(
      mixedUnitCodesWarning({
        body: "Código do 1a: girassol. 2A: praia.",
        appliesTo: "",
        units: UNITS,
      }),
    ).toBe(MIXED_UNIT_CODES_WARNING);
  });
});
