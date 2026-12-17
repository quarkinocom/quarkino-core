import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { grantNotOnThisPath, memoryHeadObject, memoryPutStream } from "../helpers/storage.js";

/**
 * Collecting a data export, once (#547, T547.3b).
 *
 * The file this delivers is one person's entire account, so the assertions are
 * about the seams around it: who the notice goes to, what the link is worth
 * without a session, what happens the second time it is used, and whether the
 * object stops existing when the window closes.
 *
 * `notify()` is real here — the claim "the notice goes to the address the
 * account uses NOW" cannot be checked against a mock of the thing under test.
 */
const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  dataExportQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const {
  runDataExport,
  collectDataExport,
  sweepExpiredExports,
  sweepAbandonedExports,
  requestDataExport,
  DATA_EXPORT_STALE_MS,
} = await import("../../src/services/privacy/data-export.service.js");
const { getStorefrontUrl } = await import("../../src/services/settings/storefront-url.js");
const { silencingPreference } = await import("../../src/services/account/preferences/registry.js");
const { protectionFor } = await import("../../src/services/account/preferences/silenceable.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncNotificationEvents(prisma);
  await prisma.notificationChannel.create({
    data: {
      name: "SMTP · default",
      type: "EMAIL_SMTP",
      isDefault: true,
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
});

/** An in-memory storage, so nothing here needs a bucket. */
function fakeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const objectKey = key ?? `derived/${objects.size}`;
      objects.set(objectKey, body);
      return objectKey;
    },
    getObject: async (key: string) => {
      const body = objects.get(key);
      if (!body) throw new Error(`no object at ${key}`);
      const { Readable } = await import("node:stream");
      return { body: Readable.from(body), contentType: "application/json" };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    putStream: memoryPutStream(objects),
    createUploadGrant: grantNotOnThisPath(),
    headObject: memoryHeadObject(objects),
    publicUrl: (key: string) => `https://example.invalid/${key}`,
  };
}

const jobs = () => mockQueues.notificationDeliveryQueue.add.mock.calls.map((c) => c[1]);

/** Run one export to completion and hand back its raw collection token. */
async function preparedExport(user: { id: string }, storage = fakeStorage()) {
  const request = await prisma.dataExportRequest.create({ data: { userId: user.id } });
  await runDataExport(request.id, storage);
  // The rendered message moved under `rendered.<contract>` (M41 T41.1c).
  const sent = jobs().at(-1)?.rendered?.email as { html: string } | undefined;
  const token = String(sent?.html.match(/\/account\/data-export\/([A-Za-z0-9_-]+)/)?.[1]);
  return { request, storage, token };
}

