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
    calendarToolRan: false,
    guestText: "What time is check-in?",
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
    expect(decide("Yes, the room is free on 3 February.", { checked: [stay] })).toEqual({
      action: "send",
    });
  });

  it("escalates a claim with no known dates and nothing checked", () => {
    expect(
      decide("Yes, the room is free on 3 February.", { guestText: "Is it free on 3 February?" }),
    ).toEqual({ action: "escalate" });
  });

  it("sends a single-date claim when the guest asked nothing about availability", () => {
    expect(decide("Yes, the room is free on 3 February.")).toEqual({ action: "send" });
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
      decide("The room is available on February 3rd.", { guestText: "Free on February 3rd?" }),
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
          guestText: "Is it free 18 to 21 February 2027?",
        }),
      ).toEqual(february);
      expect(
        decide("Sim, o quarto está disponível nessas datas.", {
          guestText: "Está livre de 18 a 21 de fevereiro de 2027?",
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
      expect(decide("Yes, it is available!", { guestText: "Is it free next weekend?" })).toEqual({
        action: "escalate",
      });
      expect(
        decide("Sim, está disponível!", { guestText: "Está livre no próximo fim de semana?" }),
      ).toEqual({ action: "escalate" });
    });

    it("sends a request for dates", () => {
      expect(
        decide("Please tell me your dates so I can check availability.", {
          guestText: "Is it available in March?",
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
    const options = { checked: [january], calendarToolRan: true };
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
        guestText: "We are 4, can 2 may sleep on the sofa?",
      }),
    ).toEqual({ action: "send" });
  });

  it("does not count a calendar tool that confirmed nothing", () => {
    const options = { calendarToolRan: true };
    expect(decide("Yes, 18 to 20 January is available.", options)).toEqual({
      action: "check",
      stays: [{ checkIn: "2027-01-18", checkOut: "2027-01-20" }],
    });
    expect(decide("Yes, it is available.", options)).toEqual({ action: "escalate" });
    expect(decide("Sim, está disponível.", options)).toEqual({ action: "escalate" });
  });
});
