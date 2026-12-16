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
const { confirmUploadGrant, issueUploadGrant } =
  await import("../../src/services/media/upload-grant.service.js");
const { uploadMedia } = await import("../../src/services/media/media.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * Confirm — where a rumour becomes a record (M60 T60.4, #203).
 *
 * Until confirm runs, an object in the bucket is something a client says it put
 * there. Afterwards an `Asset` row asserts things about bytes this server has
 * looked at. Everything here is about that gap.
 *
 * Scenario-first:
 *   C1. 🔴 AC 9 — the SAME bytes through both paths produce `Asset` rows equal
 *       on every column the pipeline fills. This is the case that stops a second
 *       implementation, and it is first because everything else is detail if it
 *       fails.
 *   C2. 🔒 AC 1 — bytes whose SNIFFED type the policy refuses: no asset, the
 *       grant is `REJECTED`, the object is gone.
 *   C3. AC 2 — confirming twice, including two confirms racing, yields one asset.
 *   C4. AC 3 — checksum dedupe behaves as it does in-process.
 *   C5. AC 4 — a grant nobody uploaded to fails on `headObject`, without fetching.
 *   C6. 🔒 AC 5 — another organisation's grant is refused with the answer a
 *       made-up id gives, and nothing is created.
 *   C7. AC 7 — the policy is applied to the ACTUAL size, not the declared one.
 *   C8. 🔒 AC 8 — the same bytes under two policies: one object, two assets,
 *       each carrying its own policy.
 *   C9. AC 6 — `uploadPolicyId` is recorded and the renditions exist.
 */

/** An in-memory `MediaStorage` that also records what was read and removed. */
function memoryStorage() {
  const objects = new Map<string, Buffer>();
  const deleted: string[] = [];
  const fetched: string[] = [];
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
      fetched.push(key);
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
      deleted.push(key);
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
  } as MediaStorage;
  return { storage, objects, deleted, fetched };
}

const png = (width = 48, height = 48): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: 12, g: 200, b: 90 } } })
    .png()
    .toBuffer();

let actor: { id: string; organizationId: string };

beforeEach(async () => {
  await resetDatabase();
  const user = await prisma.user.create({ data: { email: `confirm-${Date.now()}@example.test` } });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID };
  vi.clearAllMocks();
});

/** Mint a grant, put the bytes where it says, and confirm. */
async function roundTrip(
  storage: MediaStorage,
  objects: Map<string, Buffer>,
  bytes: Buffer,
  overrides: Partial<{ policyKey: string; originalName: string; contentType: string }> = {},
) {
  const issued = await issueUploadGrant(
    actor,
    {
      policyKey: overrides.policyKey ?? "default",
      originalName: overrides.originalName ?? "hero.png",
      contentType: overrides.contentType ?? "image/png",
      sizeBytes: bytes.length,
    },
    storage,
  );
  objects.set(issued.row.storageKey, bytes);
  return { issued, result: await confirmUploadGrant(actor, issued.row.id, storage) };
}

describe("C1 🔴 AC 9 — one implementation, two entrances", () => {
  it("produces an Asset equal to the in-process path's on every column the pipeline fills", async () => {
    const bytes = await png();

    const direct = memoryStorage();
    const { result } = await roundTrip(direct.storage, direct.objects, bytes);

    // A second database, so the two rows are built independently rather than
    // one being the other's dedupe hit — which would make this assertion pass
    // by returning the same row twice.
    await resetDatabase();
    const inProcess = memoryStorage();
    const viaUpload = await uploadMedia(
      {
        organizationId: ROOT_ORGANIZATION_ID,
        body: bytes,
        contentType: "image/png",
        originalName: "hero.png",
      },
      inProcess.storage,
    );

    // Every column the pipeline decides. `id`, `createdAt` and `createdById`
    // are excluded because they are not the pipeline's — they are the identity
    // and the provenance of the row, and equality on those would be a different
    // claim entirely.
    const shape = (asset: Record<string, unknown>) => ({
      kind: asset.kind,
      storageKey: asset.storageKey,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
      checksum: asset.checksum,
      isPrivate: asset.isPrivate,
      originalName: asset.originalName,
      variants: asset.variants,
    });
    expect(shape(result.asset as unknown as Record<string, unknown>)).toEqual(
      shape(viaUpload as unknown as Record<string, unknown>),
    );

    // And the storage key is the CONTENT key, not the staging one — the two
    // paths agreeing on a staging key would satisfy the comparison above while
    // ending content-addressing for half the store.
    expect(result.asset.storageKey).toMatch(/^media\/[0-9a-f]{64}\.png$/);
  });

  it("removes the staging object once the asset exists", async () => {
    const { storage, objects, deleted } = memoryStorage();
    const { issued } = await roundTrip(storage, objects, await png());

    expect(deleted).toContain(issued.row.storageKey);
    expect(objects.has(issued.row.storageKey)).toBe(false);
  });
});

