import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Who a mention in an internal remark reaches (F-034), per endpoint.
 *
 * `remark-mentions.test.ts` is declared cross-cutting (it drives the mention
 * rule through a POST/PATCH pair), so its describes may not name an endpoint;
 * these do, and are held to the endpoint conventions. Delivery is observed the
 * way that file observes it: what `notify()` was asked to reach.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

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

const post = (cookie: string, path: string, body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });

/** Every address `notify()` was asked to reach, in order. */
function notified(): string[] {
  return notifyMock.notify.mock.calls.map((call) => String((call[2] as { admin: string }).admin));
}

/** A person to be the subject of a remark: a user record has no organisation. */
const subject = () => asUser(app);

/** A root-organisation order, for the operator with no membership at all. */
const rootOrder = () =>
  prisma.order.create({
    data: {
      orderNumber: "ORD-M-0001",
      email: "buyer@x.test",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
    },
  });

describe("POST /admin/remarks/{targetType}/{targetId} — only a live operator is mentioned (F-034)", () => {
  const cases = [
    ["disabled", { status: "DISABLED" }],
    ["deleted", { deletedAt: new Date() }],
    ["demoted to a customer", { role: "CUSTOMER" }],
  ] as const;

  for (const [what, change] of cases) {
    it(`🔴 F-034 — a ${what} operator is not notified, and not listed as undelivered`, async () => {
      const author = await asAdmin(app);
      // The operator's roles stay as they were: the account, not its permissions, changed.
      const gone = await asAdmin(app, [], { username: "marco" });
      await prisma.user.update({ where: { id: gone.id }, data: change });
      const user = { type: "user", id: (await subject()).id };

      const res = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
        body: "@marco can you look at this one",
      });

      expect(res.statusCode).toBe(201);
      expect(notified()).toEqual([]);
      // Treated as no such operator: nothing is said about the handle either way.
      expect(res.json().mentionsNotDelivered).toEqual([]);
      await expectPersisted("remark", { id: res.json().id }, { targetId: user.id });
    });
  }

  it("🔴 F-034 — a live operator beside them is still notified", async () => {
    const author = await asAdmin(app);
    const gone = await asAdmin(app, [], { username: "marco" });
    await prisma.user.update({ where: { id: gone.id }, data: { status: "DISABLED" } });
    const sara = await asAdmin(app, [], { username: "sara" });
    const user = { type: "user", id: (await subject()).id };

    const res = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "@marco and @sara",
    });

    expect(notified()).toEqual([sara.email]);
    expect(res.json().mentionsNotDelivered).toEqual([]);
  });
});

