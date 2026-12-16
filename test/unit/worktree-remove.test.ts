import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `scripts/worktree/remove.sh` cleans up a worktree whose directory is gone
 * (#818).
 *
 * It used to refuse — "does not exist" — in the one state cleanup matters: a
 * directory deleted by hand leaves its databases and Redis container behind.
 * The script is run for real here, against a worktree number with no directory,
 * and the confirmation is DECLINED, so nothing destructive is reached: what is
 * asserted is that it gets as far as offering to clean up, rather than refusing
 * at the directory check.
 */
describe("remove.sh with the worktree directory already gone (#818)", () => {
  const parent = join(process.cwd(), "..");
  const absent = [1, 2, 3, 4, 5].find((n) => !existsSync(join(parent, `qc-wt${n}`)));

  it.skipIf(absent === undefined)(
    "lists what is left and asks, instead of refusing — and removes nothing when declined",
    () => {
      const run = spawnSync("bash", ["scripts/worktree/remove.sh", String(absent)], {
        input: "not-the-number\n",
        encoding: "utf8",
        timeout: 30_000,
      });
      const output = `${run.stdout}${run.stderr}`;
      expect(output).not.toContain("does not exist\n");
      expect(output).toContain("already gone");
      expect(output).toContain(`qc_wt${absent}_test`);
      // Declined: the one refusal it should give, and nothing removed.
      expect(output).toContain("not confirmed — nothing was removed");
      expect(output).not.toContain("==> dropping databases");
      expect(run.status).toBe(1);
    },
  );
});
