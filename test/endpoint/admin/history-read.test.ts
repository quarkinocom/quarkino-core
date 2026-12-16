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
const { updateOrder } = await import("../../../src/repositories/order/order.repository.js");
const { updateUserProfile } = await import("../../../src/repositories/user/user.repository.js");
const { createSetting, updateSetting } =
  await import("../../../src/repositories/settings/setting.repository.js");

/**
 * Reading a record's change history (M37 T37.1c).
 *
 * The gate is per TARGET TYPE, and most of what follows is about that: the
 * history holds values that were deliberately gated elsewhere, so whoever may
 * read them has to be whoever may read the record they came from. A single
 * `history:read` would have been a way around every other gate in the system.
 */

describe("GET /admin/history/:targetType/:targetId", () => {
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

  const read = (cookie: string | undefined, path: string) =>
    app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });

  // ---------------------------------------------------------------------------
  // The shape of an answer.
  // ---------------------------------------------------------------------------

  it("returns a record's changes, newest first, with human labels", async () => {
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    await updateUserProfile(subject.id, { firstName: "Grace" });

    const res = await read(admin.cookie, `/admin/history/user/${subject.id}`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      changes: { changes: { field: string; label: string }[] }[];
      total: number;
    };
    expect(body.total).toBe(1);
    const [change] = body.changes[0]!.changes;
    expect(change?.field).toBe("firstName");
    expect(change?.label).toBe("First name");
  });

  it("shows a personal field as changed WITHOUT its values (AC1)", async () => {
    const admin = await asAdmin(app);
    const subject = await asUser(app, { phone: "+49111" });
    await updateUserProfile(subject.id, { phone: "+49222" });

    const res = await read(admin.cookie, `/admin/history/user/${subject.id}`);

    const body = res.json() as {
      changes: { changes: { field: string; valuesRecorded: boolean; oldValue: string | null }[] }[];
    };
    const phone = body.changes[0]!.changes.find((c) => c.field === "phone");
    expect(phone?.valuesRecorded).toBe(false);
    expect(phone?.oldValue).toBeNull();
    // And the number is nowhere in the payload, at any depth.
    expect(res.body).not.toContain("+49222");
  });

  it("withholds BOTH values, and neither string is anywhere in the payload (T30.74 AC 2)", async () => {
    // The sibling above asserts the NEW value's absence and the OLD value's
    // field being null — one of each pair. This asserts the other two, on a
    // column whose own comment calls it "a PERSON'S NAME, free text, and
    // frequently a THIRD PARTY": `handedOverTo` is recorded as `changed`, so a
    // reader learns a handover happened and never who took the parcel.
    const admin = await asAdmin(app);
    const order = await makeOrder("ORD-HANDOVER-1");
    await updateOrder(order.id, { handedOverTo: "Frau Schmidt" });
    await updateOrder(order.id, { handedOverTo: "Herr Weber" });

    const res = await read(admin.cookie, `/admin/history/order/${order.id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      changes: {
        changes: {
          field: string;
          valuesRecorded: boolean;
          oldValue: string | null;
          newValue: string | null;
        }[];
      }[];
    };
    const handover = body.changes
      .flatMap((record) => record.changes)
      .find((change) => change.field === "handedOverTo");
    expect(handover?.valuesRecorded).toBe(false);
    expect(handover?.oldValue).toBeNull();
    expect(handover?.newValue).toBeNull();
    // BOTH names, at any depth, against the serialised body — the second update
    // is what makes the old value a real string rather than null, so "absent"
    // means withheld here and not merely never set.
    expect(res.body).not.toContain("Schmidt");
    expect(res.body).not.toContain("Weber");
  });

  it("renders a column with no catalogue entry as its own name, never blank (T30.74 AC 5)", async () => {
    // 20 of the 64 tracked fields have no `history.field.<type>.<column>` entry
    // — every `order` handover column, every `entry` pin column, all of
    // `claim_item` and all of `subscription`. `fieldLabel` passes
    // `{ fallback: field }` for exactly this, and nothing asserted it, so a
    // regression in the fallback would empty a third of the panel's labels
    // without failing a test.
    const admin = await asAdmin(app);
    const order = await makeOrder("ORD-HANDOVER-2");
    await updateOrder(order.id, { handedOverAt: new Date("2026-01-02T03:04:05Z") });

    const res = await read(admin.cookie, `/admin/history/order/${order.id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { changes: { changes: { field: string; label: string }[] }[] };
    const handedOverAt = body.changes
      .flatMap((record) => record.changes)
      .find((change) => change.field === "handedOverAt");
    expect(handedOverAt, "the handover time should be tracked").toBeTruthy();
    expect(handedOverAt!.label).toBe("handedOverAt");
    expect(handedOverAt!.label).not.toBe("");
  });

  it("shows the values of a field whose sensitivity allows them", async () => {
    const admin = await asAdmin(app);
    await createSetting("m37_read_probe", {
      group: "general",
      label: "Probe",
      type: "TEXT",
      value: "before",
    });
    await updateSetting("m37_read_probe", { value: "after" });

    const res = await read(admin.cookie, "/admin/history/setting/m37_read_probe");

    const body = res.json() as {
      changes: { changes: { field: string; oldValue: string; newValue: string }[] }[];
    };
    // Newest first, so the update is index 0 and the create is index 1.
    const value = body.changes[0]!.changes.find((c) => c.field === "value");
    expect(value?.oldValue).toBe("before");
    expect(value?.newValue).toBe("after");
  });

  it("records no row at all for a field the registry does not track (AC2)", async () => {
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    // `metadata` is written by the same call and is deliberately not tracked.
    await updateUserProfile(subject.id, { firstName: "Grace", metadata: { note: "x" } });

    const res = await read(admin.cookie, `/admin/history/user/${subject.id}`);

    const body = res.json() as { changes: { changes: { field: string }[] }[] };
    expect(body.changes[0]!.changes.map((c) => c.field)).toEqual(["firstName"]);
  });

  // ---------------------------------------------------------------------------
  // AC3 — the permission is per target type.
  // ---------------------------------------------------------------------------

  // `orders:manage` resolves to the FULFILLMENT role, which genuinely lacks
  // `users:manage`. Picking a capability only `super_admin` carries would have
  // produced an actor that holds everything, and a gate test that passes
  // whatever the gate does.
  const makeOrder = (number: string) =>
    prisma.order.create({
      data: {
        orderNumber: number,
        email: `${number}@example.com`,
        subtotalCents: 100,
        totalCents: 100,
        netCents: 82,
        vatCents: 18,
        stateKey: "paid",
      },
    });

  it("refuses a user's history to an admin who may not read users (AC3)", async () => {
    const fulfillment = await asAdmin(app, ["orders:manage"]);
    const subject = await asUser(app);
    await updateUserProfile(subject.id, { firstName: "Grace" });

    const res = await read(fulfillment.cookie, `/admin/history/user/${subject.id}`);

    expectError(res, 403, "FORBIDDEN");
  });

  it("allows the SAME admin an order's history — the gate follows the target (AC3)", async () => {
    const fulfillment = await asAdmin(app, ["orders:manage"]);
    const order = await makeOrder("ORD-HIST-1");
    await updateOrder(order.id, { totalCents: 12000 });

    const res = await read(fulfillment.cookie, `/admin/history/order/${order.id}`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { changes: { changes: { field: string; newValue: string }[] }[] };
    // An order's amounts ARE recorded in full: they are already the customer's
    // own data and already on their invoice, and "what did this total used to
    // be" is the question a dispute asks.
    const total = body.changes[0]!.changes.find((c) => c.field === "totalCents");
    expect(total?.newValue).toBe("12000");
  });

  it("refuses an anonymous caller", async () => {
    const res = await read(undefined, "/admin/history/user/whoever");
    expect(res.statusCode).toBe(401);
  });

  // ---------------------------------------------------------------------------
  // AC4 — localised labels.
  // ---------------------------------------------------------------------------

  it("localises field labels for the requested locale (AC4)", async () => {
    // `fa` is in DEFAULT_ACTIVE_LOCALES, so no setting row is needed to enable it.
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    await updateUserProfile(subject.id, { firstName: "Grace" });

    const res = await read(admin.cookie, `/admin/history/user/${subject.id}?locale=fa`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { changes: { changes: { label: string }[] }[] };
    expect(body.changes[0]!.changes[0]!.label).toBe("نام");
    expect(res.headers["content-language"]).toBe("fa");
  });

  // ---------------------------------------------------------------------------
  // Targets that do not exist, and targets that are not the caller's.
  // ---------------------------------------------------------------------------

  it("answers 404 for a target type that keeps no history", async () => {
    const admin = await asAdmin(app);
    const res = await read(admin.cookie, "/admin/history/coupon/whatever");
    expectError(res, 404, "NOT_FOUND");
  });

  it("answers 404 — not 403 — for a record that does not exist", async () => {
    const admin = await asAdmin(app);
    // 403 would confirm the id is real, which is a different disclosure from
    // refusing to say.
    const res = await read(admin.cookie, "/admin/history/user/usr_does_not_exist");
    expectError(res, 404, "NOT_FOUND");
  });

  it("caches nothing shared — a history is gated values", async () => {
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    await updateUserProfile(subject.id, { firstName: "Grace" });
    const res = await read(admin.cookie, `/admin/history/user/${subject.id}`);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });
});
