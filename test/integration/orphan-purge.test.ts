import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { memoryStorage } from "../helpers/storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const bucket = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/storage/s3-storage.js")>()),
  storageForTarget: () => bucket.current,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { expectUnnamedMediaDeletion } = await import("../helpers/assets.js");
const { runOrphanPurge, ORPHAN_PURGE_ENABLED_KEY, ORPHAN_PURGE_REASON } =
  await import("../../src/services/media/orphan-purge.service.js");

/**
 * The opt-in orphan purge (#158 G).
 *
 * The only scheduled job that deletes a file somebody uploaded, so most of these
 * cases are about what it must NOT delete.
 *
 *   O1. 🔴 off by default: nothing goes, whatever is unreferenced.
 *   O2. on: an old, public, unreferenced asset goes, bytes and row, with an
 *       audit row that says the purge did it.
 *   O3. 🔴 a PRIVATE asset is never purged.
 *   O4. 🔴 an asset named only by value (a setting, a payment method's logo, a
 *       form submission, a trashed page's text) is kept.
 *   O5. an asset younger than the grace period is kept; a seeded placeholder is
 *       kept.
 */

const OLD = () => new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
let seq = 0;

async function makeAsset(overrides: Record<string, unknown> = {}) {
  seq += 1;
  const storageKey = `media/orphan-${seq}-${Math.random()}.png`;
  const asset = await prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey,
      mimeType: "image/png",
      sizeBytes: 4,
      originalName: `photo-${seq}.png`,
      checksum: `sum-${seq}-${Math.random()}`,
      storageTarget: "local",
      createdAt: OLD(),
      ...overrides,
    },
  });
  (bucket.current as ReturnType<typeof memoryStorage>).objects.set(
    asset.storageKey,
    Buffer.from("png!"),
  );
  return asset;
}

async function turnOn(value = true) {
  await prisma.setting.upsert({
    where: { key: ORPHAN_PURGE_ENABLED_KEY },
    update: { value },
    create: {
      key: ORPHAN_PURGE_ENABLED_KEY,
      group: "media",
      label: "purge",
      type: "BOOLEAN",
      value,
      isPublic: false,
    },
  });
}

const exists = async (id: string) => (await prisma.asset.findUnique({ where: { id } })) !== null;

describe("runOrphanPurge (#158 G)", () => {
  beforeEach(async () => {
    await resetDatabase();
    bucket.current = memoryStorage("local");
  });

  it("🔴 O1: does nothing while the setting is off, its default", async () => {
    const orphan = await makeAsset();

    const report = await runOrphanPurge();

    expect(report).toMatchObject({ enabled: false, purged: 0 });
    expect(await exists(orphan.id)).toBe(true);
  });

  it("O2: on, deletes an old public unreferenced asset, bytes and row, and audits it", async () => {
    await turnOn();
    const orphan = await makeAsset();
    const storage = bucket.current as ReturnType<typeof memoryStorage>;

    const report = await runOrphanPurge();

    expect(report).toMatchObject({ enabled: true, candidates: 1, purged: 1, kept: 0, failed: 0 });
    expect(await exists(orphan.id)).toBe(false);
    expect(storage.objects.has(orphan.storageKey)).toBe(false);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { targetId: orphan.id } });
    expect(audit.metadata).toMatchObject({ reason: ORPHAN_PURGE_REASON });
    // A purge, not a person: the entry describes the file and never names it.
    await expectUnnamedMediaDeletion(orphan.id, "purge", { mimeType: "image/png", sizeBytes: 4 });
    // It was on no page, so no storefront is told to rebuild one.
    expect(await prisma.domainEventOutbox.count()).toBe(0);
  });

  it("🔴 O3: never purges a private asset", async () => {
    await turnOn();
    const secret = await makeAsset({ isPrivate: true });

    const report = await runOrphanPurge();

    expect(report.candidates).toBe(0);
    expect(await exists(secret.id)).toBe(true);
  });

  it("🔴 O4: keeps an asset named only by value, wherever the value is", async () => {
    await turnOn();
    const logo = await makeAsset();
    const methodLogo = await makeAsset();
    const trashedPageImage = await makeAsset();
    const free = await makeAsset();

    await prisma.setting.upsert({
      where: { key: "site_logo_asset_id_test" },
      update: { value: logo.id },
      create: {
        key: "site_logo_asset_id_test",
        group: "site",
        label: "logo",
        type: "TEXT",
        value: logo.id,
        isPublic: false,
      },
    });
    await prisma.paymentMethod.create({
      data: { key: "cash-test", title: "Cash", providerKey: "manual", logoAssetId: methodLogo.id },
    });
    const type = await prisma.contentType.create({
      data: { key: `page-${seq}`, name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Old page",
        slug: `old-${seq}`,
        urlEncode: `old-${seq}`,
        status: "DRAFT",
        data: { body: `<img src="/media/${trashedPageImage.id}">` },
        deletedAt: new Date(),
      } as never,
    });

    const report = await runOrphanPurge();

    expect(report).toMatchObject({ candidates: 4, purged: 1, kept: 3 });
    expect(await exists(logo.id)).toBe(true);
    expect(await exists(methodLogo.id)).toBe(true);
    expect(await exists(trashedPageImage.id)).toBe(true);
    expect(await exists(free.id)).toBe(false);
  });

  it("O5: keeps an asset inside the grace period and a seeded placeholder", async () => {
    await turnOn();
    const fresh = await makeAsset({ createdAt: new Date() });
    const seeded = await makeAsset({ checksum: `seed-placeholder-${seq}` });

    const report = await runOrphanPurge();

    expect(report.purged).toBe(0);
    expect(await exists(fresh.id)).toBe(true);
    expect(await exists(seeded.id)).toBe(true);
  });
});
