import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * The API's and the worker's module graphs load under Node itself (#81).
 *
 * Vitest resolves imports through Vite, which lends a default export to a package that has
 * none. Node does not. web-push 4 became ESM-only with named exports, so
 * `import webpush from "web-push"` passed every test and the type-check, and the API refused to
 * start: `SyntaxError: The requested module 'web-push' does not provide an export named
 * 'default'`. No test that runs inside Vitest can see that class of failure; a child process
 * that loads the graph the way `node dist/server.js` does can.
 *
 * `src/app.ts` and `src/worker.ts` are the two graphs: both only define on import (the
 * worker starts only when it is the entry). `src/server.ts` and `src/cli.ts` run on import,
 * so they are not loaded here; everything they import beyond these two is small.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function loadUnderNode(entry: string): string {
  const code = `await import(${JSON.stringify(`./${entry}`)}); console.log("loaded");`;
  try {
    return execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      cwd: ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    const reason = stderr.split("\n").find((line) => /Error/.test(line)) ?? stderr;
    throw new Error(`${entry} does not load under Node: ${reason.trim()}`, { cause: error });
  }
}

describe("the entry graphs load under Node, outside Vitest's module interop", () => {
  it.each(["src/app.ts", "src/worker.ts"])(
    "%s loads",
    (entry) => {
      expect(loadUnderNode(entry)).toContain("loaded");
    },
    90_000,
  );
});
