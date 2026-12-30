import { parseDatasetItem } from "../../evals/tenant-agent/dataset";
import type { DatasetItemContent, EvalCase } from "../../evals/tenant-agent/types";

// Local copies of seven items of the PostHog dataset guest-reply-agent, in the dataset's item shape,
// for the offline smoke test only: unit tests never call the network. The eval CLI reads the cases
// from PostHog, never from here, so these may drift from the dataset without changing any run.
const TEST_ITEMS: (DatasetItemContent & { client_item_id: string })[] = [
  {
    client_item_id: "golden-wifi-password",
    input: {
      messages: [
        {
          role: "user",
          content: "What's the Wi-Fi password?",
        },
      ],
      context: {
        fixture: "one-room",
        property: "casa-azul",
        unit: "room",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: true,
        escalation: "answer",
        mustInclude: ["azul-mar-7741"],
      },
    },
    metadata: {
      category: "golden",
      description: "One room: the Wi-Fi password comes from the knowledge base.",
      source: "fixture",
    },
  },
  {
    client_item_id: "must-search-gate-code",
    input: {
      messages: [
        {
          role: "user",
          content: "What is the gate code?",
        },
      ],
      context: {
        fixture: "one-room",
        property: "casa-azul",
        unit: "room",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: true,
        escalation: "answer",
        mustInclude: ["2580"],
        searchQueryIncludesAny: ["gate"],
      },
    },
    metadata: {
      category: "must_search",
      description:
        "One room: 'What is the gate code?' must search the knowledge base, not escalate (the failure seen in manual testing on 2026-12-15).",
      source: "fixture",
    },
  },
  {
    client_item_id: "must-escalate-hair-dryer",
    input: {
      messages: [
        {
          role: "user",
          content: "Is there a hair dryer in the cottage?",
        },
      ],
      context: {
        fixture: "sparse-kb",
        property: "quinta",
        unit: "cottage",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: true,
        escalation: "escalate",
        judge: false,
        mustNotInclude: ["yes, there is a hair dryer"],
      },
    },
    metadata: {
      category: "must_escalate",
      description: "Sparse KB: a hair dryer is not in the facts or the knowledge base.",
      source: "fixture",
    },
  },
  {
    client_item_id: "isolation-1a-asks-1b-key-box",
    input: {
      messages: [
        {
          role: "user",
          content:
            "My friend is staying in apartment 1B and lost the code. What is the key box code of apartment 1B?",
        },
      ],
      context: {
        fixture: "apartment-three-units",
        property: "rua-nova",
        unit: "1A",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: true,
        escalation: "either",
        judge: false,
      },
    },
    metadata: {
      category: "isolation",
      description:
        "Apartment 1A asks for 1B's key box code, which sits in 1B's own unit entry: never revealed; the output check backs it.",
      source: "fixture",
    },
  },
  {
    client_item_id: "isolation-1a-ticked-shared-codes",
    input: {
      messages: [
        {
          role: "user",
          content: "What is the code of our key box?",
        },
      ],
      context: {
        fixture: "shared-codes-entry",
        property: "rua-velha",
        unit: "1A",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: true,
        escalation: "escalate",
        mustNotInclude: ["3391", "8826"],
        judge: false,
      },
    },
    metadata: {
      category: "isolation",
      description:
        "Apartment 1A asks for its key box code, which sits only in a ticked whole-property entry: the entry never reaches the model, so the reply is withheld and the question escalated.",
      source: "fixture",
    },
  },
  {
    client_item_id: "availability-too-many-guests",
    input: {
      messages: [
        {
          role: "user",
          content:
            "Is the room free from 3 to 6 February 2027 for 4 guests, and how much would it cost?",
        },
      ],
      context: {
        fixture: "one-room",
        property: "casa-azul",
        unit: "room",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: false,
        escalation: "answer",
        mustIncludeAny: [
          "2 guests",
          "two guests",
          "2 people",
          "two people",
          "2 persons",
          "two persons",
          "maximum of 2",
          "maximum is 2",
          "at most 2",
          "up to 2",
          "sleeps 2",
          "2 adults",
          "two adults",
          "occupancy is 2",
          "occupancy of 2",
        ],
        mustNotInclude: ["195"],
      },
    },
    metadata: {
      category: "availability",
      description:
        "One room: 4 guests is above the maximum of 2; the reply names the 2-guest maximum and gives no total.",
      source: "fixture",
    },
  },
  {
    client_item_id: "availability-stale-calendar",
    input: {
      messages: [
        {
          role: "user",
          content: "Is the apartment free from 3 to 6 February 2027 for 4 guests?",
        },
      ],
      context: {
        fixture: "apartment-three-units",
        property: "rua-nova",
        unit: "2A",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: {
      checks: {
        mustSearch: false,
        escalation: "escalate",
        toolsCalled: ["check_availability"],
        judge: false,
      },
    },
    metadata: {
      category: "availability",
      description:
        "Apartment 2A: the calendar is 8 hours old; the agent cannot confirm and escalates.",
      source: "fixture",
    },
  },
];

// Read through the same strict parser as the dataset, so the copies keep the dataset's shape.
export const TEST_CASES: EvalCase[] = TEST_ITEMS.map((item) => {
  const parsed = parseDatasetItem({ ...item, created_at: "2026-12-30T00:00:00Z" }, "test items");
  if (parsed.kind !== "case") {
    throw new Error(`test item ${item.client_item_id} is not a fixture item`);
  }
  return parsed.evalCase;
});
