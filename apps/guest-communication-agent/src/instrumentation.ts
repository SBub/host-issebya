export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  // Production refuses to boot without its email config. Imported here, not at the top: the edge
  // runtime loads this file too and cannot load nodemailer.
  const { assertEmailEnv } = await import("@/outbox/providers");
  assertEmailEnv();
}