describe("C2 🔒 AC 1 — the bytes decide, not the declaration", () => {
  it("refuses a file whose sniffed type the policy does not allow, and keeps nothing", async () => {
    const { storage, objects, deleted } = memoryStorage();
    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "hero.png", contentType: "image/png", sizeBytes: 64 },
      storage,
    );
    // A PDF posing as a PNG. The grant said `image/png` and storage's
    // `Content-Type` condition would have been satisfied by a lying client —
    // which is exactly why the sniff happens here and not there.
    objects.set(
      issued.row.storageKey,
      Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(64, 0x20), Buffer.from("%%EOF")]),
    );

    await expect(confirmUploadGrant(actor, issued.row.id, storage)).rejects.toThrow();

    expect(await prisma.asset.count()).toBe(0);
    const after = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: issued.row.id } });
    expect(after.status).toBe("REJECTED");
    // Scheduled for removal, asserted on the OBJECT: a refusal that left the
    // bytes in the bucket would make storage an unvalidated dumping ground with
    // a tidy audit trail.
    expect(deleted).toContain(issued.row.storageKey);
    expect(objects.has(issued.row.storageKey)).toBe(false);
  });
});

describe("C3 AC 2 — confirming twice", () => {
  it("is idempotent: the second call returns the same asset, not an error", async () => {
    const { storage, objects } = memoryStorage();
    const { issued, result } = await roundTrip(storage, objects, await png());

    const again = await confirmUploadGrant(actor, issued.row.id, storage);

    expect(again.asset.id).toBe(result.asset.id);
    expect(again.created).toBe(false);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("two confirms racing produce ONE asset, and both callers get it", async () => {
    const { storage, objects } = memoryStorage();
    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "hero.png", contentType: "image/png", sizeBytes: 100 },
      storage,
    );
    objects.set(issued.row.storageKey, await png(64, 64));

    // Started together, not one after the other: the read-then-write version of
    // this code passes the sequential test and fails here, because both calls
    // pass the read before either writes.
    const [first, second] = await Promise.all([
      confirmUploadGrant(actor, issued.row.id, storage),
      confirmUploadGrant(actor, issued.row.id, storage),
    ]);

    expect(await prisma.asset.count()).toBe(1);
    expect(first.asset.id).toBe(second.asset.id);
    // Exactly one call may claim to have created it.
    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
  });
});

