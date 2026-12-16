import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createLocalStorage, acceptLocalUpload } =
  await import("../../src/lib/storage/local-storage.js");
const { confirmUploadGrant, issueUploadGrant } =
  await import("../../src/services/media/upload-grant.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * The two deployment shapes produce the SAME asset (M60 T60.7 AC 1, AC 2).
 *
 * ## Why one parameterised describe and not two files
 *
 * The claim of the mode flag is not that each path works — two separate files
 * would prove that and nothing more. It is that they AGREE, and the only way to
 * assert agreement is to run one sequence twice and compare the rows. The
 * breakdown's own test note says so: a local-only test proves the local path
 * works and says nothing about the two modes agreeing, which is the whole claim.
 *
 * ## What stands in for S3, and what does not
 *
 * The `direct` case runs against an in-memory driver shaped like the S3 one.
 * That is deliberate and it is stated rather than hidden: a hermetic suite
 * cannot reach a bucket, and what a REAL provider does with a POST policy's
 * conditions is measured in `test/integration/media-direct-upload-live.test.ts`
 * against Contabo. What this file asserts is on our side of that line — the
 * server's own behaviour, which is identical in both modes or the flag is a lie.
 *
 * The `in_process` case uses the REAL local driver against a real directory,
 * including `acceptLocalUpload`, so the in-process half is not a fake at all.
 *
 * Scenario-first:
 *   MP1. an image round-trips, and the `Asset` rows are equal column by column.
 *   MP2. a document round-trips, so the parity is not an image-pipeline
 *        coincidence.
 *   MP3. dedupe behaves identically — the same bytes twice yield one asset.
 *   MP4. the grant's own shape agrees on what matters to a client: a URL, the
 *        fields to send, and an expiry.
 */

const SECRET = "parity-signing-secret-long-enough-for-hmac";

/** An in-memory driver shaped like the S3 one — see the file comment. */
function directStorage() {
  const objects = new Map<string, Buffer>();
  const storage: MediaStorage = {
    async put({ body, contentType, key }) {
      const { contentKey, extFromMimeSafe } = await import("../../src/lib/storage/keys.js");
      const objectKey = key ?? contentKey(body, extFromMimeSafe(contentType));
      objects.set(objectKey, body);
      return objectKey;
    },
    async putStream({ body, key }) {
      objects.set(key, await collectStream(body));
      return key;
    },
    getObject(key) {
      const body = objects.get(key);
      if (!body) return Promise.reject(new Error(`no object at ${key}`));
      return Promise.resolve({
        body: Readable.from([body]),
        contentType: "application/octet-stream",
      });
    },
    headObject(key) {
      const body = objects.get(key);
      return Promise.resolve(body ? { contentLength: body.length } : null);
    },
    delete(key) {
      objects.delete(key);
      return Promise.resolve();
    },
    publicUrl: (key) => `https://cdn.test/${key}`,
    createUploadGrant({ key, expiresInSeconds }) {
      return Promise.resolve({
        url: "https://storage.test/bucket",
        fields: { key, Policy: "cG9saWN5", "X-Amz-Signature": "sig" },
        key,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      });
    },
  } as MediaStorage;
  return {
    storage,
    /** Put the bytes where the grant says, the way a browser's POST would. */
    post: async (fields: Record<string, string>, body: Buffer) => {
      objects.set(fields.key!, body);
    },
  };
}

/** The REAL filesystem driver, plus the route's own accept function. */
async function inProcessStorage() {
  const config = {
    root: await mkdtemp(join(tmpdir(), "m60-parity-")),
    publicBaseUrl: "https://cdn.test/objects",
    uploadUrl: "http://localhost:4000/media/uploads/local",
    signingSecret: SECRET,
  };
  return {
    storage: createLocalStorage(config),
    // Through `acceptLocalUpload`, not through `put`: the in-process half of
    // the claim is that the SIGNED grant works, and writing the file directly
    // would skip the only part of this path that can refuse.
    post: async (fields: Record<string, string>, body: Buffer, contentType: string) => {
      await acceptLocalUpload(config, { fields, contentType, body });
    },
  };
}

interface Mode {
  name: "direct" | "in_process";
  make: () => Promise<{
    storage: MediaStorage;
    post: (fields: Record<string, string>, body: Buffer, contentType: string) => Promise<void>;
  }>;
}

const MODES: Mode[] = [
  { name: "direct", make: () => Promise.resolve(directStorage()) },
  { name: "in_process", make: inProcessStorage },
];

const png = (width = 40, height = 40): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: 9, g: 140, b: 220 } } })
    .png()
    .toBuffer();

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(96, 0x20),
  Buffer.from("%%EOF"),
]);

