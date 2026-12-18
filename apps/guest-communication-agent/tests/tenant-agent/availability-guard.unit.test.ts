import { describe, expect, it } from "vitest";
import { stayErrorText } from "@/tenant-agent/availability-tool";
import { decideAvailabilityGuard, mayRegenerate } from "@/tenant-agent/availability-guard";

const stay = { checkIn: "2027-02-03", checkOut: "2027-02-06" };

function decide(
  replyText: string,
  overrides: Partial<Parameters<typeof decideAvailabilityGuard>[0]> = {},
) {
  return decideAvailabilityGuard({
    checked: [],
    requested: [],
    quoted: false,
    calendarCalled: false,
    checkedResults: [],
    guestTexts: ["What time is check-in?"],
    today: "2026-12-14",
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
    expect(
      decide("Yes, the room is free on 3 February.", {
        checked: [stay],
        checkedResults: [
          "Available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). The host confirms every booking: do not promise the dates.",
        ],
      }),
    ).toEqual({ action: "send" });
  });

  it("escalates a claim with no known dates and nothing checked", () => {
    expect(
      decide("Yes, the room is free on 3 February.", { guestTexts: ["Is it free on 3 February?"] }),
    ).toEqual({ action: "escalate" });
  });

  it("escalates a single-date claim with nothing checked", () => {
    expect(decide("Yes, the room is free on 3 February.")).toEqual({ action: "escalate" });
  });

  it("checks ranges in Portuguese, Spanish and German", () => {
    const expected = { action: "check", stays: [stay] };
    expect(decide("O quarto está disponível de 3 a 6 de fevereiro.")).toEqual(expected);
    expect(decide("La habitación está libre del 3 al 6 de febrero.")).toEqual(expected);
    expect(decide("Das Zimmer ist vom 3. bis 6. Februar verfügbar.")).toEqual(expected);
  });

  it("checks a month-first range and escalates a month-first single date", () => {
    expect(decide("The room is available February 3 to 6, 2027.")).toEqual({
      action: "check",
      stays: [stay],
    });
    expect(
      decide("The room is available on February 3rd.", { guestTexts: ["Free on February 3rd?"] }),
    ).toEqual({ action: "escalate" });
  });

  describe("reads the guest's stay when the reply names none (issue #168)", () => {
    const february = {
      action: "check",
      stays: [{ checkIn: "2027-02-18", checkOut: "2027-02-21" }],
    };

    it("checks the guest's dates behind a dateless claim", () => {
      expect(
        decide("Yes, the room is available for those dates!", {
          guestTexts: ["Is it free 18 to 21 February 2027?"],
        }),
      ).toEqual(february);
      expect(
        decide("Sim, o quarto está disponível nessas datas.", {
          guestTexts: ["Está livre de 18 a 21 de fevereiro de 2027?"],
        }),
      ).toEqual(february);
    });

    it("checks numeric ranges", () => {
      expect(decide("The room is free 18-21/02/2027.")).toEqual(february);
      expect(decide("O quarto está livre 18-21/02/2027.")).toEqual(february);
      expect(decide("Disponível: 18/02 a 21/02.")).toEqual(february);
      expect(decide("Available: 18/02 to 21/02.")).toEqual(february);
    });

    it("reads taken, ocupado and reservado as availability words", () => {
      expect(decide("Sorry, it is taken from 18 to 21 February.")).toEqual(february);
      expect(decide("Desculpe, está ocupado de 18 a 21 de fevereiro.")).toEqual(february);
      expect(decide("Está reservado de 18 a 21 de fevereiro.")).toEqual(february);
    });

    it("escalates a claim when the guest asked without a stay it can check", () => {
      expect(decide("Yes, it is available!", { guestTexts: ["Is it free next weekend?"] })).toEqual(
        {
          action: "escalate",
        },
      );
      expect(
        decide("Sim, está disponível!", { guestTexts: ["Está livre no próximo fim de semana?"] }),
      ).toEqual({ action: "escalate" });
    });

    it("sends a request for dates", () => {
      expect(
        decide("Please tell me your dates so I can check availability.", {
          guestTexts: ["Is it available in March?"],
        }),
      ).toEqual({ action: "send" });
    });
  });

  it("checks a stay in words that differs from the one checked", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const expected = {
      action: "check",
      stays: [{ checkIn: "2027-01-08", checkOut: "2027-01-14" }],
    };
    const options = { checked: [january] };
    expect(decide("6 to 9 January is taken, but 8 to 14 January is available.", options)).toEqual(
      expected,
    );
    expect(
      decide(
        "De 6 a 9 de janeiro está ocupado, mas de 8 a 14 de janeiro está disponível.",
        options,
      ),
    ).toEqual(expected);
  });

  it("sends harmless replies with a single date or a time", () => {
    for (const reply of [
      "Check-in is available from 15:00 on 18 February.",
      "O check-in está disponível a partir das 15:00 de 18 de fevereiro.",
      "The pool is available from 1 June.",
      "A piscina está disponível a partir de 1 de junho.",
      "2 may sleep on the sofa bed, which is available on request.",
    ]) {
      expect(decide(reply)).toEqual({ action: "send" });
    }
    expect(
      decide("2 may sleep on the sofa bed, which is available on request.", {
        guestTexts: ["We are 4, can 2 may sleep on the sofa?"],
      }),
    ).toEqual({ action: "send" });
  });

  it("does not count a calendar tool that confirmed nothing", () => {
    expect(decide("Yes, 18 to 20 January is available.")).toEqual({
      action: "check",
      stays: [{ checkIn: "2027-01-18", checkOut: "2027-01-20" }],
    });
    expect(decide("Yes, it is available.")).toEqual({ action: "escalate" });
    expect(decide("Sim, está disponível.")).toEqual({ action: "escalate" });
  });

  describe("never sends a claim it cannot tie to a checked stay (issue #177)", () => {
    const february = { checkIn: "2027-02-18", checkOut: "2027-02-21" };

    it("checks the stay of an earlier guest message behind a dateless claim", () => {
      expect(
        decide("Yes, those dates are available, please book on the website.", {
          guestTexts: ["Great, can we book it then?", "Is it free 18 to 21 February 2027?"],
        }),
      ).toEqual({ action: "check", stays: [february] });
    });

    it("escalates a next-weekend claim with nothing checked", () => {
      expect(
        decide("Yes, the flat is available next weekend!", {
          guestTexts: ["Can we come next weekend?"],
        }),
      ).toEqual({ action: "escalate" });
    });

    it("escalates a claim no guest message within the last 10 ties to a stay", () => {
      expect(
        decide("Yes, it is available, please book on the website.", {
          guestTexts: ["Great, can we book it then?", "Is the flat quiet?"],
        }),
      ).toEqual({ action: "escalate" });
    });

    it("neither re-checks nor holds on a stay older than the last 10 guest messages", () => {
      const fillers = Array.from({ length: 10 }, (_, index) => `Message ${String(index)}`);
      expect(
        decide("Yes, it is available, please book on the website.", {
          guestTexts: [...fillers, "Is it free 18 to 21 February 2027?"],
        }),
      ).toEqual({ action: "send" });
    });

    it("checks only the newest guest message that names a stay", () => {
      expect(
        decide("Yes, those dates are available.", {
          guestTexts: ["What about 1 to 4 March?", "Is it free 18 to 21 February 2027?"],
        }),
      ).toEqual({ action: "check", stays: [{ checkIn: "2027-03-01", checkOut: "2027-03-04" }] });
    });

    it("checks ordinal and nights ranges and holds day-only ordinals outside the checked stay", () => {
      const options = { checked: [{ checkIn: "2027-01-06", checkOut: "2027-01-09" }] };
      const expected = {
        action: "check",
        stays: [{ checkIn: "2027-01-08", checkOut: "2027-01-14" }],
      };
      expect(decide("The 8th to the 14th of January is available.", options)).toEqual(expected);
      expect(decide("From 8 January for 6 nights it is available.", options)).toEqual(expected);
      expect(decide("The 8th until the 14th is available.", options)).toEqual({
        action: "escalate",
      });
      expect(decide("The 6th to the 9th is taken.", options)).toEqual({ action: "send" });
    });

    it("counts the dates of a definite result as checked and holds any other date", () => {
      const options = {
        checked: [stay],
        checkedResults: [
          "Not available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). Busy nights: 2027-02-01 to 2027-02-09 (free again from 2027-02-10). Tell the guest these dates are taken and suggest other dates.",
        ],
      };
      expect(
        decide("Sorry, those dates are taken; it is free again from 10 February.", options),
      ).toEqual({ action: "send" });
      expect(
        decide("Sorry, those dates are taken; it is free again from 20 February.", options),
      ).toEqual({ action: "escalate" });
    });

    it("sends an amenity answer and holds a stay claim beside it", () => {
      const options = { guestTexts: ["Is parking available on 18 February?"] };
      expect(decide("Yes, parking is available behind the house.", options)).toEqual({
        action: "send",
      });
      expect(decide("Parking is free, and the flat is available next weekend.", options)).toEqual({
        action: "escalate",
      });
    });
  });

  describe("sends replies that are not about a stay (issue #183)", () => {
    const stayConversation = ["How do we get the keys?", "Is it free 18 to 21 February 2027?"];
    const replies: [string, string][] = [
      [
        "Once you have booked, the host sends you the key box code the day before you arrive.",
        "How do we get the keys?",
      ],
      ["Cancellation is free up to 7 days before arrival.", "What is the cancellation policy?"],
      ["Yes, the host is available by phone from 9:00 to 20:00.", "Can I call the host?"],
      ["Two beach umbrellas are available in the hall cupboard.", "Do you have beach umbrellas?"],
      ["It is often booked out on Fridays, so reserve a table.", "Any restaurant tips?"],
    ];

    it("sends the replies of the issue in a conversation without a stay", () => {
      for (const [reply, guest] of replies) {
        expect(decide(reply, { guestTexts: [guest] })).toEqual({ action: "send" });
      }
    });

    it("does not read the guest's booking, a person or a free policy as a claim", () => {
      for (const [reply] of replies.slice(0, 3)) {
        expect(decide(reply, { guestTexts: stayConversation })).toEqual({ action: "send" });
      }
    });

    it("still holds a stay claim", () => {
      expect(
        decide("Yes, the flat is available next weekend!", {
          guestTexts: ["Can we come next weekend?"],
        }),
      ).toEqual({ action: "escalate" });
      expect(
        decide("Yes, it is available.", {
          guestTexts: ["Do you have beach umbrellas?"],
          calendarCalled: true,
        }),
      ).toEqual({ action: "escalate" });
    });

    it("does not re-check an old stay when a booked guest asks for the keys", () => {
      expect(
        decide(
          "Since you have booked, the host sends you the key box code the day before you arrive.",
          { guestTexts: stayConversation },
        ),
      ).toEqual({ action: "send" });
    });
  });

  describe("reads only the last 10 guest messages for the stay gate (issue #188)", () => {
    const umbrellas = "Two beach umbrellas are available in the hall cupboard.";
    const recent = [
      "Do you have beach umbrellas?",
      "Thanks!",
      "Is there a supermarket nearby?",
      "Where is the nearest beach?",
      "Can we bring a dog?",
      "Is there a hairdryer?",
      "How far is the airport?",
      "Any restaurant tips?",
      "Is the area quiet?",
      "Hello",
    ];

    it("sends an amenity reply when the only stay message is older than the last 10", () => {
      const guestTexts = [...recent, "Can we book 18 to 21 February 2027?"];
      expect(guestTexts.length).toBe(11);
      expect(decide(umbrellas, { guestTexts })).toEqual({ action: "send" });
    });

    it("holds the same reply when the stay message is the 10th newest", () => {
      const guestTexts = [...recent.slice(0, 9), "Can we book next weekend?", recent[9] as string];
      expect(guestTexts.length).toBe(11);
      expect(decide(umbrellas, { guestTexts })).toEqual({ action: "escalate" });
    });
  });

  describe("compares the reply's yes or no with the calendar (issue #183)", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const wide = { checkIn: "2027-01-08", checkOut: "2027-01-14" };

    it("holds a yes after a too far ahead result", () => {
      const options = {
        checked: [{ checkIn: "2028-02-18", checkOut: "2028-02-21" }],
        checkedResults: [stayErrorText("too_far_ahead")],
        calendarCalled: true,
      };
      expect(decide("Yes, 18 to 21 February 2028 is available!", options)).toEqual({
        action: "escalate",
      });
      expect(
        decide(
          "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is too far for now.",
          options,
        ),
      ).toEqual({ action: "send" });
    });

    it("never allows a yes over a busy range", () => {
      const options = {
        checked: [{ checkIn: "2027-01-04", checkOut: "2027-01-07" }],
        checkedResults: [
          "Not available: check-in 2027-01-04, check-out 2027-01-07 (3 nights). Busy nights: 2027-01-03 to 2027-01-08 (free again from 2027-01-09). Tell the guest these dates are taken and suggest other dates.",
        ],
        calendarCalled: true,
      };
      expect(decide("5 January is available.", options)).toEqual({ action: "escalate" });
      expect(decide("Yes, it is available!", options)).toEqual({ action: "escalate" });
      expect(
        decide("Sorry, 4 to 7 January is taken; it is free again from 9 January.", options),
      ).toEqual({ action: "send" });
      expect(decide("4 to 7 January is not available.", options)).toEqual({ action: "send" });
    });

    it("holds day-only ordinals that span two months", () => {
      const options = {
        checked: [january, { checkIn: "2027-02-12", checkOut: "2027-02-15" }],
        checkedResults: [
          "Available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). The host confirms every booking: do not promise the dates.",
          "Available: check-in 2027-02-12, check-out 2027-02-15 (3 nights). The host confirms every booking: do not promise the dates.",
        ],
        calendarCalled: true,
      };
      expect(decide("The 8th until the 14th is available.", options)).toEqual({
        action: "escalate",
      });
      expect(decide("The 7th to the 8th is available.", options)).toEqual({ action: "send" });
      expect(decide("The 12th to the 14th is available.", options)).toEqual({ action: "send" });
    });

    it("sends a no and a yes that each match their result", () => {
      expect(
        decide("6 to 9 January is taken, but 8 to 14 January is available.", {
          checked: [january, wide],
          checkedResults: [
            "Not available: check-in 2027-01-06, check-out 2027-01-09 (3 nights). Busy nights: 2027-01-06 to 2027-01-07 (free again from 2027-01-08). Tell the guest these dates are taken and suggest other dates.",
            "Available: check-in 2027-01-08, check-out 2027-01-14 (6 nights). The host confirms every booking: do not promise the dates.",
          ],
          calendarCalled: true,
        }),
      ).toEqual({ action: "send" });
    });
  });
});

