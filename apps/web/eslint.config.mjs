import nextConfig from "eslint-config-next";
import { securityAndFormatConfig } from "../../eslint.config.base.mjs";

const RELATIVE_IMPORT_MESSAGE =
  "Use the @/ alias (apps/web/tsconfig.json) instead of a relative import.";

// Absolute @/ imports only, so deep relative paths never creep back in. Scoped to src/: tests/
// and scripts/ import their own siblings, which the @/ alias (src/ only) cannot reach.
const absoluteImportsConfig = {
  files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
  rules: {
    "no-restricted-imports": [
      "error",
      { patterns: [{ regex: "^\\.{1,2}(/|$)", message: RELATIVE_IMPORT_MESSAGE }] },
    ],
    "no-restricted-syntax": [
      "error",
      {
        selector: "ImportExpression[source.value=/^\\.{1,2}(\\/|$)/]",
        message: RELATIVE_IMPORT_MESSAGE,
      },
    ],
  },
};

// Playwright's output holds bundled JavaScript, and ESLint does not read .gitignore.
const playwrightOutputConfig = { ignores: ["playwright-report/**", "test-results/**"] };

const eslintConfig = [
  ...nextConfig,
  ...securityAndFormatConfig,
  absoluteImportsConfig,
  playwrightOutputConfig,
];

export default eslintConfig;
