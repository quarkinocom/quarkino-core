/**
 * S3-backed {@link MediaStorage} for Contabo's S3-compatible object store.
 *
 * Contabo requires path-style addressing and a custom endpoint/region, so this
 * is a plain AWS SDK v3 `S3Client` configured from our own env — no bucket URL
 * structure leaks above the interface.
 */
import type { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { createPresignedPost, type PresignedPostOptions } from "@aws-sdk/s3-presigned-post";
import { requireEnv } from "../../config/load-env.js";
import { contentKey, extFromMimeSafe, joinPublicUrl } from "./keys.js";
import { createLocalStorage, readLocalConfigFromEnv } from "./local-storage.js";
import { resolveStorageMode } from "./storage-mode.js";
import { resolve as resolvePath } from "node:path";
import { logger } from "../logger.js";
import { storageFallbackReads, storageMirrorFailures } from "../metrics/storage-counters.js";
import { findStorageTarget, TARGET_ENV_PREFIX } from "./targets.js";
import {
  IMMUTABLE_CACHE_CONTROL,
  StoredObjectMissingError,
  type MediaStorage,
  type ObjectHead,
  type PutInput,
  type PutStreamInput,
  type UploadGrant,
  type UploadGrantInput,
} from "./media-storage.js";

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Public prefix objects are served from, e.g. `https://…/<account>:<bucket>`. */
  publicBaseUrl: string;
  /**
   * Where a browser POSTs a presigned upload, when it is not the URL the SDK
   * computes. See {@link uploadUrlFor} — this exists because on Contabo the
   * SDK's URL is refused for every request, valid ones included.
   */
  uploadUrl?: string;
}

/**
 * The address a presigned POST is actually sent to.
 *
 * `createPresignedPost` builds its URL from the endpoint and the bucket NAME —
 * `https://eu2.contabostorage.com/quarkino-core-dev` under path style. Contabo
 * addresses a bucket by `<account>:<bucket>`, and its gateway answers that URL
 * with `401 {"message":"Unauthorized"}` — a JSON body, not an S3 error — for
 * **every** post, including one that satisfies every condition.
 *
 * That is worth stating plainly because of how it fails: a suite that checks
 * "an over-sized post is refused" passes against a URL that refuses
 * everything. The evidence that the conditions are enforced is the
 * DISCRIMINATION between them, which is why the live test asserts the accepted
 * case and the stored length as well as the four refusals, and why it asserts
 * the S3 error CODES (`EntityTooLarge`, `EntityTooSmall`, `AccessDenied`)
 * rather than merely "not 2xx".
 *
 * Measured against `eu2.contabostorage.com`, 2026-09-05, posting to
 * `<endpoint>/<account>:<bucket>`: over-size `400 EntityTooLarge`, under-size
 * `400 EntityTooSmall`, wrong type `403 AccessDenied`, moved key `403
 * AccessDenied` with nothing written at either key, expired `403 AccessDenied`,
 * valid `204` with the stored length matching the body.
 *
 * The default is derived rather than configured because the bucket's own URL is
 * what `publicBaseUrl` already is whenever objects are served straight from the
 * store — the same `<endpoint>/<account>:<bucket>`. When it is NOT (a CDN in
 * front, a different host), there is nothing to derive from and the SDK's URL
 * is the honest answer; a deployment that needs a third address sets
 * `S3_UPLOAD_URL` and says so.
 */
export function uploadUrlFor(
  config: Pick<S3StorageConfig, "endpoint" | "publicBaseUrl" | "uploadUrl">,
): string | undefined {
  if (config.uploadUrl) return config.uploadUrl;
  const origin = originOf(config.endpoint);
  // Same host as the S3 API ⇒ this IS the bucket's path-style URL, and the
  // extra path segment is exactly the addressing the SDK does not know about.
  return origin && originOf(config.publicBaseUrl) === origin ? config.publicBaseUrl : undefined;
}

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

