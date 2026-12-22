/**
 * Named storage targets — a policy may name where its objects live (M60 T60.9).
 *
 * ## What a target is, and what it is not
 *
 * A target is a SECOND BUCKET, configured from the environment, that an upload
 * policy may name instead of the default. The motivating case is the one T60.9
 * states: private documents and public images should be able to live in
 * different places with different retention, where today there is one bucket
 * for everything and a policy's `isPrivate` is enforced only by this
 * application refusing to proxy.
 *
 * It is NOT a per-organisation or per-tenant concept. `UploadPolicy` has no
 * `organizationId` — policies are instance-wide — and a target inherits that.
 *
 * ## Why the environment and not a `Setting`
 *
 * The same reason `MEDIA_STORAGE_MODE` is an environment variable and says so
 * at length in `storage-mode.ts`: a bucket is a fact about the deployment, not
 * a question an operator can answer in a dashboard. An operator who typed a
 * bucket name into a settings form would be claiming infrastructure into
 * existence, and the failure would arrive later, on somebody else's upload.
 *
 * What an operator CAN answer, and does answer in the dashboard, is which
 * target a policy points at — a choice among places that already exist. That is
 * the column on `UploadPolicy`, and it is validated against this registry at
 * write time (AC 2) precisely so the impossible half stays impossible.
 *
 * ## Named targets are S3 only, deliberately
 *
 * The in-process driver exists because a white-label instance may have NO
 * object storage at all (T60.7, #50) — it writes to a directory on the one box
 * it runs on. "Put these objects somewhere else" is a question an instance with
 * object storage asks; an instance with a disk has one place. So a named target
 * is always S3, and an in-process instance is unaffected: its policies name no
 * target, resolve to the default, and nothing about them changes.
 *
 * ## Configuration
 *
 * Every key of a target is `MEDIA_TARGET_<NAME>_<KEY>`, where `<NAME>` is the
 * target's name uppercased. A target exists when its `BUCKET` is set, and every
 * other required key is then demanded rather than defaulted — a half-configured
 * target must not resolve to something that happens to work.
 *
 *     MEDIA_TARGET_DOCS_BUCKET=quarkino-private-docs
 *     MEDIA_TARGET_DOCS_ENDPOINT=https://eu2.contabostorage.com
 *     MEDIA_TARGET_DOCS_REGION=eu2
 *     MEDIA_TARGET_DOCS_ACCESS_KEY_ID=…
 *     MEDIA_TARGET_DOCS_SECRET_ACCESS_KEY=…
 *     MEDIA_TARGET_DOCS_PUBLIC_BASE_URL=https://…/private-docs
 *     MEDIA_TARGET_DOCS_PUBLIC=false
 *
 * `PUBLIC` has no default and that is the point (AC 4). It is the one thing
 * this process cannot discover for itself — whether the bucket answers a
 * stranger with the bytes — and a private policy pointed at a bucket that does
 * is a leak that looks like a setting. An operator adding a target answers it
 * or the target does not exist.
 */
import type { S3StorageConfig } from "./s3-storage.js";

/** Prefix every target's configuration shares. */
export const TARGET_ENV_PREFIX = "MEDIA_TARGET_";

/**
 * The name shape a policy may store.
 *
 * Lowercase, because the column holds what an operator typed and an environment
 * variable is uppercase by convention — one of the two has to be canonical, and
 * a case-insensitive lookup would let `docs` and `Docs` be one target on Linux
 * and an unresolvable name in a config file somebody diffed.
 */
export const TARGET_NAME_PATTERN = /^[a-z][a-z0-9_]{0,30}$/;

/**
 * The names a row records for the two places that are not named targets
 * (#158): `local` is the disk under `MEDIA_LOCAL_ROOT`, `s3` is the bucket the
 * `S3_*` variables (or the panel's settings for it) describe.
 *
 * Reserved, so a stored name means exactly one place. A target called `s3`
 * beside the environment's bucket would make every row that records `s3`
 * ambiguous, and an ambiguous location is the failure #158 exists to end.
 */
export const RESERVED_LOCATION_NAMES: ReadonlySet<string> = new Set(["local", "s3"]);

/** One configured place objects can live. */
export interface StorageTarget {
  /** The name a policy stores. Lowercase — see {@link TARGET_NAME_PATTERN}. */
  name: string;
  /**
   * Whether anybody holding an object's URL can read it WITHOUT this
   * application.
   *
   * Declared, never inferred. See the file comment: it is what AC 4 turns on,
   * and nothing in this process can find it out.
   */
  isPublicBucket: boolean;
  config: S3StorageConfig;
}

