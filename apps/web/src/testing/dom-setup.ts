// jsdom has no ResizeObserver; Radix Checkbox and Select measure themselves with it. A no-op is
// enough for the component tests, which never depend on a measured size.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
