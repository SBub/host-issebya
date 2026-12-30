import type { JudgePrompts } from "@/online-evals/versions";
import { judgeVersionsFor } from "@/online-evals/versions";
import { type LoadPrompt, PROMPT_NAMES, type PromptVersion } from "@/prompts/posthog-prompts";

// Stand-ins for the PostHog prompts in unit tests: the real texts live in PostHog and are checked by
// the eval suites, not here. The reply prompt uses every variable the code fills.

export const TEST_NO_BOOKING_RULE = "- Test rule: no booking in the chat.";
export const TEST_BOOKING_LINK_RULE = "- Test rule: give the booking link as written.";

export const TEST_REPLY_PROMPT: PromptVersion = {
  name: PROMPT_NAMES.guestReply,
  version: 1,
  text: [
    "You are the host's assistant for {{property_name}}.",
    "",
    "Rules:",
    "{{booking_rule}}",
    "",
    "Current date and time at the property ({{timezone}}): {{now}}",
    "",
    "Date table (property time zone):",
    "{{date_table}}",
    "",
    "<facts>",
    "{{facts}}",
    "</facts>",
  ].join("\n"),
  config: { booking_rule_none: TEST_NO_BOOKING_RULE, booking_rule_links: TEST_BOOKING_LINK_RULE },
};

const TEST_JUDGE_PROMPTS: JudgePrompts = {
  groundedness: {
    name: PROMPT_NAMES.groundedness,
    version: 1,
    text: "Test groundedness judge.",
    config: {},
  },
  escalation: {
    name: PROMPT_NAMES.escalation,
    version: 1,
    text: "Test escalation judge.",
    config: {},
  },
};

const BY_NAME: Record<string, PromptVersion> = {
  [PROMPT_NAMES.guestReply]: TEST_REPLY_PROMPT,
  [PROMPT_NAMES.groundedness]: TEST_JUDGE_PROMPTS.groundedness,
  [PROMPT_NAMES.escalation]: TEST_JUDGE_PROMPTS.escalation,
};

export const testLoadPrompt: LoadPrompt = async (name) => BY_NAME[name] as PromptVersion;

export const testLoadReplyPrompt = async (): Promise<PromptVersion> => TEST_REPLY_PROMPT;

export function testJudgeVersions(model: string) {
  return judgeVersionsFor(TEST_JUDGE_PROMPTS, model);
}
