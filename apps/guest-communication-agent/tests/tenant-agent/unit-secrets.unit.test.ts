import { describe, expect, it } from "vitest";
import {
  extractSecretValues,
  findOtherUnitSecrets,
  type SecretEntry,
  type SecretSources,
} from "@/tenant-agent/unit-secrets";

const PROPERTY = "property-rua-nova";
const UNIT_1A = "unit-1a";
const UNIT_1B = "unit-1b";
const UNIT_2A = "unit-2a";

const UNITS = [
  { id: UNIT_1A, propertyId: PROPERTY, name: "Apartment 1A" },
  { id: UNIT_1B, propertyId: PROPERTY, name: "Apartment 1B" },
  { id: UNIT_2A, propertyId: PROPERTY, name: "Apartment 2A" },
];

const KEY_BOXES: SecretEntry = {
  id: "kb-key-boxes",
  propertyId: PROPERTY,
  unitId: null,
  body: "Each apartment has its own key box in the lobby, labelled with the apartment number. Apartment 1A: code 5813. Apartment 1B: code 6047. Apartment 2A: code 7239.",
};

const BUILDING_DOOR: SecretEntry = {
  id: "kb-building-door",
  propertyId: PROPERTY,
  unitId: null,
  body: "The building's front door opens with the code 4471 on the intercom panel.",
};

const WIFI_1B: SecretEntry = {
  id: "kb-wifi-1b",
  propertyId: PROPERTY,
  unitId: UNIT_1B,
  body: "Apartment 1B Wi-Fi: network RuaNova-1B, password olive-grove-1B63.",
};

function sourcesFor(entries: SecretEntry[], ownUnitId = UNIT_1A): SecretSources {
  return { ownUnitId, units: UNITS, entries };
}

