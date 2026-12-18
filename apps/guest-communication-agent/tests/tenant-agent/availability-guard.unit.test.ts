import { describe, expect, it } from "vitest";
import { stayErrorText } from "@/tenant-agent/availability-tool";
import { decideAvailabilityGuard } from "@/tenant-agent/availability-guard";
import type { AvailabilityClaim } from "@/tenant-agent/reply-tool";
import type { StayDates } from "@/tenant-agent/stay-dates";

const stay = { checkIn: "2027-02-03", checkOut: "2027-02-06" };

const AVAILABLE =
  "Available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). The host confirms every booking: do not promise the dates.";
const NOT_AVAILABLE =
  "Not available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). Busy nights: 2027-02-03 to 2027-02-05 (free again from 2027-02-06). Tell the guest these dates are taken and suggest other dates.";

function claimOf(dates: StayDates, claim: AvailabilityClaim["claim"]): AvailabilityClaim {
  return { ...dates, claim };
}

function decide(
  replyText: string,
  overrides: Partial<Parameters<typeof decideAvailabilityGuard>[0]> = {},
) {
  return decideAvailabilityGuard({
    claims: [],
    checked: [],
    checkedResults: [],
    requested: [],
    quoted: false,
    today: "2026-12-14",
    replyText,
    ...overrides,
  });
}

