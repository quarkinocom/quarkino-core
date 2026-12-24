import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { resetMediaStorage } from "../../src/lib/storage/s3-storage.js";

/**
 * Real files in a directory of this suite's own, for a suite that applies a
 * recipe with images: a placeholder image is stored when a recipe names it
 * (#192), and the test environment's bucket does not exist.
 *
 * Call it at the top of the file, before the suite's own `beforeAll`. Returns
 * where the files are.
 */
export function useLocalMedia(): { root: string } {
  const root = mkdtempSync(join(tmpdir(), "quarkino-media-"));
  const before = {
    MEDIA_STORAGE_MODE: process.env.MEDIA_STORAGE_MODE,
    MEDIA_LOCAL_ROOT: process.env.MEDIA_LOCAL_ROOT,
  };
  beforeAll(() => {
    process.env.MEDIA_STORAGE_MODE = "in_process";
    process.env.MEDIA_LOCAL_ROOT = root;
    resetMediaStorage();
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetMediaStorage();
    rmSync(root, { recursive: true, force: true });
  });
  return { root };
}
