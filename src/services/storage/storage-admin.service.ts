import { createHash, randomBytes } from "node:crypto";
import { encryptSecret } from "../../lib/crypto/secret-box.js";
import {
  LOCAL_LOCATION,
  S3_LOCATION,
  envBaseLocation,
  isLocationConfigured,
  isPublicLocation,
  readS3ConfigFromEnv,
  rawStorageFor,
  storageRuntime,
} from "../../lib/storage/s3-storage.js";
import {
  TARGET_NAME_PATTERN,
  findStorageTarget,
  readStorageTargets,
} from "../../lib/storage/targets.js";
import { findStorageConfig } from "../../repositories/storage/storage-config.repository.js";
import {
  countObjectsByLocation,
  countPoliciesTargeting,
  createStorageLocation,
  deleteLocationForgettingCopies,
  deleteStorageLocation,
  findStorageLocation,
  listPoliciesWithTarget,
  listStorageLocations,
  locationHoldsObjects,
  setPrivateLocation,
  updateStorageLocation,
  type SafeStorageLocation,
  type StorageLocationWrite,
} from "../../repositories/storage/storage-location.repository.js";
import {
  migrationInFlightNames,
  privateObjectAt,
} from "../../repositories/storage/storage-migration.repository.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { LOCATION_RULE_TABLES, tablesRecordingLocation } from "./storage-backfill.service.js";
import { loadStorageRuntime } from "./storage-runtime.service.js";
import { latestMigration, type StorageMigrationDto } from "./storage-migration.service.js";
import { navigableLink } from "../../lib/navigable-link.js";
import { probeLocation } from "../health/storage-probe.js";

/**
 * The panel's storage surface (#158, decisions A and G): locations, a
 * connection test, the private location, and the status read.
 *
 * Authorisation is the route's and the controller's (the permission, and that
 * the operator speaks for the instance). What is decided HERE is what no
 * permission makes safe: a location that holds objects keeps its bucket, a
 * public location never receives private files, and a location something
 * still points at cannot be removed.
 */

/** How long one reachability check may take in the status read. */
export const STATUS_PROBE_TIMEOUT_MS = 3_000;

