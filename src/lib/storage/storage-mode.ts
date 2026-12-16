/**
 * Which upload shape this instance runs — the ONE place that decides (M60
 * T60.7, #50).
 *
 * ## The two shapes, and why the flag is deployment and not preference
 *
 * `direct` mints a grant a browser posts straight to object storage; the bytes
 * never traverse this process. `in_process` mints a grant against THIS server,
 * which enforces the same signed conditions itself and writes the object to
 * disk. The second is not a fallback: this is a white-label product that must
 * install on one box with no bucket, and #50's own words are that a fallback
 * which only exists in configuration is a fallback that does not exist.
 *
 * It is an environment variable rather than a `Setting` because it is a fact
 * about the machine — whether a bucket exists and is reachable from a visitor's
 * browser. An operator toggling it in the dashboard would be claiming
 * infrastructure into existence, and the failure would arrive later, on
 * somebody else's upload. Settings are for questions an operator can answer;
 * this is one only a deployment can.
 *
 * ## No fallback, deliberately (AC 5)
 *
 * Nothing in this file, and nothing in `getMediaStorage`, catches a storage
 * error and reaches for the other driver. An instance configured for `direct`
 * whose bucket is unreachable fails the request loudly and keeps failing.
 * A silent fallback is how a deployment believes it has been using object
 * storage for a year: the uploads work, the dashboard is green, and the objects
 * are on a disk nobody backs up. `test/unit/storage-mode.test.ts` asserts the
 * absence structurally, because the absence of code is the thing being
 * promised.
 */

/** The two deployment shapes. Not extensible by configuration — see the file comment. */
export type StorageMode = "direct" | "in_process";

/** The variable that chooses. Named here so the schema, the docs and the tests agree. */
export const STORAGE_MODE_ENV = "MEDIA_STORAGE_MODE";

export const DEFAULT_STORAGE_MODE: StorageMode = "direct";

/**
 * Read the mode, refusing anything that is not one of the two.
 *
 * An unrecognised value THROWS rather than defaulting. A typo that quietly
 * meant `direct` would be the same class of bug as the fallback this task
 * forbids — the instance would run a shape nobody chose, and the only symptom
 * would be where the bytes ended up.
 */
export function resolveStorageMode(
  env: Record<string, string | undefined> = process.env,
): StorageMode {
  const raw = env[STORAGE_MODE_ENV]?.trim();
  if (!raw) return DEFAULT_STORAGE_MODE;
  if (raw === "direct" || raw === "in_process") return raw;
  throw new Error(
    `${STORAGE_MODE_ENV} must be "direct" or "in_process" — got ${JSON.stringify(raw)}. ` +
      `There is no fallback: an instance runs the shape it is configured for or it does not boot.`,
  );
}
