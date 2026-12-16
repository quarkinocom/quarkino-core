import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Where `src/lib/logger.ts` writes (M74 T74.10): stdout for the worker, as
 * ever, and stderr in the `quarkino` command, whose stdout is its answer.
 * Each case is a process of its own, because the stream is chosen when the
 * logger is built, and a test runner's stdout is not the one that matters.
 */

const LOGGER = join(import.meta.dirname, "../../src/lib/logger.ts");

function logOnce(env: Record<string, string>) {
  const ran = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `const { logger } = await import(${JSON.stringify(LOGGER)}); logger.info("where does this go");`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, LOG_LEVEL: "info", QUARKINO_LOG_TO: "", ...env },
    },
  );
  expect(ran.status, ran.stderr).toBe(0);
  return { stdout: ran.stdout, stderr: ran.stderr };
}

describe("the logger's stream", () => {
  it("is stdout in production, for the worker, as before", () => {
    const ran = logOnce({ NODE_ENV: "production" });
    expect(JSON.parse(ran.stdout)).toMatchObject({ level: 30, msg: "where does this go" });
    expect(ran.stderr).not.toContain("where does this go");
  });

  it("is stderr in production when the command says so", () => {
    const ran = logOnce({ NODE_ENV: "production", QUARKINO_LOG_TO: "stderr" });
    expect(ran.stdout).toBe("");
    expect(JSON.parse(ran.stderr)).toMatchObject({ level: 30, msg: "where does this go" });
  });

  it("is stderr when pretty-printed too", () => {
    const ran = logOnce({ NODE_ENV: "development", QUARKINO_LOG_TO: "stderr" });
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toContain("where does this go");
  });
});
