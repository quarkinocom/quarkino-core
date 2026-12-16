import { describe, expect, it, vi } from "vitest";
import { INSTALL_TIME_VARIABLES, scrubInstallTimeVariables } from "../setup/hermetic-env.js";

/**
 * A developer's `.env` cannot narrow the suite (M70 T70.3 AC6).
 *
 * `vitest.config.ts` loads `.env` and forks workers that inherit the whole
 * environment. A `QUARKINO_MODULES=content` left there from trying a
 * content-only instance would otherwise shrink every `buildApp()` in the suite.
 */

describe("the install-time variables are kept out of the suite", () => {
  it("are absent inside a test, whatever the developer's .env holds", () => {
    for (const key of INSTALL_TIME_VARIABLES) expect(process.env[key], key).toBeUndefined();
  });

  it("are removed by the scrub, and nothing else is", () => {
    const env: NodeJS.ProcessEnv = { QUARKINO_MODULES: "content", DATABASE_URL: "postgres://x" };
    expect(scrubInstallTimeVariables(env)).toEqual(["QUARKINO_MODULES"]);
    expect(env).toEqual({ DATABASE_URL: "postgres://x" });
    expect(scrubInstallTimeVariables(env)).toEqual([]);
  });

  it("are removed by evaluating vitest.config.ts itself — the scrub is wired, not only written", async () => {
    // Planted as `.env` would plant it, before the config runs. A fresh import
    // (after `resetModules`) evaluates the config's top level in this process,
    // as the runner does before it forks a worker.
    process.env.QUARKINO_MODULES = "content";
    try {
      vi.resetModules();
      await import("../../vitest.config.js");
      expect(process.env.QUARKINO_MODULES).toBeUndefined();
    } finally {
      delete process.env.QUARKINO_MODULES;
    }
  });
});
