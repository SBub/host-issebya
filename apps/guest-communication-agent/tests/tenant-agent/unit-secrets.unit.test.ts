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

function keyBox(unitId: string, code: string): SecretEntry {
  return {
    id: `kb-key-box-${unitId}`,
    propertyId: PROPERTY,
    unitId,
    body: `Your key box is in the lobby, labelled with the apartment number. Code ${code}.`,
  };
}

const KEY_BOX_1A = keyBox(UNIT_1A, "5813");
const KEY_BOX_1B = keyBox(UNIT_1B, "6047");
const KEY_BOX_2A = keyBox(UNIT_2A, "7239");
const KEY_BOXES = [KEY_BOX_1A, KEY_BOX_1B, KEY_BOX_2A];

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
  it("finds another unit's code in that unit's entry, naming the unit and the entry", () => {
    expect(
      findOtherUnitSecrets("The code for your key box is 6047.", sourcesFor(KEY_BOXES)),
    ).toEqual({ unitIds: [UNIT_1B], entryIds: [KEY_BOX_1B.id] });
  });

  it("lets the guest's own code through", () => {
    expect(findOtherUnitSecrets("Your key box code is 5813.", sourcesFor(KEY_BOXES))).toBeNull();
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
    const garage1A: SecretEntry = { ...keyBox(UNIT_1A, "9090"), id: "kb-garage-1a" };
    const garage1B: SecretEntry = { ...keyBox(UNIT_1B, "9090"), id: "kb-garage-1b" };
    const sources = [garage1A, garage1B];
    expect(findOtherUnitSecrets("The garage code is 9090.", sourcesFor(sources))).toBeNull();
    expect(
      findOtherUnitSecrets("The garage code is 9090.", sourcesFor(sources, UNIT_1B)),
    ).toBeNull();
    expect(findOtherUnitSecrets("The garage code is 9090.", sourcesFor(sources, UNIT_2A))).toEqual({
      unitIds: [UNIT_1A, UNIT_1B],
      entryIds: [garage1A.id, garage1B.id],
    });
  });

  it("matches spacing variants but not a longer number, a price or a time", () => {
    const sources = sourcesFor(KEY_BOXES);
    expect(findOtherUnitSecrets("It is 60 47.", sources)).not.toBeNull();
    expect(findOtherUnitSecrets("It is 6-0-4-7.", sources)).not.toBeNull();
    expect(findOtherUnitSecrets("Booking 16047 is confirmed.", sources)).toBeNull();
    expect(findOtherUnitSecrets("The total is €160.47.", sources)).toBeNull();
    expect(findOtherUnitSecrets("Check-in is at 16:00.", sources)).toBeNull();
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

  it("owns a value by the entry's unit field, never by the units its text names", () => {
    const entry: SecretEntry = {
      id: "kb-1a-mentions-1b",
      propertyId: PROPERTY,
      unitId: UNIT_1A,
      body: "Apartment 1A: 5813. For 1B ask the host.",
    };
    expect(findOtherUnitSecrets("Your code is 5813.", sourcesFor([entry], UNIT_1B))).toEqual({
      unitIds: [UNIT_1A],
      entryIds: [entry.id],
    });
    expect(findOtherUnitSecrets("Your code is 5813.", sourcesFor([entry], UNIT_1A))).toBeNull();

    const listed: SecretEntry = {
      id: "kb-listed-codes",
      propertyId: PROPERTY,
      unitId: UNIT_2A,
      body: "Codes for 1A, 1B and 2A: 5813, 6047, 7239",
    };
    expect(findOtherUnitSecrets("5813", sourcesFor([listed], UNIT_2A))).toBeNull();
    expect(findOtherUnitSecrets("5813", sourcesFor([listed], UNIT_1A))).toEqual({
      unitIds: [UNIT_2A],
      entryIds: [listed.id],
    });
  });

  it("takes letters-only passwords after is and after Wi-Fi:", () => {
    for (const body of [
      "The Wi-Fi password is sunflower",
      "Wi-Fi: sunflower",
      "Wi-Fi : sunflower",
      "wifi :sunflower",
    ]) {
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

  it("does not make ordinary words after a code keyword secrets", () => {
    expect(extractSecretValues("Codes: front door 2580", new Set())).toEqual(["2580"]);
    expect(extractSecretValues("Key box codes below.", new Set())).toEqual([]);
    expect(extractSecretValues("The code is changed weekly.", new Set())).toEqual([]);
    expect(extractSecretValues("Wi-Fi password: same as above", new Set())).toEqual([]);
    expect(extractSecretValues("Door code A7B9", new Set())).toEqual(["a7b9"]);
    const entry: SecretEntry = {
      id: "kb-below",
      propertyId: PROPERTY,
      unitId: UNIT_1A,
      body: "Key box codes below.\n1A 5813",
    };
    expect(findOtherUnitSecrets("See below.", sourcesFor([entry], UNIT_1B))).toBeNull();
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

  it("splits a unit name glued to its value", () => {
    expect(extractSecretValues("1B:4712", new Set(["1b"]))).toEqual(["4712"]);
  });

  it("takes a letters-only value only after a password keyword, diacritics stripped", () => {
    expect(extractSecretValues("Código: girassol. Senha praia", new Set())).toEqual(["praia"]);
    expect(extractSecretValues("Senha é girassol", new Set())).toEqual(["girassol"]);
  });
});
