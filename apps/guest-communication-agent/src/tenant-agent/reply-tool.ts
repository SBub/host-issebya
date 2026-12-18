import { tool } from "ai";
import { z } from "zod";
import { stayDatesSchema } from "@/tenant-agent/stay-dates";

// The reply channel of the tenant agent (issue #189): the final model call answers through this
// tool, so the availability guard reads its claims as data instead of reading the reply's prose.
// It is not a tool the loop runs, so it is in neither tool tier of AGENTS.md.

export const SEND_REPLY = "send_reply";

// More claims than this is invalid, so a runaway list is held instead of fanning out into many
// server-side checks.
const MAX_CLAIMS = 5;

const availabilityClaimSchema = stayDatesSchema.extend({
  claim: z.enum(["available", "not_available"]),
});

const replyOutputSchema = z.object({
  reply: z.string().trim().min(1),
  availability_claims: z.array(availabilityClaimSchema).max(MAX_CLAIMS),
});

export type AvailabilityClaim = z.infer<typeof availabilityClaimSchema>;

// No execute: the reply model reads it as the way to answer.
export const sendReplyTool = tool({
  description:
    "Send your reply to the guest. Always answer through this tool, never in plain text. `reply` is the message text. `availability_claims` lists every stay the reply says is free (`available`) or taken (`not_available`), with the exact checkIn and checkOut passed to check_availability; leave it empty when the reply says nothing about whether dates are free.",
  inputSchema: replyOutputSchema,
});

export function parseReplyOutput(
  input: unknown,
): { reply: string; claims: AvailabilityClaim[] } | null {
  const parsed = replyOutputSchema.safeParse(input);
  if (!parsed.success) return null;
  return { reply: parsed.data.reply, claims: parsed.data.availability_claims };
}
