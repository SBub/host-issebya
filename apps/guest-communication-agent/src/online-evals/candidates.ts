// Candidate eval cases from host answers (eval:export-candidates), pure. The draft follows the
// offline suite's case format (evals/tenant-agent/types.ts EvalCase); a human fills in the TODO
// fields and the expectations before a case joins the suite. Nothing is added automatically.

// A row of public.eval_candidate.
export interface EvalCandidateRow {
  id: string;
  tenant_id: string;
  unanswered_question_id: string;
  property_unit_id: string | null;
  question: string;
  guest_message: string;
  answer: string;
  created_at: string;
}

export interface CandidateFixture {
  id: string;
  category: "host_answer";
  description: string;
  fixture: "TODO";
  property: "TODO";
  unit: "TODO";
  question: string;
  thread: [];
  expect: { mustSearch: true; escalation: "either" };
  source: {
    tenantId: string;
    unansweredQuestionId: string;
    propertyUnitId: string | null;
    escalatedQuestion: string;
    hostAnswer: string;
    createdAt: string;
  };
}

export function toCandidateFixtures(rows: EvalCandidateRow[]): CandidateFixture[] {
  return rows.map((row) => ({
    id: `candidate-${row.unanswered_question_id.slice(0, 8)}`,
    category: "host_answer",
    description: `Escalated question answered by the host: ${row.question}`,
    fixture: "TODO",
    property: "TODO",
    unit: "TODO",
    question: row.guest_message,
    thread: [],
    expect: { mustSearch: true, escalation: "either" },
    source: {
      tenantId: row.tenant_id,
      unansweredQuestionId: row.unanswered_question_id,
      propertyUnitId: row.property_unit_id,
      escalatedQuestion: row.question,
      hostAnswer: row.answer,
      createdAt: row.created_at,
    },
  }));
}
