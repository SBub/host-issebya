import { describe, expect, it } from "vitest";
import {
  looksLikeCodes,
  MIXED_UNIT_CODES_WARNING,
  mixedUnitCodesWarning,
  namedUnits,
  SPLIT_ENTRY_WARNING,
  splitEntryUnits,
  TICKED_SHARED_NOTICE,
} from "@/lib/kb-warnings";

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

  it("warns about a whole-property entry that names one unit next to a code", () => {
    for (const body of ["Apartment 1B\nKey box: 6047", "Apartment 1A: code 5813."]) {
      expect(mixedUnitCodesWarning({ body, appliesTo: "", units: UNITS })).toBe(
        MIXED_UNIT_CODES_WARNING,
      );
    }
  });

  it("stays quiet for one unit without code-like text", () => {
    expect(
      mixedUnitCodesWarning({ body: "1A faces the garden.", appliesTo: "", units: UNITS }),
    ).toBeNull();
  });

  it("stays quiet when the property has one unit", () => {
    expect(
      mixedUnitCodesWarning({
        body: "Apartment 1A: code 5813.",
        appliesTo: "",
        units: [{ id: "unit-1a", name: "Apartment 1A" }],
      }),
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

describe("namedUnits", () => {
  it("returns the named units in the order of units, by full name or distinctive word", () => {
    expect(namedUnits("2A: 7239. Apartment 1A: 5813.", UNITS)).toEqual([UNITS[0], UNITS[2]]);
    expect(namedUnits("código do 1a", UNITS)).toEqual([UNITS[0]]);
    expect(namedUnits("Bins are in the courtyard.", UNITS)).toEqual([]);
  });

  it("does not take a word every unit name shares", () => {
    expect(namedUnits("The apartment has a balcony.", UNITS)).toEqual([]);
  });
});

describe("splitEntryUnits", () => {
  it("returns the named units of a whole-property entry with several units' codes", () => {
    expect(splitEntryUnits({ body: KEY_BOXES, appliesTo: "", units: UNITS })).toEqual(UNITS);
    expect(
      splitEntryUnits({ body: "Key boxes: 1A 5813, 1B 6047", appliesTo: "", units: UNITS }),
    ).toEqual([UNITS[0], UNITS[1]]);
  });

  it("returns nothing for one named unit, no codes, a unit entry or a one-unit property", () => {
    expect(
      splitEntryUnits({ body: "Apartment 1A: code 5813.", appliesTo: "", units: UNITS }),
    ).toEqual([]);
    expect(
      splitEntryUnits({
        body: "1A faces the garden, 1B faces the street.",
        appliesTo: "",
        units: UNITS,
      }),
    ).toEqual([]);
    expect(splitEntryUnits({ body: KEY_BOXES, appliesTo: "unit-1a", units: UNITS })).toEqual([]);
    expect(
      splitEntryUnits({ body: KEY_BOXES, appliesTo: "", units: [UNITS[0] as (typeof UNITS)[0]] }),
    ).toEqual([]);
  });
});

describe("copy", () => {
  it("tells the host to move unit codes into unit entries, without the tick advice", () => {
    expect(MIXED_UNIT_CODES_WARNING).toBe(
      "This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry.",
    );
    expect(MIXED_UNIT_CODES_WARNING).not.toContain("Tick");
    expect(SPLIT_ENTRY_WARNING).toBe(
      "Codes for one unit belong in that unit's own entry. Split this entry so each unit's guests get only their code.",
    );
    expect(TICKED_SHARED_NOTICE).toBe(
      "A ticked whole-property entry is never sent to guests. The assistant will ask you instead.",
    );
  });
});

describe("looksLikeCodes", () => {
  it("finds a digit run or a code keyword", () => {
    expect(looksLikeCodes("Apartment 1A: code 5813.", UNITS)).toBe(true);
    expect(looksLikeCodes("Wi-Fi password: sunflower", UNITS)).toBe(true);
  });

  it("ignores plain text and unit name numbers", () => {
    expect(looksLikeCodes("Bins are in the courtyard.", UNITS)).toBe(false);
    expect(
      looksLikeCodes("Room 101 and Room 102 share a bathroom.", [
        { id: "room-101", name: "Room 101" },
        { id: "room-102", name: "Room 102" },
      ]),
    ).toBe(false);
  });
});