describe("decideAvailabilityGuard", () => {
  describe("a missing or invalid structured reply (issue #189)", () => {
    it("holds whatever the text says", () => {
      expect(decide("Check-in is at 15:00.", { claims: null })).toEqual({ action: "escalate" });
      expect(decide("Yes, 3 to 6 February 2027 is available!", { claims: null })).toEqual({
        action: "escalate",
      });
      expect(decide("", { claims: null })).toEqual({ action: "escalate" });
    });
  });

  describe("sends replies with no claims that are not about a stay (issues #141, #183, #188)", () => {
    const replies = [
      "Check-in is from 15:00.",
      "Once you have booked, the host sends you the key box code the day before you arrive.",
      "Since you have booked, the host sends you the key box code the day before you arrive.",
      "Cancellation is free up to 7 days before arrival.",
      "Yes, the host is available by phone from 9:00 to 20:00.",
      "Two beach umbrellas are available in the hall cupboard.",
      "It is often booked out on Fridays, so reserve a table.",
      "Free parking is behind the house from 3 February.",
      "Feel free to ask about 3 February.",
      "Please tell me your dates so I can check availability.",
    ];

    it.each(replies)("sends %s", (text) => {
      expect(decide(text)).toEqual({ action: "send" });
    });

    it("reads no guest history, so the umbrellas reply is sent after any conversation (#188)", () => {
      expect(
        decide("Two beach umbrellas are available in the hall cupboard.", {
          checked: [stay],
          checkedResults: [NOT_AVAILABLE],
        }),
      ).toEqual({ action: "send" });
    });
  });

  describe("the review of PR #187", () => {
    it("fault 1: sends a refusal that offers to check other dates", () => {
      expect(
        decide(
          "Sorry, 3 to 6 February 2027 is not available. Would you like me to check if other dates are available?",
          {
            claims: [claimOf(stay, "not_available")],
            checked: [stay],
            checkedResults: [NOT_AVAILABLE],
          },
        ),
      ).toEqual({ action: "send" });
    });

    it("fault 2: sends 'Your stay is booked' without a check", () => {
      expect(decide("Your stay is booked from 3 to 6 February 2027.")).toEqual({ action: "send" });
    });

    it("fault 3: holds a wrong no against an Available result", () => {
      expect(
        decide("Sorry, 3 to 6 February is not available.", {
          claims: [claimOf(stay, "not_available")],
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual({ action: "escalate" });
    });
  });

  describe("compares each claim with the calendar (issue #183)", () => {
    it("never allows a yes over a busy range", () => {
      const options = { checked: [stay], checkedResults: [NOT_AVAILABLE] };
      expect(
        decide("Yes, 3 to 6 February is available!", {
          ...options,
          claims: [claimOf(stay, "available")],
        }),
      ).toEqual({ action: "escalate" });
      expect(
        decide("Sorry, 3 to 6 February is taken; it is free again from 6 February.", {
          ...options,
          claims: [claimOf(stay, "not_available")],
        }),
      ).toEqual({ action: "send" });
    });

    it("holds a yes after a too far ahead result", () => {
      const far = { checkIn: "2028-02-18", checkOut: "2028-02-21" };
      const options = { checked: [far], checkedResults: [stayErrorText("too_far_ahead")] };
      expect(
        decide("Yes, 18 to 21 February 2028 is available!", {
          ...options,
          claims: [claimOf(far, "available")],
        }),
      ).toEqual({ action: "escalate" });
      expect(
        decide("18 to 21 February 2028 is not available.", {
          ...options,
          claims: [claimOf(far, "not_available")],
        }),
      ).toEqual({ action: "escalate" });
    });

    it("sends the too far ahead answer with no claims through the backstop check", () => {
      // Names a range and "availability": the run checks it and regenerates once; a regenerated
      // reply that still makes an unrecorded statement gets check again and is held.
      expect(
        decide(
          "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is too far for now.",
        ),
      ).toEqual({ action: "check", stays: [{ checkIn: "2028-02-18", checkOut: "2028-02-21" }] });
    });

    it("sends a no and a yes that each match their result", () => {
      const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
      const wide = { checkIn: "2027-01-08", checkOut: "2027-01-14" };
      expect(
        decide("6 to 9 January is taken, but 8 to 14 January is available.", {
          claims: [claimOf(january, "not_available"), claimOf(wide, "available")],
          checked: [january, wide],
          checkedResults: [
            "Not available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). Busy nights: 2027-01-06 to 2027-01-07 (free again from 2027-01-08). Tell the guest these dates are taken and suggest other dates.",
            "Available: check-in 2027-01-08, check-out 2027-01-14 (6 nights). The host confirms every booking: do not promise the dates.",
          ],
        }),
      ).toEqual({ action: "send" });
    });
  });

  describe("needs a result for exactly the claimed dates (issues #141, #177)", () => {
    const other = { checkIn: "2027-03-10", checkOut: "2027-03-12" };

    it("checks a claim for a stay never checked", () => {
      expect(
        decide("The room is available from 2027-02-03 to 2027-02-06.", {
          claims: [claimOf(stay, "available")],
        }),
      ).toEqual({ action: "check", stays: [stay] });
    });

    it("checks only the claims that were not checked", () => {
      expect(
        decide("Both are available.", {
          claims: [claimOf(stay, "available"), claimOf(other, "available")],
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual({ action: "check", stays: [other] });
    });

    it("checks a claim inside but not equal to a checked stay", () => {
      const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
      const claimed = { checkIn: "2027-01-08", checkOut: "2027-01-14" };
      expect(
        decide("The 8th to the 14th of January is available.", {
          claims: [claimOf(claimed, "available")],
          checked: [january],
          checkedResults: [
            "Available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). The host confirms every booking: do not promise the dates.",
          ],
        }),
      ).toEqual({ action: "check", stays: [claimed] });
    });

    it("uses the latest result for a stay checked twice", () => {
      expect(
        decide("Good news, 3 to 6 February is available.", {
          claims: [claimOf(stay, "available")],
          checked: [stay, stay],
          checkedResults: [NOT_AVAILABLE, AVAILABLE],
        }),
      ).toEqual({ action: "send" });
    });
  });

  describe("quotes (issue #141)", () => {
    it("checks a quoted stay that check_availability never checked", () => {
      expect(
        decide("It is €300 in total.", { quoted: true, requested: [stay, { ...stay }] }),
      ).toEqual({ action: "check", stays: [stay] });
    });

    it("sends a quoted stay that check_availability checked in this run", () => {
      expect(
        decide("It is €300 in total.", {
          quoted: true,
          requested: [stay],
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual({ action: "send" });
    });
  });

  describe("the backstop for a reply with no claims (issues #141, #168)", () => {
    const expected = { action: "check", stays: [stay] };

    it("checks a range next to an availability word", () => {
      expect(decide("Yes, 3 to 6 February 2027 is available!")).toEqual(expected);
      expect(decide("The room is available February 3 to 6, 2027.")).toEqual(expected);
    });

    it("checks the range even when it was checked, since the reply did not record its claim", () => {
      expect(
        decide("Yes, 3 to 6 February 2027 is available!", {
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual(expected);
    });

    it("checks ranges in Portuguese, Spanish and German", () => {
      expect(decide("O quarto está disponível de 3 a 6 de fevereiro.")).toEqual(expected);
      expect(decide("La habitación está libre del 3 al 6 de febrero.")).toEqual(expected);
      expect(decide("Das Zimmer ist vom 3. bis 6. Februar verfügbar.")).toEqual(expected);
    });

    it("reads taken and ocupado as availability words", () => {
      expect(decide("Sorry, it is taken from 3 to 6 February.")).toEqual(expected);
      expect(decide("Desculpe, está ocupado de 3 a 6 de fevereiro.")).toEqual(expected);
    });

    it("sends a range with no availability word", () => {
      expect(decide("Check-in 3 February, check-out 6 February 2027 from 15:00.")).toEqual({
        action: "send",
      });
    });

    it("sends a dateless claim: dateless claims are the field's job (owner decision, #177)", () => {
      expect(decide("Yes, it is available!")).toEqual({ action: "send" });
    });
  });
});
