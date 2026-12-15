// Marks the guest's thread read (issue #52) without flooding the server: nothing while the tab is
// hidden, and while one call is in flight every further request collapses into one follow-up. A
// failed call is dropped; the next request (a new message, the tab becoming visible) tries again.
export function createReadMarker(
  markRead: () => Promise<void>,
  isVisible: () => boolean,
): { request(): void } {
  let inFlight = false;
  let again = false;

  async function run() {
    inFlight = true;
    try {
      do {
        again = false;
        await markRead().catch(() => undefined);
      } while (again && isVisible());
    } finally {
      inFlight = false;
      again = false;
    }
  }

  return {
    request() {
      if (!isVisible()) return;
      if (inFlight) {
        again = true;
        return;
      }
      void run();
    },
  };
}

// Calls onVisible each time the document becomes visible. Returns the cleanup.
export function watchVisibility(doc: Document, onVisible: () => void): () => void {
  function handleChange() {
    if (doc.visibilityState === "visible") onVisible();
  }
  doc.addEventListener("visibilitychange", handleChange);
  return () => doc.removeEventListener("visibilitychange", handleChange);
}