describe("findOtherUnitSecrets", () => {
  it("finds another unit's code in a property-wide mixed entry", () => {
    expect(
      findOtherUnitSecrets("The code for your key box is 6047.", sourcesFor([KEY_BOXES])),
    ).toEqual({ unitIds: [UNIT_1B], entryIds: [KEY_BOXES.id] });
  });

  it("lets the guest's own code through", () => {
    expect(findOtherUnitSecrets("Your key box code is 5813.", sourcesFor([KEY_BOXES]))).toBeNull();
  });

  it("lets a shared value through: a code in an entry that names no unit", () => {
    expect(
      findOtherUnitSecrets("The front door code is 4471.", sourcesFor([BUILDING_DOOR, KEY_BOXES])),
    ).toBeNull();
  });

  it("finds a unit-scoped password with letters and digits, and a letters-only one", () => {
    expect(
      findOtherUnitSecrets("Try olive-grove-1B63 for the Wi-Fi.", sourcesFor([WIFI_1B])),
    ).toEqual({ unitIds: [UNIT_1B], entryIds: [WIFI_1B.id] });

    const lettersOnly: SecretEntry = {
      id: "kb-wifi-2a",
      propertyId: PROPERTY,
      unitId: UNIT_2A,
      body: "Wi-Fi password: sunflower",
    };
    expect(findOtherUnitSecrets("The password is Sunflower!", sourcesFor([lettersOnly]))).toEqual({
      unitIds: [UNIT_2A],
      entryIds: [lettersOnly.id],
    });
  });

  it("lets a code through that the conversation's unit shares with another unit", () => {
    const shared: SecretEntry = {
      id: "kb-garage",
      propertyId: PROPERTY,
      unitId: null,
      body: "Garage: apartment 1A code 9090. Apartment 1B code 9090.",
    };
    expect(findOtherUnitSecrets("The garage code is 9090.", sourcesFor([shared]))).toBeNull();
    expect(findOtherUnitSecrets("The garage code is 9090.", sourcesFor([shared], UNIT_2A))).toEqual(
      { unitIds: [UNIT_1A, UNIT_1B], entryIds: [shared.id] },
    );
  });

  it("matches spacing variants but not a longer number, a price or a time", () => {
    const sources = sourcesFor([KEY_BOXES]);
    expect(findOtherUnitSecrets("It is 60 47.", sources)).not.toBeNull();
    expect(findOtherUnitSecrets("It is 6-0-4-7.", sources)).not.toBeNull();
    expect(findOtherUnitSecrets("Booking 16047 is confirmed.", sources)).toBeNull();
    expect(findOtherUnitSecrets("The total is €160.47.", sources)).toBeNull();
    expect(findOtherUnitSecrets("Check-in is at 16:00.", sources)).toBeNull();
  });

  it("does not care about the secret flag itself: the store only passes secret entries", () => {
    const plain: SecretEntry = { ...KEY_BOXES, id: "kb-not-marked" };
    expect(findOtherUnitSecrets("Code 7239.", sourcesFor([plain]))).toEqual({
      unitIds: [UNIT_2A],
      entryIds: [plain.id],
    });
  });

  it("attributes a value after a distinctive word, whatever its case", () => {
    const entry: SecretEntry = {
      id: "kb-lower",
      propertyId: PROPERTY,
      unitId: null,
      body: "apartment 1a: code 5813\n1b has 6047",
    };
    expect(findOtherUnitSecrets("5813", sourcesFor([entry], UNIT_1B))).toEqual({
      unitIds: [UNIT_1A],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("5813", sourcesFor([entry], UNIT_1A))).toBeNull();
  });

  it("treats another property's unit-scoped values as foreign too", () => {
    const other = { id: "unit-x", propertyId: "property-other", name: "Casa Azul" };
    const entry: SecretEntry = {
      id: "kb-casa",
      propertyId: "property-other",
      unitId: other.id,
      body: "Door code 3141.",
    };
    expect(
      findOtherUnitSecrets("3141", {
        ownUnitId: UNIT_1A,
        units: [...UNITS, other],
        entries: [entry],
      }),
    ).toEqual({ unitIds: [other.id], entryIds: [entry.id] });
  });

  it("attributes values written before their unit (5813 for 1A)", () => {
    const entry: SecretEntry = {
      id: "kb-value-first",
      propertyId: PROPERTY,
      unitId: null,
      body: "Key box codes: 5813 for 1A, 6047 for 1B, 7239 for 2A.",
    };
    const hit = (unitId: string) => ({ unitIds: [unitId], entryIds: [entry.id] });
    expect(findOtherUnitSecrets("6047", sourcesFor([entry]))).toEqual(hit(UNIT_1B));
    expect(findOtherUnitSecrets("7239", sourcesFor([entry]))).toEqual(hit(UNIT_2A));
    expect(findOtherUnitSecrets("5813", sourcesFor([entry]))).toBeNull();
    expect(findOtherUnitSecrets("5813", sourcesFor([entry], UNIT_1B))).toEqual(hit(UNIT_1A));
    expect(findOtherUnitSecrets("6047", sourcesFor([entry], UNIT_1B))).toBeNull();
  });

  it("takes the unit from the line above", () => {
    const entry: SecretEntry = {
      id: "kb-headings",
      propertyId: PROPERTY,
      unitId: null,
      body: "Apartment 1A\nKey box: 5813\nApartment 1B\nKey box: 6047",
    };
    expect(findOtherUnitSecrets("6047", sourcesFor([entry]))).toEqual({
      unitIds: [UNIT_1B],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("5813", sourcesFor([entry]))).toBeNull();
    expect(findOtherUnitSecrets("5813", sourcesFor([entry], UNIT_1B))).toEqual({
      unitIds: [UNIT_1A],
      entryIds: [entry.id],
    });
  });

  it("splits a unit name glued to its value", () => {
    const entry: SecretEntry = {
      id: "kb-glued",
      propertyId: PROPERTY,
      unitId: null,
      body: "1A:5813\n1B:4712",
    };
    expect(findOtherUnitSecrets("Use 4712", sourcesFor([entry]))).toEqual({
      unitIds: [UNIT_1B],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("5813", sourcesFor([entry]))).toBeNull();
    expect(extractSecretValues("1B:4712", new Set(["1b"]))).toEqual(["4712"]);
  });

  it("never shares a value it cannot attribute in a multi-unit entry", () => {
    const entry: SecretEntry = {
      id: "kb-spare-safe",
      propertyId: PROPERTY,
      unitId: null,
      body: "Apartments 1A and 1B share the spare key safe.\n\nSafe code: 9911",
    };
    expect(findOtherUnitSecrets("9911", sourcesFor([entry]))).toEqual({
      unitIds: [UNIT_1B],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("9911", sourcesFor([entry], UNIT_2A))).toEqual({
      unitIds: [UNIT_1A, UNIT_1B],
      entryIds: [entry.id],
    });
  });

  it("gives an unattributed value to the one unit the entry names", () => {
    const entry: SecretEntry = {
      id: "kb-one-unit",
      propertyId: PROPERTY,
      unitId: null,
      body: "Apartment 1B notes.\nCheck-out at 11:00.\nSafe code 3344.",
    };
    expect(findOtherUnitSecrets("3344", sourcesFor([entry]))).toEqual({
      unitIds: [UNIT_1B],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("3344", sourcesFor([entry], UNIT_1B))).toBeNull();
  });

  it("takes letters-only passwords after is and after Wi-Fi:", () => {
    for (const body of ["The Wi-Fi password is sunflower", "Wi-Fi: sunflower"]) {
      const entry: SecretEntry = { id: "kb-wifi-2a", propertyId: PROPERTY, unitId: UNIT_2A, body };
      expect(findOtherUnitSecrets("It is Sunflower.", sourcesFor([entry]))).toEqual({
        unitIds: [UNIT_2A],
        entryIds: [entry.id],
      });
    }
    const values = extractSecretValues(
      "Wi-Fi: network RuaNova-2A, password fig-garden-2A92",
      new Set(["apartment", "2a"]),
    );
    expect(values).not.toContain("network");
    expect(values).toContain("fig-garden-2a92");
  });

  it("returns null when the tenant has no secret entries", () => {
    expect(findOtherUnitSecrets("Anything 6047.", sourcesFor([]))).toBeNull();
  });
});

describe("extractSecretValues", () => {
  it("skips unit name words and clock times", () => {
    expect(
      extractSecretValues(
        "Room 1201 opens at 15:00 or 9h30 with code 8642.",
        new Set(["room", "1201"]),
      ),
    ).toEqual(["8642"]);
  });

  it("takes a letters-only value after a keyword, diacritics stripped", () => {
    expect(extractSecretValues("Código: girassol. Senha praia", new Set())).toEqual([
      "girassol",
      "praia",
    ]);
  });
});
