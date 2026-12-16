import { trace } from "@opentelemetry/api";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";

let installed = false;

// Without a registered provider startTraceRoot reports an invalid trace anchor on every case. No
// span processor: nothing is exported.
export function installEvalTracer(): void {
  if (installed) {
    return;
  }
  trace.setGlobalTracerProvider(new BasicTracerProvider());
  installed = true;
}
