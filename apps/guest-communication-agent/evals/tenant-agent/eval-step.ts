import type { GetStepTools } from "inngest";
import type { inngest } from "@/lib/inngest";

// Every step of an eval run runs exactly once: there is no Inngest replay.
export function evalStep(): GetStepTools<typeof inngest> {
  const step = { run: async (_id: string, fn: () => Promise<unknown>) => fn() };
  return step as unknown as GetStepTools<typeof inngest>;
}
