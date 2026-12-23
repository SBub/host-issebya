import {
  type Attributes,
  context,
  isValidSpanId,
  isValidTraceId,
  type Span,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import * as Sentry from "@sentry/nextjs";
import type { GetStepTools } from "inngest";
import type { inngest } from "@/lib/inngest";

// LANDMINE: resolve per call, never at module load. A module-level
// trace.getTracer() binds to whichever @opentelemetry/api instance/proxy
// provider is current at import time; if that happens before
// src/instrumentation.ts's register() sets the global provider, the result
// is a no-op tracer for the process lifetime. Resolving per call always goes
// through the registered global. Full story: next.config.ts's
// serverExternalPackages comment.
function getTracer() {
  return trace.getTracer("guest-communication-agent");
}

// A real span's identity, threaded as plain JSON (not a live Span object) so
// a later span, possibly a different process, possibly a different Inngest
// replay, can still parent to it. No live Span object survives an Inngest
// step boundary, which is why every helper below takes/returns a TraceAnchor
// or a span id instead of a Span.
export interface TraceAnchor {
  traceId: string;
  spanId: string;
}

// LANDMINE (canonical explanation): with no tracer provider registered in
// the process, OTel hands out a non-recording span whose ids are the
// all-zero INVALID_SPAN_CONTEXT sentinel. That means "no trace", not an
// identifier: every untraced run shares it, so it must never be stored as
// an id or used as a dedupe key. Check with isValidTraceAnchor, report with reportUntracedAnchor.
export function isValidTraceAnchor(anchor: TraceAnchor): boolean {
  return isValidTraceId(anchor.traceId) && isValidSpanId(anchor.spanId);
}

function reportUntracedAnchor(site: string, details: Record<string, string | undefined>): void {
  try {
    console.error(
      `[tracing] invalid trace anchor at ${site}: no tracer provider registered in this instance`,
      details,
    );
    Sentry.captureMessage(`[tracing] invalid trace anchor at ${site}`, {
      level: "error",
      tags: { "gca.trace_gap_site": site },
      extra: details,
    });
  } catch (err) {
    console.error(`[tracing] reportUntracedAnchor threw at ${site}:`, err);
  }
}

// Braintrust doesn't expose the OTel trace id anywhere in its UI directly,
// but does index attributes under a searchable `metadata.*` namespace: this
// makes an Axiom trace id pasted into Braintrust's search bar
// (metadata."gca.trace_id") actually find the matching trace.
function stampTraceId(span: Span): void {
  span.setAttribute("gca.trace_id", span.spanContext().traceId);
}

// Starts a genuine, unparented trace root: the OTel SDK generates a real
// trace_id/span_id (unlike withTurnSpan below, which always parents to an
// already-known anchor). Call once per function run, inside its first
// step.run, and pass the returned `anchor` to every later steppedSpan. Must be
// a real emitted span id, not a synthetic one: a fake parent leaves every span
// in the run pointing at a non-existent parent instead of each other.
export async function startTraceRoot<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<{ anchor: TraceAnchor; result: T }> {
  return getTracer().startActiveSpan(name, { attributes }, async (span) => {
    stampTraceId(span);
    const { traceId, spanId } = span.spanContext();
    if (!isValidTraceAnchor({ traceId, spanId })) {
      reportUntracedAnchor(name, {});
    }
    try {
      const result = await fn(span);
      return { anchor: { traceId, spanId }, result };
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}

// LANDMINE: only ever call this from inside an already-established
// step.run() callback (or other code that runs at most once per real
// invocation): never from un-stepped Inngest function-body code. Un-stepped
// code re-executes on every Inngest replay, and this function always emits a
// real, new OTel span, so calling it un-stepped would duplicate-emit spans
// on replay.
//
// Runs `fn` as a new span parented to `anchor`, so every span sharing
// anchor.traceId lands in the same Braintrust trace, properly nested, across
// replays, with no live Span object held across a step boundary.
//
// Deliberately never sets an explicit OK status on success: only ERROR, on
// throw. An explicit OK would clobber an ERROR status that `fn` set itself for
// a failure it caught and returned normally: an unset status already reads as
// "not an error" everywhere OTel is consumed.
async function withTurnSpan<T>(
  anchor: TraceAnchor,
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const parentContext = trace.setSpanContext(context.active(), {
    traceId: anchor.traceId,
    spanId: anchor.spanId,
    traceFlags: 1, // sampled
    isRemote: true,
  });
  return context.with(parentContext, () =>
    getTracer().startActiveSpan(name, { attributes }, async (span) => {
      stampTraceId(span);
      try {
        return await fn(span);
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
        throw err;
      } finally {
        span.end();
      }
    }),
  );
}

// LANDMINE (canonical explanation, reference this comment, don't re-derive
// it): Braintrust reads specific attribute namespaces to populate its UI.
// Set the wrong one and the data is still in the trace (visible in
// Axiom/OTel) but invisible in Braintrust's own views. All three below are
// plain span.setAttribute(...) calls made at each call site: nothing here
// sets them automatically.
//   - `braintrust.input`/`braintrust.output` map to a span's top-level
//     Input/Output fields. `gen_ai.*` attributes only ever land in the
//     Metadata tab: a call site that wants gen_ai.* content to show as
//     Input/Output must duplicate it under braintrust.input/output too.
//   - `braintrust.tags` aggregates from any span up to the whole trace,
//     making the trace filterable by a tag set deep in the tree.
//   - A `braintrust.*`-prefixed attribute (or a span name starting with
//     `gen_ai.`/`llm.`/`ai.`/`traceloop.`) is also what gets a span past
//     `@braintrust/otel`'s export filter at all: a span whose name and every
//     attribute key fail all five prefixes never reaches Braintrust,
//     regardless of how meaningful its data is.

// Collapses `step.run(stepId, () => withTurnSpan(anchor, name, attrs, fn))`
// into one call. step.run (Inngest's replay-memoization primitive, persists
// `fn`'s result under `stepId`, returns the memoized result on any later
// replay instead of re-running `fn`) must wrap withTurnSpan, not the other
// way, so the span itself is also only created once, not re-emitted on
// replay.
export async function steppedSpan<T>(
  step: GetStepTools<typeof inngest>,
  stepId: string,
  traceAnchor: TraceAnchor,
  spanName: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  // Cast needed: step.run()'s return type is run through Inngest's Jsonify
  // transform (step results are actually persisted as JSON and rehydrated on
  // replay), which narrows types like FilePart's `data: URL | DataContent`
  // down to their JSON-safe equivalents. Every call site returns a plain
  // JSON-safe value (a string, a DB row, a fetch result, etc.), so the
  // narrowing is a false positive here.
  return step.run(stepId, () => withTurnSpan(traceAnchor, spanName, attributes, fn)) as Promise<T>;
}
