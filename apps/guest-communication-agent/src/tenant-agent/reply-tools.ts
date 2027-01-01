import { CHECK_AVAILABILITY, checkAvailabilityTool } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST, escalateToHostTool } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE, getQuoteTool } from "@/tenant-agent/quote-tool";
import { SEND_REPLY, sendReplyTool } from "@/tenant-agent/reply-tool";
import { SEARCH_KNOWLEDGE_BASE, searchKnowledgeBaseTool } from "@/tenant-agent/search-tool";

// The tools of every reply model call (reply-model.ts), also listed in the LLM traces
// (reply-traces.ts).
export const REPLY_TOOLS = {
  [SEARCH_KNOWLEDGE_BASE]: searchKnowledgeBaseTool,
  [ESCALATE_TO_HOST]: escalateToHostTool,
  [CHECK_AVAILABILITY]: checkAvailabilityTool,
  [GET_QUOTE]: getQuoteTool,
  [SEND_REPLY]: sendReplyTool,
};
