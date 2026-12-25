import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scriptPath = (name: string) =>
  fileURLToPath(new URL(`../../../scripts/${name}`, import.meta.url));

function runScript(name: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const { status, stdout } = spawnSync("bash", [scriptPath(name), ...args], {
    encoding: "utf8",
    env,
  });
  return { status, stdout };
}

describe("check-prod-migrations.sh", () => {
  const V1 = "20260101000000";
  const V2 = "20260102000000";
  const V3 = "20260103000000";
  const V4 = "20260104000000";

  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "prod-migrations-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes a tree with one migration file per version; the value is the file's SQL. */
  function writeTree(name: string, files: Record<string, string>): string {
    const migrations = join(dir, name, "supabase", "migrations");
    mkdirSync(migrations, { recursive: true });
    for (const [version, sql] of Object.entries(files)) {
      writeFileSync(join(migrations, `${version}_change.sql`), sql);
    }
    return join(dir, name);
  }

  function check(input: {
    pr: Record<string, string>;
    main: Record<string, string>;
    prod: string[];
    json?: string;
  }) {
    const list = join(dir, "list.json");
    // The CLI also lists local-only versions, with an empty `remote`.
    const migrations = [
      ...input.prod.map((version) => ({ local: version, remote: version, time: "" })),
      { local: V4, remote: "", time: "" },
    ];
    writeFileSync(list, input.json ?? JSON.stringify({ migrations, message: "" }));
    return runScript("check-prod-migrations.sh", [
      writeTree("pr", input.pr),
      writeTree("main", input.main),
      list,
    ]);
  }

  const rowOf = (stdout: string, version: string) =>
    stdout.split("\n").find((line) => line.startsWith(version)) ?? "";

  it("passes a new migration when production equals main", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V2]: "b" },
      main: { [V1]: "a" },
      prod: [V1],
    });
    expect(status).toBe(0);
    expect(rowOf(stdout, V2)).toMatch(/yes\s+no\s+new in this pull request$/);
    expect(stdout).not.toContain("::warning::");
  });

  it("passes when nothing differs", () => {
    const { status, stdout } = check({ pr: { [V1]: "a" }, main: { [V1]: "a" }, prod: [V1] });
    expect(status).toBe(0);
    expect(rowOf(stdout, V1)).toMatch(/yes\s+yes\s*$/);
  });

  it("fails when production has a version with no file", () => {
    const { status, stdout } = check({ pr: { [V1]: "a" }, main: { [V1]: "a" }, prod: [V1, V2] });
    expect(status).toBe(1);
    expect(rowOf(stdout, V2)).toContain("FAIL: in production, no file");
  });

  it("fails when a migration on main is missing from production", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V2]: "b", [V3]: "c" },
      main: { [V1]: "a", [V2]: "b" },
      prod: [V1],
    });
    expect(status).toBe(1);
    expect(rowOf(stdout, V2)).toContain("FAIL: on main, missing from production");
  });

  it("passes when the pull request changes the earliest missing migration", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V2]: "b fixed", [V3]: "c" },
      main: { [V1]: "a", [V2]: "b", [V3]: "c" },
      prod: [V1],
    });
    expect(status).toBe(0);
    expect(rowOf(stdout, V2)).toContain("repaired by this pull request");
    expect(rowOf(stdout, V3)).toContain("repaired by this pull request");
  });

  it("passes when the pull request replaces the missing migration with a newer one", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V3]: "b fixed" },
      main: { [V1]: "a", [V2]: "b" },
      prod: [V1],
    });
    expect(status).toBe(0);
    expect(rowOf(stdout, V2)).toContain("repaired by this pull request");
    expect(rowOf(stdout, V3)).toContain("new in this pull request");
  });

  it("fails when only a later missing migration is changed", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V2]: "b", [V3]: "c fixed" },
      main: { [V1]: "a", [V2]: "b", [V3]: "c" },
      prod: [V1],
    });
    expect(status).toBe(1);
    expect(rowOf(stdout, V2)).toContain("FAIL");
    expect(rowOf(stdout, V3)).toContain("FAIL");
  });

  it("warns about a new migration older than production's last one", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a", [V2]: "b", [V3]: "c" },
      main: { [V1]: "a", [V3]: "c" },
      prod: [V1, V3],
    });
    expect(status).toBe(0);
    expect(stdout).toContain(`::warning::Migration ${V2} is older`);
  });

  it("fails on unexpected CLI output", () => {
    const { status, stdout } = check({
      pr: { [V1]: "a" },
      main: { [V1]: "a" },
      prod: [],
      json: "{}",
    });
    expect(status).toBe(1);
    expect(stdout).toContain("Unexpected output of supabase migration list");
  });

  it("fails when the production history is empty but main has migrations", () => {
    const { status, stdout } = check({ pr: { [V1]: "a" }, main: { [V1]: "a" }, prod: [] });
    expect(status).toBe(1);
    expect(rowOf(stdout, V1)).toContain("FAIL: on main, missing from production");
  });
});

describe("mask-db-url.sh", () => {
  const mask = (url: string) =>
    runScript("mask-db-url.sh", [], { ...process.env, SUPABASE_DB_URL: url });

  it("masks the password (encoded and decoded), the user, the ref and the host, and prints nothing else", () => {
    // Made-up URL. The runner decodes %25 in command values, so a literal % is escaped.
    const { status, stdout } = mask("postgresql://postgres.ref:p%40s@db.example.com:5432/postgres");
    expect(status).toBe(0);
    expect(stdout.trimEnd().split("\n")).toEqual([
      "::add-mask::p%2540s",
      "::add-mask::p@s",
      "::add-mask::postgres.ref",
      "::add-mask::ref",
      "::add-mask::db.example.com",
    ]);
  });

  describe("with a variable name", () => {
    const maskNamed = (name: string, url: string) =>
      runScript("mask-db-url.sh", [name], {
        ...process.env,
        SUPABASE_DB_URL: "",
        STAGING_SUPABASE_DB_URL: url,
      });

    it("masks the same parts of the staging URL", () => {
      const { status, stdout } = maskNamed(
        "STAGING_SUPABASE_DB_URL",
        "postgresql://postgres.ref:p%40s@db.example.com:5432/postgres",
      );
      expect(status).toBe(0);
      expect(stdout.trimEnd().split("\n")).toEqual([
        "::add-mask::p%2540s",
        "::add-mask::p@s",
        "::add-mask::postgres.ref",
        "::add-mask::ref",
        "::add-mask::db.example.com",
      ]);
    });

    it("names the staging secret when it is empty", () => {
      const { status, stdout } = maskNamed("STAGING_SUPABASE_DB_URL", "");
      expect(status).toBe(1);
      expect(stdout).toContain("The STAGING_SUPABASE_DB_URL secret is empty");
    });

    it("refuses any other name", () => {
      const { status, stdout } = maskNamed("PATH", "");
      expect(status).toBe(1);
      expect(stdout).toContain("unknown variable name");
      expect(stdout).not.toContain("::add-mask::");
    });
  });

  it("fails when the secret is empty", () => {
    const { status, stdout } = mask("");
    expect(status).toBe(1);
    expect(stdout).toContain("SUPABASE_DB_URL secret is empty");
  });
});