export interface LocationInput {
  name: string;
  endpoint: string;
  region?: string;
  bucket: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
  uploadUrl?: string | null;
  isPublicBucket?: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface LocationPatch {
  /** The revision the change was made against: a stale one is a 409. */
  revision: number;
  endpoint?: string;
  region?: string;
  bucket?: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
  uploadUrl?: string | null;
  isPublicBucket?: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface LocationView {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
  uploadUrl: string | null;
  isPublicBucket: boolean;
  credentialsSet: true;
  credentialsFingerprint: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export function toLocationView(row: SafeStorageLocation): LocationView {
  return {
    name: row.name,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    forcePathStyle: row.forcePathStyle,
    publicBaseUrl: row.publicBaseUrl,
    uploadUrl: row.uploadUrl,
    isPublicBucket: row.isPublicBucket,
    credentialsSet: true,
    credentialsFingerprint: row.credentialsFingerprint,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Over the access key id only, as export destinations do: the half that is already an identifier. */
export function credentialsFingerprint(accessKeyId: string): string {
  return createHash("sha256").update(accessKeyId).digest("base64url").slice(0, 12);
}

/**
 * An endpoint a location may use.
 *
 * `http` is allowed and a private address is allowed, unlike an export
 * destination's: an object store on the instance's own network (MinIO beside
 * the API) is the ordinary case, and only an operator who may configure
 * storage can name one. What is refused is what is never an object store: a
 * URL carrying credentials, a query or a fragment, and the link-local range
 * where cloud metadata services answer.
 */
export function normaliseEndpoint(raw: string, field = "endpoint"): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid(field);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid(field);
  if (url.username || url.password || url.search || url.hash) throw invalid(field);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^169\.254\./.test(host) || host.startsWith("fe80:") || host === "metadata.google.internal") {
    throw invalid(field);
  }
  return url.toString().replace(/\/$/, "");
}

/**
 * A URL a browser follows: where public files are read from, where a direct
 * upload is posted. The shared link validator every authored URL goes through
 * (#939) reads what was typed, since `new URL` silently drops the tabs and
 * line breaks it refuses; then the endpoint's own rules.
 */
export function normaliseBrowserUrl(raw: string, field: string): string {
  try {
    navigableLink(raw, null);
  } catch {
    throw invalid(field);
  }
  return normaliseEndpoint(raw, field);
}

function invalid(field: string) {
  return new BadRequestError({ messageKey: "storage.endpoint_invalid", params: { field } });
}

/** The tables whose rows record where an object lives (the stamp's rule). */
async function objectTables(): Promise<string[]> {
  return (await tablesRecordingLocation()).filter((t) => !LOCATION_RULE_TABLES.has(t));
}

/**
 * Whether anything lives at `name`: a row that names it, or (for the
 * environment's base location) a row from before #158 that names nothing.
 */
async function holdsObjects(name: string): Promise<boolean> {
  const tables = await objectTables();
  if (await locationHoldsObjects(tables, name)) return true;
  if (name !== envBaseLocation()) return false;
  const counts = await countObjectsByLocation(tables);
  return counts.some((row) => row.location === null && row.count > 0);
}

/** The bucket and endpoint the environment gives a name, if it gives one. */
function environmentBucket(name: string): { endpoint: string; bucket: string } | null {
  if (name === S3_LOCATION) {
    const env = readS3ConfigFromEnv();
    return env.bucket ? { endpoint: env.endpoint, bucket: env.bucket } : null;
  }
  const target = findStorageTarget(name);
  return target ? { endpoint: target.config.endpoint, bucket: target.config.bucket } : null;
}

const sameStore = (
  a: { endpoint: string; bucket: string },
  b: { endpoint: string; bucket: string },
) => a.bucket === b.bucket && a.endpoint.replace(/\/$/, "") === b.endpoint.replace(/\/$/, "");

/** Who still points at a location: the storage state and the upload rules. */
async function pointersAt(name: string): Promise<string[]> {
  const config = await findStorageConfig();
  const pointers: string[] = [];
  if (config?.activeLocation === name) pointers.push("active");
  if (config?.privateLocation === name) pointers.push("private");
  if (config?.fallbackLocation === name) pointers.push("fallback");
  if (config?.mirrorLocation === name) pointers.push("mirror");
  if ((await countPoliciesTargeting(name)) > 0) pointers.push("upload_policies");
  // …and a move between locations that is not over (#339): its target may hold no row yet.
  if (await migrationInFlightNames(name)) pointers.push("migration");
  return pointers;
}

/** Whether a private object, or a rule that sends private objects, is at this location. */
async function receivesPrivateFiles(name: string): Promise<boolean> {
  const pointers = await pointersAt(name);
  // A public mirror would be passed over in silence, and the copies stop.
  if (pointers.includes("private") || pointers.includes("mirror")) return true;
  const config = await findStorageConfig();
  if (!config?.privateLocation && pointers.includes("active")) return true;
  if ((await countPoliciesTargeting(name, true)) > 0) return true;
  return privateObjectAt(name);
}

export async function listLocations(): Promise<LocationView[]> {
  return (await listStorageLocations()).map(toLocationView);
}

export async function createLocation(input: LocationInput): Promise<LocationView> {
  const name = input.name;
  if (name === LOCAL_LOCATION || !TARGET_NAME_PATTERN.test(name)) {
    throw new BadRequestError({ messageKey: "storage.location_name_invalid", params: { name } });
  }
  const endpoint = normaliseEndpoint(input.endpoint);
  const uploadUrl = input.uploadUrl ? normaliseBrowserUrl(input.uploadUrl, "uploadUrl") : null;
  const publicBaseUrl = input.publicBaseUrl
    ? normaliseBrowserUrl(input.publicBaseUrl, "publicBaseUrl")
    : "";
  const isPublicBucket = input.isPublicBucket ?? false;

  // A name objects already live at (the environment's `s3`, or a named target)
  // may move its settings into the panel, but not to another bucket: the rows
  // say the objects are THERE.
  if (await holdsObjects(name)) {
    const env = environmentBucket(name);
    if (!env || !sameStore(env, { endpoint, bucket: input.bucket })) {
      throw new ConflictError({ messageKey: "storage.location_holds_objects", params: { name } });
    }
  }
  if (isPublicBucket && (await receivesPrivateFiles(name))) {
    throw new ConflictError({
      messageKey: "storage.location_receives_private_files",
      params: { name },
    });
  }

  const data: StorageLocationWrite = {
    endpoint,
    region: input.region || "auto",
    bucket: input.bucket,
    forcePathStyle: input.forcePathStyle ?? true,
    publicBaseUrl,
    uploadUrl,
    isPublicBucket,
    credentialsSealed: encryptSecret(
      JSON.stringify({ accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey }),
    ),
    credentialsFingerprint: credentialsFingerprint(input.accessKeyId),
  };
  let row: SafeStorageLocation;
  try {
    row = await createStorageLocation(name, data);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "storage.location_name_taken", params: { name } });
    }
    throw error;
  }
  await loadStorageRuntime();
  return toLocationView(row);
}

