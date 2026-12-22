import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * F-288 — a collected copy that the sweep removes is still a spent link.
 *   GET /me/data-export/{token}/download
 *     → docs/endpoints/scenarios/profile/GET_me_data_export_token_download.md
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  dataExportQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

// The route reads the object back through the process-wide storage singleton,
// so that is what this replaces — with a Map. Inlined rather than reaching for
// the shared helpers: a `vi.mock` factory is hoisted above the imports, and
// `objects` is `vi.hoisted`, which makes it the one binding that is safe here.
const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: (): MediaStorage =>
      ({
        async put({ key, body }: { key?: string; body: Buffer }) {
          objects.set(key!, body);
          return key!;
        },
        async putStream() {
          throw new Error("putStream is not part of this path");
        },
        async getObject(key: string) {
          const bytes = objects.get(key);
          if (!bytes) throw new Error(`no object at ${key}`);
          return { body: Readable.from(bytes) };
        },
        async delete(key: string) {
          objects.delete(key);
        },
        async headObject(key: string) {
          const bytes = objects.get(key);
          return bytes ? { size: bytes.length } : null;
        },
        createUploadGrant() {
          throw new Error("uploads are not part of this path");
        },
        publicUrl: (key: string) => `https://example.invalid/${key}`,
      }) as unknown as MediaStorage,
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { sweepExpiredExports } =
  await import("../../../src/services/privacy/data-export.service.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  vi.clearAllMocks();
});

let n = 0;
const collect = (token: string, cookie: string) =>
  app.inject({
    method: "GET",
    url: `/me/data-export/${token}/download`,
    remoteAddress: `10.18.0.${(n += 1)}`,
    headers: { cookie },
  });

async function lapsed(userId: string, collected: boolean) {
  const token = `raw-${Math.random().toString(36).slice(2)}-${userId}`;
  const objectKey = `exports/${userId}/${token}.json`;
  objects.set(objectKey, Buffer.from("{}"));
  const row = await prisma.dataExportRequest.create({
    data: {
      userId,
      status: "READY",
      objectKey,
      sizeBytes: 2,
      tokenHash: hashOpaqueToken(token),
      expiresAt: new Date(Date.now() - 60_000),
      completedAt: new Date(Date.now() - 86_400_000),
      ...(collected ? { collectedAt: new Date(Date.now() - 3_600_000) } : {}),
    },
  });
  return { token, id: row.id, objectKey };
}

describe("GET /me/data-export/{token}/download — F-288: the sweep and a spent link", () => {
  it("🔴 F-288: a collected copy is not told as uncollected, and its second click keeps its 410", async () => {
    const user = await asUser(app);
    const { token, id, objectKey } = await lapsed(user.id, true);
    expect((await sweepExpiredExports()).swept).toBe(1);

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("EXPIRED");
    expect(row.objectKey).toBeNull();
    expect(row.error, "a collected copy was told as one nobody collected").toBeNull();
    expect(objects.has(objectKey), "the file must go").toBe(false);

    const again = expectError(await collect(token, user.cookie), 410);
    expect(again.key).toBe("account.export_already_collected");
  });

  it("F-288: an uncollected copy is still told as such, and its link is unknown", async () => {
    const user = await asUser(app);
    const { token, id } = await lapsed(user.id, false);
    await sweepExpiredExports();
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id } });
    expect(row.error).toBe("The export was not collected before it expired.");
    expectError(await collect(token, user.cookie), 404);
  });
});
