import { createHash } from "node:crypto";

// A judge's version is a hash of its prompt text and its model: a prompt edit or a different judge
// model is a new version.
export function judgeVersion(prompt: string, model: string): string {
  return createHash("sha256")
    .update(JSON.stringify([prompt, model]))
    .digest("hex")
    .slice(0, 12);
}