let actor: { id: string; organizationId: string };

beforeEach(async () => {
  await resetDatabase();
  const user = await prisma.user.create({ data: { email: `parity-${Date.now()}@example.test` } });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
  vi.clearAllMocks();
});

/** Issue, post the bytes where the grant says, confirm. */
async function roundTrip(
  mode: Mode,
  bytes: Buffer,
  contentType: string,
  originalName: string,
  policyKey = "default",
) {
  const { storage, post } = await mode.make();
  const issued = await issueUploadGrant(
    actor,
    { policyKey, originalName, contentType, sizeBytes: bytes.length },
    storage,
  );
  await post(issued.grant.fields, bytes, contentType);
  const { asset } = await confirmUploadGrant(actor, issued.row.id, storage);
  return { asset, issued, storage };
}

/** The columns the pipeline fills — the ones a divergence would show up in. */
function comparable(asset: Record<string, unknown>) {
  return {
    kind: asset.kind,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    checksum: asset.checksum,
    storageKey: asset.storageKey,
    isPrivate: asset.isPrivate,
    scanStatus: asset.scanStatus,
    variantKeys: Object.keys((asset.variants ?? {}) as Record<string, unknown>).sort(),
  };
}

describe("MP1/MP2 — the same bytes produce the same asset in both modes", () => {
  it("AC 1/AC 2: an image is identical column by column", async () => {
    const bytes = await png();
    const direct = await roundTrip(MODES[0]!, bytes, "image/png", "hero.png");
    await resetDatabase();
    const user = await prisma.user.create({ data: { email: "parity-2@example.test" } });
    actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
    const local = await roundTrip(MODES[1]!, bytes, "image/png", "hero.png");

    // Column by column, not `toBeDefined()` on a few fields. A second
    // implementation of the acceptance path is exactly what this milestone must
    // not produce, and it would show up here as one differing column.
    expect(comparable(local.asset as unknown as Record<string, unknown>)).toEqual(
      comparable(direct.asset as unknown as Record<string, unknown>),
    );
  });

  it("AC 2: a document too, so the parity is not an image-pipeline coincidence", async () => {
    const direct = await roundTrip(MODES[0]!, PDF, "application/pdf", "form.pdf", "form_file");
    await resetDatabase();
    const user = await prisma.user.create({ data: { email: "parity-3@example.test" } });
    actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
    const local = await roundTrip(MODES[1]!, PDF, "application/pdf", "form.pdf", "form_file");

    expect(comparable(local.asset as unknown as Record<string, unknown>)).toEqual(
      comparable(direct.asset as unknown as Record<string, unknown>),
    );
    expect(local.asset.kind).toBe("RAW");
  });
});

describe.each(MODES)("MP3/MP4 — each mode on its own ($name)", (mode) => {
  it("dedupes identical bytes to one asset", async () => {
    const bytes = await png(24, 24);
    const first = await roundTrip(mode, bytes, "image/png", "a.png");
    const second = await roundTrip(mode, bytes, "image/png", "b.png");

    expect(second.asset.id).toBe(first.asset.id);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("the grant carries a URL, the fields to send, and an expiry", async () => {
    const { storage } = await mode.make();
    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "x.png", contentType: "image/png", sizeBytes: 1024 },
      storage,
    );
    expect(issued.grant.url).toMatch(/^https?:\/\//);
    expect(issued.grant.fields.key).toBe(issued.grant.key);
    expect(issued.grant.expiresAt.getTime()).toBeGreaterThan(Date.now());
    // The key is the SERVER's in both modes — a client never suggests one, and
    // a mode that let it would be the leak D60.1 is about.
    expect(issued.grant.key).toMatch(/^uploads\/staging\/default\/[0-9a-f]{32}\.png$/);
  });
});
