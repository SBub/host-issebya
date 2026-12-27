import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoPath = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const readRepoFile = (path: string) => readFileSync(repoPath(path), "utf8");

const SECRETS = [
  "STAGING_SUPABASE_DB_URL",
  "STAGING_SUPABASE_URL",
  "STAGING_SUPABASE_ANON_KEY",
  "STAGING_SUPABASE_SERVICE_ROLE_KEY",
  "VERCEL_AUTOMATION_BYPASS_SECRET",
];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "staging-e2e-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a script with a GITHUB_OUTPUT of its own and returns what it wrote there. */
function runScript(name: string, env: Record<string, string>) {
  const outputFile = join(dir, "output");
  writeFileSync(outputFile, "");
  const { status, stdout } = spawnSync("bash", [repoPath(`scripts/${name}`)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: outputFile, ...env },
  });
  return { status, stdout, output: readFileSync(outputFile, "utf8") };
}

describe("check-staging-secrets.sh", () => {
  const check = (missing: string[]) =>
    runScript(
      "check-staging-secrets.sh",
      Object.fromEntries(SECRETS.map((name) => [`HAS_${name}`, String(!missing.includes(name))])),
    );

  it.each([
    ["all secrets", SECRETS],
    ["one secret", ["VERCEL_AUTOMATION_BYPASS_SECRET"]],
  ])("skips with one line and exit 0 when %s are missing", (_, missing) => {
    expect(check(missing)).toEqual({
      status: 0,
      stdout: `::notice title=Staging e2e skipped::Missing secret: ${missing.join(", ")}. See docs/staging.md.\n`,
      output: "ready=false\n",
    });
  });

  it("is ready, and prints nothing, when every secret is set", () => {
    expect(check([])).toEqual({ status: 0, stdout: "", output: "ready=true\n" });
  });

  it("fails when the workflow forgot a flag", () => {
    const { status, stdout, output } = runScript("check-staging-secrets.sh", {
      HAS_STAGING_SUPABASE_DB_URL: "true",
    });
    expect(status).toBe(1);
    expect(stdout).toContain("HAS_STAGING_SUPABASE_URL must be true or false");
    expect(output).toBe("");
  });
});

