import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  StoredObjectMissingError,
  type MediaStorage,
  type PutStreamInput,
} from "../../src/lib/storage/media-storage.js";

/**
 * The `putStream` half of a `MediaStorage` fake (M42 T42.1b).
 *
 * Several suites keep their own in-memory storage — the image pipeline, the
 * personal-data export, the erasure — each shaped to what it is testing. When
 * the interface grew `putStream`, all four stopped compiling for the same
 * reason, and the choice was to rewrite four fakes into one or to give them the
 * one method they were missing.
 *
 * This is the second, deliberately. Those fakes belong to their own milestones
 * and their differences are meaningful — one throws from `getObject` to prove
 * it is never called, another records deletions — so collapsing them would be
 * this milestone rewriting three others' tests to save four lines each. What
 * they can share is the part that has no opinion: read the stream, hand back
 * the bytes.
 */
export async function collectStream(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

/** A `putStream` that stores into the same map the fake's `put` uses. */
export function memoryPutStream(objects: Map<string, Buffer>): MediaStorage["putStream"] {
  return async ({ body, key }: PutStreamInput): Promise<string> => {
    objects.set(key, await collectStream(body));
    return key;
  };
}

/**
 * The two members M60 T60.1 added, for a fake on a path that never mints one.
 *
 * Same reasoning as {@link memoryPutStream}, and the same shape as the
 * `putStream() { throw }` those fakes already carry: an invoice render and an
 * order-document download read and write objects, and neither has any business
 * issuing an upload grant. A fake that returned a plausible grant would let a
 * future call site reach for one here and never be told.
 */
export function grantNotOnThisPath(): MediaStorage["createUploadGrant"] {
  return () => Promise.reject(new Error("createUploadGrant is not part of this path"));
}

/** A `headObject` over the same map the fake's `put` uses; `null` for a missing key. */
export function memoryHeadObject(objects: Map<string, Buffer>): MediaStorage["headObject"] {
  return (key: string) => {
    const bytes = objects.get(key);
    return Promise.resolve(bytes ? { contentLength: bytes.length } : null);
  };
}

/**
 * A whole in-memory `MediaStorage` (#158), for suites that need a working
 * location rather than one method of one: the location layer, the migration
 * between locations, the private links. `objects` is exposed so a test can
 * look at what landed, plant a missing key, or corrupt one.
 */
export function memoryStorage(
  name = "memory",
  objects: Map<string, Buffer> = new Map(),
): MediaStorage & { objects: Map<string, Buffer>; deleted: string[] } {
  const deleted: string[] = [];
  return {
    objects,
    deleted,
    async put({ body, key, contentType }) {
      const objectKey =
        key ??
        `media/${createHash("sha256").update(body).digest("hex")}.${contentType.split("/")[1] ?? "bin"}`;
      objects.set(objectKey, Buffer.from(body));
      return objectKey;
    },
    putStream: memoryPutStream(objects),
    async getObject(key) {
      const bytes = objects.get(key);
      if (!bytes) {
        // What both real drivers reject with (#192).
        throw new StoredObjectMissingError(key, new Error(`NoSuchKey: ${key}`));
      }
      return { body: Readable.from([bytes]), contentLength: bytes.length };
    },
    async delete(key) {
      deleted.push(key);
      objects.delete(key);
    },
    publicUrl: (key) => `memory://${name}/${key}`,
    createUploadGrant: grantNotOnThisPath(),
    headObject: memoryHeadObject(objects),
  };
}