describe("POST /admin/remarks/{targetType}/{targetId} — read in the record's organisation (F-034)", () => {
  /** An order in a second organisation, and the operators around it. */
  async function orderInOrganization() {
    const tag = Math.random().toString(36).slice(2, 8);
    const home = await prisma.organization.create({ data: { key: `home-${tag}`, name: "Home" } });
    const other = await prisma.organization.create({
      data: { key: `other-${tag}`, name: "Other" },
    });
    const order = await prisma.order.create({
      data: {
        organizationId: other.id,
        orderNumber: `ORD-${tag}`,
        email: "buyer@x.test",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 1000,
        vatCents: 0,
      },
    });
    return { home, other, order };
  }
  const postIn = (headers: Record<string, string>, path: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: path, headers, payload: body });
  const named = (id: string, username: string) =>
    prisma.user.update({ where: { id }, data: { username } });

  it("🔴 F-034 — a member of the record's organisation is notified though they have another membership too", async () => {
    const { home, other, order } = await orderInOrganization();
    const author = await asOperatorIn(app, other, ["orders:manage"]);
    const marco = await asOperatorIn(app, other, ["orders:manage"]);
    await named(marco.id, "marco");
    // A second, earlier membership: which one the operator "lands in" is not the question.
    const role = await prisma.role.create({
      data: {
        key: `r_${Math.random().toString(36).slice(2, 8)}`,
        name: "Elsewhere",
        level: 40,
        capabilities: { create: [{ capability: "orders:manage" }] },
      },
    });
    await prisma.membership.create({
      data: { userId: marco.id, organizationId: home.id, roleId: role.id, status: "ACTIVE" },
    });

    const res = await postIn(author.headers, `/admin/remarks/order/${order.id}`, {
      body: "@marco this one is yours",
    });

    expect(res.statusCode).toBe(201);
    expect(notified()).toEqual([marco.email]);
    expect(res.json().mentionsNotDelivered).toEqual([]);
    await expectPersisted("remark", { id: res.json().id }, { targetId: order.id });
  });

  it("F-034 — an operator with no membership at all is still notified of a record of the root organisation", async () => {
    const author = await asAdmin(app);
    const marco = await asAdmin(app, [], { username: "marco" });
    const order = await rootOrder();

    const res = await post(author.cookie, `/admin/remarks/order/${order.id}`, {
      body: "@marco this one is yours",
    });

    expect(res.statusCode).toBe(201);
    expect(notified()).toEqual([marco.email]);
    expect(res.json().mentionsNotDelivered).toEqual([]);
  });

  it("F-034 — an operator who is not a member of the record's organisation is not notified, even with an all-organisations right", async () => {
    const { home, other, order } = await orderInOrganization();
    const author = await asOperatorIn(app, other, ["orders:manage"]);
    const marco = await asOperatorIn(app, home, ["orders:manage@all_orgs"]);
    await named(marco.id, "marco");

    const res = await postIn(author.headers, `/admin/remarks/order/${order.id}`, {
      body: "@marco this one is yours",
    });

    expect(res.statusCode).toBe(201);
    expect(notified()).toEqual([]);
    // A live operator who may not read it: reported, as for any other.
    expect(res.json().mentionsNotDelivered).toEqual(["marco"]);
    await expectPersisted("remark", { id: res.json().id }, { targetId: order.id });
  });

  it("F-034 — a member of the record's organisation without the capability is listed as undelivered", async () => {
    const { home, other, order } = await orderInOrganization();
    const author = await asOperatorIn(app, other, ["orders:manage"]);
    const marco = await asOperatorIn(app, other, ["content:manage"]);
    await named(marco.id, "marco");
    const role = await prisma.role.create({
      data: {
        key: `r_${Math.random().toString(36).slice(2, 8)}`,
        name: "Orders at home",
        level: 40,
        capabilities: { create: [{ capability: "orders:manage" }] },
      },
    });
    // The right is held in the OTHER organisation, not in the record's.
    await prisma.membership.create({
      data: { userId: marco.id, organizationId: home.id, roleId: role.id, status: "ACTIVE" },
    });

    const res = await postIn(author.headers, `/admin/remarks/order/${order.id}`, {
      body: "@marco this one is yours",
    });

    expect(notified()).toEqual([]);
    expect(res.json().mentionsNotDelivered).toEqual(["marco"]);
  });

  it("names an author without a name as a colleague reads them (#222)", async () => {
    const { other, order } = await orderInOrganization();
    const marco = await asOperatorIn(app, other, ["orders:manage"]);
    await named(marco.id, "marco");
    const author = await asOperatorIn(app, other, ["orders:manage"]);
    await prisma.user.update({
      where: { id: author.id },
      data: { firstName: null, lastName: null },
    });

    await postIn(author.headers, `/admin/remarks/order/${order.id}`, { body: "@marco yours" });

    const told = notifyMock.notify.mock.calls[0]![1] as { author: string };
    expect(told.author).toBe(author.email.split("@")[0]);
  });

  it("🔴 tells nobody in an organisation of the instance's own note about their customer (#222)", async () => {
    const { other, order } = await orderInOrganization();
    const customer = await subject();
    await prisma.order.update({
      where: { id: order.id },
      data: { userId: customer.id, customerActedAt: new Date() },
    });
    const marco = await asOperatorIn(app, other, ["users:manage"]);
    await named(marco.id, "marco");
    // Staff of that organisation only: no role in the instance, and no place in its own.
    await prisma.roleAssignment.deleteMany({ where: { userId: marco.id } });
    await prisma.membership.deleteMany({
      where: { userId: marco.id, organizationId: { not: other.id } },
    });
    await invalidateUser(marco.id);
    const colleague = await asOperatorIn(app, other, ["users:manage"]);
    const path = `/admin/remarks/user/${customer.id}`;

    const instances = await post((await asAdmin(app)).cookie, path, { body: "@marco see this" });
    expect(instances.statusCode, instances.body).toBe(201);
    expect(notified()).toEqual([]);
    expect(instances.json().mentionsNotDelivered).toEqual(["marco"]);

    // The organisation's own note about the same person does reach him.
    const own = await postIn(colleague.headers, path, { body: "@marco see this" });
    expect(own.statusCode, own.body).toBe(201);
    expect(notified()).toEqual([marco.email]);
  });
});
