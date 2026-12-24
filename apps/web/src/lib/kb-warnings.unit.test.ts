import { describe, expect, it } from "vitest";
import {
  codeLines,
  DROPPED_LINES_NOTICE,
  droppedLines,
  linesMissingFrom,
  looksLikeCodes,
  MIXED_UNIT_CODES_WARNING,
  mixedUnitCodesWarning,
  namedUnits,
  otherUnitsWarning,
  SPLIT_ENTRY_WARNING,
  splitEntryUnits,
  TICKED_SHARED_NOTICE,
  unitDraftBody,
  wholePropertyCodesWarning,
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

  it("counts Wi-Fi and network words as code words (issue #185)", () => {
    expect(looksLikeCodes("Sea View Wi-Fi: SeaNet, moonlight.", UNITS)).toBe(true);
    expect(looksLikeCodes("Wifi: GardenNet", UNITS)).toBe(true);
    expect(looksLikeCodes("Network: GardenNet", UNITS)).toBe(true);
    expect(looksLikeCodes("Rede: CasaNet", UNITS)).toBe(true);
    expect(looksLikeCodes("Bins are in the courtyard.", UNITS)).toBe(false);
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

describe("unitDraftBody", () => {
  const [A, B] = UNITS as [(typeof UNITS)[number], (typeof UNITS)[number]];
  const TWO = UNITS.slice(0, 2);

  it("copies no code sentence of a line naming both units", () => {
    const body = "Apartment 1A: code 5813. Apartment 1B: code 6047.";
    expect(unitDraftBody(body, A, TWO)).toBe("");
    expect(unitDraftBody(body, B, TWO)).toBe("");
    expect(droppedLines(body, TWO)).toEqual([
      "Apartment 1A: code 5813.",
      "Apartment 1B: code 6047.",
    ]);
  });

  it("copies no code line, even one naming a single unit", () => {
    const body = "Wifi password: sunflower\nApartment 1A key box 5813\nApartment 1B key box 6047";
    expect(unitDraftBody(body, A, TWO)).toBe("");
    expect(unitDraftBody(body, B, TWO)).toBe("");
    expect(droppedLines(body, TWO)).toEqual([
      "Wifi password: sunflower",
      "Apartment 1A key box 5813",
      "Apartment 1B key box 6047",
    ]);
  });

  it("never copies a code line that names no unit, even under a unit heading", () => {
    const body = "Apartment 1A\nKey box 5813\n\nApartment 1B\nKey box 6047";
    expect(unitDraftBody(body, A, TWO)).toBe("Apartment 1A");
    expect(unitDraftBody(body, B, TWO)).toBe("Apartment 1B");
    expect(droppedLines(body, TWO)).toEqual(["Key box 5813", "Key box 6047"]);
  });

  it("is empty when nothing names only the unit", () => {
    const body = "Apartment 1A and Apartment 1B share code 6047";
    expect(unitDraftBody(body, A, TWO)).toBe("");
    expect(unitDraftBody(body, B, TWO)).toBe("");
    expect(droppedLines(body, TWO)).toEqual(["Apartment 1A and Apartment 1B share code 6047"]);
  });

  it("copies a non-code line naming one unit's full name into that unit's draft", () => {
    const body = "Apartment 1A faces the garden.\nApartment 1B faces the street.";
    expect(unitDraftBody(body, A, TWO)).toBe("Apartment 1A faces the garden.");
    expect(unitDraftBody(body, B, TWO)).toBe("Apartment 1B faces the street.");
    expect(droppedLines(body, TWO)).toEqual([]);
  });
});

describe("unitDraftBody and droppedLines, codes never prefilled (issue #180)", () => {
  const SV = { id: "unit-sv", name: "Sea View Apartment" };
  const GA = { id: "unit-ga", name: "Garden Apartment" };
  const SG = [SV, GA];

  function expectNoCodes(body: string): void {
    for (const unit of SG) {
      for (const code of ["1234", "6047", "5555"]) {
        expect(unitDraftBody(body, unit, SG)).not.toContain(code);
      }
    }
  }

  it("does not put a code line into the draft of a unit named by one word", () => {
    const body =
      "Sea View Apartment:\nKey box 1234 is behind the garden wall.\nGarden Apartment:\nKey box 6047.";
    expect(unitDraftBody(body, SV, SG)).toBe("Sea View Apartment:");
    expect(unitDraftBody(body, GA, SG)).toBe("Garden Apartment:");
    expectNoCodes(body);
    expect(droppedLines(body, SG)).toEqual([
      "Key box 1234 is behind the garden wall.",
      "Key box 6047.",
    ]);
  });

  it("copies no code line naming a unit's full name", () => {
    const body = "Garden Apartment key box: 6047, on the path to the sea.";
    expect(unitDraftBody(body, SV, SG)).toBe("");
    expect(unitDraftBody(body, GA, SG)).toBe("");
    expectNoCodes(body);
    expect(droppedLines(body, SG)).toEqual([body]);
  });

  it("counts only full unit names, not a distinctive word", () => {
    const body = "Garden Apartment has a terrace, on the path to the sea.";
    expect(unitDraftBody(body, GA, SG)).toBe(body);
    expect(unitDraftBody(body, SV, SG)).toBe("");
    expect(droppedLines(body, SG)).toEqual([]);
  });
});

describe("unitDraftBody and droppedLines, no guessing (issue #175)", () => {
  const GARDEN = { id: "unit-garden", name: "Garden" };
  const SEA = { id: "unit-sea", name: "Sea View" };
  const GS = [GARDEN, SEA];

  function expectNoCodes(body: string): void {
    for (const unit of GS) {
      expect(unitDraftBody(body, unit, GS)).not.toContain("6047");
      expect(unitDraftBody(body, unit, GS)).not.toContain("1234");
      expect(unitDraftBody(body, unit, GS)).not.toContain("5555");
    }
  }

  it("copies no code line, neither the unit line nor the line under it", () => {
    const body = "Garden key box:\n6047\n\nSea View key box:\n1234";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("");
    expect(unitDraftBody(body, SEA, GS)).toBe("");
    expectNoCodes(body);
    expect(droppedLines(body, GS)).toEqual([
      "Garden key box:",
      "6047",
      "Sea View key box:",
      "1234",
    ]);
  });

  it("does not copy a code after a heading and a blank line", () => {
    const body = "## Garden\n\nKey box: 6047\n\n## Sea View\n\nKey box: 1234";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("## Garden");
    expect(unitDraftBody(body, SEA, GS)).toBe("## Sea View");
    expectNoCodes(body);
    expect(droppedLines(body, GS)).toEqual(["Key box: 6047", "Key box: 1234"]);
  });

  it("does not copy a unit code line nor the bare code line under it", () => {
    const body = "Garden code\n6047\nSea View code\n1234";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("");
    expect(unitDraftBody(body, SEA, GS)).toBe("");
    expectNoCodes(body);
    expect(droppedLines(body, GS)).toEqual(["Garden code", "6047", "Sea View code", "1234"]);
  });

  it("does not copy a non-code line continuing a unit line", () => {
    const body = "Garden key box 6047\nLeft of the front door\n\nSea View key box 1234";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("");
    expect(unitDraftBody(body, SEA, GS)).toBe("");
    expectNoCodes(body);
    expect(droppedLines(body, GS)).toEqual([
      "Garden key box 6047",
      "Left of the front door",
      "Sea View key box 1234",
    ]);
  });

  it("lists a sentence naming two units as dropped", () => {
    const body = "Sea View and Garden share the gate code 5555.";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("");
    expect(unitDraftBody(body, SEA, GS)).toBe("");
    expectNoCodes(body);
    expect(droppedLines(body, GS)).toEqual([body]);
  });

  it("lists a line naming no unit as dropped", () => {
    const body = "Checkout is at 11:00.";
    expect(unitDraftBody(body, GARDEN, GS)).toBe("");
    expect(unitDraftBody(body, SEA, GS)).toBe("");
    expect(droppedLines(body, GS)).toEqual([body]);
  });

  it("tells the host about the lines not copied", () => {
    expect(DROPPED_LINES_NOTICE).toBe(
      "These lines were not copied. Codes are never copied automatically: add each code to its unit's entry yourself. Keep shared lines in the original whole-property entry, unticked:",
    );
  });
});

describe("wholePropertyCodesWarning", () => {
  it("names the unit", () => {
    expect(wholePropertyCodesWarning("Garden")).toBe(
      "This answer is shown to guests of every unit. Keep it on Garden if the code is only for that unit.",
    );
  });
});

describe("otherUnitsWarning", () => {
  const TWO = UNITS.slice(0, 2);

  it("warns when a unit entry names another unit", () => {
    expect(
      otherUnitsWarning({ body: "Apartment 1B: code 6047.", appliesTo: "unit-1a", units: TWO }),
    ).toBe(
      "This entry is only for Apartment 1A, but it mentions Apartment 1B. Remove other units' codes.",
    );
  });

  it("is null for a whole-property entry, an entry naming only its unit and one naming none", () => {
    expect(
      otherUnitsWarning({ body: "Apartment 1B: 6047.", appliesTo: "", units: TWO }),
    ).toBeNull();
    expect(
      otherUnitsWarning({ body: "Apartment 1A: 5813.", appliesTo: "unit-1a", units: TWO }),
    ).toBeNull();
    expect(otherUnitsWarning({ body: "Code 5813.", appliesTo: "unit-1a", units: TWO })).toBeNull();
  });
});

describe("Wi-Fi words count as codes (issue #185)", () => {
  const GARDEN = { id: "garden", name: "Garden Apartment" };
  const SEA = { id: "sea", name: "Sea View Apartment" };
  const GS = [GARDEN, SEA];
  const BODY = "Garden Apartment Wi-Fi: GardenNet, sunflower. Sea View Wi-Fi: SeaNet, moonlight.";

  it("copies the Wi-Fi line into no draft and lists it as dropped", () => {
    expect(unitDraftBody(BODY, GARDEN, GS)).toBe("");
    expect(unitDraftBody(BODY, SEA, GS)).toBe("");
    expect(droppedLines(BODY, GS)).toEqual([BODY]);
  });
});

describe("codeLines", () => {
  it("returns only the code-like lines or sentences", () => {
    expect(
      codeLines(
        "Apartment 1A: code 5813. Apartment 1B: code 6047.\nBins are in the courtyard.",
        UNITS,
      ),
    ).toEqual(["Apartment 1A: code 5813.", "Apartment 1B: code 6047."]);
  });
});

describe("linesMissingFrom", () => {
  it("ignores case, diacritics and spacing", () => {
    expect(linesMissingFrom(["Código: 5813."], ["Front door.\ncodigo:   5813. Thanks"])).toEqual(
      [],
    );
  });

  it("lists a line found in no body, once", () => {
    expect(
      linesMissingFrom(
        ["Apartment 1A: code 5813.", "Apartment 1B: code 6047.", "Apartment 1B: code 6047."],
        ["apartment 1a: CODE 5813."],
      ),
    ).toEqual(["Apartment 1B: code 6047."]);
  });

  it("lists every line when there is no body", () => {
    expect(linesMissingFrom(["a 123", "b 456"], [])).toEqual(["a 123", "b 456"]);
  });
});
