import { randomInt } from "node:crypto";
import { E2E_EMAIL_DOMAIN, E2E_PREFIX } from "../../scripts/e2e-cleanup-core";

// Every row a run creates carries the run's own name, so runs never collide on a shared database and
// the cleanup finds them by the prefix.

const RUN_ID = /^[a-z0-9]+$/;
const RANDOM_LENGTH = 4;

export function newRunId(now: number = Date.now()): string {
  const random = randomInt(36 ** RANDOM_LENGTH)
    .toString(36)
    .padStart(RANDOM_LENGTH, "0");
  return `${now.toString(36)}${random}`;
}

export type E2eNames = {
  hostEmail: string;
  guestEmail: string;
  tenant: string;
  property: string;
  unit: string;
};

// The names of one test. `retry` gives a CI retry fresh data: a login can own only one tenant.
export function namesFor(runId: string, scope: string, retry: number): E2eNames {
  if (!RUN_ID.test(runId)) {
    throw new Error("E2E_RUN_ID may hold only lowercase letters and digits");
  }
  const base = `${E2E_PREFIX}${runId}-${scope}${retry > 0 ? `-r${retry}` : ""}`;
  return {
    hostEmail: `${base}-host${E2E_EMAIL_DOMAIN}`,
    guestEmail: `${base}-guest${E2E_EMAIL_DOMAIN}`,
    tenant: `${base}-tenant`,
    property: `${base}-property`,
    unit: `${base}-unit`,
  };
}

// The names of the running test, from the run id the config put in the environment.
export function testNames(scope: string, retry: number): E2eNames {
  return namesFor(process.env.E2E_RUN_ID ?? "", scope, retry);
}
