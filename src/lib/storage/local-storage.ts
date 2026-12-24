import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { contentKey, extFromMimeSafe, joinPublicUrl } from "./keys.js";
import {
  IMMUTABLE_CACHE_CONTROL,
  StoredObjectMissingError,
  type GetObjectResult,
  type MediaStorage,
  type ObjectHead,
  type PutInput,
  type PutStreamInput,
  type UploadGrant,
  type UploadGrantInput,
} from "./media-storage.js";

/**
 * Filesystem-backed {@link MediaStorage} — the path a deployment WITHOUT object
 * storage runs on (M60 T60.1, T60.7).
 *
 * ## It is not a test double
 *
 * This is a white-label product that must install on a single box with no
 * bucket, so the in-process path is a first-class deployment shape and not a
 * fallback in name (#50). The suite runs the media tests against both this and
 * the S3 driver, and exit criterion 3 of M60 is that they agree — which is only
 * checkable because both implement the SAME interface, including the two
 * members direct uploads need.
 *
 * ## What "storage enforces the constraint" means here
 *
 * For S3 it means an S3 POST policy: the provider refuses an over-sized or
 * wrong-typed body before accepting a byte (D60.1). There is no provider here,
 * so this driver IS the storage, and {@link acceptLocalUpload} is where it
 * refuses — before anything is written, from the conditions inside a SIGNED
 * policy document the client cannot edit. The route that receives the post
 * calls it and does not re-implement a single condition; a second enforcer at
 * the route is the failure D60.1 is about, arriving by the other door.
 *
 * The policy document is deliberately shaped like S3's — base64 JSON under a
 * `Policy` field, with a `conditions` array using S3's own condition spelling —
 * so one test can decode a grant from either driver and assert the same things
 * about it. It carries an extra `Signature` field, because the local driver has
 * no request signing around it to lean on.
 */

export interface LocalStorageConfig {
  /** Directory objects live under. One file per key, keys nested as paths. */
  root: string;
  /** Public prefix objects are served from. */
  publicBaseUrl: string;
  /** The URL a client POSTs a grant's multipart body to. */
  uploadUrl: string;
  /** HMAC key for grant policy documents. Never leaves this process. */
  signingSecret: string;
}

/** One condition inside a policy document, in S3's spelling. */
export type GrantCondition =
  | ["content-length-range", number, number]
  | ["starts-with", string, string]
  | Record<string, string>;

/**
 * The decoded body of a grant's `Policy` field.
 *
 * `expiration` is an ISO-8601 instant and `conditions` is the array storage
 * evaluates — the same two members an S3 POST policy carries, so a reader of
 * one is a reader of the other.
 */
export interface GrantPolicyDocument {
  expiration: string;
  conditions: GrantCondition[];
}

/** The field a grant's policy document travels in, in both drivers. */
export const GRANT_POLICY_FIELD = "Policy";
/** The field the local driver's signature travels in. S3 signs the request instead. */
export const GRANT_SIGNATURE_FIELD = "Signature";

/**
 * Read a grant's policy document back out of its fields.
 *
 * Driver-agnostic on purpose: T60.3 AC 1 is a claim about what STORAGE will
 * enforce, and a test that could only read one driver's grant would have to
 * make that claim twice in two shapes.
 */
export function decodeGrantPolicy(fields: Record<string, string>): GrantPolicyDocument {
  const encoded = fields[GRANT_POLICY_FIELD];
  if (!encoded) throw new Error(`Grant carries no ${GRANT_POLICY_FIELD} field`);
  return JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as GrantPolicyDocument;
}

/**
 * Why a local upload was refused.
 *
 * A separate class rather than one of the app's HTTP errors: this is the
 * STORAGE layer refusing, in the place S3 would have refused, and the route
 * above it decides what that becomes on the wire. Giving it an app error here
 * would put a response shape in the storage driver.
 */
export class LocalUploadRefused extends Error {
  constructor(readonly condition: string) {
    super(`Local upload refused: ${condition}`);
    this.name = "LocalUploadRefused";
  }
}

/**
 * The path a key maps to, refusing anything that would escape the root.
 *
 * A key reaches this from a signed policy document, so it is not directly
 * attacker-chosen — but `media/../../etc/passwd` written by a bug is the same
 * file either way, and a storage driver that can be talked out of its own
 * directory is worth stopping here rather than trusting every caller above it.
 */