export interface LocationChange {
  field: string;
  from: string | boolean | null;
  to: string | boolean | null;
}

export async function updateLocation(
  name: string,
  patch: LocationPatch,
): Promise<{ location: LocationView; changes: LocationChange[] }> {
  const before = await findStorageLocation(name);
  if (!before) throw new NotFoundError({ messageKey: "storage.location_not_found" });

  const data: Partial<StorageLocationWrite> = {};
  const changes: LocationChange[] = [];
  const set = <K extends keyof StorageLocationWrite>(
    field: K,
    from: StorageLocationWrite[K],
    to: StorageLocationWrite[K] | undefined,
  ) => {
    if (to === undefined || to === from) return;
    data[field] = to;
    changes.push({
      field,
      from,
      to,
    });
  };
  set("endpoint", before.endpoint, patch.endpoint && normaliseEndpoint(patch.endpoint));
  set("bucket", before.bucket, patch.bucket);
  set("region", before.region, patch.region);
  set("forcePathStyle", before.forcePathStyle, patch.forcePathStyle);
  set(
    "publicBaseUrl",
    before.publicBaseUrl,
    patch.publicBaseUrl === undefined
      ? undefined
      : patch.publicBaseUrl && normaliseBrowserUrl(patch.publicBaseUrl, "publicBaseUrl"),
  );
  set(
    "uploadUrl",
    before.uploadUrl,
    patch.uploadUrl === undefined
      ? undefined
      : patch.uploadUrl && normaliseBrowserUrl(patch.uploadUrl, "uploadUrl"),
  );
  set("isPublicBucket", before.isPublicBucket, patch.isPublicBucket);

  if ((data.endpoint !== undefined || data.bucket !== undefined) && (await holdsObjects(name))) {
    throw new ConflictError({ messageKey: "storage.location_holds_objects", params: { name } });
  }
  // A move that is running copies to the bucket it was given, and asked once whether that
  // is public: neither may change under it (#339).
  if (
    (data.endpoint !== undefined || data.bucket !== undefined || data.isPublicBucket === true) &&
    (await migrationInFlightNames(name))
  ) {
    throw new ConflictError({
      messageKey: "storage.location_in_migration",
      params: { name },
    });
  }
  if (data.isPublicBucket === true && (await receivesPrivateFiles(name))) {
    throw new ConflictError({
      messageKey: "storage.location_receives_private_files",
      params: { name },
    });
  }
  if (patch.accessKeyId !== undefined || patch.secretAccessKey !== undefined) {
    if (!patch.accessKeyId || !patch.secretAccessKey) {
      throw new BadRequestError({ messageKey: "storage.credentials_pair" });
    }
    data.credentialsSealed = encryptSecret(
      JSON.stringify({ accessKeyId: patch.accessKeyId, secretAccessKey: patch.secretAccessKey }),
    );
    data.credentialsFingerprint = credentialsFingerprint(patch.accessKeyId);
    changes.push({
      field: "credentials",
      from: before.credentialsFingerprint,
      to: data.credentialsFingerprint,
    });
  }

  const after = await updateStorageLocation(name, patch.revision, data);
  if (!after) throw new ConflictError({ messageKey: "common.changed_since_read" });
  await loadStorageRuntime();
  return { location: toLocationView(after), changes };
}

/**
 * Remove a location of the panel's.
 *
 * One that was the mirror holds copies no row names, and every delete is
 * repeated there while it is known. Removing it ends that: a file erased
 * later, a person's among them, stays in that store. So it is refused until the
 * operator says so (`forgetCopies`), and the answer says what was given up. A
 * former mirror whose configuration has gone already is forgotten the same way.
 */
