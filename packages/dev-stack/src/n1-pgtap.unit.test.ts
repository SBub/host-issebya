import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs the real script on TAP text in the shape `supabase test db --debug` prints.
const SCRIPT = fileURLToPath(new URL("../../../scripts/check-n1-pgtap.sh", import.meta.url));
const REAL_LIST = fileURLToPath(
  new URL("../../../supabase/tests/n1-known-schema-checks.txt", import.meta.url),
);

const ALLOWLIST = "only these two functions (unit_local_today since #165, the helpers since #210)";
const LIST = `# A comment\n\n${ALLOWLIST} -- Exact allowlist, 100% shape.\n`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "n1-pgtap-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface TestFile {
  name: string;
  /** Assertion lines without their number: "ok - text" or "not ok - text". */
  lines: string[];
  aborted?: boolean;
}

function tap(files: TestFile[], tests?: number): string {
  const body = files.flatMap(({ name, lines, aborted }) => [
    `/work/supabase/tests/${name}.test.sql .. `,
    `1..${lines.length + (aborted ? 1 : 0)}`,
    ...lines.flatMap((line, index) => {
      const numbered = line.replace(/^(not )?ok/, `$& ${index + 1}`);
      return line.startsWith("not ")
        ? [numbered, `# Failed test ${index + 1}: "${line.slice("not ok - ".length)}"`]
        : [numbered];
    }),
    ...(aborted ? ["Dubious, test returned 3 (wstat 768, 0x300)"] : ["ok"]),
  ]);
  const count = files.reduce((sum, { lines }) => sum + lines.length, 0);
  const report = files
    .filter(({ aborted }) => aborted)
    .flatMap(({ name }) => [
      `/work/supabase/tests/${name}.test.sql (Wstat: 768 (exited 3) Tests: 1 Failed: 0)`,
      "  Non-zero exit status: 3",
      "  Parse errors: Bad plan.  You planned 2 tests but ran 1.",
    ]);
  return [
    ...body,
    "",
    "Test Summary Report",
    "-------------------",
    ...report,
    `Files=${files.length}, Tests=${tests ?? count},  9 wallclock secs`,
    "",
  ].join("\n");
}

