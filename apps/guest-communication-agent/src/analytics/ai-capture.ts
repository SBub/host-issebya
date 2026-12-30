import { PostHog } from "posthog-node";
import { errorName, posthogHost, posthogKey, withinLimit } from "@/analytics/posthog";

// Sends AI observability events ($ai_generation, $ai_span) to PostHog,
// where the online evals score them (app_docs/tenant-agent-online-evals.md). The caller runs send
// inside an Inngest step, so a memoized step never sends again, and gives every event a
// deterministic uuid, so a retried step sends the same ids and PostHog keeps one copy.
//
// LANDMINE: a trace is for monitoring only. send never throws and gives up within TIME_LIMIT_MS, so
// a PostHog outage never fails or holds up a guest reply. It awaits the upload and the client's
// shutdown before it returns: the serverless function may freeze right after the step.

const REQUEST_TIMEOUT_MS = 2_000;
// The upload with one retry is cut off here, the shutdown included.
const TIME_LIMIT_MS = 3_000;
const SHUTDOWN_MS = 1_000;

export type AiEventName = "$ai_generation" | "$ai_span";

export interface AiEvent {
  event: AiEventName;
  uuid: string;
  distinctId: string;
  // When the work happened, from memoized values, so a resent event keeps its time.
  timestamp: string;
  properties: Record<string, unknown>;
}

export interface TraceSink {
  send(events: AiEvent[]): Promise<void>;
}

type CaptureClient = Pick<PostHog, "captureAiImmediate" | "on" | "shutdown">;

function createCaptureClient(key: string): CaptureClient {
  return new PostHog(key, {
    host: posthogHost(),
    requestTimeout: REQUEST_TIMEOUT_MS,
    fetchRetryCount: 1,
    // One upload per send call, awaited; nothing waits in a background queue.
    flushAt: 1,
  });
}

type Warn = (message: string, fields: Record<string, unknown>) => void;

// Logged with event names and counts only: the events carry guest text.
export const TRACE_NOT_SENT_LOG = "[ai-capture] LLM trace events were not sent";

export function createTraceSink({
  env = process.env,
  createClient = createCaptureClient,
  warn = (message, fields) => console.warn(message, fields),
  limitMs = TIME_LIMIT_MS,
}: {
  env?: Record<string, string | undefined>;
  createClient?: (key: string) => CaptureClient;
  warn?: Warn;
  limitMs?: number;
} = {}): TraceSink {
  return {
    async send(events) {
      const key = posthogKey(env);
      if (!key || events.length === 0) {
        return;
      }
      const fields = (error: unknown) => ({
        events: events.map((event) => event.event),
        error: errorName(error),
      });
      let client: CaptureClient | undefined;
      const upload = async () => {
        client = createClient(key);
        // The SDK reports a failed request here instead of rejecting.
        client.on("error", (error: unknown) => warn(TRACE_NOT_SENT_LOG, fields(error)));
        await Promise.all(
          events.map((event) =>
            (client as CaptureClient).captureAiImmediate({
              event: event.event,
              distinctId: event.distinctId,
              uuid: event.uuid,
              timestamp: new Date(event.timestamp),
              properties: event.properties,
              options: { process_person_profile: false },
            }),
          ),
        );
        await client.shutdown(SHUTDOWN_MS);
      };
      try {
        await withinLimit(upload(), limitMs);
      } catch (error) {
        warn(TRACE_NOT_SENT_LOG, fields(error));
      }
    },
  };
}

// For tests and runs without capture.
export const noTraceSink: TraceSink = { send: async () => undefined };