export async function removeLocation(
  name: string,
  options: { forgetCopies: boolean },
): Promise<{ forgotCopies: boolean; owedRemovals: number }> {
  const row = await findStorageLocation(name);
  const keepsCopies = ((await findStorageConfig())?.formerMirrors ?? []).includes(name);
  if (!row && !(keepsCopies && !isLocationConfigured(name)))
    throw new NotFoundError({ messageKey: "storage.location_not_found" });
  const pointers = await pointersAt(name);
  // Nothing to point elsewhere there: the move ends, or is cancelled (#358).
  if (pointers.includes("migration")) {
    throw new ConflictError({ messageKey: "storage.location_in_migration", params: { name } });
  }
  if (pointers.length > 0) {
    throw new ConflictError({
      messageKey: "storage.location_in_use",
      params: { name },
      terms: { by: pointers.map((use) => `storage.location_use.${use}`) },
      details: { by: pointers },
    });
  }
  if (await holdsObjects(name)) {
    throw new ConflictError({ messageKey: "storage.location_holds_objects", params: { name } });
  }
  if (keepsCopies && !options.forgetCopies) {
    throw new ConflictError({ messageKey: "storage.location_keeps_copies", params: { name } });
  }
  const owedRemovals = keepsCopies
    ? (await deleteLocationForgettingCopies(name)).owedRemovals
    : (await deleteStorageLocation(name), 0);
  await loadStorageRuntime();
  return { forgotCopies: keepsCopies, owedRemovals };
}

export interface ConnectionStep {
  ok: boolean;
  /** What the store answered, when it refused. Never a credential. */
  error: string | null;
}

export interface ConnectionTest {
  location: string;
  ok: boolean;
  put: ConnectionStep;
  head: ConnectionStep;
  delete: ConnectionStep;
}

const pending = (): ConnectionStep => ({ ok: false, error: null });

function describe(error: unknown): string {
  const named = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  const status = named.$metadata?.httpStatusCode;
  const code = named.Code ?? named.name ?? "Error";
  const text = error instanceof Error ? error.message : String(error);
  return `${code}${status ? ` (${status})` : ""}: ${text}`.slice(0, 300);
}

/**
 * Write, look up and delete a canary object, and say which step failed.
 *
 * Any configured location: the panel's, the environment's `s3`, a named target
 * or the disk. A failed write stops the test; the delete is tried whatever the
 * lookup answered, so nothing is left behind. The canary's key is new every
 * time, so two tests never meet.
 */
export async function testLocation(name: string): Promise<ConnectionTest> {
  if (!isLocationConfigured(name)) {
    throw new NotFoundError({ messageKey: "storage.location_not_found" });
  }
  const result: ConnectionTest = {
    location: name,
    ok: false,
    put: pending(),
    head: pending(),
    delete: pending(),
  };
  const key = `health/test-${randomBytes(8).toString("hex")}.txt`;
  let storage;
  try {
    storage = rawStorageFor(name);
    await storage.put({
      key,
      body: Buffer.from("quarkino storage connection test\n", "utf8"),
      contentType: "text/plain",
      cacheControl: "no-store",
    });
    result.put = { ok: true, error: null };
  } catch (error) {
    result.put = { ok: false, error: describe(error) };
    return result;
  }
  try {
    const head = await storage.headObject(key);
    result.head = head
      ? { ok: true, error: null }
      : { ok: false, error: "the object just written was not found" };
  } catch (error) {
    result.head = { ok: false, error: describe(error) };
  }
  try {
    await storage.delete(key);
    result.delete = { ok: true, error: null };
  } catch (error) {
    result.delete = { ok: false, error: describe(error) };
  }
  result.ok = result.put.ok && result.head.ok && result.delete.ok;
  return result;
}

