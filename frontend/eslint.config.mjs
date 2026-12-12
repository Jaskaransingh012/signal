import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default [
  {
    ignores: [
      ".next*/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.mjs"],
    rules: { "no-undef": "off" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: { "no-undef": "off" }, // TypeScript checks the JavaScript and DOM globals.
  },
];
