import { tool } from "ai";
import { z } from "zod";
import { stayDatesSchema } from "@/tenant-agent/stay-dates";

// The reply channel of the tenant agent (issue #189): the final model call answers through this
// tool, so the availability guard reads its claims as data instead of reading the reply's prose.
// It is not a tool the loop runs, so it is in neither tool tier of AGENTS.md.

export const SEND_REPLY = "send_reply";

// More claims than this make the reply invalid, so it is held instead of fanning out into
// server-side checks. Not a schema .max(): that would change the JSON schema sent to providers.
const MAX_CLAIMS = 10;

const availabilityClaimSchema = stayDatesSchema.extend({
  claim: z.enum(["available", "not_available", "cannot_check"]),
});

const replyOutputSchema = z.object({
  reply: z.string().trim().min(1),
  availability_claims: z.array(availabilityClaimSchema).default([]),
});

export type AvailabilityClaim = z.infer<typeof availabilityClaimSchema>;

// No execute: the reply model reads it as the way to answer.
export const sendReplyTool = tool({
  description:
    "Send your reply to the guest. Always answer through this tool, never in plain text. `reply` is the message text. `availability_claims` lists every stay the reply says is free (`available`) or taken (`not_available`), with its exact checkIn and checkOut. A stay the calendar cannot check (in the past, or too far ahead) is claimed as `cannot_check`. List EVERY stay the reply says is free or taken, including dates you suggest and dates you did not check. The server checks each one. Leave it empty when the reply says nothing about whether dates are free.",
  inputSchema: replyOutputSchema,
});

export function parseReplyOutput(
  input: unknown,
): { reply: string; claims: AvailabilityClaim[] } | null {
  const parsed = replyOutputSchema.safeParse(input);
  if (!parsed.success || parsed.data.availability_claims.length > MAX_CLAIMS) return null;
  return { reply: parsed.data.reply, claims: parsed.data.availability_claims };
}

// The claim count of a send_reply input rejected only for listing more than MAX_CLAIMS claims.
export function tooManyClaimsCount(input: unknown): number | null {
  const parsed = replyOutputSchema.safeParse(input);
  if (!parsed.success || parsed.data.availability_claims.length <= MAX_CLAIMS) return null;
  return parsed.data.availability_claims.length;
}
