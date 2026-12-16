import { open, stat } from "node:fs/promises";

/**
 * The backup an upgrade with pending migrations must have (D-005 §6, M74
 * T74.7): the file an operator names with `--backup-file`. The CLI never runs
 * `pg_dump` (the image has no Postgres client); the compose bundle's `backup`
 * service does (T74.9). What is checked is what can be checked without
 * restoring it: there, not empty, a custom-format dump by its header, and
 * taken after the instance last changed shape.
 */

/** The first bytes of a `pg_dump -Fc` archive. */
const CUSTOM_FORMAT = Buffer.from("PGDMP");

export type BackupVerdict = { ok: true; message: string } | { ok: false; message: string };

export async function checkBackupFile(
  path: string,
  /** The last recorded upgrade or, with none, the install; null when neither is recorded. */
  notBefore: { at: Date; what: string } | null,
): Promise<BackupVerdict> {
  let info;
  try {
    info = await stat(path);
  } catch {
    return { ok: false, message: `${path}: there is no file there` };
  }
  if (!info.isFile()) return { ok: false, message: `${path}: not a file` };
  if (info.size === 0) return { ok: false, message: `${path}: the file is empty` };
  const head = Buffer.alloc(CUSTOM_FORMAT.length);
  const file = await open(path, "r");
  try {
    await file.read(head, 0, head.length, 0);
  } finally {
    await file.close();
  }
  if (!head.equals(CUSTOM_FORMAT)) {
    return {
      ok: false,
      message: `${path}: not a custom-format pg_dump archive (it does not start with PGDMP)`,
    };
  }
  if (notBefore && info.mtime <= notBefore.at) {
    return {
      ok: false,
      message:
        `${path}: written ${info.mtime.toISOString()}, before the ${notBefore.what} on ` +
        `${notBefore.at.toISOString()}`,
    };
  }
  return { ok: true, message: `${path}: a custom-format dump, ${info.size} bytes` };
}
