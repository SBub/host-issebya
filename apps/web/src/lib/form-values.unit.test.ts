import { describe, expect, it } from "vitest";
import {
  MAX_PRICE_CENTS,
  NIGHTLY_PRICE_TEXT,
  kbFormValues,
  parseKbForm,
  parsePropertyForm,
  parseUnitForm,
  priceToCents,
  propertyFormValues,
  unitFormValues,
} from "@/lib/form-values";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

const UNIT = {
  name: " Sea View ",
  type: "apartment",
  description: "",
  max_guests: "4",
  nightly_price: "120.5",
  currency: "EUR",
  check_in_time: "15:00",
  check_out_time: "",
  amenities: "Wi-Fi\n  Kitchen \n\nWi-Fi\r\nBalcony",
  house_rules: " No smoking. ",
  chat_enabled: "on",
};

describe("priceToCents", () => {
  it.each([
    ["0", 0],
    ["0.1", 10],
    ["0.29", 29],
    ["120.", null],
    [".5", null],
    ["1.2.3", null],
    ["120.5", 12050],
    ["120.50", 12050],
    ["1.005e3", null],
    ["1e3", null],
    ["-1", null],
    ["12.345", null],
    ["", null],
    ["abc", null],
    [" 7 ", 700],
    ["100000", MAX_PRICE_CENTS],
    ["100000.01", null],
    ["99999999", null],
    ["21474837", null],
  ])("%j is %j cents", (input, cents) => {
    expect(priceToCents(input)).toBe(cents);
  });
});

describe("parsePropertyForm", () => {
  it("trims the name, empties the address to null and keeps a known zone", () => {
    const parsed = parsePropertyForm(
      form({ name: "  House  ", address: "  ", timezone: "Europe/Lisbon" }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: { name: "House", address: null, timezone: "Europe/Lisbon" },
      values: { name: "  House  ", address: "  ", timezone: "Europe/Lisbon" },
    });
  });

  it.each([
    [{ name: " ", timezone: "UTC" }, "name"],
    [{ name: "x".repeat(201), timezone: "UTC" }, "name"],
    [{ name: "House", address: "x".repeat(501), timezone: "UTC" }, "address"],
    [{ name: "House", timezone: "" }, "time zone"],
    [{ name: "House", timezone: "Mars/Olympus" }, "time zone"],
  ])("refuses %j and keeps the input", (entries, topic) => {
    const parsed = parsePropertyForm(form(entries));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain(topic);
      expect(parsed.values.name).toBe(entries.name);
    }
  });

  it("ignores a forged tenant_id and id", () => {
    const parsed = parsePropertyForm(
      form({ name: "House", timezone: "UTC", tenant_id: "forged", id: "forged" }),
    );
    expect(parsed.ok && parsed.value).toEqual({ name: "House", address: null, timezone: "UTC" });
    expect(parsed.values).not.toHaveProperty("tenant_id");
  });
});

describe("parseUnitForm", () => {
  it("parses every field", () => {
    const parsed = parseUnitForm(form(UNIT));
    expect(parsed.ok && parsed.value).toEqual({
      name: "Sea View",
      type: "apartment",
      description: null,
      max_guests: 4,
      nightly_price_cents: 12050,
      currency: "EUR",
      check_in_time: "15:00",
      check_out_time: null,
      amenities: ["Wi-Fi", "Kitchen", "Balcony"],
      house_rules: "No smoking.",
      chat_enabled: true,
    });
  });

  it("reads a missing checkbox as chat off and HH:MM:SS as HH:MM", () => {
    const parsed = parseUnitForm(form({ ...UNIT, chat_enabled: "", check_out_time: "11:00:00" }));
    expect(parsed.ok && parsed.value.chat_enabled).toBe(false);
    expect(parsed.ok && parsed.value.check_out_time).toBe("11:00");
  });

  it.each([
    [{ name: "" }, "name"],
    [{ type: "castle" }, "type"],
    [{ max_guests: "0" }, "guests"],
    [{ max_guests: "101" }, "guests"],
    [{ max_guests: "1.5" }, "guests"],
    [{ nightly_price: "-1" }, "price"],
    [{ nightly_price: "12.345" }, "price"],
    [{ nightly_price: "1e3" }, "price"],
    [{ currency: "JPY" }, "currency"],
    [{ check_in_time: "25:00" }, "check-in"],
    [{ check_out_time: "noon" }, "check-out"],
    [{ amenities: "x".repeat(101) }, "amenity"],
    [{ amenities: Array.from({ length: 51 }, (_, i) => `A${i}`).join("\n") }, "amenities"],
  ])("refuses %j", (override: Record<string, string>, topic) => {
    const entries = { ...UNIT, ...override };
    const parsed = parseUnitForm(form(entries));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain(topic);
      expect(parsed.values).toMatchObject(entries);
    }
  });

  it("refuses a price above the cap with the nightly price message", () => {
    const parsed = parseUnitForm(form({ ...UNIT, nightly_price: "99999999" }));
    expect(parsed).toMatchObject({ ok: false, error: NIGHTLY_PRICE_TEXT });
  });

  it("ignores a forged tenant_id and property_id", () => {
    const parsed = parseUnitForm(form({ ...UNIT, tenant_id: "forged", property_id: "forged" }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).not.toHaveProperty("tenant_id");
      expect(parsed.value).not.toHaveProperty("property_id");
    }
  });
});