describe("check-staging-grants.sh", () => {
  const SECRET_KEY = "sb_secret_made_up";
  const LEGACY_KEY = "eyJmade.up.key";
  const MISSING =
    '::error::Staging grants missing: the service role cannot read public.tenant. See docs/staging.md, "Default grants".\n';
  const OK = { status: 200, body: "[]" };
  const denied = (what: string) => ({
    status: 403,
    body: JSON.stringify({ code: "42501", message: `permission denied for ${what}` }),
  });

  /**
   * Runs the script with a fake `curl` that saves its arguments and stdin per call, and prints the
   * next answer, or exits with the given code.
   */
  function checkGrants(answers: ({ status: number; body: string } | number)[], key = SECRET_KEY) {
    answers.forEach((answer, index) => {
      if (typeof answer === "number") {
        writeFileSync(join(dir, `exit-${index}`), String(answer));
      } else {
        writeFileSync(join(dir, `answer-${index}`), `${answer.body}\n${answer.status}`);
      }
    });
    const curl = join(dir, "curl");
    writeFileSync(
      curl,
      `#!/usr/bin/env bash
index="$(cat "${dir}/count" 2>/dev/null || echo 0)"
echo "$((index + 1))" > "${dir}/count"
printf '%s\\n' "$@" > "${dir}/args-$index"
cat > "${dir}/stdin-$index"
if [ -f "${dir}/exit-$index" ]; then exit "$(cat "${dir}/exit-$index")"; fi
cat "${dir}/answer-$index"
`,
    );
    chmodSync(curl, 0o755);
    const { status, stdout } = runScript("check-staging-grants.sh", {
      PATH: `${dir}:${process.env.PATH}`,
      STAGING_SUPABASE_URL: "https://staging.example.com",
      STAGING_SUPABASE_SERVICE_ROLE_KEY: key,
    });
    const calls = Array.from(
      { length: Number(readFileSync(join(dir, "count"), "utf8")) },
      (_, i) => ({
        args: readFileSync(join(dir, `args-${i}`), "utf8"),
        headers: readFileSync(join(dir, `stdin-${i}`), "utf8")
          .trim()
          .split("\n"),
      }),
    );
    return { status, stdout, calls };
  }

  it("passes when the table and the RPC both answer", () => {
    const { status, stdout, calls } = checkGrants([OK, OK]);
    expect(status).toBe(0);
    expect(stdout).toBe("Staging grants: ok\n");
    expect(calls.map(({ args }) => /^https:.*$/m.exec(args)?.[0])).toEqual([
      "https://staging.example.com/rest/v1/tenant?select=id&limit=1",
      "https://staging.example.com/rest/v1/rpc/outbox_due",
    ]);
  });

  it("names the missing grants when the table is denied, and stops there", () => {
    const { status, stdout, calls } = checkGrants([denied("table tenant")]);
    expect(status).toBe(1);
    expect(stdout).toBe(`public.tenant: permission denied for table tenant\n${MISSING}`);
    expect(calls).toHaveLength(1);
  });

  it("names the RPC when only that is denied", () => {
    const { status, stdout } = checkGrants([OK, denied("function outbox_due")]);
    expect(status).toBe(1);
    expect(stdout).toBe(
      `public.outbox_due(): permission denied for function outbox_due\n${MISSING}`,
    );
  });

  it("reads the last answer of a retried call", () => {
    const last = denied("table tenant");
    const first = JSON.stringify({ code: "PGRST002", message: "Could not query the database" });
    const { status, stdout } = checkGrants([{ ...last, body: first + last.body }]);
    expect(status).toBe(1);
    expect(stdout).toContain(MISSING);
  });

  it.each([
    ["a wrong key", 401, '{"message":"Invalid API key"}', "401: Invalid API key"],
    ["an answer that is not JSON", 502, "<html>Bad gateway</html>", "502: no message"],
  ])("gives %s its own text", (_, httpStatus, body, text) => {
    const { status, stdout } = checkGrants([{ status: httpStatus, body }]);
    expect(status).toBe(1);
    expect(stdout).toBe(`::error::Staging grants check: public.tenant answered ${text}\n`);
  });

  it("fails with curl's exit code when there is no answer", () => {
    const { status, stdout } = checkGrants([6]);
    expect(status).toBe(1);
    expect(stdout).toContain("::error::");
    expect(stdout).toContain("curl exit code 6");
  });

  it.each([
    ["a new secret key as apikey only", SECRET_KEY, [`apikey: ${SECRET_KEY}`]],
    [
      "a legacy key also as the bearer token",
      LEGACY_KEY,
      [`apikey: ${LEGACY_KEY}`, `Authorization: Bearer ${LEGACY_KEY}`],
    ],
  ])("sends %s, and never shows it", (_, key, headers) => {
    const { stdout, calls } = checkGrants([OK, OK], key);
    expect(calls.map((call) => call.headers)).toEqual([headers, headers]);
    expect(stdout + calls.map((call) => call.args).join("")).not.toContain(key);
  });
});

