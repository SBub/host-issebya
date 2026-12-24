import type { GetStepTools } from "inngest";
import type { inngest } from "@/lib/inngest";

// Every step of an eval run runs exactly once: there is no Inngest replay.
export function evalStep(
  onResult?: (id: string, result: unknown) => void,
): GetStepTools<typeof inngest> {
  const step = {
    run: async (id: string, fn: () => Promise<unknown>) => {
      const result = await fn();
      onResult?.(id, result);
      return result;
    },
  };
  return step as unknown as GetStepTools<typeof inngest>;
}
