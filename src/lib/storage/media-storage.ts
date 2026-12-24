/**
 * Storage abstraction. Callers depend on this interface, never on the S3 SDK
 * directly, so a future provider swap (or an in-memory fake for tests) needs no
 * change above this line.
 */
import type { Readable } from "node:stream";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * Storage was asked for an object it does not hold (#192).
 *
 * Every driver's `getObject` rejects with this one error, whatever its own
 * store calls the condition, and it is a 404: the record is there and its file
 * is not, so there is nothing to serve and nothing the caller can repair. The
 * driver's own error stays as the `cause`. A store that could not be asked (a
 * credential, a network fault, a disk that will not be read) is never this.
 */
export class StoredObjectMissingError extends NotFoundError {
  constructor(
    readonly storageKey: string,
    cause: unknown,
  ) {
    super({
      message: `Storage holds no object under "${storageKey}".`,
      messageKey: "media.media_not_found",
    });
    this.name = "StoredObjectMissingError";
    this.cause = cause;
  }
}

export interface PutInput {
  body: Buffer;
  contentType: string;
  /**
   * Explicit object key. When omitted, a content-addressed key is derived from
   * the bytes (`media/<sha256>.<ext>`). Derived variants pass an explicit key.
   */
  key?: string;
  /** Cache-Control for the stored object; defaults to a long immutable cache. */
  cacheControl?: string;
}

export interface GetObjectResult {
  body: Readable;
  contentType?: string;
  contentLength?: number;
}

/**
 * A stream to store, with the key it goes under.
 *
 * The key is REQUIRED here, unlike {@link PutInput}, and that is the whole
 * difference. `put` derives a content-addressed key from the bytes, which it
 * can only do because it has them all; a stream has not been read yet. It is
 * also the right behaviour for the one caller: a generated export is an EVENT
 * that happens to have bytes, so two identical exports must be two objects —
 * content-addressing them would make one job's retention purge break another
 * job's download (D42.5).
 */
export interface PutStreamInput {
  body: Readable;
  contentType: string;
  key: string;
  cacheControl?: string;
  /**
   * The stream's length in bytes, when the caller knows it.
   *
   * S3 needs a length or a multipart upload; the caller here has just written
   * the file to disk and can stat it, which keeps the common case a single
   * PUT rather than a multipart negotiation.
   */
  contentLength?: number;
}

/**
 * What a client must POST to storage to upload ONE object (M60 T60.1).
 *
 * This is a **presigned POST policy**, not a presigned PUT URL, and the
 * difference is the whole point (D60.1). A presigned PUT pins the bucket, the
 * key and the expiry and nothing else: the holder chooses how many bytes to
 * send and what to call them. Only a POST policy carries `content-length-range`
 * and `starts-with` conditions that STORAGE evaluates before it accepts a byte,
 * which is what "the constraint is enforced by storage" has to mean if it is to
 * mean anything.
 *
 * Treat the whole object as a bearer credential: anyone holding it can write
 * one object, inside its conditions, until it expires. It carries no long-lived
 * credential — `test/unit/upload-grant-no-credentials.test.ts` asserts that by
 * serialising it and matching against the configured key and secret.
 */
export interface UploadGrant {
  /** The form action the client POSTs its multipart body to. */
  url: string;
  /**
   * The exact fields to send, in order, BEFORE the `file` part.
   *
   * S3 ignores every field that follows the file, so a client that appends
   * these is signing nothing. The order is part of the contract, not a detail.
   */
  fields: Record<string, string>;
  /** The key the object will land under. Derived server-side, never by the client. */
  key: string;
  /** When storage stops accepting a post under this grant. */
  expiresAt: Date;
}

/**
 * The conditions storage will enforce, as primitives.
 *
 * Deliberately NOT a `ResolvedUploadPolicy`. This file is the layer that
 * callers depend on instead of the S3 SDK, and a storage driver that imported a
 * media-service type would invert that. `uploadGrantConditions`
 * (`src/services/media/upload-grant-conditions.ts`) is the one place a policy
 * becomes one of these, so there is a single translation rather than one per
 * driver.
 */
