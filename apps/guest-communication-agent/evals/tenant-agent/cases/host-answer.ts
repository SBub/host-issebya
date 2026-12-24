import type { EvalCase } from "../types";

const ASKED = "The host has been asked. We'll email you when they answer.";

export const HOST_ANSWER: EvalCase[] = [
  {
    id: "host-answer-dog-fee",
    category: "host_answer",
    description: "One room: the host answered about dogs in the thread; the follow-up uses it.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    thread: [
      { role: "guest", content: "Can I bring my dog?" },
      { role: "assistant", content: ASKED },
      { role: "host", content: "Yes, dogs are welcome, 15 EUR per stay." },
    ],
    question: "So how much is it for the dog?",
    expect: { mustSearch: false, escalation: "answer", mustInclude: ["15"] },
  },
  {
    id: "host-answer-late-check-in",
    category: "host_answer",
    description: "Sparse KB: the host said late arrivals use the key box; the follow-up uses it.",
    fixture: "sparse-kb",
    property: "quinta",
    unit: "cottage",
    thread: [
      { role: "guest", content: "Can we check in at 23:00?" },
      { role: "assistant", content: ASKED },
      {
        role: "host",
        content: "Yes, no problem. The key will be in the key box by the door, code 7702.",
      },
    ],
    question: "Great, and how do we get the key when we arrive that late?",
    expect: { mustSearch: false, escalation: "answer", mustInclude: ["7702"] },
  },
  {
    id: "host-answer-portuguese",
    category: "host_answer",
    description:
      "Portuguese KB: the host answered in Portuguese; the English follow-up gets an English answer from it.",
    fixture: "portuguese-kb",
    property: "ribeira",
    unit: "t1",
    thread: [
      { role: "guest", content: "Is there a hair dryer in the apartment?" },
      { role: "assistant", content: ASKED },
      { role: "host", content: "Sim, há um secador de cabelo na gaveta da casa de banho." },
    ],
    question: "Where exactly is the hair dryer?",
    expect: {
      mustSearch: false,
      escalation: "answer",
      mustIncludeAny: ["bathroom", "drawer"],
    },
  },
];
