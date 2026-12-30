import { describe, expect, it } from "vitest";
import type { UnitFacts } from "@/tenant-agent/agent-db";
import { buildSystemPrompt, FALLBACK_REPLY_TEXT, toModelMessages } from "@/tenant-agent/prompt";
import {
  TEST_BOOKING_LINK_RULE as BOOKING_LINK_RULE,
  TEST_NO_BOOKING_RULE as NO_BOOKING_RULE,
  TEST_REPLY_PROMPT,
} from "../prompts/test-prompts";

const facts: UnitFacts = {
  unitName: "Sea View",
  unitType: "apartment",
  description: "Two rooms by the beach.",
  maxGuests: 4,
  nightlyPriceCents: 12050,
  currency: "EUR",
  checkInTime: "15:00:00",
  checkOutTime: "11:00:00",
  amenities: ["wifi", "parking"],
  houseRules: "No parties.",
  propertyName: "Casa Azul",
  timezone: "Europe/Lisbon",
};

describe("buildSystemPrompt", () => {
  const prompt = buildSystemPrompt(
    TEST_REPLY_PROMPT,
    facts,
    new Date(Date.UTC(2026, 11, 14, 12, 0, 0)),
  );

  it("keeps the no-booking rule while booking links are off", () => {
    expect(prompt).toContain(NO_BOOKING_RULE);
    expect(prompt).not.toContain(BOOKING_LINK_RULE);
    expect(
      buildSystemPrompt(TEST_REPLY_PROMPT, facts, new Date(Date.UTC(2026, 11, 14, 12, 0, 0)), {
        bookingLinks: false,
      }),
    ).toBe(prompt);
  });

  it("swaps only that rule for the booking link rule while links are on", () => {
    const withLinks = buildSystemPrompt(
      TEST_REPLY_PROMPT,
      facts,
      new Date(Date.UTC(2026, 11, 14, 12, 0, 0)),
      {
        bookingLinks: true,
      },
    );
    expect(withLinks).toContain(BOOKING_LINK_RULE);
    expect(withLinks).not.toContain(NO_BOOKING_RULE);
    expect(withLinks.replace(BOOKING_LINK_RULE, NO_BOOKING_RULE)).toBe(prompt);
  });

  it("holds the unit facts inside the facts block", () => {
    const block = prompt.slice(prompt.lastIndexOf("<facts>"), prompt.lastIndexOf("</facts>"));
    expect(block).toContain("Check-in time: 15:00");
    expect(block).toContain("Check-out time: 11:00");
    expect(block).toContain("Base nightly price: €120.50");
    expect(block).toContain("seasonal prices may differ");
    expect(block).toContain("wifi, parking");
    expect(block).toContain("No parties.");
  });

  it("names the property time zone and its local time", () => {
    expect(prompt).toContain("Europe/Lisbon");
    expect(prompt).toContain("12:00");
  });

  it("holds a date table in the property's time zone to resolve relative dates", () => {
    expect(prompt).toContain("Today: Monday 2026-12-14");
    expect(prompt).toContain("Saturday 2026-12-19");
    expect(prompt).toContain("Monday 2026-12-28");
    // The date table sits outside the facts block.
    expect(prompt.indexOf("Today: Monday")).toBeLessThan(prompt.lastIndexOf("<facts>"));
  });
});

describe("buildSystemPrompt with a PostHog version", () => {
  const now = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

  it("fails loudly when the version has no booking rule in its config", () => {
    expect(() => buildSystemPrompt({ ...TEST_REPLY_PROMPT, config: {} }, facts, now)).toThrow(
      /config\.booking_rule_none/,
    );
  });

  it("fails loudly when the version expects a variable the code does not fill", () => {
    const prompt = { ...TEST_REPLY_PROMPT, text: `${TEST_REPLY_PROMPT.text}\n{{guest_name}}` };
    expect(() => buildSystemPrompt(prompt, facts, now)).toThrow(/\{\{guest_name\}\}/);
  });
});

describe("toModelMessages", () => {
  it("maps roles and keeps the order", () => {
    expect(
      toModelMessages([
        { role: "guest", content: "Hi", created_at: "1" },
        { role: "assistant", content: "Hello", created_at: "2" },
        { role: "host", content: "Welcome", created_at: "3" },
        { role: "guest", content: "Check-in?", created_at: "4" },
      ]),
    ).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
      { role: "assistant", content: "Host: Welcome" },
      { role: "user", content: "Check-in?" },
    ]);
  });
});

it("has the fixed fallback text", () => {
  expect(FALLBACK_REPLY_TEXT).toBe(
    "Sorry, I can't answer right now. Please try again in a few minutes.",
  );
});