describe("mayRegenerate", () => {
  const february = { checkIn: "2027-02-18", checkOut: "2027-02-21" };
  const notAvailable =
    "Not available: check-in 2027-02-18, check-out 2027-02-21 (3 nights). Busy nights: 2027-02-18 to 2027-02-20 (free again from 2027-02-21). Tell the guest these dates are taken and suggest other dates.";
  const available =
    "Available: check-in 2027-02-18, check-out 2027-02-21 (3 nights). The host confirms every booking: do not promise the dates.";
  function may(replyText: string, overrides: Partial<Parameters<typeof mayRegenerate>[0]> = {}) {
    return mayRegenerate({
      replyText,
      today: "2026-12-14",
      requested: [],
      stays: [february],
      results: [notAvailable],
      ...overrides,
    });
  }

  it("refuses a Not available stay the reply never claimed anything about", () => {
    expect(
      may("Since you have booked, the host sends you the key box code the day before you arrive."),
    ).toBe(false);
    expect(may("8 to 14 January is available.")).toBe(false);
  });

  it("allows a requested stay, a stay the reply names, a dateless claim and Available results", () => {
    expect(may("Since you have booked, enjoy.", { requested: [february] })).toBe(true);
    expect(may("18 to 21 February 2027 is available.")).toBe(true);
    expect(may("Yes, those dates are available.")).toBe(true);
    expect(may("Since you have booked, enjoy.", { results: [available] })).toBe(true);
  });
});
