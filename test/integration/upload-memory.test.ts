import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { issueUploadGrant } = await import("../../src/services/media/upload-grant.service.js");
const { acceptUpload } = await import("../../src/services/media/media.service.js");
const { loadPolicyByKey } = await import("../../src/services/media/policy-resolution.js");
const { maxBytesForKind } = await import("../../src/services/media/upload-policy.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * What a large upload costs this process on the direct path (M60 T60.7 AC 4,
 * and #50's own AC 9).
 *
 * ## The claim, stated precisely enough to be measurable
 *
 * "Memory is flat" cannot mean "no upload ever occupies memory" — the confirm
 * step reads the object once, through `bufferWithCeiling`, so that the bytes
 * this server is about to make an assertion about are bytes it has actually
 * looked at. What the direct path removes is the cost of the TRANSFER: while a
 * browser spends four minutes sending a gigabyte, this process holds nothing at
 * all, because the bytes are not going through it.
 *
 * So the measurable claim is: **grant issuance does not scale with the declared
 * size, and does not scale with how many uploads are in flight.** That is the
 * property the in-process path does not have, and it is the whole reason #50
 * exists.
 *
 * ## The method, so the number can be reproduced
 *
 * `heapUsed + arrayBuffers` either side of N issuances, with a forced
 * collection where the runtime allows one. The numbers this produced, the load
 * average they were taken under, and the caveat above are in the merge request.
 */

const MEGABYTE = 1024 * 1024;
const ISSUANCES = 50;

/**
 * The largest size a grant may declare for a VIDEO, read from the policy rather
 * than chosen.
 *
 * Two earlier versions of this test picked a number and were refused before a
 * grant was minted: 512 MB by `enforceOuterSize`, then the outer ceiling itself
 * by `enforceDescriptor`, because the outer ceiling is the MAXIMUM ACROSS KINDS
 * and an image's own cap is far below it. Both times the measurement had
 * measured the refusal.
 *
 * So the number is read from the kind actually being declared, which keeps it
 * the largest legitimate claim even if a policy changes, and keeps the two runs
 * comparable: the same code path twice, with only the declared size differing.
 */
async function largestDeclarableVideo(): Promise<number> {
  const policy = await loadPolicyByKey("default");
  return maxBytesForKind(policy, "VIDEO");
}

/** Storage that records grants and never sees a byte — which is the point. */
function grantOnlyStorage(): MediaStorage {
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
      return Promise.resolve({ body: Readable.from([body]) });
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
        fields: { key },
        key,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      });
    },
  };
  return storage;
}

let actor: { id: string; organizationId: string };

beforeEach(async () => {
  await resetDatabase();
  const user = await prisma.user.create({ data: { email: `mem-${Date.now()}@example.test` } });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
  await prisma.setting.upsert({
    where: { key: "upload_grant_daily_limit_per_actor" },
    create: {
      key: "upload_grant_daily_limit_per_actor",
      group: "media",
      label: "limit",
      type: "NUMBER",
      value: 10_000,
    },
    update: { value: 10_000 },
  });
  await prisma.setting.upsert({
    where: { key: "upload_grant_daily_limit_per_organization" },
    create: {
      key: "upload_grant_daily_limit_per_organization",
      group: "media",
      label: "limit",
      type: "NUMBER",
      value: 10_000,
    },
    update: { value: 10_000 },
  });
  vi.clearAllMocks();
});

/**
 * Bytes this process is holding, after a collection when the runtime exposes
 * one.
 *
 * `heapUsed + arrayBuffers`, not `heapUsed` alone: a file body is a Node
 * `Buffer`, which lives in `arrayBuffers` and is invisible to `heapUsed`.
 * Measuring the heap by itself would have reported a 64 MB body as costing
 * nothing — which is the answer this test is supposed to be able to disprove.
 *
 * Not RSS: RSS moves with the allocator's own bookkeeping and with everything
 * else on the machine, and this suite runs on a box shared with four other
 * lanes.
 */
function held(): number {
  globalThis.gc?.();
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
}

/**
 * What a run cost: how much more the process holds afterwards, and never less
 * than nothing (#1300). A shared worker can release another file's garbage
 * during a run, external memory on the collector's own schedule, and a run
 * that ends holding less did not cost a negative amount: read that way, the
 * floor sinks below zero and a large run holding almost nothing reads as
 * megabytes more than it.
 */
const costOf = (grown: number): number => Math.max(0, grown);

/** The bound: what the two runs may differ by, when neither holds what it declares. */
const SAME_WITHIN = 8 * MEGABYTE;

