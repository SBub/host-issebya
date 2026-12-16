import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { type EvalCandidateRow, toCandidateFixtures } from "@/online-evals/candidates";
import { runMain, serviceClient, UUID, usageError } from "./cli-common";

// yarn workspace guest-communication-agent eval:export-candidates [--tenant <uuid>]
//   [--since <YYYY-MM-DD>] [--out <path>]
// Writes the redacted host answers (eval_candidate) as draft cases for a human to review. Nothing
// is added to the offline suite.

const USAGE =
  "Usage: eval:export-candidates [--tenant <uuid>] [--since <YYYY-MM-DD>] [--out <path>]";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 1000;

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
  const rows: EvalCandidateRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = client
      .from("eval_candidate")
      .select(
        "id, tenant_id, unanswered_question_id, property_unit_id, question, guest_message, answer, created_at",
      )
      .order("created_at")
      .order("id")
      .range(from, from + PAGE - 1);
    if (options.tenant) {
      query = query.eq("tenant_id", options.tenant);
    }
    if (options.since) {
      query = query.gte("created_at", `${options.since}T00:00:00Z`);
    }
    const { data, error } = await query;
    if (error) {
      throw new Error(`reading eval_candidate failed: ${error.message}`);
    }
    rows.push(...((data ?? []) as EvalCandidateRow[]));
    if ((data ?? []).length < PAGE) {
      break;
    }
  }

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
    "Review each one, fill in the fixture, property, unit and expectations, then add it to evals/tenant-agent/cases by hand. Nothing was added to the suite.",
  );
}

runMain(main);