describe("C4/C8 — dedupe, and what a shared object must not share", () => {
  it("C4 AC 3: identical bytes reuse the existing asset", async () => {
    const bytes = await png(24, 24);
    const { storage, objects } = memoryStorage();
    const first = await roundTrip(storage, objects, bytes);
    const second = await roundTrip(storage, objects, bytes, { originalName: "copy.png" });

    expect(second.result.asset.id).toBe(first.result.asset.id);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("C8 🔒 AC 8: the same bytes under two policies do not make one policy govern the other", async () => {
    const bytes = await png(24, 24);
    const { storage, objects } = memoryStorage();

    // A second policy over the same types, but PRIVATE. The dangerous case:
    // dedupe is by checksum and both uploads are the same bytes, so a
    // implementation that returned the existing asset would silently hand the
    // private caller a public one.
    const base = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await prisma.uploadPolicy.create({
      data: {
        key: "m60_private",
        name: "Private, for the AC 8 case",
        minBytes: base.minBytes,
        maxBytes: base.maxBytes,
        allowedMimeTypes: base.allowedMimeTypes,
        allowedExtensions: base.allowedExtensions,
        allowedKinds: base.allowedKinds,
        isPrivate: true,
      },
    });

    const pub = await roundTrip(storage, objects, bytes);
    const priv = await roundTrip(storage, objects, bytes, { policyKey: "m60_private" });

    // AC 8, met (#739). Two assets over ONE stored object: the private caller
    // gets a private asset, and the public one is untouched. Until #739 this
    // case asserted the opposite — `priv.asset.id === pub.asset.id` and
    // `isPrivate === false` — because `storeAccepted` returned the existing
    // asset on a checksum hit before any policy was applied, and the test
    // recorded the behaviour rather than the wish.
    expect(priv.result.asset.id).not.toBe(pub.result.asset.id);
    expect(priv.result.asset.isPrivate).toBe(true);
    expect(pub.result.asset.isPrivate).toBe(false);
    expect(priv.result.asset.uploadPolicyId).not.toBe(pub.result.asset.uploadPolicyId);

    // One object, and it was not written twice. This is the half that makes
    // the fix a fix rather than a duplication: the key is content-addressed,
    // so the second row points at the bytes the first one stored.
    expect(priv.result.asset.storageKey).toBe(pub.result.asset.storageKey);
    expect(await prisma.asset.count()).toBe(2);
  });
});

describe("C5/C6/C7 — the refusals", () => {
  it("C5 AC 4: a grant nobody uploaded to fails on headObject, and never fetches", async () => {
    const { storage, fetched } = memoryStorage();
    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "hero.png", contentType: "image/png", sizeBytes: 100 },
      storage,
    );

    await expect(confirmUploadGrant(actor, issued.row.id, storage)).rejects.toThrow();
    // The claim is that it did not FETCH. A fetch of a missing key is an error
    // whose shape depends on the driver, and "it threw" would be satisfied
    // either way.
    expect(fetched).toEqual([]);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("C6 🔒 AC 5: another organisation's grant gets the answer a made-up id gets", async () => {
    const { storage, objects } = memoryStorage();
    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "hero.png", contentType: "image/png", sizeBytes: 100 },
      storage,
    );
    objects.set(issued.row.storageKey, await png());

    const other = await prisma.organization.create({
      data: { key: `m60-${Date.now()}`, name: "Elsewhere" },
    });
    const outsider = { id: actor.id, organizationId: other.id };

    // The SAME error for both. A distinct answer would tell one tenant that
    // another tenant's grant exists.
    //
    // Each promise is created INSIDE its own `expect`, not two up front. The
    // first version built both and then awaited them in turn — so the second
    // rejected with nothing attached, and Vitest reported an unhandled
    // rejection with every test still green and the run's exit code 1. That is
    // the failure mode the gate warns about: "all tests passed" is not "the
    // suite passed".
    await expect(confirmUploadGrant(outsider, issued.row.id, storage)).rejects.toThrow(
      /not found/i,
    );
    await expect(
      confirmUploadGrant(outsider, "clh0000000000000000000000", storage),
    ).rejects.toThrow(/not found/i);
    expect(await prisma.asset.count()).toBe(0);
    // And the grant is untouched — refused, not consumed.
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: issued.row.id } })).status,
    ).toBe("PENDING");
  });

  it("C7 AC 7: an object above the policy's OUTER ceiling is refused without being fetched", async () => {
    const { storage, objects, fetched } = memoryStorage();
    const { streamCeilingFor } = await import("../../src/services/media/policy-enforcement.js");
    const { loadPolicyByKey } = await import("../../src/services/media/policy-resolution.js");
    const ceiling = streamCeilingFor(await loadPolicyByKey("default"));

    const issued = await issueUploadGrant(
      actor,
      // A modest declaration, which passes the pre-mint check.
      {
        policyKey: "default",
        originalName: "hero.png",
        contentType: "image/png",
        sizeBytes: 1_024,
      },
      storage,
    );
    // And a very different object. This is the whole point of confirm reading
    // the size from storage: the declaration was never a limit.
    objects.set(issued.row.storageKey, Buffer.alloc(ceiling + 1_024, 0x41));

    await expect(confirmUploadGrant(actor, issued.row.id, storage)).rejects.toThrow();
    // Refused from `headObject` alone — the oversized body is never held in
    // this process's memory, which is why the check is before the fetch rather
    // than inside the enforcement that follows it.
    expect(fetched).toEqual([]);
    expect(await prisma.asset.count()).toBe(0);
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: issued.row.id } })).status,
    ).toBe("REJECTED");
  });

  it("C7 AC 7: an image above the per-KIND cap is refused after the sniff, and still creates nothing", async () => {
    // The other half, and the reason the outer ceiling is deliberately loose:
    // which kind arrived is not knowable until some bytes have. An object
    // between the image cap and the outer ceiling IS fetched — and then refused
    // by the same `enforceDescriptor` the in-process path uses.
    const { storage, objects, fetched } = memoryStorage();
    const base = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    const image = await png(600, 600);
    await prisma.uploadPolicy.update({
      where: { id: base.id },
      // A cap below these bytes, above the declared size, and below the video
      // ceiling that sets the outer one.
      data: { kindMaxBytes: { IMAGE: Math.max(1, image.length - 1) } },
    });

    const issued = await issueUploadGrant(
      actor,
      { policyKey: "default", originalName: "hero.png", contentType: "image/png", sizeBytes: 512 },
      storage,
    );
    objects.set(issued.row.storageKey, image);

    await expect(confirmUploadGrant(actor, issued.row.id, storage)).rejects.toThrow();
    expect(fetched).toEqual([issued.row.storageKey]);
    expect(await prisma.asset.count()).toBe(0);
  });
});

describe("C9 AC 6 — what a confirmed asset carries", () => {
  it("records the grant's policy and derives the renditions", async () => {
    const { storage, objects } = memoryStorage();
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    const { issued, result } = await roundTrip(storage, objects, await png(96, 96));

    expect(result.asset.uploadPolicyId).toBe(policy.id);

    // The renditions are DERIVED rather than queued, and that is deliberate:
    // the in-process path derives them inline, and AC 9 requires the two paths
    // to produce equal rows — a queued path would leave `variants` empty at
    // creation and the rows would differ. Reported in the merge request as a
    // stated deviation from AC 6's wording, met in substance.
    const variants = result.asset.variants as Record<string, { key: string }>;
    expect(Object.keys(variants).length).toBeGreaterThan(0);
    for (const variant of Object.values(variants)) {
      expect(objects.has(variant.key)).toBe(true);
    }

    const grant = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: issued.row.id } });
    expect(grant.status).toBe("CONFIRMED");
    expect(grant.assetId).toBe(result.asset.id);
    expect(grant.confirmedAt).not.toBeNull();
  });
});
