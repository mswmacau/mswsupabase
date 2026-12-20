import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Third-party vendored OCR runtime bundles:
    "public/tesseract/**",
    // Local tool profiles, audit dumps, and upload temps:
    "MuseWorkspace_shared_sql-chrome-*/**",
    "_audit/**",
    ".workbuddy/**",
    ".tmp.driveupload/**",
  ]),
]);

export default eslintConfig;
