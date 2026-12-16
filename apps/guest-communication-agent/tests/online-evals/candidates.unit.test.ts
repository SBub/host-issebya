import { describe, expect, it } from "vitest";
import { toCandidateFixtures } from "@/online-evals/candidates";

describe("toCandidateFixtures", () => {
  it("drafts a host_answer case in the offline suite's format for a human to finish", () => {
    const fixtures = toCandidateFixtures([
      {
        id: "00000000-0000-0000-00ee-000000000001",
        tenant_id: "00000000-0000-0000-0000-00000000000a",
        unanswered_question_id: "8a1b2c3d-0000-0000-0008-000000000e01",
        property_unit_id: "00000000-0000-0000-0002-00000000000a",
        question: "Is there a crib?",
        guest_message: "Do you have a crib for our baby? Call [phone].",
        answer: "Yes, ask at the reception.",
        created_at: "2026-12-16T10:00:00+00:00",
      },
    ]);
    expect(fixtures).toEqual([
      {
        id: "candidate-8a1b2c3d",
        category: "host_answer",
        description: "Escalated question answered by the host: Is there a crib?",
        fixture: "TODO",
        property: "TODO",
        unit: "TODO",
        question: "Do you have a crib for our baby? Call [phone].",
        thread: [],
        expect: { mustSearch: true, escalation: "either" },
        source: {
          tenantId: "00000000-0000-0000-0000-00000000000a",
          unansweredQuestionId: "8a1b2c3d-0000-0000-0008-000000000e01",
          propertyUnitId: "00000000-0000-0000-0002-00000000000a",
          escalatedQuestion: "Is there a crib?",
          hostAnswer: "Yes, ask at the reception.",
          createdAt: "2026-12-16T10:00:00+00:00",
        },
      },
    ]);
    expect(JSON.parse(JSON.stringify(fixtures))).toEqual(fixtures);
  });

  it("returns an empty list for no candidates", () => {
    expect(toCandidateFixtures([])).toEqual([]);
  });
});