describe("the notice goes to the address the account uses NOW (AC1)", () => {
  it("is sent to the current address, and a pending change does not divert it", async () => {
    const user = await asUser(app, { firstName: "Sara" });
    await prisma.user.update({
      where: { id: user.id },
      data: {
        pendingEmail: "attacker@example.invalid",
        pendingEmailExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    await preparedExport(user);

    const sent = jobs();
    expect(sent).toHaveLength(1);
    // A pending change is exactly the state an account takeover leaves behind,
    // and this notice is one of the things that would expose it.
    expect(sent[0]).toMatchObject({ to: user.email });
    expect(JSON.stringify(sent)).not.toContain("attacker@example.invalid");
  });

  it("carries a link and an expiry, and no bundle", async () => {
    const user = await asUser(app);
    await prisma.address.create({
      data: {
        userId: user.id,
        address1: "SECRET-STREET",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
      },
    });

    const { token } = await preparedExport(user);

    expect(token).toBeTruthy();
    // 🔒 The link opens a page of the site, which can sign the person in; the
    // API route behind it answers a mail client with a 401 (F-259).
    const html = String((jobs().at(-1)?.rendered?.email as { html: string }).html);
    const site = await getStorefrontUrl();
    expect(html).toContain(`${site}/account/data-export/${token}`);
    expect(html).not.toContain("/me/data-export/");
    // The email says where the file is, never what is in it.
    expect(JSON.stringify(jobs())).not.toContain("SECRET-STREET");
  });

  it("cannot be silenced by any preference (AC6)", () => {
    // The `account.` rule in silenceable.ts, applied to the event that answers
    // a legal request somebody made.
    expect(silencingPreference("account.data_export_ready")).toBeUndefined();
    expect(protectionFor("account.data_export_ready")).not.toBeNull();
  });
});

describe("the link works once, and only with a session (AC2, AC7)", () => {
  it("refuses possession of the URL alone", async () => {
    const user = await asUser(app);
    const { token } = await preparedExport(user);

    const res = await app.inject({ method: "GET", url: `/me/data-export/${token}/download` });

    // A link that worked without a session would work for whoever the email
    // was forwarded to — the failure the research names explicitly.
    expect(res.statusCode).toBe(401);
  });

  it("refuses somebody else's session holding the same link", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const { token, storage } = await preparedExport(owner);

    await expect(
      collectDataExport(token, stranger.id, { ipAddress: "10.0.0.1" }, storage),
    ).rejects.toThrow();
    // Untouched: a refused collection is not a spent link.
    const row = await prisma.dataExportRequest.findFirstOrThrow({ where: { userId: owner.id } });
    expect(row.collectedAt).toBeNull();
  });

  it("hands the owner the bundle and spends the link", async () => {
    const user = await asUser(app);
    const { token, storage, request } = await preparedExport(user);

    const file = await collectDataExport(token, user.id, { ipAddress: "10.0.0.5" }, storage);

    expect(file.filename).toBe(`data-export-${request.id}.json`);
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.collectedAt).not.toBeNull();
    // And the act is on the record, with where from.
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "data_export.collected", actorId: user.id },
    });
    expect(audit.metadata).toMatchObject({ ipAddress: "10.0.0.5" });
  });

  it("refuses the second use, and records it (AC2)", async () => {
    const user = await asUser(app);
    const { token, storage } = await preparedExport(user);
    await collectDataExport(token, user.id, { ipAddress: "10.0.0.5" }, storage);

    await expect(
      collectDataExport(token, user.id, { ipAddress: "10.9.9.9" }, storage),
    ).rejects.toThrow();

    // Somebody trying a spent link twice is either a double-click or an
    // attacker with the mail, and an investigator should be able to tell.
    const replay = await prisma.auditLog.findFirstOrThrow({
      where: { action: "data_export.replayed", actorId: user.id },
    });
    expect(replay.metadata).toMatchObject({ ipAddress: "10.9.9.9" });
  });

  it("stores only the hash, so a leaked row cannot fetch the file (AC4)", async () => {
    const user = await asUser(app);
    const { token, request } = await preparedExport(user);

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.tokenHash).not.toBe(token);
    expect(row.tokenHash).toHaveLength(64);
    // The raw token exists only in the message that was sent.
    expect(JSON.stringify(row)).not.toContain(token);
  });
});

describe("the window closes on the file, not just on the link (AC3, AC5)", () => {
  it("sweeps an expired export out of storage and says why", async () => {
    const user = await asUser(app);
    const { request, storage } = await preparedExport(user);
    const key = `data-exports/${request.id}.json`;
    expect(storage.objects.has(key)).toBe(true);

    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const { swept } = await sweepExpiredExports(storage);

    expect(swept).toBe(1);
    // Asserted against STORAGE, not against the row: a row that says expired
    // while the object survives is the whole failure this sweep prevents.
    expect(storage.objects.has(key)).toBe(false);
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("EXPIRED");
    expect(row.objectKey).toBeNull();
    expect(row.tokenHash).toBeNull();
    expect(row.error).toContain("expired");
  });

  it("refuses an expired link even before the sweep has run", async () => {
    const user = await asUser(app);
    const { token, request, storage } = await preparedExport(user);
    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await expect(
      collectDataExport(token, user.id, { ipAddress: "10.0.0.1" }, storage),
    ).rejects.toThrow();
  });

  it("leaves a live export alone", async () => {
    const user = await asUser(app);
    const { request, storage } = await preparedExport(user);

    expect((await sweepExpiredExports(storage)).swept).toBe(0);
    // Without this the sweep could delete everything and still pass above.
    expect(storage.objects.has(`data-exports/${request.id}.json`)).toBe(true);
    expect(
      (await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } })).status,
    ).toBe("READY");
  });

  it("keeps the row READY when the object could not be removed", async () => {
    const user = await asUser(app);
    const { request, storage } = await preparedExport(user);
    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const broken = {
      ...storage,
      delete: async () => {
        throw new Error("storage is down");
      },
    };

    expect((await sweepExpiredExports(broken)).swept).toBe(0);

    // Marking it expired while the file survived would throw away the only
    // pointer to it. The next run tries again.
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("READY");
    expect(row.objectKey).not.toBeNull();
  });
});