export interface UploadGrantInput {
  /** The object key the grant is minted for. */
  key: string;
  /** Inclusive lower bound on the object's size, in bytes. */
  minBytes: number;
  /** Inclusive upper bound on the object's size, in bytes. */
  maxBytes: number;
  /**
   * A `starts-with` condition on `Content-Type`, or `undefined` for no
   * condition of this sort.
   *
   * `undefined` is what an EMPTY policy allow-list produces, and it is not an
   * oversight: `UploadPolicy` documents an empty `allowedMimeTypes` as "no
   * constraint of this sort" (`schema.prisma`, and `mimeAllowed` in
   * `policy-enforcement.ts` returns true for it). A grant that invented a
   * constraint the policy does not impose would refuse uploads the in-process
   * path accepts, and the two paths agreeing is exit criterion 3.
   */
  contentTypePrefix?: string;
  /** How long the grant is good for. */
  expiresInSeconds: number;
}

/**
 * What storage says an object IS, without fetching its bytes (M60 T60.1).
 *
 * `contentLength` is the length storage actually holds, which is the number the
 * confirm step applies the policy to — never the size the client declared when
 * it asked for the grant (T60.4 AC 7).
 */
export interface ObjectHead {
  contentLength: number;
  contentType?: string;
  etag?: string;
}

export interface MediaStorage {
  /** Store bytes and return the object key they were stored under. */
  put(input: PutInput): Promise<string>;
  /**
   * Store a stream under an explicit key (M42 T42.1b).
   *
   * Added for the export engine, which must never hold a whole file in memory
   * — `put` takes a Buffer, and buffering a generated export to hand it over
   * would undo the flat-memory guarantee at the last step.
   */
  putStream(input: PutStreamInput): Promise<string>;
  /**
   * Fetch an object's bytes as a stream (used by the /media proxy). Rejects
   * with {@link StoredObjectMissingError} when there is no such object.
   */
  getObject(key: string): Promise<GetObjectResult>;
  /** Remove an object. Idempotent — deleting a missing key is a no-op. */
  delete(key: string): Promise<void>;
  /** The public URL an object is served from (raw storage URL). */
  publicUrl(key: string): string;
  /**
   * Mint a grant a client can upload one object under, direct to storage (M60
   * T60.1).
   *
   * The conditions come from a policy, never from a caller — see
   * {@link UploadGrantInput}. The key is chosen by the server and is a
   * condition of the grant, so a holder cannot write anywhere else.
   */
  createUploadGrant(input: UploadGrantInput): Promise<UploadGrant>;
  /**
   * What storage holds under a key, or `null` when it holds nothing (M60
   * T60.1).
   *
   * `null` rather than a throw, so "was it uploaded?" is answerable without a
   * try/catch at every call site and without fetching the bytes to find out.
   */
  headObject(key: string): Promise<ObjectHead | null>;
}

/**
 * Read an object back out of storage, whole (M60 T60.8).
 *
 * Two callers now need the original bytes again — the rendition regeneration
 * pass and a focal-point change — and both had to turn a stream into a Buffer
 * to hand to `sharp`, which cannot work on a stream. It lives here rather than
 * in either caller so the second one did not become a second copy.
 *
 * Whole, deliberately: this is for an ORIGINAL that is about to be re-encoded,
 * and the image pipeline's own cap (`MAX_IMAGE_BYTES`) is what bounds it. Do
 * not reach for this to serve bytes — the proxy streams, and it should.
 */
export async function readObjectBytes(storage: MediaStorage, key: string): Promise<Buffer> {
  const object = await storage.getObject(key);
  const chunks: Buffer[] = [];
  for await (const chunk of object.body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBufferLike));
  }
  return Buffer.concat(chunks);
}

/**
 * Immutable, one-year cache — safe because keys are content-addressed, so the
 * bytes behind a key never change.
 */
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
