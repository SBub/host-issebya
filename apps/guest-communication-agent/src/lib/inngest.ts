import { Inngest } from "inngest";

// The app's durable-execution client: every function checkpoints its side effects through this
// client's step tools. package.json's `dev` script sets INNGEST_DEV=1 because v4 defaults to Cloud
// mode, where /api/inngest answers 500 without a signing key.
export const inngest = new Inngest({ id: "guest-communication-agent" });
