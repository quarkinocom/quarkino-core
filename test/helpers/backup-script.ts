import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Runs a service's backup script as `sh` would, with the programs it calls replaced:
 * Postgres answers after `refusals` tries, and the script stops at its first long sleep.
 */
export function runBackupScript(command: readonly string[], refusals: number) {
  const dir = mkdtempSync(join(tmpdir(), "backup-script-"));
  const program = (name: string, body: string) =>
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  program(
    "pg_isready",
    `echo try >> "${dir}/tries"; [ "$(wc -l < "${dir}/tries")" -gt ${refusals} ]`,
  );
  program(
    "pg_dump",
    `[ "$(wc -l < "${dir}/tries")" -gt ${refusals} ] && touch "${dir}/scheduled.part"`,
  );
  // Five seconds is the wait for Postgres; anything longer ends the run.
  program("sleep", '[ "$1" = 5 ] || kill "$PPID"');
  const script = command.at(-1)!.replaceAll("$$", "$").replaceAll("/backups", dir);
  const run = spawnSync("sh", ["-c", script], {
    env: { PATH: `${dir}:/usr/bin:/bin`, BACKUP_EVERY_HOURS: "24", BACKUP_KEEP: "14" },
    encoding: "utf8",
    timeout: 20_000,
  });
  rmSync(dir, { recursive: true, force: true });
  return { out: run.stdout, err: run.stderr };
}
