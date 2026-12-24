import { describe, expect, it } from "vitest";
import { stayErrorText } from "@/tenant-agent/availability-tool";
import { claimsReminder, decideAvailabilityGuard } from "@/tenant-agent/availability-guard";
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
    ownStays: [],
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
      const options = {
        claims: [claimOf(stay, "not_available")],
        checked: [stay],
        checkedResults: [AVAILABLE],
      };
      const text = "Sorry, 3 to 6 February is not available.";
      expect(decide(text, options)).toEqual({ action: "check", stays: [], unclaimed: [stay] });
      expect(decide(text, { ...options, guardChecked: [stay] })).toEqual({ action: "escalate" });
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
      ).toEqual({ action: "check", stays: [], unclaimed: [stay] });
      expect(
        decide("Yes, 3 to 6 February is available!", {
          ...options,
          claims: [claimOf(stay, "available")],
          guardChecked: [stay],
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
      for (const [text, claim] of [
        ["Yes, 18 to 21 February 2028 is available!", "available"],
        ["18 to 21 February 2028 is not available.", "not_available"],
      ] as const) {
        const claims = [claimOf(far, claim)];
        expect(decide(text, { ...options, claims })).toEqual({
          action: "check",
          stays: [],
          unclaimed: [far],
        });
        expect(decide(text, { ...options, claims, guardChecked: [far] })).toEqual({
          action: "escalate",
        });
      }
    });

    it("sends the too far ahead answer with no claims through the backstop check", () => {
      // Names a range and "availability" with no result in the run: the run checks it and
      // regenerates once.
      expect(
        decide(
          "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is too far for now.",
        ),
      ).toEqual({
        action: "check",
        stays: [{ checkIn: "2028-02-18", checkOut: "2028-02-21" }],
        unclaimed: [],
      });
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
      ).toEqual({ action: "check", stays: [stay], unclaimed: [] });
    });

    it("checks only the claims that were not checked", () => {
      expect(
        decide("Both are available.", {
          claims: [claimOf(stay, "available"), claimOf(other, "available")],
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual({ action: "check", stays: [other], unclaimed: [] });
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
      ).toEqual({ action: "check", stays: [claimed], unclaimed: [] });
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
      ).toEqual({ action: "check", stays: [stay], unclaimed: [] });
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
    const expected = { action: "check", stays: [stay], unclaimed: [] };

    it("checks a range next to an availability word", () => {
      expect(decide("Yes, 3 to 6 February 2027 is available!")).toEqual(expected);
      expect(decide("The room is available February 3 to 6, 2027.")).toEqual(expected);
    });

    it("sends a range that has an Available result in this run", () => {
      expect(
        decide("Yes, 3 to 6 February 2027 is available!", {
          checked: [stay],
          checkedResults: [AVAILABLE],
        }),
      ).toEqual({ action: "send" });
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

  describe("the backstop compares with the run's facts (issue #215)", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const januaryTaken =
      "Not available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). Busy nights: 2027-01-06 to 2027-01-08 (free again from 2027-01-09). Tell the guest these dates are taken and suggest other dates.";
    const own = { checkIn: "2027-03-10", checkOut: "2027-03-14" };
    const cancellation =
      "Cancellation is free up to 7 days before your stay from 10 to 14 March 2027.";

    it("checks an unclaimed suggestion next to a claimed refusal", () => {
      expect(
        decide("Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available.", {
          claims: [claimOf(january, "not_available")],
          checked: [january],
          checkedResults: [januaryTaken],
        }),
      ).toEqual({
        action: "check",
        stays: [{ checkIn: "2027-01-11", checkOut: "2027-01-14" }],
        unclaimed: [],
      });
    });

    it("asks for the claim of a refusal left out after a Not available result (issues #228, #230)", () => {
      expect(
        decide("Sorry, it is taken from 3 to 6 February.", {
          checked: [stay],
          checkedResults: [NOT_AVAILABLE],
        }),
      ).toEqual({ action: "check", stays: [], unclaimed: [stay] });
    });

    it("asks for a claim for the unclaimed too far ahead answer without re-checking it (issues #228, #230)", () => {
      const far = { checkIn: "2028-02-18", checkOut: "2028-02-21" };
      expect(
        decide(
          "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is too far for now.",
          { checked: [far], checkedResults: [stayErrorText("too_far_ahead")] },
        ),
      ).toEqual({ action: "check", stays: [], unclaimed: [far] });
    });

    it("sends a booked guest's own stay and checks it for anyone else", () => {
      expect(decide(cancellation, { ownStays: [own] })).toEqual({ action: "send" });
      expect(decide(cancellation)).toEqual({ action: "check", stays: [own], unclaimed: [] });
    });

    it("asks for the claim of an unclaimed refusal next to a claimed range (issues #228, #230)", () => {
      const wide = { checkIn: "2027-01-11", checkOut: "2027-01-14" };
      const options = {
        checked: [january, wide],
        checkedResults: [
          januaryTaken,
          "Available: check-in 2027-01-11, check-out 2027-01-14 (3 nights). The host confirms every booking: do not promise the dates.",
        ],
      };
      const text = "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available.";
      expect(decide(text, { ...options, claims: [claimOf(wide, "available")] })).toEqual({
        action: "check",
        stays: [],
        unclaimed: [january],
      });
      expect(
        decide(text, {
          ...options,
          claims: [claimOf(january, "not_available"), claimOf(wide, "available")],
        }),
      ).toEqual({ action: "send" });
    });
  });

  describe("pins replies the date parser has no range for (issue #215)", () => {
    const weekend = { checkIn: "2026-12-18", checkOut: "2026-12-20" };

    it("next weekend: only the claim decides", () => {
      const text = "Yes, it is available next weekend.";
      expect(decide(text)).toEqual({ action: "send" });
      expect(decide(text, { claims: [claimOf(weekend, "available")] })).toEqual({
        action: "check",
        stays: [weekend],
        unclaimed: [],
      });
    });

    it("an answer to 'Great, can we book it then?' is judged on its own text", () => {
      const text = "Yes, 3 to 6 February 2027 is available, you can book it now.";
      expect(decide(text)).toEqual({ action: "check", stays: [stay], unclaimed: [] });
      expect(decide(text, { checked: [stay], checkedResults: [AVAILABLE] })).toEqual({
        action: "send",
      });
    });

    it("the 8th until the 14th: only the claim decides", () => {
      const text = "Yes, the 8th until the 14th is available.";
      const claimed = { checkIn: "2027-01-08", checkOut: "2027-01-14" };
      expect(decide(text)).toEqual({ action: "send" });
      expect(decide(text, { claims: [claimOf(claimed, "available")] })).toEqual({
        action: "check",
        stays: [claimed],
        unclaimed: [],
      });
    });

    it("sends a range-less sentence about parking", () => {
      expect(decide("Parking is available on 18 February.")).toEqual({ action: "send" });
    });
  });

  describe("a range the server checked must be claimed with a matching value (issue #228)", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const suggested = { checkIn: "2027-01-11", checkOut: "2027-01-14" };
    const januaryTaken =
      "Not available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). Busy nights: 2027-01-06 to 2027-01-08 (free again from 2027-01-09). Tell the guest these dates are taken and suggest other dates.";
    const suggestedTaken =
      "Not available: check-in 2027-01-11, check-out 2027-01-14 (3 nights). Busy nights: 2027-01-11 to 2027-01-13 (free again from 2027-01-14). Tell the guest these dates are taken and suggest other dates.";
    const suggestedFree =
      "Available: check-in 2027-01-11, check-out 2027-01-14 (3 nights). The host confirms every booking: do not promise the dates.";
    const suggestionText =
      "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available.";

    it("asks for the claim of an unclaimed yes over a Not available result (scenario B)", () => {
      expect(
        decide("Yes, 3 to 6 February 2027 is available.", {
          checked: [stay],
          checkedResults: [NOT_AVAILABLE],
        }),
      ).toEqual({ action: "check", stays: [], unclaimed: [stay] });
    });

    it("does not send a recheck that repeats the unclaimed suggestion after a Not available check (scenario A)", () => {
      const decision = decide(suggestionText, {
        claims: [claimOf(january, "not_available")],
        checked: [january, suggested],
        checkedResults: [januaryTaken, suggestedTaken],
        guardChecked: [suggested],
      });
      expect(decision.action).not.toBe("send");
      expect(decision).toEqual({ action: "check", stays: [], unclaimed: [suggested] });
    });

    it("holds a recheck that leaves a guard-checked range unclaimed even when it is Available", () => {
      expect(
        decide(suggestionText, {
          claims: [claimOf(january, "not_available")],
          checked: [january, suggested],
          checkedResults: [januaryTaken, suggestedFree],
          guardChecked: [suggested],
        }),
      ).toEqual({ action: "escalate" });
    });

    it("needs a guard-checked claim to match its result", () => {
      const options = {
        checked: [january, suggested],
        checkedResults: [januaryTaken, suggestedTaken],
        guardChecked: [suggested],
      };
      expect(
        decide(suggestionText, {
          ...options,
          claims: [claimOf(january, "not_available"), claimOf(suggested, "available")],
        }),
      ).toEqual({ action: "escalate" });
      expect(
        decide("Sorry, 6 to 9 January 2027 and 11 to 14 January 2027 are both taken.", {
          ...options,
          claims: [claimOf(january, "not_available"), claimOf(suggested, "not_available")],
        }),
      ).toEqual({ action: "send" });
    });

    it("sends a correct refusal that is claimed", () => {
      expect(
        decide("Sorry, 6 to 9 January 2027 is taken.", {
          claims: [claimOf(january, "not_available")],
          checked: [january],
          checkedResults: [januaryTaken],
        }),
      ).toEqual({ action: "send" });
    });

    it("lets a range with an Available result stay unclaimed", () => {
      expect(
        decide("Yes, 3 to 6 February 2027 is available!", {
          checked: [stay],
          checkedResults: [AVAILABLE],
          guardChecked: [],
        }),
      ).toEqual({ action: "send" });
    });

    it.each(["in_the_past", "too_far_ahead"] as const)(
      "asks for the claim of an unclaimed range with an %s result and holds a wrong claim over it",
      (reason) => {
        const options = { checked: [stay], checkedResults: [stayErrorText(reason)] };
        const text = "Sorry, 3 to 6 February 2027 is not available.";
        expect(decide(text, options)).toEqual({ action: "check", stays: [], unclaimed: [stay] });
        for (const claim of ["not_available", "available"] as const) {
          const claims = [claimOf(stay, claim)];
          expect(decide(text, { ...options, claims })).toEqual({
            action: "check",
            stays: [],
            unclaimed: [stay],
          });
          expect(decide(text, { ...options, claims, guardChecked: [stay] })).toEqual({
            action: "escalate",
          });
        }
      },
    );

    it("sends when the regenerated text no longer names a guard-checked range", () => {
      expect(
        decide("Sorry, 6 to 9 January 2027 is taken.", {
          claims: [claimOf(january, "not_available")],
          checked: [january, suggested],
          checkedResults: [januaryTaken, suggestedTaken],
          guardChecked: [suggested],
        }),
      ).toEqual({ action: "send" });
    });

    describe("a reply naming 11 ranges with 10 claims", () => {
      const ranges = Array.from({ length: 11 }, (_, index) => ({
        checkIn: `2027-03-${String(index * 2 + 1).padStart(2, "0")}`,
        checkOut: `2027-03-${String(index * 2 + 2).padStart(2, "0")}`,
      }));
      const day = (iso: string) => Number(iso.slice(8));
      const text = `Sorry, ${ranges
        .map((range) => `${day(range.checkIn)} to ${day(range.checkOut)} March 2027`)
        .join(", ")} are all taken.`;
      const claims = ranges.slice(0, 10).map((range) => claimOf(range, "not_available"));
      const taken = ranges
        .slice(0, 10)
        .map(
          (range) =>
            `Not available: check-in ${range.checkIn}, check-out ${range.checkOut} (1 nights).`,
        );
      const eleventh = ranges[10] as StayDates;

      it("sends when the 11th range has an Available result", () => {
        expect(
          decide(text, {
            claims,
            checked: ranges,
            checkedResults: [...taken, `Available: check-in ${eleventh.checkIn}.`],
          }),
        ).toEqual({ action: "send" });
      });

      it("asks for the 11th claim after a Not available result and checks the 11th range with none", () => {
        expect(
          decide(text, {
            claims,
            checked: ranges,
            checkedResults: [...taken, `Not available: check-in ${eleventh.checkIn}.`],
          }),
        ).toEqual({ action: "check", stays: [], unclaimed: [eleventh] });
        expect(
          decide(text, { claims, checked: ranges.slice(0, 10), checkedResults: taken }),
        ).toEqual({ action: "check", stays: [eleventh], unclaimed: [] });
      });
    });
  });

  describe("the claim rule is keyed on the run's results (issue #230)", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const januaryTaken =
      "Not available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). Busy nights: 2027-01-06 to 2027-01-08 (free again from 2027-01-09). Tell the guest these dates are taken and suggest other dates.";
    const works = "Good news, 3 to 6 February 2027 works, you can book it.";
    const notAvailable = { checked: [stay], checkedResults: [NOT_AVAILABLE] };

    it("asks for the claim of a yes with no listed word over a Not available result", () => {
      expect(decide(works, notAvailable)).toEqual({
        action: "check",
        stays: [],
        unclaimed: [stay],
      });
      expect(decide(works, { ...notAvailable, claims: [claimOf(stay, "available")] })).toEqual({
        action: "check",
        stays: [],
        unclaimed: [stay],
      });
      expect(
        decide(works, {
          ...notAvailable,
          claims: [claimOf(stay, "available")],
          guardChecked: [stay],
        }),
      ).toEqual({ action: "escalate" });
      expect(decide(works, { ...notAvailable, claims: [claimOf(stay, "not_available")] })).toEqual({
        action: "send",
      });
    });

    it("asks for the claim of the January yes over its Not available result", () => {
      expect(
        decide("Good news, 6 to 9 January 2027 works.", {
          checked: [january],
          checkedResults: [januaryTaken],
        }),
      ).toEqual({ action: "check", stays: [], unclaimed: [january] });
    });

    it("sends the same text over an Available result or with no result at all", () => {
      expect(decide(works, { checked: [stay], checkedResults: [AVAILABLE] })).toEqual({
        action: "send",
      });
      expect(decide(works)).toEqual({ action: "send" });
    });

    it("does not require a claim for the guest's own stay", () => {
      expect(decide(works, { ...notAvailable, ownStays: [stay] })).toEqual({ action: "send" });
    });
  });

  describe("cannot_check (issue #230)", () => {
    const far = { checkIn: "2028-02-18", checkOut: "2028-02-21" };
    const farText =
      "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is too far for now.";

    it.each(["too_far_ahead", "in_the_past"] as const)("sends over an %s result", (reason) => {
      expect(
        decide(farText, {
          claims: [claimOf(far, "cannot_check")],
          checked: [far],
          checkedResults: [stayErrorText(reason)],
        }),
      ).toEqual({ action: "send" });
    });

    it.each([
      ["an Available", AVAILABLE],
      ["a Not available", NOT_AVAILABLE],
    ])("regenerates once and then escalates over %s result", (_label, result) => {
      const options = {
        claims: [claimOf(stay, "cannot_check")],
        checked: [stay],
        checkedResults: [result],
      };
      const text = "Sorry, I cannot check 3 to 6 February 2027.";
      expect(decide(text, options)).toEqual({ action: "check", stays: [], unclaimed: [stay] });
      expect(decide(text, { ...options, guardChecked: [stay] })).toEqual({ action: "escalate" });
    });

    it("checks a cannot_check claim with no result", () => {
      expect(decide(farText, { claims: [claimOf(far, "cannot_check")] })).toEqual({
        action: "check",
        stays: [far],
        unclaimed: [],
      });
    });
  });

  it("regenerates once on a first-pass claim that does not match its result (issue #233)", () => {
    const far = { checkIn: "2028-02-18", checkOut: "2028-02-21" };
    const options = {
      claims: [claimOf(far, "not_available")],
      checked: [far],
      checkedResults: [stayErrorText("too_far_ahead")],
    };
    const text =
      "I can only check availability up to 365 days ahead, so 18 to 21 February 2028 is not available.";
    expect(decide(text, options)).toEqual({ action: "check", stays: [], unclaimed: [far] });
    expect(decide(text, { ...options, guardChecked: [far] })).toEqual({ action: "escalate" });
  });

  describe("a claim on the guest's own stay keeps its exemption (issue #236)", () => {
    const own = { checkIn: "2027-01-20", checkOut: "2027-01-25" };
    const ownTaken =
      "Not available: check-in 2027-01-20, check-out 2027-01-25 (5 nights). Busy nights: 2027-01-20 to 2027-01-24 (free again from 2027-01-25). Tell the guest these dates are taken and suggest other dates.";
    const text = "Yes, 20 to 25 January 2027 is available.";
    const options = {
      claims: [claimOf(own, "available")],
      checked: [own],
      checkedResults: [ownTaken],
    };

    it("holds a yes on the guest's own stay and never regenerates", () => {
      expect(decide(text, { ...options, ownStays: [own] })).toEqual({ action: "escalate" });
    });

    it("regenerates the same claim from another guest", () => {
      expect(decide(text, options)).toEqual({ action: "check", stays: [], unclaimed: [own] });
      expect(decide(text, { ...options, guardChecked: [own] })).toEqual({ action: "escalate" });
    });

    it("never lists the own stay next to another mismatched claim", () => {
      expect(
        decide("Yes, 20 to 25 January 2027 and 3 to 6 February 2027 are available.", {
          claims: [claimOf(own, "available"), claimOf(stay, "available")],
          checked: [own, stay],
          checkedResults: [ownTaken, NOT_AVAILABLE],
          ownStays: [own],
        }),
      ).toEqual({ action: "check", stays: [], unclaimed: [stay] });
    });
  });

  describe("a claim on the guest's own stay with no result is never checked (issue #238)", () => {
    const own = { checkIn: "2027-01-20", checkOut: "2027-01-25" };
    const text = "Yes, 20 to 25 January 2027 is available.";
    const options = { claims: [claimOf(own, "available")] };

    it("holds the claim without a check or a reminder", () => {
      expect(decide(text, { ...options, ownStays: [own] })).toEqual({ action: "escalate" });
    });

    it("checks the same claim from another guest", () => {
      expect(decide(text, options)).toEqual({ action: "check", stays: [own], unclaimed: [] });
    });

    it("checks only the other unchecked claim next to it", () => {
      const both = "Yes, 20 to 25 January 2027 and 3 to 6 February 2027 are available.";
      const claims = [claimOf(own, "available"), claimOf(stay, "available")];
      expect(decide(both, { claims, ownStays: [own] })).toEqual({
        action: "check",
        stays: [stay],
        unclaimed: [],
      });
      expect(
        decide(both, {
          claims,
          ownStays: [own],
          checked: [stay],
          checkedResults: [AVAILABLE],
          guardChecked: [stay],
        }),
      ).toEqual({ action: "escalate" });
    });
  });

  describe("claimsReminder states each stay's result (issue #233)", () => {
    const tail =
      ". The reply text must say the same, and list each one in availability_claims with that value (cannot_check for in the past or too far ahead).";

    it.each([
      ["a Not available", NOT_AVAILABLE, "not available"],
      ["an Available", AVAILABLE, "available"],
      ["a too far ahead", stayErrorText("too_far_ahead"), "too far ahead"],
      ["an in the past", stayErrorText("in_the_past"), "in the past"],
    ])("labels %s result", (_label, result, label) => {
      expect(claimsReminder([stay], [stay], [result])).toBe(
        `Your reply names these stays. Their check results: 2027-02-03 to 2027-02-06: ${label}${tail}`,
      );
    });

    it("joins two stays with a semicolon", () => {
      const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
      expect(
        claimsReminder([stay, january], [january, stay], [stayErrorText("in_the_past"), AVAILABLE]),
      ).toBe(
        `Your reply names these stays. Their check results: 2027-02-03 to 2027-02-06: available; 2027-01-06 to 2027-01-09: in the past${tail}`,
      );
    });
  });
});
