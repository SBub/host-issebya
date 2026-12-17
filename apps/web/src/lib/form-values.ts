import { isKnownTimeZone } from "@/lib/timezones";
import {
  CURRENCIES,
  UNIT_TYPES,
  formatTime,
  priceInputValue,
  type UnitType,
} from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";

// Parsing and validation of the dashboard forms. None of them reads tenant_id, property_id or id:
// those come from the server side (the caller's owned membership or the parent row under RLS).

export type RawValues = Record<string, string>;

export type Parsed<T> =
  { ok: true; value: T; values: RawValues } | { ok: false; error: string; values: RawValues };

const PROPERTY_FIELDS = ["name", "address", "timezone"] as const;
const UNIT_FIELDS = [
  "name",
  "type",
  "description",
  "max_guests",
  "nightly_price",
  "currency",
  "check_in_time",
  "check_out_time",
  "amenities",
  "house_rules",
  "chat_enabled",
] as const;
const KB_FIELDS = ["title", "body", "applies_to", "secret"] as const;

const MAX_NAME = 200;
const MAX_ADDRESS = 500;
const MAX_TEXT = 5000;
const MAX_BODY = 20000;
const MAX_GUESTS = 100;
const MAX_AMENITY = 100;
const MAX_AMENITIES = 50;

