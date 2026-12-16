import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkBackupFile } from "../../src/cli/preflight/backup.js";

/** The backup an upgrade with pending migrations names (M74 T74.7 AC7). */

const scratch = mkdtempSync(join(tmpdir(), "preflight-backup-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const INSTALLED = { at: new Date("2026-09-01T00:00:00Z"), what: "install" };

function dump(name: string, body: string | Buffer, written = new Date("2026-09-20T00:00:00Z")) {
  const path = join(scratch, name);
  writeFileSync(path, body);
  utimesSync(path, written, written);
  return path;
}

describe("--backup-file (AC7)", () => {
  it("accepts a custom-format dump taken after the install", async () => {
    const path = dump("good.dump", Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(64, 1)]));
    expect(await checkBackupFile(path, INSTALLED)).toEqual({
      ok: true,
      message: `${path}: a custom-format dump, 69 bytes`,
    });
  });

  it.each([
    ["missing", () => join(scratch, "not-here.dump"), "there is no file there"],
    [
      "a directory",
      () => (mkdirSync(join(scratch, "a-dir"), { recursive: true }), join(scratch, "a-dir")),
      "not a file",
    ],
    ["empty", () => dump("empty.dump", ""), "the file is empty"],
    [
      "a plain SQL dump",
      () => dump("plain.sql", "-- PostgreSQL database dump\n"),
      "not a custom-format pg_dump archive (it does not start with PGDMP)",
    ],
    [
      "older than the install",
      () => dump("old.dump", "PGDMP and the rest", new Date("2026-08-01T00:00:00Z")),
      "written 2026-08-01T00:00:00.000Z, before the install on 2026-09-01T00:00:00.000Z",
    ],
  ])("refuses one that is %s, naming why", async (_name, make, words) => {
    const path = make();
    const verdict = await checkBackupFile(path, INSTALLED);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toBe(`${path}: ${words}`);
  });

  it("has no date to hold a dump to when nothing is recorded", async () => {
    const path = dump("undated.dump", "PGDMP", new Date("2000-01-01T00:00:00Z"));
    expect((await checkBackupFile(path, null)).ok).toBe(true);
  });
});