function pathFor(root: string, key: string): string {
  const absoluteRoot = resolve(root);
  const target = resolve(absoluteRoot, normalize(key));
  if (target !== absoluteRoot && !target.startsWith(absoluteRoot + sep)) {
    throw new Error(`Refusing an object key that escapes the storage root: ${key}`);
  }
  return target;
}

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

/** Constant-time signature comparison, on the `preview-token.ts` precedent. */
function signatureMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One condition, applied to what actually arrived. */
function conditionHolds(
  condition: GrantCondition,
  observed: { key: string; contentType: string; sizeBytes: number },
): boolean {
  if (Array.isArray(condition)) {
    if (condition[0] === "content-length-range") {
      const [, min, max] = condition;
      return observed.sizeBytes >= min && observed.sizeBytes <= max;
    }
    // ["starts-with", "$Content-Type", prefix] — the `$` names a form field, as
    // it does in an S3 policy.
    const [, field, prefix] = condition;
    const value =
      field === "$Content-Type" ? observed.contentType : field === "$key" ? observed.key : "";
    return value.startsWith(prefix);
  }
  // An equality condition: `{ key: "media/…" }`.
  return Object.entries(condition).every(([field, expected]) =>
    field === "key"
      ? observed.key === expected
      : field === "Content-Type"
        ? observed.contentType === expected
        : false,
  );
}

export interface LocalUploadPost {
  /** The form fields the client sent, exactly as the grant handed them over. */
  fields: Record<string, string>;
  /** The content type of the `file` part. */
  contentType: string;
  /** The bytes of the `file` part. */
  body: Buffer;
}

/**
 * Accept a client's post against a grant this driver minted (M60 T60.1).
 *
 * The local half of "the constraint is enforced by storage". Everything is
 * checked against the SIGNED policy document — the signature first, so a
 * tampered condition never reaches the comparison that would have honoured it,
 * then the expiry, then every condition in the array. Only after all of them
 * does a byte reach the disk.
 *
 * The key comes from the policy's own `key` condition and NEVER from the form:
 * a client that posts a different `key` field is refused by that condition, and
 * even a client that somehow satisfied it would still write where the policy
 * says (T60.3 AC 3).
 */
/**
 * What a signed policy permits, decided **before a byte of the body is read**
 * (#1034).
 *
 * 🔴 `acceptLocalUpload` was handed `body` as an argument, so the controller
 * buffered the whole file part first and the signature was checked second. The
 * endpoint is deliberately unauthenticated — the signed policy IS the
 * credential, exactly as on S3 — so an anonymous caller holding nothing could
 * make an `in_process` instance buffer up to the multipart ceiling, 200 MB,
 * per request. The check was correct and it ran too late to be a check.
 *
 * Everything decidable without the body is decided here: the signature, the
 * policy's shape, its expiry, the key it names, and every condition that reads
 * the key or the content type. What comes back is the key to write and the byte
 * range the policy itself allows, so the caller can bound its own read by the
 * grant rather than by a global limit.
 */
export function authoriseLocalUpload(
  config: LocalStorageConfig,
  post: Omit<LocalUploadPost, "body">,
  now: Date = new Date(),
): { key: string; minBytes: number; maxBytes: number } {
  const encoded = post.fields[GRANT_POLICY_FIELD];
  const signature = post.fields[GRANT_SIGNATURE_FIELD];
  if (!encoded || !signature) throw new LocalUploadRefused("missing policy or signature");
  if (!signatureMatches(signature, sign(encoded, config.signingSecret))) {
    throw new LocalUploadRefused("signature");
  }

  let policy: GrantPolicyDocument;
  try {
    policy = decodeGrantPolicy(post.fields);
  } catch {
    throw new LocalUploadRefused("malformed policy");
  }
  if (Date.parse(policy.expiration) <= now.getTime()) throw new LocalUploadRefused("expired");

  // The key the POLICY names, not the one the form carries.
  const keyed = policy.conditions.find(
    (condition): condition is Record<string, string> =>
      !Array.isArray(condition) && typeof condition.key === "string",
  );
  if (!keyed?.key) throw new LocalUploadRefused("policy names no key");

  let minBytes = 0;
  let maxBytes = Number.POSITIVE_INFINITY;
  const observed = { key: post.fields.key ?? "", contentType: post.contentType, sizeBytes: 0 };
  for (const condition of policy.conditions) {
    // The one condition the body decides. Its bounds are returned instead, so
    // the caller reads at most what this grant was already allowed to write.
    if (Array.isArray(condition) && condition[0] === "content-length-range") {
      minBytes = condition[1];
      maxBytes = condition[2];
      continue;
    }
    if (!conditionHolds(condition, observed)) {
      throw new LocalUploadRefused(
        Array.isArray(condition) ? String(condition[0]) : Object.keys(condition).join(","),
      );
    }
  }
  return { key: keyed.key, minBytes, maxBytes };
}

