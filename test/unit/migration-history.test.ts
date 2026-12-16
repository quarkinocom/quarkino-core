import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertRebuildable,
  folderMigrations,
  historyMismatch,
  type AppliedMigration,
  type Migration,
} from "../setup/migration-history.js";

/**
 * When the test harness rebuilds a database, and which databases it may drop
 * (M73 T73.6). The rebuild itself, on real databases, is
 * `test/integration/test-database-rebuild.test.ts`.
 */

const folder: Migration[] = [
  { name: "20260101000000_first", checksum: "a1" },
  { name: "20260102000000_second", checksum: "b2" },
  { name: "20260103000000_third", checksum: "c3" },
];
const applied = (...rows: Migration[]): AppliedMigration[] =>
  rows.map((row) => ({ ...row, finished: true }));

describe("historyMismatch", () => {
  it("accepts no history, a prefix, and the whole folder", () => {
    expect(historyMismatch([], folder)).toBeNull();
    expect(historyMismatch(applied(folder[0]!), folder)).toBeNull();
    expect(historyMismatch(applied(...folder), folder)).toBeNull();
  });

  it("refuses a history the folder no longer holds: the squash", () => {
    const squashed = [{ name: "00000000000000_baseline", checksum: "z9" }];
    expect(historyMismatch(applied(...folder), squashed)).toBe(
      "it applied 3 migrations and the folder holds 1",
    );
    expect(historyMismatch(applied(folder[0]!), squashed)).toBe(
      "it applied 20260101000000_first, which the folder no longer holds",
    );
  });

  it("refuses a migration edited after it was applied, including a baseline that kept its name", () => {
    expect(historyMismatch(applied(folder[0]!, { ...folder[1]!, checksum: "old" }), folder)).toBe(
      "20260102000000_second changed after it was applied",
    );
    const baseline = { name: "00000000000000_baseline", checksum: "second-squash" };
    expect(historyMismatch(applied({ ...baseline, checksum: "first-squash" }), [baseline])).toBe(
      "00000000000000_baseline changed after it was applied",
    );
  });

  it("refuses a gap: a folder migration that sorts before one the database applied", () => {
    expect(historyMismatch(applied(folder[0]!, folder[2]!), folder)).toBe(
      "it lacks 20260102000000_second, which comes before 20260103000000_third in the folder",
    );
  });

  it("refuses a migration that failed and was never rolled back", () => {
    expect(
      historyMismatch([...applied(folder[0]!), { ...folder[1]!, finished: false }], folder),
    ).toBe("20260102000000_second failed and was never rolled back");
  });
});

describe("assertRebuildable: the only databases the harness drops", () => {
  it.each([
    "quarkino_core_test",
    "quarkino_core_test_tpl",
    "quarkino_core_test_w1",
    "quarkino_core_test_w12",
    "qc_wt1_test",
    "qc_wt3_test_tpl",
    "qc_wt3_test_w5",
    "qc_wt10_test",
  ])("accepts %s", (name) => {
    expect(() => assertRebuildable(name)).not.toThrow();
  });

  it.each([
    "quarkino_core",
    "quarkino_core_perf",
    "quarkino_shadow_diff",
    "qc_wt1",
    "postgres",
    "template1",
    "quarkino_core_test_squash_a",
    "quarkino_core_test_dbcheck",
    "quarkino_core_test_tpl_w1",
    "quarkino_core_test2",
    "xquarkino_core_test",
    "quarkino_core_test_w0",
    "qc_wt0_test",
  ])("refuses %s", (name) => {
    expect(() => assertRebuildable(name)).toThrow(`Refusing to drop "${name}"`);
  });
});

describe("folderMigrations", () => {
  const dir = mkdtempSync(join(tmpdir(), "qc-migration-history-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads each folder's migration.sql in name order, with Prisma's checksum", () => {
    for (const [name, sql] of [
      ["20260102000000_second", "CREATE TABLE b (id int);\n"],
      ["20260101000000_first", "CREATE TABLE a (id int);\n"],
    ]) {
      mkdirSync(join(dir, name!));
      writeFileSync(join(dir, name!, "migration.sql"), sql!);
    }
    mkdirSync(join(dir, "20260103000000_empty"));
    writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');

    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(folderMigrations(dir)).toEqual([
      { name: "20260101000000_first", checksum: sha("CREATE TABLE a (id int);\n") },
      { name: "20260102000000_second", checksum: sha("CREATE TABLE b (id int);\n") },
    ]);
  });
});
