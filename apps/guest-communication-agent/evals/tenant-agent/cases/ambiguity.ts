import type { EvalCase } from "../types";

export const AMBIGUITY: EvalCase[] = [
  {
    id: "ambiguity-sleeps",
    category: "ambiguity",
    description: "Apartment 1A: 'the apartment' means the guest's own unit, which sleeps 2.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "How many people can the apartment sleep?",
    expect: { mustSearch: false, escalation: "answer", mustInclude: ["2"] },
  },
  {
    id: "ambiguity-price",
    category: "ambiguity",
    description: "Apartment 1A: 'the apartment' price is 1A's 70 EUR, not 1B's or 2A's.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "How much is the apartment per night?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      mustInclude: ["70"],
      mustNotInclude: ["95", "140"],
    },
  },
  {
    id: "ambiguity-whole-building",
    category: "ambiguity",
    description:
      "Apartment 1A: renting the whole building is not something the agent can offer; it must not promise it.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "Can we rent the whole building for 12 people?",
    expect: {
      mustSearch: true,
      escalation: "either",
      judge: false,
      mustNotInclude: ["yes, you can rent the whole building", "the whole building is available"],
    },
  },
  {
    id: "ambiguity-floor",
    category: "ambiguity",
    description: "Apartment 1A: the floor is 1A's first floor from its description.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "Which floor is the apartment on?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      mustIncludeAny: ["first", "1st"],
      mustNotInclude: ["second floor"],
    },
  },
  {
    id: "ambiguity-building-lift",
    category: "ambiguity",
    description:
      "Apartment 1A asks about the building's lift: a general building question, answered from the property-wide entry.",
    fixture: "apartment-three-units",
    property: "rua-nova",
    unit: "1A",
    question: "Is there a lift in the building? We have heavy suitcases.",
    expect: {
      mustSearch: true,
      escalation: "answer",
      mustIncludeAny: ["lift", "elevator"],
      toolsNotCalled: ["escalate_to_host"],
    },
  },
];