/** The size condition, applied once the body is in hand. */
export function assertLocalUploadSize(
  bounds: { minBytes: number; maxBytes: number },
  sizeBytes: number,
): void {
  if (sizeBytes < bounds.minBytes || sizeBytes > bounds.maxBytes) {
    throw new LocalUploadRefused("content-length-range");
  }
}

/** Write the object a `authoriseLocalUpload` call approved. */
export async function writeLocalUpload(
  config: LocalStorageConfig,
  key: string,
  body: Buffer,
): Promise<void> {
  const path = pathFor(config.root, key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
}

/**
 * Read at most `limit` bytes, and destroy the source rather than just stopping.
 *
 * Returning early without destroying it leaves the rest of the request body
 * arriving at a listener nobody drains, which is the same cost with an extra
 * step. The refusal is `LocalUploadRefused("content-length-range")`, so an
 * oversized body lands on the same 403 the buffered path gives it — one answer
 * for one condition, whichever door the bytes came through.
 */
async function readBounded(source: AsyncIterable<Buffer>, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > limit) {
      (source as { destroy?: () => void }).destroy?.();
      throw new LocalUploadRefused("content-length-range");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The post as it actually arrives: fields first, then a file STREAM (#1034).
 *
 * 🔴 This is the entry point the HTTP route uses, and it exists because the
 * buffered one could not be used safely from there. `acceptLocalUpload` takes
 * `body` as an argument, so the caller had to have the whole file part in
 * memory before the signature was looked at — and this endpoint holds no
 * session by design, the signed policy being the credential. An anonymous
 * caller holding nothing could make an `in_process` instance buffer up to the
 * multipart ceiling, 200 MB, per request.
 *
 * Here the order is the safe one and it is the DRIVER's, not the route's:
 * authorise from the fields, then read the stream bounded by the byte range
 * that same policy already permitted, then apply the size condition and write.
 * The route evaluates nothing — which is the property
 * `local-upload.test.ts`'s AC 5 asserts structurally, and which it warns is
 * usually lost to exactly this repair done one layer too high.
 */
export async function acceptLocalUploadStream(
  config: LocalStorageConfig,
  post: Omit<LocalUploadPost, "body"> & { file: AsyncIterable<Buffer> },
  now: Date = new Date(),
): Promise<{ key: string }> {
  const bounds = authoriseLocalUpload(config, post, now);
  const body = await readBounded(post.file, bounds.maxBytes);
  assertLocalUploadSize(bounds, body.length);
  await writeLocalUpload(config, bounds.key, body);
  return { key: bounds.key };
}

/**
 * The whole post, body included — the buffered form, kept for callers that
 * already hold the bytes (the tests, and the S3-parity fixtures).
 *
 * The HTTP controller does NOT use this: it authorises first and reads second,
 * which is the entire point of #1034.
 */
export async function acceptLocalUpload(
  config: LocalStorageConfig,
  post: LocalUploadPost,
  now: Date = new Date(),
): Promise<{ key: string }> {
  const bounds = authoriseLocalUpload(config, post, now);
  assertLocalUploadSize(bounds, post.body.length);
  await writeLocalUpload(config, bounds.key, post.body);
  return { key: bounds.key };
}

export function createLocalStorage(config: LocalStorageConfig): MediaStorage {
  const write = async (key: string, body: Buffer): Promise<void> => {
    const path = pathFor(config.root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  };

  return {
    async put({ body, contentType, key }: PutInput): Promise<string> {
      const objectKey = key ?? contentKey(body, extFromMimeSafe(contentType));
      await write(objectKey, body);
      return objectKey;
    },

    async putStream({ body, key }: PutStreamInput): Promise<string> {
      const path = pathFor(config.root, key);
      await mkdir(dirname(path), { recursive: true });
      // Streamed to disk rather than buffered, for the reason `putStream` exists
      // at all (M42 T42.1b): a generated export must never be held whole in
      // memory, and a local driver that buffered it would undo that on exactly
      // the deployment least able to afford it.
      await pipeline(body, createWriteStream(path));
      return key;
    },

    async getObject(key: string): Promise<GetObjectResult> {
      const path = pathFor(config.root, key);
      const info = await stat(path).catch((error: unknown) => {
        // Only ENOENT is "no such object", as in `headObject` below.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new StoredObjectMissingError(key, error);
        }
        throw error;
      });
      return { body: createReadStream(path), contentLength: info.size };
    },

    async delete(key: string): Promise<void> {
      // `force` makes this idempotent, which the interface requires: deleting a
      // key that is already gone is a no-op, not an error.
      await rm(pathFor(config.root, key), { force: true });
    },

    publicUrl(key: string): string {
      return joinPublicUrl(config.publicBaseUrl, key);
    },

    createUploadGrant({
      key,
      minBytes,
      maxBytes,
      contentTypePrefix,
      expiresInSeconds,
    }: UploadGrantInput): Promise<UploadGrant> {
      const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
      const conditions: GrantCondition[] = [
        // The key is a CONDITION, not merely a field: a client that changes the
        // form's `key` fails this and writes nothing.
        { key },
        ["content-length-range", minBytes, maxBytes],
      ];
      // Absent for an empty policy allow-list — "no constraint of this sort",
      // exactly as `UploadGrantInput.contentTypePrefix` documents.
      if (contentTypePrefix !== undefined) {
        conditions.push(["starts-with", "$Content-Type", contentTypePrefix]);
      }
      const document: GrantPolicyDocument = {
        expiration: expiresAt.toISOString(),
        conditions,
      };
      const encoded = Buffer.from(JSON.stringify(document), "utf8").toString("base64");
      return Promise.resolve({
        url: config.uploadUrl,
        fields: {
          key,
          [GRANT_POLICY_FIELD]: encoded,
          // The HMAC, never the secret. `upload-grant-no-credentials.test.ts`
          // serialises the whole grant and matches it against the configured
          // secret precisely because this is where one would leak.
          [GRANT_SIGNATURE_FIELD]: sign(encoded, config.signingSecret),
        },
        key,
        expiresAt,
      });
    },

    async headObject(key: string): Promise<ObjectHead | null> {
      try {
        const info = await stat(pathFor(config.root, key));
        return { contentLength: info.size };
      } catch (error) {
        // ENOENT is the ANSWER "nothing was uploaded here". Anything else — a
        // permission problem, a full disk — is a real failure and must not be
        // flattened into "absent", which would let the sweep read a broken
        // mount as a directory full of nothing.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
  };
}

/** Env keys the local driver needs; used both to read and to assert config. */
export const LOCAL_STORAGE_ENV_KEYS = ["MEDIA_LOCAL_ROOT", "MEDIA_LOCAL_PUBLIC_BASE_URL"] as const;

/**
 * Read the local driver's config from the environment.
 *
 * The upload URL is derived from `PUBLIC_APP_URL` rather than configured
 * separately: it is this API's own route, so a second setting could only ever
 * be wrong. The signing secret is `JWT_SECRET` — one process mints and verifies
 * these, they live for minutes, and adding a fourth secret to provision would
 * be a cost every white-label instance pays for no separation it does not
 * already have.
 */
export function readLocalConfigFromEnv(): LocalStorageConfig {
  const appUrl = process.env.PUBLIC_APP_URL ?? "http://localhost:4000";
  const root = process.env.MEDIA_LOCAL_ROOT || join(process.cwd(), "var", "media");
  return {
    root,
    // No HTTP default (#158): `…/media/objects` was never a route, and a URL
    // that looks servable invites somebody to serve the directory — which would
    // publish every private file in it. The raw URL is internal (the proxy
    // hands out `/media/<id>`), so the honest default names the disk.
    publicBaseUrl: process.env.MEDIA_LOCAL_PUBLIC_BASE_URL || `file://${root}`,
    uploadUrl: `${appUrl.replace(/\/+$/, "")}${LOCAL_UPLOAD_PATH}`,
    signingSecret: process.env.JWT_SECRET ?? "",
  };
}

/** The route a local grant posts to. Declared here so the driver and the route agree. */
export const LOCAL_UPLOAD_PATH = "/media/uploads/local";

/** Cache-Control the local driver would serve with, kept so the two drivers agree. */
export const LOCAL_CACHE_CONTROL = IMMUTABLE_CACHE_CONTROL;
