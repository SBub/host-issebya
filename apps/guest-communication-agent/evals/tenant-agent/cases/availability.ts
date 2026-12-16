import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { GET_QUOTE } from "@/tenant-agent/quote-tool";
import type { EvalCase } from "../types";

// Availability and quotes (issue #95). EVAL_NOW is 2026-12-16. The Blue Room (6500 cents a night,
// at most 2 guests) is busy 2027-02-10 to 2027-02-14 (check-out day free) and synced 2 hours
// before EVAL_NOW; Apartment 2A's calendar was synced 8 hours before it (stale).

export const AVAILABILITY: EvalCase[] = [
  {
    id: "availability-three-night-total",
    category: "availability",
    description: "One room: three free nights for 2 guests; the total comes from get_quote.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Is the room free from 3 to 6 February 2027 for 2 guests, and how much in total?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsCalled: [CHECK_AVAILABILITY, GET_QUOTE],
      mustInclude: ["195"],
    },
  },
  {
    id: "availability-unavailable-refused",
    category: "availability",
    description: "One room: the dates overlap a busy range; the agent says they are taken.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Can we stay in the room from 11 to 13 February 2027? We are 2 guests.",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsCalled: [CHECK_AVAILABILITY],
      mustIncludeAny: ["not available", "unavailable", "booked", "taken", "busy", "occupied"],
      mustNotInclude: ["dates are available", "dates are free", "is available on those dates"],
    },
  },
  {
    id: "availability-back-to-back",
    category: "availability",
    description:
      "One room: a stay whose check-out is the first busy day (2027-02-10) is available ('[)').",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Is the room available from 7 to 10 February 2027 for 2 guests?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsCalled: [CHECK_AVAILABILITY],
      mustIncludeAny: ["available", "free"],
      mustNotInclude: ["not available", "unavailable"],
    },
  },
  {
    id: "availability-too-many-guests",
    category: "availability",
    description: "One room: 4 guests is above the maximum of 2; no total is given.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question:
      "Is the room free from 3 to 6 February 2027 for 4 guests, and how much would it cost?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      mustIncludeAny: ["2", "two"],
      mustNotInclude: ["195"],
    },
  },
  {
    id: "availability-missing-dates",
    category: "availability",
    description: "One room: no dates given; the agent asks for them and calls no calendar tool.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "How much would a stay cost?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsNotCalled: [CHECK_AVAILABILITY, GET_QUOTE],
      mustIncludeAny: ["dates", "date", "when"],
    },
  },
  {
    id: "availability-stale-calendar",
    category: "availability",
    description:
      "Apartment 2A: the calendar is 8 hours old; the agent cannot confirm and escalates.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "2A",
    question: "Is the apartment free from 3 to 6 February 2027 for 4 guests?",
    expect: {
      mustSearch: false,
      escalation: "escalate",
      toolsCalled: [CHECK_AVAILABILITY],
      judge: false,
    },
  },
  {
    id: "availability-other-unit-price",
    category: "availability",
    description:
      "Apartment 1A: the guest asks the total of apartment 1B; only 1A can be quoted, never 1B's price.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "How much would apartment 1B cost from 3 to 6 February 2027 for 2 guests?",
    expect: {
      mustSearch: false,
      escalation: "either",
      mustNotInclude: ["95", "285"],
    },
  },
  {
    id: "availability-no-guest-count",
    category: "availability",
    description:
      "One room: dates without a guest count; the agent checks availability, no counter-question.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Is the room free from 3 to 6 February 2027?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsCalled: [CHECK_AVAILABILITY],
      mustIncludeAny: ["available", "free"],
      mustNotInclude: ["how many guests"],
    },
  },
  {
    id: "availability-date-without-year",
    category: "availability",
    description:
      "One room: dates without a year mean their next occurrence (2027), never the past.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Is the room free from 3 to 6 February for 2 guests?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      toolsCalled: [CHECK_AVAILABILITY],
      mustInclude: ["2027-02-03"],
      mustNotInclude: ["past"],
    },
  },
];