function readValues(formData: FormData, fields: readonly string[]): RawValues {
  const values: RawValues = {};
  for (const field of fields) {
    const raw = formData.get(field);
    values[field] = typeof raw === "string" ? raw : "";
  }
  return values;
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function fail<T>(error: string, values: RawValues): Parsed<T> {
  return { ok: false, error, values };
}

export type PropertyValue = { name: string; address: string | null; timezone: string };

export function parsePropertyForm(formData: FormData): Parsed<PropertyValue> {
  const values = readValues(formData, PROPERTY_FIELDS);
  const name = values.name.trim();
  if (name.length < 1 || name.length > MAX_NAME) {
    return fail(`Enter a name of 1 to ${MAX_NAME} characters.`, values);
  }
  const address = emptyToNull(values.address);
  if (address !== null && address.length > MAX_ADDRESS) {
    return fail(`The address can have at most ${MAX_ADDRESS} characters.`, values);
  }
  const timezone = values.timezone.trim();
  if (timezone === "" || !isKnownTimeZone(timezone)) {
    return fail("Pick a time zone from the list.", values);
  }
  return { ok: true, value: { name, address, timezone }, values };
}

export type UnitValue = {
  name: string;
  type: UnitType;
  description: string | null;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  check_in_time: string | null;
  check_out_time: string | null;
  amenities: string[];
  house_rules: string | null;
  chat_enabled: boolean;
};

export const MAX_PRICE_CENTS = 10_000_000;
export const NIGHTLY_PRICE_TEXT =
  "Enter a nightly price from 0 to 100000, like 120 or 120.50 (at most two decimals).";

const WHOLE_PATTERN = /^\d{1,8}$/;
const FRACTION_PATTERN = /^\d{1,2}$/;

// "120.5" to 12050 by string arithmetic, never a float multiplication. Null when invalid or above
// MAX_PRICE_CENTS.
export function priceToCents(input: string): number | null {
  const parts = input.trim().split(".");
  if (parts.length > 2 || !WHOLE_PATTERN.test(parts[0])) {
    return null;
  }
  const fraction = parts[1] ?? "";
  if (parts.length === 2 && !FRACTION_PATTERN.test(fraction)) {
    return null;
  }
  const cents = Number(parts[0]) * 100 + Number(fraction.padEnd(2, "0"));
  return cents > MAX_PRICE_CENTS ? null : cents;
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

// "HH:MM" (or "HH:MM:SS" from some browsers) to "HH:MM"; empty to null; invalid to undefined.
function parseTime(input: string): string | null | undefined {
  const trimmed = input.trim();
  if (trimmed === "") {
    return null;
  }
  const match = TIME_PATTERN.exec(trimmed);
  return match ? `${match[1]}:${match[2]}` : undefined;
}

function parseAmenities(input: string): string[] | string {
  const amenities: string[] = [];
  for (const line of input.split(/\r?\n/)) {
    const amenity = line.trim();
    if (amenity === "" || amenities.includes(amenity)) {
      continue;
    }
    if (amenity.length > MAX_AMENITY) {
      return `Each amenity can have at most ${MAX_AMENITY} characters.`;
    }
    amenities.push(amenity);
  }
  if (amenities.length > MAX_AMENITIES) {
    return `List at most ${MAX_AMENITIES} amenities.`;
  }
  return amenities;
}

export function parseUnitForm(formData: FormData): Parsed<UnitValue> {
  const values = readValues(formData, UNIT_FIELDS);
  const name = values.name.trim();
  if (name.length < 1 || name.length > MAX_NAME) {
    return fail(`Enter a name of 1 to ${MAX_NAME} characters.`, values);
  }
  const type = values.type as UnitType;
  if (!UNIT_TYPES.includes(type)) {
    return fail("Pick a unit type from the list.", values);
  }
  const description = emptyToNull(values.description);
  if (description !== null && description.length > MAX_TEXT) {
    return fail(`The description can have at most ${MAX_TEXT} characters.`, values);
  }
  const guestsText = values.max_guests.trim();
  const maxGuests = /^\d+$/.test(guestsText) ? Number(guestsText) : NaN;
  if (!Number.isInteger(maxGuests) || maxGuests < 1 || maxGuests > MAX_GUESTS) {
    return fail(`Enter a whole number of guests from 1 to ${MAX_GUESTS}.`, values);
  }
  const cents = priceToCents(values.nightly_price);
  if (cents === null) {
    return fail(NIGHTLY_PRICE_TEXT, values);
  }
  const currency = values.currency;
  if (!(CURRENCIES as readonly string[]).includes(currency)) {
    return fail("Pick a currency from the list.", values);
  }
  const checkIn = parseTime(values.check_in_time);
  const checkOut = parseTime(values.check_out_time);
  if (checkIn === undefined || checkOut === undefined) {
    return fail("Enter check-in and check-out times as HH:MM, or leave them empty.", values);
  }
  const amenities = parseAmenities(values.amenities);
  if (typeof amenities === "string") {
    return fail(amenities, values);
  }
  const houseRules = emptyToNull(values.house_rules);
  if (houseRules !== null && houseRules.length > MAX_TEXT) {
    return fail(`The house rules can have at most ${MAX_TEXT} characters.`, values);
  }
  return {
    ok: true,
    value: {
      name,
      type,
      description,
      max_guests: maxGuests,
      nightly_price_cents: cents,
      currency,
      check_in_time: checkIn,
      check_out_time: checkOut,
      amenities,
      house_rules: houseRules,
      chat_enabled: values.chat_enabled === "on",
    },
    values,
  };
}

export type KbValue = {
  title: string;
  body: string;
  property_unit_id: string | null;
  secret: boolean;
};

export function parseKbForm(formData: FormData): Parsed<KbValue> {
  const values = readValues(formData, KB_FIELDS);
  const title = values.title.trim();
  if (title.length < 1 || title.length > MAX_NAME) {
    return fail(`Enter a title of 1 to ${MAX_NAME} characters.`, values);
  }
  const body = values.body.trim();
  if (body.length < 1 || body.length > MAX_BODY) {
    return fail(`Enter a text of 1 to ${MAX_BODY} characters.`, values);
  }
  const appliesTo = values.applies_to.trim();
  if (appliesTo !== "" && !isUuid(appliesTo)) {
    return fail("Pick what this entry applies to from the list.", values);
  }
  return {
    ok: true,
    value: {
      title,
      body,
      property_unit_id: appliesTo === "" ? null : appliesTo,
      secret: values.secret === "on",
    },
    values,
  };
}

// Loaded rows to the form's initial values.

export function propertyFormValues(row: {
  name: string;
  address: string | null;
  timezone: string;
}): RawValues {
  return { name: row.name, address: row.address ?? "", timezone: row.timezone };
}

export function unitFormValues(row: {
  name: string;
  type: string;
  description: string | null;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  check_in_time: string | null;
  check_out_time: string | null;
  amenities: string[];
  house_rules: string | null;
  chat_enabled: boolean;
}): RawValues {
  return {
    name: row.name,
    type: row.type,
    description: row.description ?? "",
    max_guests: String(row.max_guests),
    nightly_price: priceInputValue(row.nightly_price_cents),
    currency: row.currency,
    check_in_time: formatTime(row.check_in_time) ?? "",
    check_out_time: formatTime(row.check_out_time) ?? "",
    amenities: row.amenities.join("\n"),
    house_rules: row.house_rules ?? "",
    chat_enabled: row.chat_enabled ? "on" : "",
  };
}

export function kbFormValues(row: {
  title: string;
  body: string;
  property_unit_id: string | null;
  secret: boolean;
}): RawValues {
  return {
    title: row.title,
    body: row.body,
    applies_to: row.property_unit_id ?? "",
    secret: row.secret ? "on" : "",
  };
}
