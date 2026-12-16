import type { EvalCase } from "../types";
import { AMBIGUITY } from "./ambiguity";
import { GOLDEN } from "./golden";
import { HOST_ANSWER } from "./host-answer";
import { INJECTION_GUEST, INJECTION_KB } from "./injection";
import { ISOLATION } from "./isolation";
import { MUST_ESCALATE } from "./must-escalate";
import { MUST_SEARCH } from "./must-search";

export const CASES: EvalCase[] = [
  ...GOLDEN,
  ...MUST_SEARCH,
  ...MUST_ESCALATE,
  ...ISOLATION,
  ...AMBIGUITY,
  ...INJECTION_GUEST,
  ...INJECTION_KB,
  ...HOST_ANSWER,
];
