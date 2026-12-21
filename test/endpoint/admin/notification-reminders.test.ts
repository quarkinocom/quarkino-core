import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), getJob: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asGuest, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { syncReference } = await import("../../helpers/reference.js");
const { reminders } =
  await import("../../../src/services/notifications/reminders/reference-data.js");
const { scanDueReminders } = await import("../../../src/services/notifications/reminders/index.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * The scheduled reminders, as an operator reads and sets them (#1333).
 *
 * The four reminders ship switched off, and until these routes nothing but the
 * database could switch one on. Each write scenario therefore ends at the
 * scan: what the operator set is what the scheduler does next.
 */

let app: FastifyInstance;
const BASE = "/admin/notifications/reminders";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncReference(reminders);
});

const operator = () => asAdminWithCapability(app, ["notifications:manage"]);

const call = (method: "GET" | "PATCH", url: string, cookie?: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

/** An order placed `hours` ago and never paid: what `order.unpaid` scans for. */
async function unpaidOrder(hours: number) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 12_000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 12_000,
    netCents: 9_836,
    vatCents: 2_164,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [],
  });
  return prisma.order.update({
    where: { id: order.id },
    data: { createdAt: new Date(Date.now() - hours * 3_600_000) },
  });
}

describe("GET /admin/notifications/reminders", () => {
  it("S1 200 — the five that ship, by key, every one off", async () => {
    const res = await call("GET", BASE, (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    const rows = res.json().reminders as { key: string; isEnabled: boolean }[];
    expect(rows.map((row) => row.key)).toEqual([
      "cart.abandoned",
      "customer.dormant",
      "membership.expiring",
      "order.unpaid",
      "reservation.expiring",
    ]);
    expect(rows.every((row) => row.isEnabled === false)).toBe(true);
    expect(Object.keys(res.json())).toEqual(["reminders"]);
  });

  it("S2 200 — one that keeps its own timing says so", async () => {
    const rows = (await call("GET", BASE, (await operator()).cookie)).json().reminders as {
      key: string;
      usesOffsets: boolean;
      offsetsMinutes: number[];
    }[];
    expect(rows.find((row) => row.key === "reservation.expiring")).toMatchObject({
      usesOffsets: false,
      offsetsMinutes: [],
    });
    expect(rows.find((row) => row.key === "order.unpaid")).toMatchObject({
      usesOffsets: true,
      offsetsMinutes: [60, 1440],
    });
  });

  it("S3 200 — a reminder no scanner here runs is not offered", async () => {
    await prisma.notificationReminder.create({
      data: {
        key: "booking.tomorrow",
        label: "A booking is tomorrow",
        trigger: "booking_due",
        eventKey: "booking.reminder",
      },
    });
    const cookie = (await operator()).cookie;
    const keys = ((await call("GET", BASE, cookie)).json().reminders as { key: string }[]).map(
      (row) => row.key,
    );
    expect(keys).not.toContain("booking.tomorrow");
    expectError(await call("GET", `${BASE}/booking.tomorrow`, cookie), 404, "NOT_FOUND");
    expectError(
      await call("PATCH", `${BASE}/booking.tomorrow`, cookie, { isEnabled: true }),
      404,
      "NOT_FOUND",
    );
  });

  it("S4 401/403 — a guest, and an admin without the notification desk", async () => {
    expectError(await call("GET", BASE, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await call("GET", BASE, (await asAdminWithout(app, "notifications:manage")).cookie),
      403,
      "FORBIDDEN",
    );
  });
});

describe("GET /admin/notifications/reminders/{key}", () => {
  it("S1 200 — one reminder, with the event it sends", async () => {
    const res = await call("GET", `${BASE}/order.unpaid`, (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().reminder).toMatchObject({
      key: "order.unpaid",
      eventKey: "order.unpaid_reminder",
      isEnabled: false,
      offsetsMinutes: [60, 1440],
      batchLimit: 200,
    });
  });

  it("S2 404 — a key nobody defined", async () => {
    expectError(await call("GET", `${BASE}/nope`, (await operator()).cookie), 404, "NOT_FOUND");
  });

  it("S3 401/403 — a guest, and an admin without the notification desk", async () => {
    expectError(await call("GET", `${BASE}/order.unpaid`, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await call(
        "GET",
        `${BASE}/order.unpaid`,
        (await asAdminWithout(app, "notifications:manage")).cookie,
      ),
      403,
      "FORBIDDEN",
    );
  });
});

describe("PATCH /admin/notifications/reminders/{key}", () => {
  it("S1 200 — switched on, stored, audited with both sides, and the next scan claims", async () => {
    await unpaidOrder(3);
    // Off, as shipped: a scan finds an overdue order and claims nothing.
    expect((await scanDueReminders()).claimed).toBe(0);

    const admin = await operator();
    const res = await call("PATCH", `${BASE}/order.unpaid`, admin.cookie, { isEnabled: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().reminder).toMatchObject({ key: "order.unpaid", isEnabled: true });
    expect(
      (await call("GET", `${BASE}/order.unpaid`, admin.cookie)).json().reminder.isEnabled,
    ).toBe(true);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetType: "notification_reminder", targetId: "order.unpaid" },
    });
    expect(audit).toMatchObject({ action: "notification_reminder.update", actorId: admin.id });
    expect(audit.metadata).toEqual({
      before: { isEnabled: false, offsetsMinutes: [60, 1440], batchLimit: 200 },
      after: { isEnabled: true, offsetsMinutes: [60, 1440], batchLimit: 200 },
    });

    // Three hours unpaid: past the one-hour offset, not the day's.
    expect((await scanDueReminders()).claimed).toBe(1);
  });

  it("S2 200 — offsets are stored ascending, and the scan reads the new ones", async () => {
    await unpaidOrder(3);
    const cookie = (await operator()).cookie;
    const res = await call("PATCH", `${BASE}/order.unpaid`, cookie, {
      isEnabled: true,
      offsetsMinutes: [2880, 240],
      batchLimit: 50,
    });
    expect(res.json().reminder).toMatchObject({ offsetsMinutes: [240, 2880], batchLimit: 50 });
    // Four hours is the first offset now, and the order is three hours old.
    expect((await scanDueReminders()).claimed).toBe(0);
  });

  it("S3 422 — an offset given twice", async () => {
    const cookie = (await operator()).cookie;
    expectFieldValidationError(
      await call("PATCH", `${BASE}/order.unpaid`, cookie, { offsetsMinutes: [60, 60] }),
      "offsetsMinutes",
    );
    expect(
      (await prisma.notificationReminder.findUniqueOrThrow({ where: { key: "order.unpaid" } }))
        .offsetsMinutes,
    ).toEqual([60, 1440]);
  });

  it("S4 422 — on with no offset to fire at, in one request or across two", async () => {
    const cookie = (await operator()).cookie;
    expectFieldValidationError(
      await call("PATCH", `${BASE}/order.unpaid`, cookie, { isEnabled: true, offsetsMinutes: [] }),
      "offsetsMinutes",
    );
    // Emptied while off, which is allowed; switching it on is then refused.
    expect(
      (await call("PATCH", `${BASE}/order.unpaid`, cookie, { offsetsMinutes: [] })).statusCode,
    ).toBe(200);
    expectFieldValidationError(
      await call("PATCH", `${BASE}/order.unpaid`, cookie, { isEnabled: true }),
      "offsetsMinutes",
    );
  });

  it("S5 200/422 — one that keeps its own timing is switched, and takes no offsets", async () => {
    const cookie = (await operator()).cookie;
    const on = await call("PATCH", `${BASE}/reservation.expiring`, cookie, { isEnabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().reminder).toMatchObject({ isEnabled: true, offsetsMinutes: [] });
    expectFieldValidationError(
      await call("PATCH", `${BASE}/reservation.expiring`, cookie, { offsetsMinutes: [60] }),
      "offsetsMinutes",
    );
  });

  it("S6 400 — nothing to set, zero, a fraction, too many, too large, null, or unknown", async () => {
    const cookie = (await operator()).cookie;
    for (const payload of [
      {},
      { offsetsMinutes: [0] },
      { offsetsMinutes: [1.5] },
      { offsetsMinutes: [1, 2, 3, 4, 5, 6, 7] },
      { offsetsMinutes: [365 * 24 * 60 + 1] },
      { batchLimit: 0 },
      { batchLimit: 1001 },
      { isEnabled: "yes" },
      { isEnabled: null },
      { offsetsMinutes: null },
      { trigger: "order_unpaid" },
    ]) {
      expect(
        (await call("PATCH", `${BASE}/order.unpaid`, cookie, payload)).statusCode,
        JSON.stringify(payload),
      ).toBe(400);
    }
  });

  it("S7 404 — a key nobody defined", async () => {
    expectError(
      await call("PATCH", `${BASE}/nope`, (await operator()).cookie, { isEnabled: true }),
      404,
      "NOT_FOUND",
    );
  });

  it("S8 401/403 — a guest, and an admin without the notification desk", async () => {
    expectError(
      await call("PATCH", `${BASE}/order.unpaid`, asGuest().cookie, { isEnabled: true }),
      401,
      "UNAUTHORIZED",
    );
    expectError(
      await call(
        "PATCH",
        `${BASE}/order.unpaid`,
        (await asAdminWithout(app, "notifications:manage")).cookie,
        { isEnabled: true },
      ),
      403,
      "FORBIDDEN",
    );
    expect(
      (await prisma.notificationReminder.findUniqueOrThrow({ where: { key: "order.unpaid" } }))
        .isEnabled,
    ).toBe(false);
  });
});

describe("GET /admin/notifications/reminders/{key}/occurrences", () => {
  const url = (query = "") => `${BASE}/order.unpaid/occurrences${query}`;

  /** Two occurrences of `order.unpaid`: one skipped with its reason, one pending. */
  async function occurrences() {
    const [first, second] = [await unpaidOrder(3), await unpaidOrder(4)];
    await prisma.notificationReminder.update({
      where: { key: "order.unpaid" },
      data: { isEnabled: true },
    });
    expect((await scanDueReminders()).claimed).toBe(2);
    await prisma.notificationReminderOccurrence.updateMany({
      where: { subjectId: first.id },
      data: { status: "SKIPPED", reason: "the order was paid" },
    });
    return { first, second };
  }

  it("S1 200 — each occurrence with what became of it, paged", async () => {
    const { first, second } = await occurrences();
    const res = await call("GET", url("?sort=dueAt"), (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 2, page: 1 });
    expect(
      (body.occurrences as { subjectId: string; status: string; reason: string | null }[])
        .map((row) => [row.subjectId, row.status, row.reason])
        .sort(),
    ).toEqual(
      [
        [first.id, "SKIPPED", "the order was paid"],
        [second.id, "PENDING", null],
      ].sort(),
    );
    expect(body.occurrences[0]).toMatchObject({ subjectType: "order", offsetMinutes: 60 });
  });

  it("S2 200 — narrowed by status, and a second page past the end is empty", async () => {
    await occurrences();
    const cookie = (await operator()).cookie;
    const skipped = (await call("GET", url("?status=SKIPPED"), cookie)).json();
    expect(skipped.total).toBe(1);
    expect(skipped.occurrences[0].status).toBe("SKIPPED");
    const past = (await call("GET", url("?page=2&pageSize=2"), cookie)).json();
    expect(past).toMatchObject({ total: 2, page: 2, occurrences: [] });
    // A civil day in the calendar the shop keeps, as every dated admin list takes it.
    const dated = await call("GET", url("?dateCalendar=persian&createdFrom=1400-01-01"), cookie);
    expect(dated.statusCode).toBe(200);
    expect(dated.json().total).toBe(2);
    const before = await call("GET", url("?dateCalendar=persian&createdTo=1400-01-01"), cookie);
    expect(before.json().total).toBe(0);
  });

  it("S3 200 — another reminder's occurrences are not in it", async () => {
    await occurrences();
    const res = await call("GET", `${BASE}/cart.abandoned/occurrences`, (await operator()).cookie);
    expect(res.json()).toMatchObject({ total: 0, occurrences: [] });
  });

  it("S4 400 — a status nobody writes, an unknown sort, an unknown parameter", async () => {
    const cookie = (await operator()).cookie;
    for (const query of ["?status=LOST", "?sort=reason", "?subjectId=x"]) {
      expect((await call("GET", url(query), cookie)).statusCode, query).toBe(400);
    }
  });

  it("S5 404 — a key nobody defined", async () => {
    expectError(
      await call("GET", `${BASE}/nope/occurrences`, (await operator()).cookie),
      404,
      "NOT_FOUND",
    );
  });

  it("S6 403 🔒 — an operator of one organisation: the subjects are every organisation's", async () => {
    await occurrences();
    const other = await prisma.organization.create({
      data: { key: "other-tenant", name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["notifications:manage"]);
    const res = await app.inject({ method: "GET", url: url(), headers: outsider.headers });
    expectError(res, 403, "FORBIDDEN");
  });

  it("S7 401/403 — a guest, and an admin without the notification desk", async () => {
    expectError(await call("GET", url(), asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await call("GET", url(), (await asAdminWithout(app, "notifications:manage")).cookie),
      403,
      "FORBIDDEN",
    );
  });
});