function check(output: string, status: number | string, list = LIST) {
  const tapFile = join(dir, "main.tap");
  const listFile = join(dir, "known.txt");
  writeFileSync(tapFile, output);
  writeFileSync(listFile, list);
  const result = spawnSync("bash", [SCRIPT, tapFile, String(status), listFile], {
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  const lines = result.stdout.split("\n");
  return {
    status: result.status,
    stdout: result.stdout,
    warnings: lines.filter((line) => line.startsWith("::warning::")),
    errors: lines.filter((line) => line.startsWith("::error::")),
    notices: lines.filter((line) => line.startsWith("::notice::")),
  };
}

const listedFailure: TestFile = { name: "expiry", lines: ["ok - a", `not ok - ${ALLOWLIST}`] };

describe("check-n1-pgtap.sh", () => {
  it("succeeds without a warning when everything passes", () => {
    const result = check(tap([{ name: "a", lines: ["ok - one", "ok - two"] }]), 0, "");
    expect(result).toMatchObject({ status: 0, warnings: [], errors: [], notices: [] });
    expect(result.stdout).toContain("2 assertions, 0 failed");
  });

  it("fails on an unlisted failure and names its file and description", () => {
    const result = check(tap([{ name: "a", lines: ["ok - one", "not ok - two"] }]), 1);
    expect(result.status).toBe(1);
    expect(result.errors).toEqual(["::error::a.test.sql: two"]);
  });

  it("warns with the reason for a listed failure, once per file", () => {
    const result = check(tap([listedFailure, { ...listedFailure, name: "payment" }]), 1);
    expect(result).toMatchObject({ status: 0, errors: [], notices: [] });
    expect(result.warnings).toEqual([
      `::warning::expiry.test.sql: ${ALLOWLIST} (Exact allowlist, 100%25 shape.)`,
      `::warning::payment.test.sql: ${ALLOWLIST} (Exact allowlist, 100%25 shape.)`,
    ]);
  });

  it("warns for a [schema] failure only when the description starts with it", () => {
    const start = check(tap([{ name: "a", lines: ["not ok - [schema] exact list"] }]), 1);
    expect(start).toMatchObject({ status: 0, errors: [] });
    expect(start.warnings).toHaveLength(1);
    expect(start.warnings[0]).toContain("a.test.sql: [schema] exact list");

    const middle = check(tap([{ name: "a", lines: ["not ok - the [schema] list"] }]), 1);
    expect(middle).toMatchObject({ status: 1, warnings: [] });
  });

  it("still fails when an unlisted failure stands next to a listed one", () => {
    const result = check(tap([listedFailure, { name: "b", lines: ["not ok - real"] }]), 1);
    expect(result.status).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.errors).toEqual(["::error::b.test.sql: real"]);
  });

  it("matches the whole description, not its start", () => {
    const result = check(tap([{ name: "a", lines: [`not ok - ${ALLOWLIST} and more`] }]), 1);
    expect(result).toMatchObject({ status: 1, warnings: [] });
  });

  it("does not count a TODO or SKIP assertion as a failure", () => {
    const lines = ["not ok - later # TODO not built", "ok - other # SKIP no data"];
    expect(check(tap([{ name: "a", lines }]), 0, "")).toMatchObject({ status: 0, errors: [] });
  });

  it("says that the line of a passing or missing description can be removed", () => {
    const list = "one -- Shape.\ngone -- Shape.\n";
    const result = check(tap([{ name: "a", lines: ["ok - one"] }]), 0, list);
    expect(result).toMatchObject({ status: 0, warnings: [], errors: [] });
    expect(result.notices).toHaveLength(2);
    expect(result.notices[0]).toMatch(/passes now.*can be removed: one$/);
    expect(result.notices[1]).toMatch(/no longer in the tests of main.*can be removed: gone$/);
  });

  it("fails when a file aborted, even if every failing assertion is listed", () => {
    const aborted: TestFile = { name: "broken", lines: ["ok - one"], aborted: true };
    const result = check(tap([listedFailure, aborted]), 1);
    expect(result.status).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.errors).toEqual([expect.stringContaining("did not finish: broken.test.sql")]);
  });

  it("fails when the output does not prove that every test ran", () => {
    const passing: TestFile[] = [{ name: "a", lines: ["ok - one"] }];
    expect(check(tap(passing), 1).errors[0]).toContain("no failing assertion was found");
    expect(check(tap(passing).replace(/^Files=.*$/m, ""), 0).errors[0]).toContain("no Files=N");
    expect(check(tap(passing, 2), 0).errors[0]).toContain("counted 2 tests");
    expect(check(tap([]), 0).errors[0]).toContain("No pgTAP test ran");
    expect(check("", 0).status).toBe(1);
    expect(check(tap(passing), 1).status).toBe(1);
    expect(check(tap(passing, 2), 0).status).toBe(1);
  });

  it("refuses a list line without a reason, a duplicate and a status that is no number", () => {
    const output = tap([{ name: "a", lines: ["not ok - one"] }]);
    expect(check(output, 1, "one\n").status).not.toBe(0);
    expect(check(output, 1, "one -- \n").status).not.toBe(0);
    expect(check(output, 1, "one -- Shape.\none -- Shape.\n").status).not.toBe(0);
    expect(check(output, "", "one -- Shape.\n").status).toBe(2);
  });

  it("fails on every failure when the list is empty", () => {
    expect(check(tap([listedFailure]), 1, "")).toMatchObject({ status: 1, warnings: [] });
  });

  it("accepts the repository's own list", () => {
    const list = readFileSync(REAL_LIST, "utf8");
    const descriptions = list
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => line.split(" -- ")[0]);
    const lines = ["ok - one", ...descriptions.map((description) => `not ok - ${description}`)];
    const result = check(tap([{ name: "a", lines }]), descriptions.length > 0 ? 1 : 0, list);
    expect(result).toMatchObject({ status: 0, errors: [], notices: [] });
    expect(result.warnings).toHaveLength(descriptions.length);
  });
});