describe("wait-for-vercel-preview.sh", () => {
  const SHA = "0123abc";
  const WEB = "host-issebya-web";

  function vercelStatus(state: string, description: string, project = WEB) {
    return {
      // Vercel writes an en dash.
      context: `Vercel \u2013 ${project}`,
      state,
      description,
      target_url: `https://vercel.com/acme/${project}/Dep1oyment`,
    };
  }
  const READY = vercelStatus("success", "Deployment has completed");

  /**
   * Runs the script with a fake `gh` that answers each call with the next list of statuses and
   * repeats the last one. `null` makes the call fail.
   */
  function wait(answers: (object[] | null)[], env: Record<string, string> = {}) {
    answers.forEach((statuses, index) => {
      if (statuses) {
        writeFileSync(join(dir, `answer-${index}.json`), JSON.stringify({ statuses }));
      }
    });
    const gh = join(dir, "gh");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
count="$(cat "${dir}/count" 2>/dev/null || echo 0)"
echo "$((count + 1))" > "${dir}/count"
echo "$*" > "${dir}/args"
index=$((count < ${answers.length} ? count : ${answers.length - 1}))
cat "${dir}/answer-$index.json" 2>/dev/null
`,
    );
    chmodSync(gh, 0o755);
    const result = runScript("wait-for-vercel-preview.sh", {
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "acme/repo",
      GH_TOKEN: "unused",
      HEAD_SHA: SHA,
      HEAD_BRANCH: "develop",
      VERCEL_PROJECT: WEB,
      WAIT_INTERVAL_SECONDS: "0",
      WAIT_TIMEOUT_SECONDS: "20",
      ...env,
    });
    return {
      ...result,
      calls: Number(readFileSync(join(dir, "count"), "utf8")),
      args: readFileSync(join(dir, "args"), "utf8"),
    };
  }

  it("waits for a pending preview and gives the branch URL", () => {
    const result = wait([[], [vercelStatus("pending", "Vercel is deploying your app")], [READY]]);
    expect(result.status).toBe(0);
    expect(result.calls).toBe(3);
    expect(result.args).toContain(`repos/acme/repo/commits/${SHA}/status`);
    expect(result.stdout).toContain("https://host-issebya-web-git-develop-acme.vercel.app");
    expect(result.output).toBe("url=https://host-issebya-web-git-develop-acme.vercel.app\n");
  });

  it("retries a failing GitHub call", () => {
    const result = wait([null, [READY]]);
    expect(result.status).toBe(0);
    expect(result.calls).toBe(2);
  });

  it.each([
    ["feat/Some_Thing", "feat-some-thing"],
    ["-fix//a--b.", "fix-a-b"],
  ])("turns the branch %s into %s", (branch, slug) => {
    expect(wait([[READY]], { HEAD_BRANCH: branch }).output).toBe(
      `url=https://host-issebya-web-git-${slug}-acme.vercel.app\n`,
    );
  });

  it("uses the branch URL for a commit that did not affect the app", () => {
    const { status, output } = wait([[vercelStatus("success", "Skipped - Not affected")]]);
    expect(status).toBe(0);
    expect(output).toBe("url=https://host-issebya-web-git-develop-acme.vercel.app\n");
  });

  it("fails when the ignored build step skipped the commit", () => {
    const { status, stdout, output } = wait([
      [vercelStatus("success", "Canceled by Ignored Build Step")],
    ]);
    expect(status).toBe(1);
    expect(stdout).toContain("No preview was built for this commit");
    expect(output).toBe("");
  });

  it.each(["failure", "error"])("fails with the dashboard link on the state %s", (state) => {
    const { status, stdout } = wait([[vercelStatus(state, "Deployment has failed")]]);
    expect(status).toBe(1);
    expect(stdout).toContain("::error::");
    expect(stdout).toContain(READY.target_url);
  });

  it("fails on a target_url it does not know", () => {
    const { status, stdout } = wait([[{ ...READY, target_url: "https://example.com/a/b/c" }]]);
    expect(status).toBe(1);
    expect(stdout).toContain("Unexpected target_url");
  });

  it("does not take the other project's status for the web one, and times out", () => {
    const agent = vercelStatus("success", "Deployment has completed", "host-issebya-agent");
    const { status, stdout, output } = wait([[agent]], { WAIT_TIMEOUT_SECONDS: "0" });
    expect(status).toBe(1);
    expect(stdout).toContain(`No Vercel preview of ${WEB} for ${SHA}`);
    expect(stdout).toContain("no Vercel status yet");
    expect(output).toBe("");
  });

  it("names the last state on a timeout", () => {
    const { status, stdout } = wait([[vercelStatus("pending", "Building")]], {
      WAIT_TIMEOUT_SECONDS: "0",
    });
    expect(status).toBe(1);
    expect(stdout).toContain("Last state: pending (Building)");
  });

  it("fails when Vercel would shorten the host name", () => {
    const { status, stdout } = wait([[READY]], { HEAD_BRANCH: "a".repeat(60) });
    expect(status).toBe(1);
    expect(stdout).toContain("longer than 63 characters");
  });
});