describe("a failed export leaves no file behind (F-071)", () => {
  it("removes the stored object when the build fails after storing it", async () => {
    const user = await asUser(app);
    const storage = fakeStorage();
    // The object is written, then the call fails: the shape of a storage
    // timeout that landed, and of every failure after the write.
    const failing = {
      ...storage,
      put: async (input: { body: Buffer; key?: string }) => {
        await storage.put(input);
        throw new Error("the write timed out");
      },
    };
    const request = await prisma.dataExportRequest.create({ data: { userId: user.id } });

    await expect(runDataExport(request.id, failing)).rejects.toThrow();

    expect([...storage.objects.keys()], "no copy of the account is left in the bucket").toEqual([]);
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("FAILED");
    expect(row.objectKey).toBeNull();
  });

  it("keeps the key when the file could not be removed, and the sweep removes it later", async () => {
    const user = await asUser(app);
    const storage = fakeStorage();
    let down = true;
    const flaky = {
      ...storage,
      put: async (input: { body: Buffer; key?: string }) => {
        await storage.put(input);
        throw new Error("the write timed out");
      },
      delete: async (key: string) => {
        if (down) throw new Error("storage is down");
        await storage.delete(key);
      },
    };
    const request = await prisma.dataExportRequest.create({ data: { userId: user.id } });
    await expect(runDataExport(request.id, flaky)).rejects.toThrow();

    const failed = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(failed.objectKey, "the only pointer to the file is kept").not.toBeNull();
    expect(storage.objects.size).toBe(1);

    down = false;
    expect((await sweepAbandonedExports(flaky)).removed).toBe(1);
    expect(storage.objects.size).toBe(0);
    const swept = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(swept.objectKey).toBeNull();
  });
});

describe("an export that will never finish does not block the next one (F-258)", () => {
  it("fails a request stuck past the limit, so the person may ask again", async () => {
    const user = await asUser(app);
    const storage = fakeStorage();
    const old = new Date(Date.now() - DATA_EXPORT_STALE_MS - 60_000);
    const stuck = await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "BUILDING", createdAt: old },
    });
    // A half-written file from the build that died.
    storage.objects.set(`data-exports/${stuck.id}.json`, Buffer.from("{}"));
    await expect(requestDataExport({ userId: user.id })).rejects.toThrow();

    expect((await sweepAbandonedExports(storage)).failed).toBe(1);

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: stuck.id } });
    expect(row.status).toBe("FAILED");
    expect(storage.objects.size).toBe(0);
    await expect(requestDataExport({ userId: user.id })).resolves.toMatchObject({
      status: "PENDING",
    });
  });

  it("leaves a request alone while it is still young", async () => {
    const user = await asUser(app);
    const young = await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "PENDING" },
    });
    expect((await sweepAbandonedExports(fakeStorage())).failed).toBe(0);
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: young.id } });
    expect(row.status).toBe("PENDING");
  });

  it("a build that finishes while the sweep removes its file cannot become READY without it", async () => {
    const user = await asUser(app);
    const storage = fakeStorage();
    const old = new Date(Date.now() - DATA_EXPORT_STALE_MS - 60_000);
    const slow = await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "BUILDING", createdAt: old },
    });
    const key = `data-exports/${slow.id}.json`;
    storage.objects.set(key, Buffer.from("{}"));
    const racing = {
      ...storage,
      // The build's own last write lands while the sweep is deleting the file:
      // what `runDataExport` does, conditional on the claim being its own.
      delete: async (k: string) => {
        await prisma.dataExportRequest.updateMany({
          where: { id: slow.id, status: "BUILDING" },
          data: { status: "READY", objectKey: key, tokenHash: "h" },
        });
        await storage.delete(k);
      },
    };

    await sweepAbandonedExports(racing);

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: slow.id } });
    expect(row.status, "a READY row whose file is gone would mail a dead link").toBe("FAILED");
  });

  it("a build that ends after the sweep gave up stays failed, and leaves no file", async () => {
    const user = await asUser(app);
    const storage = fakeStorage();
    const request = await prisma.dataExportRequest.create({ data: { userId: user.id } });
    const slow = {
      ...storage,
      put: async (input: { body: Buffer; key?: string }) => {
        // The sweep runs while this build is writing.
        await prisma.dataExportRequest.update({
          where: { id: request.id },
          data: { createdAt: new Date(Date.now() - DATA_EXPORT_STALE_MS - 60_000) },
        });
        await sweepAbandonedExports(storage);
        return storage.put(input);
      },
    };

    await expect(runDataExport(request.id, slow)).rejects.toThrow();

    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("FAILED");
    expect(row.tokenHash).toBeNull();
    expect(storage.objects.size).toBe(0);
  });
});
