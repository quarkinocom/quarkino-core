import type { Readable } from "node:stream";
import type { MediaStorage, PutStreamInput } from "../../src/lib/storage/media-storage.js";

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
