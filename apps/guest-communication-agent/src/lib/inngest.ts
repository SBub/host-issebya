import { Inngest } from "inngest";

// The app's durable-execution client: every function checkpoints its side effects through this
// client's step tools. package.json's `dev` script sets INNGEST_DEV=1 because v4 defaults to Cloud
// mode, where /api/inngest answers 500 without a signing key.
//
// The id must be unique in the Inngest environment: Inngest treats a sync from another app with the
// same id as this app, and replaces its functions and URL.
export const inngest = new Inngest({ id: "host-issebya-agent" });

// LANDMINE: the Inngest plan's maximum for any concurrency limit. One function above it makes
// Inngest Cloud reject the sync of the whole app, so no function runs.
export const INNGEST_PLAN_MAX_CONCURRENCY = 5;
