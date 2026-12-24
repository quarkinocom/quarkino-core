import { beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  dataExportQueue: { add: vi.fn() },
}));
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { collectDataExport, runDataExport, requestDataExport } =
  await import("../../src/services/privacy/data-export.service.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The bundle asks every known module for its section (`exportSectionBuilders`),
// as the worker that builds it does after composing them.
await composeFirstParty();

/**
 * #1081 — a personal-data export is built once and collected once.
 *
 * Two check-then-acts on the same model, and both cost the same thing: a second
 * copy of one person's entire account.
 *
 *  - **`collectDataExport`** reads `collectedAt`, refuses a link already spent,
 *    and then stamps it. Two requests arriving together both saw `null` and both
 *    downloaded the bundle. *Download once* is the property the feature is sold
 *    on, and it was a property of the timing.
 *  - **`runDataExport`** reads `status !== "PENDING"` and returns, then builds.
 *    Two workers handed one job both built the export, and the second's
 *    `objectKey` overwrote the first's — leaving an orphaned object in storage,
 *    holding one person's complete personal data, referenced by nothing and
 *    swept by nothing.
 */

const objects = new Map<string, Buffer>();
let putCount = 0;
const storage = () =>
  ({
    async put({ key, body }: { key?: string; body: Buffer }) {
      putCount += 1;
      objects.set(key!, body);
      return key!;
    },
    async putStream() {
      throw new Error("not part of this path");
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
      throw new Error("not part of this path");
    },
    publicUrl: (key: string) => `https://example.invalid/${key}`,
  }) as unknown as MediaStorage;

describe("#1081 — an export is built once and collected once", () => {
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    objects.clear();
    putCount = 0;
    vi.clearAllMocks();
    userId = (
      await prisma.user.create({ data: { email: "subject@example.com", firstName: "Sub" } })
    ).id;
  });

  const BUNDLE = Buffer.from(JSON.stringify({ profile: { email: "subject@example.com" } }));

  async function readyExport() {
    const token = `raw-${Math.random().toString(36).slice(2)}`;
    const objectKey = `exports/${userId}/${token}.json`;
    objects.set(objectKey, BUNDLE);
    await prisma.dataExportRequest.create({
      data: {
        userId,
        status: "READY",
        objectKey,
        sizeBytes: BUNDLE.length,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        completedAt: new Date(),
      },
    });
    return token;
  }

  it("eight simultaneous collections of one link hand out one copy", async () => {
    const token = await readyExport();

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        collectDataExport(token, userId, { ipAddress: "10.0.0.1" }, storage()),
      ),
    );

    expect(
      answers.filter((a) => a.status === "fulfilled"),
      "one person's whole account was handed out more than once",
    ).toHaveLength(1);
    const reasons = answers
      .filter((a): a is PromiseRejectedResult => a.status === "rejected")
      .map((a) => (a.reason as { messageKey?: string }).messageKey);
    expect([...new Set(reasons)]).toEqual(["account.export_already_collected"]);
  });

  it("eight workers handed one job build one export and store one object", async () => {
    const request = await requestDataExport({ userId });

    await Promise.all(
      Array.from({ length: 8 }, () => runDataExport(request.id, storage(), undefined, "https://x")),
    );

    expect(putCount, "an orphaned copy of one person's account was left in storage").toBe(1);
    expect(objects.size).toBe(1);
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("READY");
    expect(objects.has(row.objectKey!), "the row points at an object that is not there").toBe(true);
  });

  it("🔴 non-vacuity — one of each still works, and BUILDING is reported as PENDING", async () => {
    // Without this, both scenarios pass against a service that refuses
    // everything and never puts an object at all.
    const request = await requestDataExport({ userId });
    expect(request.status).toBe("PENDING");

    await runDataExport(request.id, storage(), undefined, "https://x");
    expect(putCount).toBe(1);

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("READY");

    // …and the internal claim state never reaches the API's enum.
    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { status: "BUILDING" },
    });
    const { latestExportRequest } =
      await import("../../src/services/privacy/data-export.service.js");
    expect((await latestExportRequest(userId))?.status).toBe("PENDING");
  });
});
