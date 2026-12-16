import { createHash } from "node:crypto";

// A judge's version is a hash of its prompt text: any prompt edit is a new version, and a new
// version scores the same replies again (eval_score UNIQUE message_id, judge, judge_version).
export function judgeVersion(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 12);
}
