// Report-only ESLint config behind `codequality`. The one rule measures every
// function and reports its numbers; nothing here is meant to fail a build. Keep
// it out of `npm run lint`, CI gates and the editor.
import tseslint from "typescript-eslint";
import functionMetrics from "./function-metrics.mjs";

export default [
  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: ["**/*.{spec,test}.{ts,tsx}", "**/*.d.ts", "**/node_modules/**", "**/dist/**"],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
    plugins: { codequality: { rules: { "function-metrics": functionMetrics } } },
    rules: { "codequality/function-metrics": "warn" },
  },
];
