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
const { asAdmin, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { scrubSecretSettingHistory } =
  await import("../../../src/services/history/scrub-secrets.js");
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

  it("🔴 F-039: leaves an audit row naming the change and the fields, never the values", async () => {
    const admin = await asAdmin(app);
    const record = await settingWithHistory();

    const res = await restore(admin.cookie, "/admin/history/setting/m37_restore_probe/restore", {
      changeRecordId: record.id,
      fields: ["value"],
    });
    expect(res.statusCode).toBe(200);

    const rows = await prisma.auditLog.findMany({ where: { action: "history.restore" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: admin.id,
      targetType: "setting",
      targetId: "m37_restore_probe",
      metadata: { changeRecordId: record.id, fields: ["value"] },
    });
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

  // ---------------------------------------------------------------------------
  // F-035: a restore is an edit of the setting, asked what an edit is asked.
  // F-036: a value cut short, or the batch of a creation, is not put back.
  // F-038: a secret's value is not the history's to keep or to give back.
  // ---------------------------------------------------------------------------

  /** A setting, one change, and that change's record. */
  async function changed(key: string, setup: Parameters<typeof createSetting>[1], to: object) {
    await createSetting(key, setup);
    await updateSetting(key, to);
    return prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "setting", targetId: key, operation: "UPDATE" },
      orderBy: { occurredAt: "desc" },
    });
  }

  it("🔴 F-035: an operator the settings screen refuses a group cannot restore into it", async () => {
    const record = await changed(
      "m37_instance_probe",
      { group: "instance", label: "Instance", type: "TEXT", value: "before" },
      { value: "after" },
    );
    const operator = await asAdmin(app, ["settings:manage"]);

    const res = await restore(
      operator.cookie,
      "/admin/history/setting/m37_instance_probe/restore",
      {
        changeRecordId: record.id,
      },
    );

    expectError(res, 403, "FORBIDDEN");
    expect((await findSetting("m37_instance_probe"))!.value).toBe("after");
  });

  it("🔴 F-035: restoring `isPublic` does not publish a secret again", async () => {
    const record = await changed(
      "security_captcha_secret",
      { group: "security", label: "Captcha", type: "TEXT", value: null, isPublic: true },
      { isPublic: false },
    );
    const admin = await asAdmin(app);

    const res = await restore(
      admin.cookie,
      "/admin/history/setting/security_captcha_secret/restore",
      {
        changeRecordId: record.id,
        fields: ["isPublic"],
      },
    );

    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("history.value_no_longer_valid");
    expect((await findSetting("security_captcha_secret"))!.isPublic).toBe(false);
  });

  it('🔴 F-035: a value is read back by the setting\'s type, so a text "5" stays text', async () => {
    const record = await changed(
      "m37_text_probe",
      { group: "general", label: "Text", type: "TEXT", value: "5" },
      { value: "6" },
    );
    const admin = await asAdmin(app);

    const res = await restore(admin.cookie, "/admin/history/setting/m37_text_probe/restore", {
      changeRecordId: record.id,
    });

    expect(res.statusCode).toBe(200);
    expect((await findSetting("m37_text_probe"))!.value).toBe("5");
  });

  it("🔴 F-035: an operator acting in an organisation cannot restore the instance's value", async () => {
    const record = await changed(
      "m37_org_probe",
      { group: "general", label: "Org", type: "TEXT", value: "before" },
      { value: "after" },
    );
    const acme = await prisma.organization.create({
      data: { name: "Acme", key: `acme-${process.pid}` },
    });
    const operator = await asOperatorIn(app, acme, ["settings:manage"]);

    const res = await app.inject({
      method: "POST",
      url: "/admin/history/setting/m37_org_probe/restore",
      headers: operator.headers,
      payload: { changeRecordId: record.id },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.key).toBe("history.restore_belongs_to_the_instance");
    expect((await findSetting("m37_org_probe"))!.value).toBe("after");
  });

  it("🔴 F-036: a value the history cut short is not written back", async () => {
    const record = await changed(
      "m37_long_probe",
      { group: "general", label: "Long", type: "TEXTAREA", value: "x".repeat(2500) },
      { value: "short" },
    );
    const admin = await asAdmin(app);

    const res = await restore(admin.cookie, "/admin/history/setting/m37_long_probe/restore", {
      changeRecordId: record.id,
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("history.value_truncated");
    expect((await findSetting("m37_long_probe"))!.value).toBe("short");
  });

  it("🔴 F-036: the batch of a creation has no earlier value to restore", async () => {
    await createSetting("m37_created_probe", {
      group: "general",
      label: "Created",
      type: "TEXT",
      value: "first",
    });
    const created = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "setting", targetId: "m37_created_probe", operation: "CREATE" },
    });
    const admin = await asAdmin(app);

    const res = await restore(admin.cookie, "/admin/history/setting/m37_created_probe/restore", {
      changeRecordId: created.id,
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("history.creation_not_restorable");
    expect((await findSetting("m37_created_probe"))!.value).toBe("first");
  });

  it("🔴 F-038: a secret's value is recorded as changed, without values", async () => {
    await changed(
      "security_captcha_secret",
      { group: "security", label: "Captcha", type: "TEXT", value: "typed-secret-one" },
      { value: "typed-secret-two" },
    );
    const fields = await prisma.changeField.findMany({
      where: { field: "value", record: { targetId: "security_captcha_secret" } },
    });
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(field).toMatchObject({ valuesRecorded: false, oldValue: null, newValue: null });
    }
  });

  it("🔴 F-038: a row written before is refused for restore, and scrubbed by the upgrade", async () => {
    const record = await changed(
      "security_captcha_secret",
      { group: "security", label: "Captcha", type: "TEXT", value: "typed-secret-one" },
      { value: "typed-secret-two" },
    );
    // As the capture wrote it before F-038: the value in clear.
    await prisma.changeField.updateMany({
      where: { changeRecordId: record.id, field: "value" },
      data: { oldValue: "typed-secret-one", newValue: "typed-secret-two", valuesRecorded: true },
    });
    const admin = await asAdmin(app);

    const res = await restore(
      admin.cookie,
      "/admin/history/setting/security_captcha_secret/restore",
      {
        changeRecordId: record.id,
      },
    );
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("history.values_not_recorded");

    expect(await scrubSecretSettingHistory(prisma)).toBe(1);
    expect(await scrubSecretSettingHistory(prisma)).toBe(0);
    const field = await prisma.changeField.findFirstOrThrow({
      where: { changeRecordId: record.id, field: "value" },
    });
    expect(field).toMatchObject({ valuesRecorded: false, oldValue: null, newValue: null });
  });
});