describe("staging-e2e.yml", () => {
  it("passes the flag of every required secret in all three jobs", () => {
    const list = /^SECRETS=\(\n([\s\S]*?)^\)/m.exec(
      readRepoFile("scripts/check-staging-secrets.sh"),
    );
    const required = (list?.[1] ?? "").trim().split(/\s+/);
    expect(required).toEqual(SECRETS);

    const workflow = readRepoFile(".github/workflows/staging-e2e.yml");
    for (const name of required) {
      const line = `HAS_${name}: \${{ secrets.${name} != '' }}`;
      expect(workflow.split(line).length - 1, name).toBe(3);
    }
  });

  it("checks the grants after the migrations and before the wait for Vercel", () => {
    const workflow = readRepoFile(".github/workflows/staging-e2e.yml");
    const job = workflow.slice(workflow.indexOf("needs: staging-migrate"));
    const beforeWait = job.slice(0, job.indexOf("bash scripts/wait-for-vercel-preview.sh"));
    const step = beforeWait
      .split("- name: ")
      .find((block) => block.includes("run: bash scripts/check-staging-grants.sh"));
    expect(step).toContain("if: steps.secrets.outputs.ready == 'true'");
  });

  it("gives the optional Stripe key to the tests, through turbo, and to the cleanup", () => {
    const workflow = readRepoFile(".github/workflows/staging-e2e.yml");
    const line = "STRIPE_SECRET_KEY: ${{ secrets.STAGING_STRIPE_SECRET_KEY }}";
    expect(workflow.split(line).length - 1).toBe(2);

    const turbo = JSON.parse(readRepoFile("turbo.json")) as {
      tasks: Record<string, { passThroughEnv?: string[] }>;
    };
    expect(turbo.tasks["web#e2e"]?.passThroughEnv).toContain("STRIPE_SECRET_KEY");
  });
});

describe("docs/staging.md", () => {
  const doc = readRepoFile("docs/staging.md");

  it.each(["apps/web/.env.example", "apps/guest-communication-agent/.env.example"])(
    "names every variable of %s",
    (path) => {
      const names = [...readRepoFile(path).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
        (match) => match[1],
      );
      expect(names).toContain("WEB_APP_URL");
      expect(names.filter((name) => !doc.includes(`\`${name}\``))).toEqual([]);
    },
  );

  it.each([
    "STAGING_STRIPE_SECRET_KEY",
    "/api/stripe/webhook?",
    "/api/stripe/connect-webhook?",
    "`checkout.session.completed`",
    "`checkout.session.expired`",
    "`customer.subscription.created`",
    "`customer.subscription.updated`",
    "`customer.subscription.deleted`",
    "`account.updated`",
  ])("has the Stripe step %s", (text) => {
    expect(doc).toContain(text);
  });

  it("has the section the grants check points at", () => {
    expect(doc).toMatch(/^### Default grants$/m);
    for (const grant of ["all on tables", "all on sequences", "execute on functions"]) {
      expect(doc).toContain(
        `alter default privileges for role postgres in schema public grant ${grant} to anon, authenticated, service_role;`,
      );
    }
  });

  it("names every online eval variable", () => {
    const config = readRepoFile("apps/guest-communication-agent/src/online-evals/config.ts");
    const names = [...new Set(config.match(/ONLINE_EVAL_[A-Z_]+/g))];
    expect(names).toHaveLength(7);
    expect(names.filter((name) => !doc.includes(`\`${name}\``))).toEqual([]);
  });
});