export function createS3Storage(config: S3StorageConfig): MediaStorage {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  } satisfies S3ClientConfig);

  return {
    async put({ body, contentType, key, cacheControl }: PutInput): Promise<string> {
      const objectKey = key ?? contentKey(body, extFromMimeSafe(contentType));
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          Body: body,
          ContentType: contentType,
          CacheControl: cacheControl ?? IMMUTABLE_CACHE_CONTROL,
        }),
      );
      return objectKey;
    },

    async putStream({
      body,
      contentType,
      key,
      cacheControl,
      contentLength,
    }: PutStreamInput): Promise<string> {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: cacheControl ?? IMMUTABLE_CACHE_CONTROL,
          // S3 cannot sign a body of unknown length without buffering it, so
          // the caller's own stat is what keeps this a single PUT. Omitting it
          // is legal and makes the SDK read the stream into memory first,
          // which is exactly what this method exists to avoid.
          ...(contentLength === undefined ? {} : { ContentLength: contentLength }),
        }),
      );
      return key;
    },

    async getObject(key: string) {
      const res = await client
        .send(new GetObjectCommand({ Bucket: config.bucket, Key: key }))
        .catch((error: unknown) => {
          throw isNotFound(error) ? new StoredObjectMissingError(key, error) : error;
        });
      return {
        body: res.Body as Readable,
        contentType: res.ContentType,
        contentLength: res.ContentLength,
      };
    },

    async delete(key: string): Promise<void> {
      // S3 DeleteObject is idempotent — deleting a missing key succeeds — so no
      // existence check is needed.
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },

    publicUrl(key: string): string {
      return joinPublicUrl(config.publicBaseUrl, key);
    },

    async createUploadGrant({
      key,
      minBytes,
      maxBytes,
      contentTypePrefix,
      expiresInSeconds,
    }: UploadGrantInput): Promise<UploadGrant> {
      // A presigned POST, never a presigned PUT (D60.1). A PUT URL pins bucket,
      // key and expiry and NOTHING about the body — the holder decides the size
      // and the type of whatever lands. These conditions are evaluated by S3
      // before it accepts a byte, which is the only reading of "enforced by
      // storage" that survives contact with a client that lies.
      const conditions: NonNullable<PresignedPostOptions["Conditions"]> = [
        ["content-length-range", minBytes, maxBytes],
      ];
      // Absent for an empty policy allow-list, which documents itself as "no
      // constraint of this sort" — see `UploadGrantInput.contentTypePrefix`.
      if (contentTypePrefix !== undefined) {
        conditions.push(["starts-with", "$Content-Type", contentTypePrefix]);
      }
      const { url, fields } = await createPresignedPost(client, {
        Bucket: config.bucket,
        Key: key,
        Conditions: conditions,
        Expires: expiresInSeconds,
      });
      return {
        // The SDK's URL only when nothing better is derivable — see
        // `uploadUrlFor` for why it is wrong on the provider we run on.
        url: uploadUrlFor(config) ?? url,
        fields,
        key,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      };
    },

    async headObject(key: string): Promise<ObjectHead | null> {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return {
          contentLength: res.ContentLength ?? 0,
          contentType: res.ContentType,
          etag: res.ETag,
        };
      } catch (error) {
        // A missing key is an ANSWER, not a failure: "nothing was uploaded" is
        // the ordinary outcome of a grant nobody used. S3 reports it as a 404
        // `NotFound`/`NoSuchKey`; anything else — a credential problem, a
        // network fault — is a real error and must not be flattened into
        // "the object is not there", which would let the sweep read an outage
        // as a bucket full of nothing.
        if (isNotFound(error)) return null;
        throw error;
      }
    },
  };
}

/**
 * Whether an S3 error means "no such object" rather than "could not ask".
 *
 * Read from the HTTP status as well as the name because the two SDK paths
 * differ: `HeadObject` has no response body to carry an error code, so v3
 * surfaces a bare `NotFound` with a 404, while `GetObject` gives `NoSuchKey`.
 */
function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey"
  );
}

/** Env keys the storage layer needs; used both to read and to assert config. */
export const S3_ENV_KEYS = [
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_PUBLIC_BASE_URL",
] as const;

