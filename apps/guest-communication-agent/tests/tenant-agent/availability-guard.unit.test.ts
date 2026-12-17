import { describe, expect, it } from "vitest";
import { decideAvailabilityGuard } from "@/tenant-agent/availability-guard";

const stay = { checkIn: "2027-02-03", checkOut: "2027-02-06" };

function decide(
  replyText: string,
  overrides: Partial<Parameters<typeof decideAvailabilityGuard>[0]> = {},
) {
  return decideAvailabilityGuard({
    checked: [],
    requested: [],
    quoted: false,
    replyText,
    ...overrides,
  });
}

describe("decideAvailabilityGuard", () => {
  it("sends a reply that neither quotes a stay nor claims availability", () => {
    expect(decide("Check-in is from 15:00.")).toEqual({ action: "send" });
  });

  it("sends a request for dates: an availability word without a date is no claim", () => {
    expect(decide("Please tell me your dates so I can check availability.")).toEqual({
      action: "send",
    });
  });

  it("does not read free parking or feel free as an availability claim", () => {
    expect(decide("Free parking is behind the house from 3 February.")).toEqual({
      action: "send",
    });
    expect(decide("Feel free to ask about 3 February.")).toEqual({ action: "send" });
  });

  it("checks a quoted stay that check_availability never checked", () => {
    expect(
      decide("It is €300 in total.", { quoted: true, requested: [stay, { ...stay }] }),
    ).toEqual({ action: "check", stays: [stay] });
  });

  it("sends a quoted stay that check_availability checked in this run", () => {
    expect(
      decide("It is €300 in total.", { quoted: true, requested: [stay], checked: [stay] }),
    ).toEqual({ action: "send" });
  });

  it("checks the ISO stay a reply claims is available without any tool call", () => {
    expect(decide("The room is available from 2027-02-03 to 2027-02-06.")).toEqual({
      action: "check",
      stays: [stay],
    });
  });

  it("checks only the stays that were not checked", () => {
    const other = { checkIn: "2027-03-01", checkOut: "2027-03-04" };
    expect(
      decide("The room is available from 2027-03-01 to 2027-03-04.", {
        checked: [stay],
        requested: [stay],
      }),
    ).toEqual({ action: "check", stays: [other] });
  });

  it("sends a claim in words when check_availability ran in this run", () => {
    expect(decide("Yes, the room is free on 3 February.", { checked: [stay] })).toEqual({
      action: "send",
    });
  });

  it("escalates a claim with no known dates and nothing checked", () => {
    expect(decide("Yes, the room is free on 3 February.")).toEqual({ action: "escalate" });
  });

  it("detects claims in Portuguese, Spanish and German", () => {
    expect(decide("O quarto está disponível de 3 a 6 de fevereiro.")).toEqual({
      action: "escalate",
    });
    expect(decide("La habitación está libre del 3 al 6 de febrero.")).toEqual({
      action: "escalate",
    });
    expect(decide("Das Zimmer ist vom 3. bis 6. Februar verfügbar.")).toEqual({
      action: "escalate",
    });
  });

  it("detects a month-first date", () => {
    expect(decide("The room is available on February 3rd.")).toEqual({ action: "escalate" });
  });
});
