import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs the real scripts, the real squawk binary and the real .squawk.toml.
const SCRIPTS = fileURLToPath(new URL("../../../scripts/", import.meta.url));
const TIMEOUT_MS = 60_000;

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "migration-lint-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// The pre-push hook sets GIT_* variables, which would point git at this repository.
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
}

function run(command: string, args: string[], cwd = dir) {
  const result = spawnSync(command, args, { cwd, env: cleanEnv(), encoding: "utf8" });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    output: result.stdout + result.stderr,
  };
}

function write(path: string, content: string): string {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function lint(files: Record<string, string>) {
  const paths = Object.entries(files).map(([name, sql]) => write(`${name}.sql`, `${sql}\n`));
  return run("bash", [join(SCRIPTS, "lint-migrations.sh"), ...paths]);
}

describe("lint-migrations.sh", () => {
  it(
    "fails and names the rule for each dangerous pattern",
    () => {
      const cases: Record<string, { sql: string; rule: string }> = {
        drop_column: { sql: "alter table public.t drop column c;", rule: "ban-drop-column" },
        drop_table: { sql: "drop table public.t;", rule: "ban-drop-table" },
        drop_function: { sql: "drop function public.f(uuid);", rule: "ban-drop-function" },
        rename_column: {
          sql: "alter table public.t rename column a to b;",
          rule: "renaming-column",
        },
        rename_table: { sql: "alter table public.t rename to u;", rule: "renaming-table" },
        column_type: {
          sql: "alter table public.t alter column c type bigint;",
          rule: "changing-column-type",
        },
        set_not_null: {
          sql: "alter table public.t alter column c set not null;",
          rule: "adding-not-nullable-field",
        },
        volatile_default: {
          sql: "alter table public.t add column c uuid default gen_random_uuid();",
          rule: "adding-field-with-default",
        },
        required_column: {
          sql: "alter table public.t add column c text not null;",
          rule: "adding-required-field",
        },
      };

      const { status, output } = lint(
        Object.fromEntries(Object.entries(cases).map(([name, { sql }]) => [name, sql])),
      );

      expect(status).toBe(1);
      const lines = output.split("\n");
      for (const [name, { rule }] of Object.entries(cases)) {
        const reported = lines.some((line, index) =>
          line.includes(`${name}.sql`)
            ? lines
                .slice(index - 1, index + 1)
                .join()
                .includes(rule)
            : false,
        );
        expect(reported, `${name}.sql should report ${rule}\n${output}`).toBe(true);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "passes compatible migrations and an ignored drop that names its release",
    () => {
      const { status, output } = lint({
        nullable_column: "alter table public.t add column c text;",
        constant_default: "alter table public.t add column c boolean not null default false;",
        new_table: [
          "create table public.n (id uuid primary key, t_id uuid references public.t (id));",
          "create index n_t_id_idx on public.n (t_id);",
        ].join("\n"),
        plain_index: "create index t_c_idx on public.t (c);",
        widened_check: [
          "alter table public.t drop constraint t_kind_check;",
          "alter table public.t add constraint t_kind_check check (kind in ('a', 'b', 'c'));",
        ].join("\n"),
        ignored_drop: [
          "-- squawk-ignore ban-drop-column -- unused since v0.3.0",
          "alter table public.t drop column c;",
        ].join("\n"),
      });
      expect(status, output).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "fails an ignore comment without a release and a file-wide ignore",
    () => {
      const { status, output } = lint({
        no_release: [
          "-- squawk-ignore ban-drop-column -- not used any more",
          "alter table public.t drop column c;",
        ].join("\n"),
        whole_file: [
          "-- squawk-ignore-file ban-drop-column -- unused since v0.3.0",
          "alter table public.t drop column c;",
        ].join("\n"),
      });
      expect(status).toBe(1);
      expect(output).toMatch(/no_release\.sql:1: .*names no release/);
      expect(output).toMatch(/whole_file\.sql:1: squawk-ignore-file is not allowed/);
      expect(output).toContain("-- squawk-ignore ban-drop-column -- unused since v0.3.0");
    },
    TIMEOUT_MS,
  );
});

describe("list-new-migrations.sh", () => {
  function git(...args: string[]) {
    const result = run("git", [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@test.local",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ]);
    if (result.status !== 0) throw new Error(result.output);
    return result.stdout.trim();
  }

  function list(base: string) {
    return run("bash", [join(SCRIPTS, "list-new-migrations.sh"), base]);
  }

  let base: string;

  beforeEach(() => {
    git("init", "-q");
    write("supabase/migrations/1_old.sql", "select 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    base = git("rev-parse", "HEAD");
  });

  it("lists added and untracked migrations only", () => {
    write("supabase/migrations/1_old.sql", "select 2;\n");
    write("supabase/migrations/2_added.sql", "select 1;\n");
    write("supabase/tests/new.test.sql", "select 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "change");
    write("supabase/migrations/3_untracked.sql", "select 1;\n");

    const { status, stdout } = list(base);
    expect(status).toBe(0);
    expect(stdout).toBe("supabase/migrations/2_added.sql\nsupabase/migrations/3_untracked.sql\n");
  });

  it("prints nothing when no migration is new", () => {
    expect(list(base)).toMatchObject({ status: 0, stdout: "" });
  });

  it("fails on an unknown base instead of printing an empty list", () => {
    const { status, output } = list("no-such-branch");
    expect(status).not.toBe(0);
    expect(output).toContain("no-such-branch");
  });
});
