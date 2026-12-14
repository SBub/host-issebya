import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const webRoot = fileURLToPath(new URL("../..", import.meta.url));
const eslint = new ESLint({ cwd: webRoot });

async function ruleIdsFor(code: string, filePath: string): Promise<(string | null)[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(webRoot, filePath) });
  return result?.messages.map((message) => message.ruleId) ?? [];
}

// lintText lints the given text under this path; the file on disk is neither read nor changed. It
// must be a real file: import/no-cycle (shared base config) crashes on a path that does not exist.
const SRC_FILE = "src/lib/safe-next.ts";

describe("absolute @/ imports in apps/web/src", () => {
  it("rejects a sibling relative import", async () => {
    const ids = await ruleIdsFor('import { isUuid } from "./uuid";\nisUuid("x");\n', SRC_FILE);
    expect(ids).toContain("no-restricted-imports");
  });

  it("rejects a parent relative import", async () => {
    const ids = await ruleIdsFor(
      'import { KbForm } from "../../kb-form";\nvoid KbForm;\n',
      SRC_FILE,
    );
    expect(ids).toContain("no-restricted-imports");
  });

  it("rejects a relative re-export", async () => {
    const ids = await ruleIdsFor('export { isUuid } from "./uuid";\n', SRC_FILE);
    expect(ids).toContain("no-restricted-imports");
  });

  it("rejects a relative dynamic import", async () => {
    const ids = await ruleIdsFor(
      'export async function f() {\n  return import("./uuid");\n}\n',
      SRC_FILE,
    );
    expect(ids).toContain("no-restricted-syntax");
  });

  it("accepts an @/ import", async () => {
    const ids = await ruleIdsFor('import { isUuid } from "@/lib/uuid";\nisUuid("x");\n', SRC_FILE);
    expect(ids).not.toContain("no-restricted-imports");
    expect(ids).not.toContain("no-restricted-syntax");
  });

  it("does not apply outside src/", async () => {
    const ids = await ruleIdsFor(
      'import { x } from "./sibling";\nvoid x;\n',
      "tests/integration/probe.ts",
    );
    expect(ids).not.toContain("no-restricted-imports");
  });
});
