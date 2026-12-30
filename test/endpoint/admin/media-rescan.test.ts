import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `POST /admin/media/{id}/rescan` — ask for a file's malware check again.
 *
 * The queue is a mock: what is proved is which file is asked for, and that it is
 * withheld from then on. That a scan is really queued again after one that failed
 * for good is `test/integration/queue-job-ids-real-queue.test.ts` (Q3).
 *
 * Scenarios: docs/endpoints/scenarios/admin-media/POST_admin_media_id_rescan.md
 */
const queues = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  queues.value = makeQueueMocks();
  return queues.value;
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await scanning(true);
});

const scheduled = () => queues.value.scheduleMediaScan as ReturnType<typeof vi.fn>;

async function scanning(on: boolean) {
  await prisma.setting.upsert({
    where: { key: "media_scan_enabled" },
    update: { value: on },
    create: {
      key: "media_scan_enabled",
      group: "media",
      label: "Scan uploaded files",
      type: "BOOLEAN",
      value: on,
      isPublic: false,
    },
  });
}

let seq = 0;
const asset = (scanStatus: "FAILED" | "SKIPPED" | "PENDING" | "CLEAN" | "INFECTED") =>
  prisma.asset.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "IMAGE",
      storageKey: `media/rescan-${(seq += 1)}`,
      checksum: `rescan-${seq}`,
      originalName: "a.png",
      mimeType: "image/png",
      sizeBytes: 10,
      variants: {},
      scanStatus,
      scannedAt: new Date(),
      scanDetail: scanStatus === "FAILED" ? "connection refused" : null,
    },
  });
const rescan = (id: string, headers: Record<string, string | undefined>) =>
  app.inject({ method: "POST", url: `/admin/media/${id}/rescan`, headers });
const row = (id: string) => prisma.asset.findUniqueOrThrow({ where: { id } });

describe("POST /admin/media/{id}/rescan", () => {
  it.each(["FAILED", "SKIPPED"] as const)(
    "🔴 S1 S2 202 — a file that is %s waits for a verdict, is queued, and audited",
    async (from) => {
      const { cookie } = await asAdmin(app);
      const file = await asset(from);
      const res = await rescan(file.id, { cookie });
      expect(res.statusCode, res.body).toBe(202);
      expect(res.json().asset.scan).toMatchObject({ status: "PENDING", detail: null });
      expect(await row(file.id)).toMatchObject({
        scanStatus: "PENDING",
        scannedAt: null,
        scanDetail: null,
      });
      expect(scheduled().mock.calls).toEqual([[file.id]]);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "media.rescan" } });
      expect([audit.targetId, audit.metadata]).toEqual([file.id, { from }]);
    },
  );

  it.each(["PENDING", "CLEAN", "INFECTED"] as const)(
    "S3 409 — a file that is %s stays so, and nothing is queued",
    async (status) => {
      const { cookie } = await asAdmin(app);
      const file = await asset(status);
      const res = await rescan(file.id, { cookie });
      expect(expectError(res, 409).key).toBe("media.rescan_not_needed");
      expect(res.json().error.details).toEqual({ status });
      expect((await row(file.id)).scanStatus).toBe(status);
      expect(scheduled()).not.toHaveBeenCalled();
      expect(await prisma.auditLog.count({ where: { action: "media.rescan" } })).toBe(0);
    },
  );

  it("🔴 S4 — the library says whether files are checked, to an operator who may not read the settings", async () => {
    const { cookie } = await asAdminWithCapability(app, ["media:manage"]);
    for (const on of [true, false]) {
      await scanning(on);
      const res = await app.inject({ method: "GET", url: "/admin/media/", headers: { cookie } });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.json().scanningEnabled).toBe(on);
    }
  });

  it("🔒 S4 409 — with scanning off a failed file stays withheld: it would come back served", async () => {
    await scanning(false);
    const { cookie } = await asAdmin(app);
    const file = await asset("FAILED");
    expect(expectError(await rescan(file.id, { cookie }), 409).key).toBe("media.scanning_off");
    expect((await row(file.id)).scanStatus).toBe("FAILED");
  });

  it("S5 of two at once, one is asked for", async () => {
    const { cookie } = await asAdmin(app);
    const file = await asset("FAILED");
    const both = await Promise.all([rescan(file.id, { cookie }), rescan(file.id, { cookie })]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([202, 409]);
    expect(scheduled()).toHaveBeenCalledOnce();
  });

  it("S6 202 — a queue that cannot be reached leaves it waiting, for the hourly pass", async () => {
    const { cookie } = await asAdmin(app);
    const file = await asset("FAILED");
    scheduled().mockRejectedValueOnce(new Error("redis away"));
    expect((await rescan(file.id, { cookie })).statusCode).toBe(202);
    expect((await row(file.id)).scanStatus).toBe("PENDING");
  });

  it("🔒 S7 S8 S9 404 403 401 — another organisation's file, no right to edit, no session", async () => {
    const file = await asset("FAILED");
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const theirs = await asOperatorIn(app, other, ["media:manage"]);
    const res = await rescan(file.id, { cookie: theirs.cookie, "x-organization": "other" });
    expect(expectError(res, 404).key).toBe("media.asset_not_found");
    const reader = await asAdminWithCapability(app, ["content:manage"]);
    expect((await rescan(file.id, { cookie: reader.cookie })).statusCode).toBe(403);
    expect((await rescan(file.id, {})).statusCode).toBe(401);
    expect((await row(file.id)).scanStatus).toBe("FAILED");
  });
});