/** Choose where private uploads and generated files go; null hands it back to the active location. */
export async function choosePrivateLocation(
  location: string | null,
): Promise<{ from: string | null; to: string | null }> {
  const config = await findStorageConfig();
  if (!config) throw new ConflictError({ messageKey: "storage.not_initialised" });
  if (location !== null) {
    if (!isLocationConfigured(location)) {
      throw new NotFoundError({ messageKey: "storage.location_not_found" });
    }
    if (isPublicLocation(location)) {
      throw new ConflictError({
        messageKey: "storage.private_location_public",
        params: { name: location },
      });
    }
  } else if (isPublicLocation(config.activeLocation)) {
    // Handing it back to a public active location would send the next invoice there.
    throw new ConflictError({
      messageKey: "storage.private_location_public",
      params: { name: config.activeLocation },
    });
  }
  await setPrivateLocation(location);
  await loadStorageRuntime();
  return { from: config.privateLocation, to: location };
}

export interface LocationStatus {
  name: string;
  /** Who configures it: the panel wins over the environment for one name. */
  source: "panel" | "environment";
  /** Whether anybody does. A name only rows, a rule or a setting mention has no store behind it. */
  configured: boolean;
  kind: "disk" | "s3";
  isPublic: boolean;
  reachable: boolean;
  /** Stored objects whose rows name this location, per kind (SQL table). */
  objects: Record<string, number>;
  /** The upload rules whose target is this location: each one keeps it from being removed. */
  uploadPolicies: { id: string; key: string; name: string }[];
}

export interface StorageStatus {
  activeLocation: string;
  privateLocation: string;
  /** Whether the private location is set, or follows the active one. */
  privateLocationSet: boolean;
  /** Where rows written before locations were recorded live: the environment's mode. */
  environmentLocation: string;
  fallbackLocation: string | null;
  mirrorLocation: string | null;
  formerMirrors: string[];
  locations: LocationStatus[];
  /** Rows that still name no location (zero after an upgrade), per kind. */
  unrecorded: Record<string, number>;
  /** The migration between locations, when one exists (filled by the migration job). */
  migration: StorageMigrationDto | null;
}

async function reachable(name: string): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), STATUS_PROBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([probeLocation(name).catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function storageStatus(): Promise<StorageStatus> {
  const config = await findStorageConfig();
  const runtime = storageRuntime();
  const names = new Set<string>([LOCAL_LOCATION]);
  if (isLocationConfigured(S3_LOCATION)) names.add(S3_LOCATION);
  for (const name of readStorageTargets().keys()) names.add(name);
  for (const name of runtime.panelLocations.keys()) names.add(name);
  const active = config?.activeLocation ?? envBaseLocation();
  names.add(active);
  if (config?.privateLocation) names.add(config.privateLocation);

  const rules = new Map<string, LocationStatus["uploadPolicies"]>();
  for (const { storageTarget, ...rule } of await listPoliciesWithTarget()) {
    names.add(storageTarget!);
    rules.set(storageTarget!, [...(rules.get(storageTarget!) ?? []), rule]);
  }

  const counts = await countObjectsByLocation(await objectTables());
  const unrecorded: Record<string, number> = {};
  const byLocation = new Map<string, Record<string, number>>();
  for (const row of counts) {
    if (row.location === null) {
      unrecorded[row.table] = row.count;
      continue;
    }
    names.add(row.location);
    const objects = byLocation.get(row.location) ?? {};
    objects[row.table] = row.count;
    byLocation.set(row.location, objects);
  }

  const sorted = [...names].sort();
  const reach = await Promise.all(
    sorted.map((name) => (isLocationConfigured(name) ? reachable(name) : Promise.resolve(false))),
  );
  return {
    activeLocation: active,
    privateLocation: config?.privateLocation ?? active,
    privateLocationSet: Boolean(config?.privateLocation),
    environmentLocation: envBaseLocation(),
    fallbackLocation: config?.fallbackLocation ?? null,
    mirrorLocation: config?.mirrorLocation ?? null,
    formerMirrors: config?.formerMirrors ?? [],
    locations: sorted.map((name, i) => ({
      name,
      source: runtime.panelLocations.has(name) ? "panel" : "environment",
      configured: isLocationConfigured(name),
      kind: name === LOCAL_LOCATION ? "disk" : "s3",
      isPublic: isPublicLocation(name),
      reachable: reach[i]!,
      objects: byLocation.get(name) ?? {},
      uploadPolicies: rules.get(name) ?? [],
    })),
    unrecorded,
    migration: await latestMigration(),
  };
}