/** Read the S3 config from the environment, failing fast on any missing value. */
export function readS3ConfigFromEnv(): S3StorageConfig {
  return {
    endpoint: requireEnv("S3_ENDPOINT"),
    region: requireEnv("S3_REGION"),
    bucket: requireEnv("S3_BUCKET"),
    accessKeyId: requireEnv("S3_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("S3_SECRET_ACCESS_KEY"),
    // Defaults to path-style (Contabo's requirement); opt out only explicitly.
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
    publicBaseUrl: requireEnv("S3_PUBLIC_BASE_URL"),
    // Optional, and deliberately not in `S3_ENV_KEYS`: an instance whose public
    // URL is the bucket's own needs no value here, which is every instance we
    // run today.
    ...(process.env.S3_UPLOAD_URL ? { uploadUrl: process.env.S3_UPLOAD_URL } : {}),
  };
}

/**
 * Boot-time guard: in production every S3 var must be present, so a
 * misconfigured deploy fails fast instead of accepting uploads it can't store.
 * `env` is the record to check (usually `process.env`).
 */
export function assertMediaStorageConfigured(env: Record<string, string | undefined>): void {
  // Each shape asserts what IT needs, and nothing the other needs (M60 T60.7).
  // Demanding the S3 variables of an instance that deliberately has no bucket
  // would make the in-process shape impossible to boot — the same failure as a
  // silent fallback, arriving as a refusal instead of as a lie.
  if (resolveStorageMode(env) === "in_process") {
    if (!env.MEDIA_LOCAL_ROOT) {
      throw new Error(
        "MEDIA_STORAGE_MODE=in_process needs MEDIA_LOCAL_ROOT: the directory objects live under. " +
          "It is required rather than defaulted because a default inside the working directory " +
          "would put a production library somewhere a redeploy removes.",
      );
    }
    return;
  }
  const missing = S3_ENV_KEYS.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required S3 configuration in production: ${missing.join(", ")}`);
  }
}

/**
 * Where objects live, by NAME (#158, ADR D-010).
 *
 * Every stored object's row records one of these names, and a name means one
 * place for the life of the instance:
 *
 * - `local` — the directory `MEDIA_LOCAL_ROOT` names;
 * - `s3` — the bucket the `S3_*` variables describe (or the panel's settings
 *   for it, which take precedence when an operator has saved any);
 * - any other name — a named target (`MEDIA_TARGET_<NAME>_*`, or one an
 *   operator added in the panel).
 *
 * The environment's `MEDIA_STORAGE_MODE` no longer decides where an EXISTING
 * object is read from. It seeds the ACTIVE location — where new objects go —
 * the first time an instance boots, and after that the stored value rules and
 * moves only when a migration between locations completes. Flipping the
 * variable on an instance that already holds files therefore strands nothing:
 * the rows still name where their bytes are.
 */
export const LOCAL_LOCATION = "local";
export const S3_LOCATION = "s3";

/** The location the environment's mode points at: where an instance's first objects went. */
export function envBaseLocation(env: Record<string, string | undefined> = process.env): string {
  return resolveStorageMode(env) === "in_process" ? LOCAL_LOCATION : S3_LOCATION;
}

/**
 * What this process knows about the stored storage configuration.
 *
 * Loaded from the database at boot and refreshed on a short timer by
 * `services/storage/storage-config.service.ts` — this file is below the
 * repositories and cannot read it itself, and the accessors here stay
 * synchronous because some fifty call sites resolve a driver inline.
 *
 * A stale snapshot is SAFE by construction, which is why a timer is enough:
 * every row records the location it was written to, so a process that wrote
 * one more object to the previous active location wrote a row that says so.
 */
export interface StorageRuntime {
  /** Where new objects go. Null until loaded: the environment's base location answers. */
  activeLocation: string | null;
  /** Where new PRIVATE objects go when no rule names a target. Null: the active location. */
  privateLocation: string | null;
  /**
   * Where a READ goes when the row's location answers "no such object" (#158 B):
   * the source of a migration, for its window. Null: no fallback, ever.
   */
  fallbackLocation: string | null;
  /** Where every write and delete is repeated (#158 B). Null: nowhere. Never public. */
  mirrorLocation: string | null;
  /** Locations that were the mirror: a delete is repeated there too, for the copies they hold (#346). */
  formerMirrors: readonly string[];
  /**
   * S3 locations configured in the panel, by name. A name here replaces the
   * environment's configuration of the same name (`s3`, or a named target).
   */
  panelLocations: ReadonlyMap<string, PanelLocation>;
}

/** An S3 location an operator configured in the panel. */
export interface PanelLocation {
  name: string;
  isPublicBucket: boolean;
  config: S3StorageConfig;
  /** Changes whenever the settings do, so a driver built from older ones is rebuilt. */
  revision: string;
}

let runtime: StorageRuntime = {
  activeLocation: null,
  privateLocation: null,
  fallbackLocation: null,
  mirrorLocation: null,
  formerMirrors: [],
  panelLocations: new Map(),
};

/** Replace what this process knows about the stored configuration. */
export function setStorageRuntime(next: Partial<StorageRuntime>): void {
  runtime = { ...runtime, ...next };
  // A location whose settings changed must not keep its old client.
  for (const name of [...byTarget.keys()]) {
    const panel = runtime.panelLocations.get(name);
    const built = builtFrom.get(name);
    if ((panel?.revision ?? "env") !== built) {
      byTarget.delete(name);
      builtFrom.delete(name);
    }
  }
}

/** The stored configuration as this process last loaded it. */
export function storageRuntime(): StorageRuntime {
  return runtime;
}

/** Where NEW objects go: the stored active location, or the environment's until one is stored. */
export function activeLocation(): string {
  return runtime.activeLocation ?? envBaseLocation();
}

/**
 * Where new PRIVATE objects go when no rule names a target: private uploads and
 * every file this system generates (exports, invoices, imports, personal-data
 * exports). The stored private location, or the active one when none is set.
 */
export function privateLocation(): string {
  return runtime.privateLocation ?? activeLocation();
}

/**
 * The location a write goes to: the policy's named target, or the private or
 * active one by the policy's privacy.
 *
 * A POLICY's null means "wherever new objects go now", and that is a legitimate
 * question about the future. A ROW's null used to mean the same thing about the
 * past, which is the bug #158 closes: call this once, record the answer on the
 * row, and resolve the driver from that answer.
 */
export function locationForWrite(
  policyTarget: string | null | undefined,
  isPrivate = false,
): string {
  return policyTarget || (isPrivate ? privateLocation() : activeLocation());
}

/** Whether a location of this name is configured, by the environment or the panel. */
export function isLocationConfigured(name: string): boolean {
  if (name === LOCAL_LOCATION) return true;
  if (runtime.panelLocations.has(name)) return true;
  if (name === S3_LOCATION) return S3_ENV_KEYS.every((key) => Boolean(process.env[key]));
  return findStorageTarget(name) !== null;
}

/**
 * Whether anybody holding an object's URL can read it without this application.
 *
 * Declared, never inferred — the same rule as a named target's `PUBLIC`. The
 * disk is never public: nothing in this API serves its directory, and the
 * install documents that nothing else should. The environment's bucket answers
 * `S3_PUBLIC`; an undeclared one is treated as PRIVATE, which is how every
 * instance before #158 behaved (see the ADR for why this is the upgrade rule).
 */
export function isPublicLocation(name: string): boolean {
  if (name === LOCAL_LOCATION) return false;
  const panel = runtime.panelLocations.get(name);
  if (panel) return panel.isPublicBucket;
  if (name === S3_LOCATION) return process.env.S3_PUBLIC?.trim() === "true";
  return findStorageTarget(name)?.isPublicBucket ?? false;
}

/**
 * The driver of the ACTIVE location — where a new object this system generates
 * goes (an export, an invoice, an import's input).
 *
 * Only for WRITING something new. Reading or deleting an object resolves the
 * location its row recorded, through {@link storageForTarget}; and a writer
 * records {@link activeLocation} on its row in the same breath, so the read
 * later finds it wherever the active location has moved since.
 */
export function getMediaStorage(): MediaStorage {
  // Through the journal like every other write to a location (#178).
  return storageForTarget(activeLocation());
}

/** Drivers by location name, built once each. See {@link driverFor}. */
const byTarget = new Map<string, MediaStorage>();
/** The panel revision (or "env") each memoised driver was built from. */
const builtFrom = new Map<string, string>();

/**
 * The driver for the location a ROW names (M60 T60.9, #158).
 *
 * ## This is the resolution point, and there is only one
 *
 * A call site that handles a stored object writes
 * `storageForTarget(row.storageTarget)` and is otherwise unchanged. It does not
 * know what a location is, only that a row carries one.
 *
 * ## Null is a row written before #158, and nothing else
 *
 * Rows used to leave this null to mean "the default", and the default was
 * whatever the environment pointed at NOW — so switching `MEDIA_STORAGE_MODE`
 * sent every old read to a place that never held the bytes. Null is now
 * resolved to the location the environment's mode named, which is where such a
 * row was written, and the boot-time backfill (`storage-backfill.service.ts`)
 * writes that name onto the row so even this reading of null stops mattering.
 * It is NOT the active location: that is where new objects go, which says
 * nothing about where old ones are.
 *
 * ## Mocking this in a test
 *
 * A `vi.mock` of this module that overrides only `getMediaStorage` does NOT
 * stub an object path: `storageForTarget` calls the module's own binding, and
 * that call never leaves the module for a mock to intercept. Hand the SAME fake
 * back from both accessors.
 *
 * ## An unconfigured name throws, and that is the second line of defence
 *
 * A row naming a location nothing configures means the configuration changed
 * under rows that already exist. Throwing names the location and the fix.
 * Returning another driver instead would send a private document to a public
 * bucket, quietly, which is the failure this whole layer exists to prevent.
 */
export function storageForTarget(target: string | null | undefined): MediaStorage {
  const name = target || envBaseLocation();
  const storage = withWindow(name);
  if (!writeJournal) return storage;
  // One wrapper per driver, so a location still answers with the same object every time.
  let wrapped = journaledByDriver.get(storage);
  if (!wrapped) {
    wrapped = journaled(name, storage);
    journaledByDriver.set(storage, wrapped);
  }
  return wrapped;
}

const journaledByDriver = new WeakMap<MediaStorage, MediaStorage>();

/** Records a write before its bytes are written (#178); the storage-write repository's. */
export type StorageWriteJournal = (location: string, key: string) => Promise<void>;
let writeJournal: StorageWriteJournal | null = null;

/** Register the write journal (the runtime service does, in the API and the worker). */
export function setStorageWriteJournal(journal: StorageWriteJournal | null): void {
  writeJournal = journal;
}

/** Removes what a migration left of an object deleted at a location (#339); the storage service's. */
export type StorageCopyRemover = (location: string, key: string) => Promise<void>;
let copyRemover: StorageCopyRemover | null = null;

/** Register the remover of left copies (the runtime service does, in the API and the worker). */
export function setStorageCopyRemover(remover: StorageCopyRemover | null): void {
  copyRemover = remover;
}

/**
 * A location's storage whose every write is journaled first (#178), and whose
 * every delete reaches the copies a migration left elsewhere (#339).
 *
 * The key is decided here, before the bytes move: `put` derives the same
 * content-addressed key the drivers do, and passes it down explicitly. Then the
 * journal records the location and the key under their lock, and only then are
 * the bytes written. A deleter that holds the lock either sees the entry and
 * keeps the object, or finishes before the bytes land, which recreates it.
 * Exported so a test that stands a memory store in for a location journals
 * the way the real path does.
 */
export function journaled(location: string, storage: MediaStorage): MediaStorage {
  return {
    async put(input) {
      const key = input.key ?? contentKey(input.body, extFromMimeSafe(input.contentType));
      await writeJournal?.(location, key);
      return storage.put({ ...input, key });
    },
    async putStream(input) {
      await writeJournal?.(location, input.key);
      return storage.putStream(input);
    },
    getObject: (key) => storage.getObject(key),
    headObject: (key) => storage.headObject(key),
    async delete(key) {
      await storage.delete(key);
      await copyRemover?.(location, key);
    },
    publicUrl: (key) => storage.publicUrl(key),
    createUploadGrant: (input) => storage.createUploadGrant(input),
  };
}

/**
 * The driver of one location, without the fallback and the mirror: for the
 * migration job and the connection test, which must see one store as it is.
 */
export function rawStorageFor(name: string): MediaStorage {
  return driverFor(name);
}

/**
 * Where a location's objects physically are: the directory, or the endpoint and
 * bucket. Two names with the same identity are one store, and a migration
 * between them would delete the only copy when its source is cleared.
 */
export function locationIdentity(name: string): string {
  if (name === LOCAL_LOCATION) return `disk:${resolvePath(readLocalConfigFromEnv().root)}`;
  const config =
    runtime.panelLocations.get(name)?.config ??
    (name === S3_LOCATION ? readS3ConfigFromEnv() : findStorageTarget(name)?.config);
  if (!config) return `unconfigured:${name}`;
  return `s3:${config.endpoint.replace(/\/+$/, "").toLowerCase()}/${config.bucket}`;
}

/**
 * A location's driver with the migration window around it (#158 B, ADR D-010):
 * the configured fallback for reads, and the configured mirror for writes and
 * deletes. With neither configured it is the driver itself.
 *
 * ## The fallback answers "no such object", and nothing else
 *
 * A read that failed is retried at the fallback only when the row's location,
 * asked again, says the object is not there. Denied, timed out, unreachable:
 * those are the location's failures and are reported as such, because reading
 * around them would hide a broken store behind a working one. Every read the
 * fallback answers is counted (`quarkino_storage_fallback_reads_total`) and
 * logged, so the window is visible and its end can be proven.
 *
 * ## The mirror never fails a write
 *
 * The primary write is the one the row records. The mirror's copy is repeated
 * after it, and a mirror that refuses is counted
 * (`quarkino_storage_mirror_failures_total`) and logged, not thrown: an outage
 * of the second store must not stop uploads to the first.
 */
/** What the window reports when it is used: a fallback read, or a write the mirror refused. */
export interface StorageWindowEvent {
  kind: "fallback" | "mirror";
  location: string;
  other: string;
  key: string;
}
let windowAlert: ((event: StorageWindowEvent) => void) | null = null;

/** Register who hears of the window's use (the runtime service, which notifies operators). */
export function onStorageWindowUsed(listener: ((event: StorageWindowEvent) => void) | null): void {
  windowAlert = listener;
}

export function withWindow(
  name: string,
  driverOf: (location: string) => MediaStorage = driverFor,
): MediaStorage {
  const primary = driverOf(name);
  const fallback =
    runtime.fallbackLocation && runtime.fallbackLocation !== name ? runtime.fallbackLocation : null;
  const mirror =
    runtime.mirrorLocation && runtime.mirrorLocation !== name ? runtime.mirrorLocation : null;
  if (!fallback && !mirror) return primary;

  const fellBack = (key: string, to: string) => {
    storageFallbackReads.inc({ location: name, fallback: to });
    windowAlert?.({ kind: "fallback", location: name, other: to, key });
    logger.warn(
      { location: name, fallback: to, key },
      "storage: an object missing at its location was read from the fallback location",
    );
  };
  const mirrorFailed = (operation: string, key: string, err: unknown) => {
    storageMirrorFailures.inc({ mirror: mirror ?? "", operation });
    windowAlert?.({ kind: "mirror", location: name, other: mirror ?? "", key });
    logger.warn(
      { err, mirror, operation, key },
      "storage: the mirror location did not take a write",
    );
  };
  const toMirror = async (
    operation: string,
    key: string,
    run: (m: MediaStorage) => Promise<unknown>,
  ) => {
    if (!mirror) return;
    if (isPublicLocation(mirror)) {
      // Refused when it is set; re-checked here because a location can be redeclared public.
      mirrorFailed(operation, key, new Error(`mirror location "${mirror}" is public`));
      return;
    }
    await run(driverOf(mirror)).catch((err: unknown) => mirrorFailed(operation, key, err));
  };

  return {
    async put(input) {
      const key = await primary.put(input);
      await toMirror("put", key, (m) => m.put({ ...input, key }));
      return key;
    },
    async putStream(input) {
      const key = await primary.putStream(input);
      // A stream is read once; the mirror's copy is read back from the primary.
      await toMirror("put", key, (m) => copyObject(primary, m, key));
      return key;
    },
    async getObject(key) {
      if (!fallback) return primary.getObject(key);
      return primary.getObject(key).catch(async (err: unknown) => {
        const head = await primary.headObject(key).catch(() => undefined);
        if (head !== null) throw err;
        const found = await driverOf(fallback).getObject(key);
        fellBack(key, fallback);
        return found;
      });
    },
    async headObject(key) {
      const head = await primary.headObject(key);
      if (head !== null || !fallback) return head;
      const found = await driverOf(fallback).headObject(key);
      if (found) fellBack(key, fallback);
      return found;
    },
    async delete(key) {
      await primary.delete(key);
      await toMirror("delete", key, (m) => m.delete(key));
    },
    publicUrl: (key) => primary.publicUrl(key),
    createUploadGrant: (input) => primary.createUploadGrant(input),
  };
}

/** Copy one object between two stores, streamed. */
async function copyObject(from: MediaStorage, to: MediaStorage, key: string): Promise<void> {
  const object = await from.getObject(key);
  await to.putStream({
    body: object.body,
    key,
    contentType: object.contentType ?? "application/octet-stream",
    ...(object.contentLength !== undefined ? { contentLength: object.contentLength } : {}),
  });
}

/**
 * Build (once) the driver of one named location — the ONE place a driver is
 * constructed (M60 T60.7 AC 3).
 *
 * ## There is no fallback here, deliberately (AC 5)
 *
 * Nothing in this function catches a storage failure and reaches for another
 * driver; the guard asserts the absence of `try` and `catch` in it. Reading
 * from a second location during a migration window is a separate, explicit,
 * configured wrapper with a metric on every use (ADR D-010), never a catch here.
 */
function driverFor(name: string): MediaStorage {
  const existing = byTarget.get(name);
  if (existing) return existing;
  const panel = runtime.panelLocations.get(name);
  let driver: MediaStorage;
  if (panel) driver = createS3Storage(panel.config);
  else if (name === LOCAL_LOCATION) driver = createLocalStorage(readLocalConfigFromEnv());
  else if (name === S3_LOCATION) driver = createS3Storage(readS3ConfigFromEnv());
  else {
    const configured = findStorageTarget(name);
    if (!configured) {
      throw new Error(
        `No storage location named "${name}" is configured, but a row points at it. Restore its ` +
          `${TARGET_ENV_PREFIX}${name.toUpperCase()}_* configuration (or its settings in the ` +
          `panel), or migrate the objects that live there. Nothing falls back to another ` +
          `location: a private policy's objects must not silently move to a public one.`,
      );
    }
    driver = createS3Storage(configured.config);
  }
  byTarget.set(name, driver);
  builtFrom.set(name, panel?.revision ?? "env");
  return driver;
}

/**
 * Forget the memoised driver.
 *
 * For a test that changes the mode between cases. Production never calls it:
 * the shape is a fact about the machine and does not change while the process
 * runs.
 */
export function resetMediaStorage(): void {
  byTarget.clear();
  builtFrom.clear();
  runtime = {
    activeLocation: null,
    privateLocation: null,
    fallbackLocation: null,
    mirrorLocation: null,
    formerMirrors: [],
    panelLocations: new Map(),
  };
}