/**
 * The keys a target needs — `S3_ENV_KEYS` without the `S3_` prefix.
 *
 * Written out rather than derived from that array, and the reason is a cycle:
 * `s3-storage.ts` must import this module to resolve a target, so a runtime
 * import back would be a load-order hazard for the sake of six strings. The
 * type import above is erased and costs nothing.
 *
 * `test/unit/storage-targets.test.ts` asserts the two lists agree, so a seventh
 * S3 variable cannot be added to one without the other.
 */
export const TARGET_REQUIRED_SUFFIXES = [
  "ENDPOINT",
  "REGION",
  "BUCKET",
  "ACCESS_KEY_ID",
  "SECRET_ACCESS_KEY",
  "PUBLIC_BASE_URL",
] as const;

function envKey(name: string, suffix: string): string {
  return `${TARGET_ENV_PREFIX}${name.toUpperCase()}_${suffix}`;
}

/**
 * Read one target's configuration, or throw naming exactly what is missing.
 *
 * Throws rather than returning null for a HALF-configured target, and the
 * distinction matters: a target with no `BUCKET` at all does not exist and a
 * policy naming it is refused with "no such target", which is an operator
 * typo. A target with a bucket and no secret is somebody's half-finished
 * deployment, and answering that with "no such target" would send them looking
 * for a spelling mistake.
 */
function readTarget(name: string, env: Record<string, string | undefined>): StorageTarget {
  const missing: string[] = TARGET_REQUIRED_SUFFIXES.filter((suffix) => !env[envKey(name, suffix)]);
  const declaredPublic = env[envKey(name, "PUBLIC")]?.trim();
  if (declaredPublic !== "true" && declaredPublic !== "false") {
    missing.push("PUBLIC");
  }
  if (missing.length > 0) {
    throw new Error(
      `Storage target "${name}" is configured but incomplete — missing ` +
        `${missing.map((suffix) => envKey(name, suffix)).join(", ")}. ` +
        `${envKey(name, "PUBLIC")} must be exactly "true" or "false": it declares whether the ` +
        `bucket serves its objects to anyone holding the URL, which nothing here can find out ` +
        `and which decides whether a private policy may point at this target.`,
    );
  }
  return {
    name,
    isPublicBucket: declaredPublic === "true",
    config: {
      endpoint: env[envKey(name, "ENDPOINT")] as string,
      region: env[envKey(name, "REGION")] as string,
      bucket: env[envKey(name, "BUCKET")] as string,
      accessKeyId: env[envKey(name, "ACCESS_KEY_ID")] as string,
      secretAccessKey: env[envKey(name, "SECRET_ACCESS_KEY")] as string,
      // Same default and same reason as the primary bucket's: path style is
      // Contabo's requirement, and opting out is explicit.
      forcePathStyle: env[envKey(name, "FORCE_PATH_STYLE")] !== "false",
      publicBaseUrl: env[envKey(name, "PUBLIC_BASE_URL")] as string,
      ...(env[envKey(name, "UPLOAD_URL")] ? { uploadUrl: env[envKey(name, "UPLOAD_URL")] } : {}),
    },
  };
}

/**
 * Every configured target, keyed by name.
 *
 * A target is DISCOVERED by its `BUCKET` key rather than declared in a list,
 * so adding one is one block of environment variables and nothing else. The
 * alternative — a `MEDIA_TARGETS=docs,archive` list beside the blocks — is a
 * second place to forget.
 */
export function readStorageTargets(
  env: Record<string, string | undefined> = process.env,
): Map<string, StorageTarget> {
  const targets = new Map<string, StorageTarget>();
  for (const key of Object.keys(env)) {
    if (!key.startsWith(TARGET_ENV_PREFIX) || !key.endsWith("_BUCKET")) continue;
    const raw = key.slice(TARGET_ENV_PREFIX.length, -"_BUCKET".length).toLowerCase();
    if (!TARGET_NAME_PATTERN.test(raw)) {
      throw new Error(
        `${key} does not name a usable storage target: "${raw}" must match ` +
          `${TARGET_NAME_PATTERN.source}. A policy stores this name, so it has to be ` +
          `something a column can hold and an operator can type.`,
      );
    }
    if (RESERVED_LOCATION_NAMES.has(raw)) {
      throw new Error(
        `${key} names "${raw}", which is reserved: rows record "${raw}" for a built-in ` +
          `location, so a target of the same name would make one stored name mean two places. ` +
          `Choose another name.`,
      );
    }
    targets.set(raw, readTarget(raw, env));
  }
  return targets;
}

/**
 * The target by name, or null when nothing is configured under it.
 *
 * Not memoised, and the default accessor's memoisation is on the DRIVER rather
 * than on this: the driver holds a socket pool worth reusing, a config object
 * is six strings.
 */
export function findStorageTarget(
  name: string,
  env: Record<string, string | undefined> = process.env,
): StorageTarget | null {
  return readStorageTargets(env).get(name) ?? null;
}
