import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { readExportCandidates } from "@/online-evals/candidate-export";
import { toCandidateFixtures } from "@/online-evals/candidates";
import { runMain, serviceClient, UUID, usageError } from "./cli-common";

// yarn workspace guest-communication-agent eval:export-candidates [--tenant <uuid>]
//   [--since <YYYY-MM-DD>] [--out <path>]
// Writes the redacted host answers (eval_candidate) as draft cases for a human to review. Nothing
// is added to the offline suite. Only tenants whose eval_consent is on now are exported.

const USAGE =
  "Usage: eval:export-candidates [--tenant <uuid>] [--since <YYYY-MM-DD>] [--out <path>]";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseOptions(): { tenant?: string; since?: string; out?: string } {
  let values: { tenant?: string; since?: string; out?: string };
  try {
    values = parseArgs({
      options: {
        tenant: { type: "string" },
        since: { type: "string" },
        out: { type: "string" },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error), USAGE);
  }
  if (values.tenant !== undefined && !UUID.test(values.tenant)) {
    usageError("--tenant must be a uuid", USAGE);
  }
  if (
    values.since !== undefined &&
    (!DATE.test(values.since) || Number.isNaN(Date.parse(`${values.since}T00:00:00Z`)))
  ) {
    usageError("--since must be a date YYYY-MM-DD", USAGE);
  }
  return values;
}

async function main(): Promise<void> {
  const options = parseOptions();
  const client = serviceClient(USAGE);
  const rows = await readExportCandidates(client, options);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = path.resolve(
    options.out ?? path.join("evals", "results", `candidates-${stamp}.json`),
  );
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's --out or the results dir
  await mkdir(path.dirname(out), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's --out or the results dir
  await writeFile(out, `${JSON.stringify(toCandidateFixtures(rows), null, 2)}\n`);
  console.log(`Wrote ${rows.length} candidate case(s) to ${out}.`);
  console.log(
    "Review each one, rewrite it as a synthetic case (no real guest text), fill in the fixture, property, unit and expectations, then add it by hand as an item of the PostHog dataset golden-guest-reply-agent (or safety-guest-reply-agent, or capability-guest-reply-agent for a hard case). Nothing was added to the suite.",
  );
}

runMain(main);