describe("parseKbForm", () => {
  const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

  it("maps an empty applies_to to the whole property", () => {
    const parsed = parseKbForm(form({ title: " Parking ", body: " Yard. ", applies_to: "" }));
    expect(parsed.ok && parsed.value).toEqual({
      title: "Parking",
      body: "Yard.",
      property_unit_id: null,
      secret: false,
    });
  });

  it("reads the secret checkbox as true when on, false when missing", () => {
    const on = parseKbForm(form({ title: "Codes", body: "1A 5813", applies_to: "", secret: "on" }));
    expect(on.ok && on.value.secret).toBe(true);
    const off = parseKbForm(form({ title: "Codes", body: "1A 5813", applies_to: "" }));
    expect(off.ok && off.value.secret).toBe(false);
  });

  it("keeps a unit id", () => {
    const parsed = parseKbForm(form({ title: "Wi-Fi", body: "Code", applies_to: UNIT_ID }));
    expect(parsed.ok && parsed.value.property_unit_id).toBe(UNIT_ID);
  });

  it.each([
    [{ title: "", body: "Body", applies_to: "" }, "title"],
    [{ title: "x".repeat(201), body: "Body", applies_to: "" }, "title"],
    [{ title: "T", body: "  ", applies_to: "" }, "text"],
    [{ title: "T", body: "x".repeat(20001), applies_to: "" }, "text"],
    [{ title: "T", body: "Body", applies_to: "garbage" }, "applies"],
  ])("refuses %j", (entries, topic) => {
    const parsed = parseKbForm(form(entries));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain(topic);
    }
  });

  it("ignores a forged tenant_id", () => {
    const parsed = parseKbForm(form({ title: "T", body: "B", applies_to: "", tenant_id: "x" }));
    expect(parsed.ok && parsed.value).not.toHaveProperty("tenant_id");
  });
});

describe("form values from rows", () => {
  it("turns a unit row into the form's strings", () => {
    expect(
      unitFormValues({
        name: "Loft",
        type: "room",
        description: null,
        max_guests: 3,
        nightly_price_cents: 12050,
        currency: "EUR",
        check_in_time: "15:00:00",
        check_out_time: null,
        amenities: ["Wi-Fi", "Garden"],
        house_rules: null,
        chat_enabled: true,
      }),
    ).toEqual({
      name: "Loft",
      type: "room",
      description: "",
      max_guests: "3",
      nightly_price: "120.50",
      currency: "EUR",
      check_in_time: "15:00",
      check_out_time: "",
      amenities: "Wi-Fi\nGarden",
      house_rules: "",
      chat_enabled: "on",
    });
  });

  it("turns property and kb rows into the form's strings", () => {
    expect(propertyFormValues({ name: "H", address: null, timezone: "UTC" })).toEqual({
      name: "H",
      address: "",
      timezone: "UTC",
    });
    expect(kbFormValues({ title: "T", body: "B", property_unit_id: null, secret: false })).toEqual({
      title: "T",
      body: "B",
      applies_to: "",
      secret: "",
    });
    expect(
      kbFormValues({ title: "T", body: "B", property_unit_id: null, secret: true }).secret,
    ).toBe("on");
  });
});
