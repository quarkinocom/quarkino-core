import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createSetting, updateSetting, findSetting } =
  await import("../../../src/repositories/settings/setting.repository.js");
const { updateUserProfile } = await import("../../../src/repositories/user/user.repository.js");
const { trackedModels } = await import("../../../src/services/history/registry.js");

/**
 * Putting a value back (M37 T37.1d).
 *
 * The load-bearing assertion is AC2's second half: a restore is a NEW change,
 * never an erasure of the one it undoes. A history that could be rewound would
 * let anybody launder a change by making it and reverting it, and the table's
 * whole value is that it cannot be edited.
 */

describe("POST /admin/history/:targetType/:targetId/restore", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const restore = (
    cookie: string,
    path: string,
    body: { changeRecordId: string; fields?: string[] },
  ) => app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });

  async function settingWithHistory() {
    await createSetting("m37_restore_probe", {
      group: "general",
      label: "Probe",
      type: "TEXT",
      value: "original",
    });
    await updateSetting("m37_restore_probe", { value: "changed" });
    const record = await prisma.changeRecord.findFirst({
      where: { targetType: "setting", targetId: "m37_restore_probe", operation: "UPDATE" },
      include: { fields: true },
      orderBy: { occurredAt: "desc" },
    });
    return record!;
  }

  // ---------------------------------------------------------------------------
  // AC2 — the values come back, and the restore is itself recorded.
  // ---------------------------------------------------------------------------

  it("puts the old value back on a restorable model", async () => {
    const admin = await asAdmin(app);
    const record = await settingWithHistory();

    const res = await restore(admin.cookie, "/admin/history/setting/m37_restore_probe/restore", {
      changeRecordId: record.id,
    });

    expect(res.statusCode).toBe(200);
    expect((await findSetting("m37_restore_probe"))?.value).toBe("original");
  });

  it("records the restore as a NEW change and leaves the original standing (AC2)", async () => {
    const admin = await asAdmin(app);
    const record = await settingWithHistory();

    await restore(admin.cookie, "/admin/history/setting/m37_restore_probe/restore", {
      changeRecordId: record.id,
    });

    // The change it undid is still there — history is append-only.
    expect(await prisma.changeRecord.findUnique({ where: { id: record.id } })).not.toBeNull();
    const restoreRecord = await prisma.changeRecord.findFirst({
      where: { targetType: "setting", targetId: "m37_restore_probe", operation: "RESTORE" },
      include: { fields: true },
    });
    expect(restoreRecord).not.toBeNull();
    const value = restoreRecord!.fields.find((f) => f.field === "value");
    // And it reads as what it is: changed → original.
    expect(value?.oldValue).toBe("changed");
    expect(value?.newValue).toBe("original");
  });

  it("restores only the named field when one is named", async () => {
    const admin = await asAdmin(app);
    await createSetting("m37_partial", {
      group: "general",
      label: "Before",
      type: "TEXT",
      value: "v1",
    });
    await updateSetting("m37_partial", { value: "v2", label: "After" });
    const record = await prisma.changeRecord.findFirst({
      where: { targetType: "setting", targetId: "m37_partial", operation: "UPDATE" },
    });

    await restore(admin.cookie, "/admin/history/setting/m37_partial/restore", {
      changeRecordId: record!.id,
      fields: ["value"],
    });

    const after = await findSetting("m37_partial");
    expect(after?.value).toBe("v1");
    // The label was in the same batch and was NOT asked for.
    expect(after?.label).toBe("After");
  });

  // ---------------------------------------------------------------------------
  // AC3 — a non-restorable model is refused, with a keyed 409.
  // ---------------------------------------------------------------------------

  it("refuses a restore on a model nobody declared restorable (AC3)", async () => {
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    await updateUserProfile(subject.id, { firstName: "Grace" });
    const record = await prisma.changeRecord.findFirst({
      where: { targetType: "user", targetId: subject.id },
    });

    const res = await restore(admin.cookie, `/admin/history/user/${subject.id}/restore`, {
      changeRecordId: record!.id,
    });

    expectError(res, 409, "CONFLICT");
  });

  it("every non-restorable model says why", () => {
    for (const [type, definition] of Object.entries(trackedModels())) {
      if (definition.restorable) continue;
      expect(
        definition.notRestorableBecause?.length ?? 0,
        `${type} refuses restore without saying why`,
      ).toBeGreaterThan(60);
    }
  });

  it("keeps content rollback with EntryVersion rather than duplicating it (AC5)", () => {
    // The mechanism that already snapshots a whole entry stays the one that
    // rolls one back; three columns put back would leave the entry in a state
    // no version ever had.
    expect(trackedModels().entry.restorable).toBe(false);
    expect(trackedModels().entry.notRestorableBecause).toMatch(/EntryVersion/);
  });

  // ---------------------------------------------------------------------------
  // AC4 — you cannot restore what was never recorded.
  // ---------------------------------------------------------------------------

  it("refuses to restore a field whose values were withheld (AC4)", async () => {
    const admin = await asAdmin(app);
    await createSetting("m37_withheld", {
      group: "general",
      label: "Probe",
      type: "TEXT",
      value: "v",
    });
    // A record shaped as a "changed only" capture. Inventing an old value for
    // it would be worse than refusing — the point of the sensitivity rule is
    // that the value was never stored.
    const record = await prisma.changeRecord.create({
      data: {
        batchId: "batch_withheld",
        targetType: "setting",
        targetId: "m37_withheld",
        actorId: "adm_1",
        actorKind: "ADMIN",
        fields: { create: [{ field: "value", valuesRecorded: false }] },
      },
    });

    const res = await restore(admin.cookie, "/admin/history/setting/m37_withheld/restore", {
      changeRecordId: record.id,
    });

    expectError(res, 409, "CONFLICT");
    expect((await findSetting("m37_withheld"))?.value).toBe("v");
  });

  // ---------------------------------------------------------------------------
  // The ordinary refusals.
  // ---------------------------------------------------------------------------

  it("refuses a caller without the target's capability", async () => {
    const fulfillment = await asAdmin(app, ["orders:manage"]);
    const record = await settingWithHistory();

    const res = await restore(
      fulfillment.cookie,
      "/admin/history/setting/m37_restore_probe/restore",
      { changeRecordId: record.id },
    );

    expectError(res, 403, "FORBIDDEN");
  });

  it("answers 404 for a change that belongs to another record", async () => {
    const admin = await asAdmin(app);
    const record = await settingWithHistory();
    await createSetting("m37_other", {
      group: "general",
      label: "Other",
      type: "TEXT",
      value: "x",
    });

    const res = await restore(admin.cookie, "/admin/history/setting/m37_other/restore", {
      changeRecordId: record.id,
    });

    expectError(res, 404, "NOT_FOUND");
  });
});
