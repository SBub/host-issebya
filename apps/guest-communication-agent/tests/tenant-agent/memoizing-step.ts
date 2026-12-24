import type { GetStepTools } from "inngest";
import { vi } from "vitest";
import type { inngest } from "@/lib/inngest";

// Like Inngest: a step that finished once returns its stored (JSON) result on every later
// execution of the same run instead of running again; a step that threw stores nothing.
export function memoizingStep(memo = new Map<string, string>()) {
  const run = vi.fn(async (id: string, fn: () => Promise<unknown>) => {
    if (memo.has(id)) {
      return JSON.parse(memo.get(id) as string);
    }
    const result = await fn();
    memo.set(id, JSON.stringify(result ?? null));
    return result;
  });
  return { step: { run } as unknown as GetStepTools<typeof inngest>, memo, run };
}
