// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier";

export default tseslint.config(
  {
    // `.claude/**` is never committed, and it is where a parallel session's git
    // worktree lands — a whole second copy of this repository. Linting it gives
    // thirteen thousand parse errors about two competing tsconfig roots and
    // breaks the gate for everyone. Ignored structurally rather than by
    // remembering to delete the directory.
    ignores: ["dist/**", "node_modules/**", "src/generated/**", "coverage/**", ".claude/**"],
  },
  eslint.configs.recommended,

  // Type-checked linting only applies to app source under src/, which is
  // the part covered by tsconfig.json. Test files are excluded here and
  // linted (non type-checked) by the block below, since they live outside
  // the build tsconfig.
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-floating-promises": "error",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },

  // Root-level config files (eslint.config.js, prisma.config.ts), the dummy
  // generator's factories and the test suite live outside the source rootDir /
  // build tsconfig, so they only get base (non type-checked) linting.
  {
    files: [
      "*.config.js",
      "*.config.ts",
      // Every folder of TypeScript is listed, not only its entry point: a file
      // eslint has no config for is a warning, which `--max-warnings=0` turns
      // into a failure, so a branch touching one failed `check:changed` on a
      // file the linter had never been asked to read. The legacy seed's folder
      // did exactly that until it was listed (it was deleted in M71 T71.12).
      "prisma/factories/**/*.ts",
      "scripts/**/*.ts",
      "test/**/*.ts",
      "src/**/*.test.ts",
    ],
    extends: [...tseslint.configs.recommended],
    rules: {
      // The `_name` convention for a deliberately unused argument is the house
      // rule everywhere else (see the src block above); it was simply never
      // repeated here, so a mock declared with typed-but-unused parameters —
      // the only way to give `vi.fn` a non-empty `mock.calls` tuple — was an
      // error in test files and fine everywhere else.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },

  // Standalone Node scripts (the project MCP server under tools/, dev scripts
  // under scripts/) run outside the app build as plain ESM and rely on Node
  // globals like `process`.
  {
    files: ["tools/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        // Node 18+ web globals used by the GitLab issue-tracking scripts.
        fetch: "readonly",
        AbortSignal: "readonly",
      },
    },
  },

  eslintConfigPrettier,
);
