import { INVALID_SPANID, INVALID_TRACEID, ProxyTracerProvider, trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

trace.setGlobalTracerProvider(
  new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(new InMemorySpanExporter())],
  }),
);

const captureMessageMock = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  captureMessage: captureMessageMock,
}));

const { isValidTraceAnchor, startTraceRoot } = await import("@/lib/tracing.js");

describe("trace anchor validity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isValidTraceAnchor accepts a real id pair and rejects OTel's invalid sentinel", () => {
    expect(
      isValidTraceAnchor({
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
        spanId: "00f067aa0ba902b7",
      }),
    ).toBe(true);
    expect(isValidTraceAnchor({ traceId: INVALID_TRACEID, spanId: INVALID_SPANID })).toBe(false);
  });

  it("startTraceRoot returns a valid anchor and reports nothing when a provider is registered", async () => {
    const { anchor, result } = await startTraceRoot("test.root", {}, async () => "ok");

    expect(result).toBe("ok");
    expect(isValidTraceAnchor(anchor)).toBe(true);
    expect(captureMessageMock).not.toHaveBeenCalled();
  });

  it("startTraceRoot reports the gap without throwing when no provider is registered", async () => {
    vi.spyOn(trace, "getTracer").mockReturnValue(new ProxyTracerProvider().getTracer("noop"));
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { anchor, result } = await startTraceRoot("test.root", {}, async () => "ok");

    expect(result).toBe("ok");
    expect(isValidTraceAnchor(anchor)).toBe(false);
    expect(captureMessageMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock.mock.calls[0]?.[0]).toContain("test.root");
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