describe("AC 4 — what the direct path costs while a large file is in flight", () => {
  it("does not read memory released during a run as a cost (#1300)", () => {
    // Pipeline 7784's figures: the floor run ended 8.02 MB lower than it began,
    // and the large run held 0.21 MB. The pass this case exists to show, which
    // the raw difference turned into a failure.
    const [floor, large] = [-8.02 * MEGABYTE, 0.21 * MEGABYTE];
    expect(Math.abs(large - floor)).toBeGreaterThan(SAME_WITHIN);
    expect(Math.abs(costOf(large) - costOf(floor))).toBeLessThan(SAME_WITHIN);
    // And a run that does hold what it declares is still far past the bound.
    expect(costOf(ISSUANCES * 200 * MEGABYTE) - costOf(floor)).toBeGreaterThan(SAME_WITHIN);
  });

  it("issuance does not scale with the declared size, at any number of grants", async () => {
    const storage = grantOnlyStorage();
    const ceiling = await largestDeclarableVideo();

    /** N grants at one declared size, and what the process was holding afterwards. */
    const run = async (sizeBytes: number, label: string): Promise<number> => {
      const before = held();
      for (let i = 0; i < ISSUANCES; i += 1) {
        await issueUploadGrant(
          actor,
          {
            policyKey: "default",
            originalName: `file-${label}-${i}.mp4`,
            contentType: "video/mp4",
            sizeBytes,
          },
          storage,
        );
      }
      const grown = held() - before;
      // Logged as measured, so a negative figure is still visible.
      console.log(
        `[AC 4] ${ISSUANCES} grants declaring ${(sizeBytes / MEGABYTE).toFixed(1)} MB: ` +
          `Δ ${(grown / MEGABYTE).toFixed(2)} MB held`,
      );
      return costOf(grown);
    };

    const tiny = await run(1024, "tiny");
    const huge = await run(ceiling - 1, "huge");
    console.log(
      `[AC 4] declared 1 KB → ${(tiny / MEGABYTE).toFixed(2)} MB · ` +
        `declared ${((ceiling - 1) / MEGABYTE).toFixed(1)} MB → ${(huge / MEGABYTE).toFixed(2)} MB`,
    );

    // The claim is that the two are the SAME, not that either is zero — fifty
    // grant rows and fifty Prisma result objects cost something in both runs,
    // and that cost is the floor, not the signal. What must not happen is a
    // difference that tracks the declared size: 200 MB per grant, fifty times,
    // is ten gigabytes of declared bytes.
    expect(Math.abs(huge - tiny)).toBeLessThan(SAME_WITHIN);
    expect(await prisma.uploadGrant.count()).toBe(ISSUANCES * 2);
  });

  it("the in-process path, for contrast, holds the bytes it is handed", async () => {
    // Not a criticism of that path — it is the baseline the direct path is
    // measured against, and it is why #50 exists. The acceptance path is given
    // BYTES rather than a promise of them, so one upload occupies its own size
    // for as long as it takes and N concurrent uploads occupy N times it.
    const size = 16 * MEGABYTE;
    const storage = grantOnlyStorage();

    // ⚠️ The measurement STARTS before the body is built, and the first version
    // of this test did not — it allocated the buffer, then began measuring, and
    // reported 0.54 MB for a 16 MB upload. `toBeGreaterThan(0)` passed, on a
    // number that was measuring the wrong thing entirely.
    //
    // Allocating the body IS the in-process path's cost: on that path the
    // request carries the bytes, so the server holds a buffer the size of the
    // file whether it wants to or not. On the direct path there is no buffer to
    // allocate, which is the whole of the difference.
    const before = held();
    const body = Buffer.concat([
      Buffer.from("%PDF-1.7\n"),
      Buffer.alloc(size - 14, 0x20),
      Buffer.from("%%EOF"),
    ]);
    const asset = await acceptUpload(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body,
        contentType: "application/pdf",
        originalName: "big.pdf",
        policyKey: "default",
      },
      storage,
    );
    const grown = held() - before;
    console.log(
      `[AC 4] one ${size / MEGABYTE} MB body through the in-process path: ` +
        `Δ ${(grown / MEGABYTE).toFixed(2)} MB held`,
    );

    expect(asset.sizeBytes).toBe(size);
    // At least the file, because the file is what is being held. Asserted as a
    // floor rather than a range: the ceiling would be pinning V8's collection
    // timing, which is the thing this measurement is least able to control on a
    // box shared with four other lanes. The floor is the claim — the direct
    // path's equivalent number is under a megabyte for ten gigabytes declared.
    //
    // Less a megabyte, since the suite exposes `gc()` (T71.11): the collection
    // after the upload also frees what the heap held BEFORE the measurement
    // began, 32 KB on 2026-09-28, so the file alone can read a little under its
    // own size. Sixteen to one against the direct path is still the contrast.
    expect(grown).toBeGreaterThan(size - MEGABYTE);
  });
});
