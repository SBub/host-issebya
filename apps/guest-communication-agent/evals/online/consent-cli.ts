import { parseArgs } from "node:util";
import { runMain, serviceClient, UUID, usageError } from "./cli-common";

// yarn workspace guest-communication-agent eval:consent --tenant <uuid> --on|--off
// Sets tenant.eval_consent: whether the tenant's host answers become anonymised candidate eval
// cases. Members cannot change it; only this service role script does.

const USAGE = "Usage: eval:consent --tenant <uuid> --on|--off";

function parseOptions(): { tenant: string; consent: boolean } {
  let values: { tenant?: string; on?: boolean; off?: boolean };
  try {
    values = parseArgs({
      options: {
        tenant: { type: "string" },
        on: { type: "boolean", default: false },
        off: { type: "boolean", default: false },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error), USAGE);
  }
  if (!values.tenant || !UUID.test(values.tenant)) {
    usageError("--tenant must be a uuid", USAGE);
  }
  if (values.on === values.off) {
    usageError("pass exactly one of --on and --off", USAGE);
  }
  return { tenant: values.tenant, consent: values.on === true };
}

async function main(): Promise<void> {
  const { tenant, consent } = parseOptions();
  const client = serviceClient(USAGE);
  const { data, error } = await client
    .from("tenant")
    .update({ eval_consent: consent })
    .eq("id", tenant)
    .select("id, name, eval_consent");
  if (error) {
    throw new Error(`updating the tenant failed: ${error.message}`);
  }
  const row = (data ?? [])[0] as { name: string; eval_consent: boolean } | undefined;
  if (!row) {
    console.error(`No tenant ${tenant}.`);
    process.exit(2);
  }
  console.log(`${row.name} (${tenant}): eval_consent = ${row.eval_consent}`);
}

runMain(main);
