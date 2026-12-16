import { runCli, type CliContext } from "../../src/cli/run.js";

/**
 * `quarkino <argv>` run in this process, its output kept (M74 T74.6): the
 * lines of stdout, of stderr, and of both in the order they were written.
 *
 * `migrate` and `preflight` default to false here, unlike the CLI: the
 * suite's databases are migrated already and its environment is the test
 * runner's, and a test that means to migrate, or to be checked, says so.
 */
export async function cli(argv: readonly string[], context: Partial<CliContext> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const both: string[] = [];
  const code = await runCli(argv, {
    streams: {
      stdout: (text) => {
        stdout.push(text);
        both.push(text);
      },
      stderr: (text) => {
        stderr.push(text);
        both.push(text);
      },
    },
    env: context.env ?? process.env,
    cwd: context.cwd ?? process.cwd(),
    migrate: context.migrate ?? false,
    preflight: context.preflight ?? false,
    ...(context.client ? { client: context.client } : {}),
    ...(context.modules !== undefined ? { modules: context.modules } : {}),
    ...(context.migrations !== undefined ? { migrations: context.migrations } : {}),
  });
  const lines = (chunks: string[]) =>
    chunks
      .join("")
      .split("\n")
      .filter((line) => line !== "");
  return {
    code,
    stdout: lines(stdout),
    stderr: lines(stderr),
    lines: lines(both),
    /** Under `--json`: stdout, parsed. */
    json: () => JSON.parse(stdout.join("")) as Record<string, unknown>,
  };
}
