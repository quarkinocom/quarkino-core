import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { fireReminder, scanDueReminders } =
  await import("../../src/services/notifications/reminders/index.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * A fired reminder reaches the person it is about (#1330).
 *
 * `reminders.test.ts` mocks `notify`, so it holds which occurrences fire and
 * never whether a fired one is addressed to anybody. This file runs the real
 * one, from the scan to the delivery row.
 */

const HOUR = 3_600_000;
const ADDRESS = "customer@example.test";

const deliveries = (eventKey: string) =>
  prisma.notificationDelivery.findMany({
    where: { eventKey },
    select: { recipient: true, status: true, error: true },
  });
const occurrences = () =>
  prisma.notificationReminderOccurrence.findMany({
    select: { id: true, status: true, reason: true },
  });

async function enable(key: string, trigger: string, eventKey: string) {
  const data = { key, label: key, trigger, eventKey, offsetsMinutes: [60], isEnabled: true };
  await prisma.notificationReminder.upsert({ where: { key }, create: data, update: data });
}

/** Scan, then fire every occurrence the scan claimed. */
async function scanAndFire() {
  await scanDueReminders();
  for (const occurrence of await occurrences()) await fireReminder(occurrence.id);
}

describe("a fired reminder reaches the person it is about (#1330)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await resetDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await syncNotificationEvents(prisma);
    await prisma.notificationReminder.updateMany({ data: { isEnabled: false } });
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

  it("an unpaid order's reminder is written to the address on the order", async () => {
    await enable("order.unpaid", "order_unpaid", "order.unpaid_reminder");
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: ADDRESS,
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
    await prisma.order.update({
      where: { id: order.id },
      data: { createdAt: new Date(Date.now() - 3 * HOUR) },
    });

    await scanAndFire();

    expect(await deliveries("order.unpaid_reminder")).toEqual([
      { recipient: ADDRESS, status: "QUEUED", error: null },
    ]);
    expect(await occurrences()).toMatchObject([{ status: "SENT" }]);
  });

  // -------------------------------------------------------------------------
  // The abandoned basket: marketing, so who may receive it is a question about
  // the person (the owner's decision of 2026-08-31).
  // -------------------------------------------------------------------------

  const API = (process.env.PUBLIC_APP_URL ?? "http://localhost:4000").replace(/\/+$/, "");
  const lastEmailHtml = (): string => {
    const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)?.[1] as
      { rendered: { email?: { html: string } } } | undefined;
    return job?.rendered.email?.html ?? "";
  };

  /** An account with an idle basket, and, where asked, a paid order on record. */
  async function idleBasket(options: { hasBought: boolean }) {
    await enable("cart.abandoned", "cart_abandoned", "cart.abandoned_reminder");
    const user = await prisma.user.create({
      data: { email: ADDRESS, role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
    const type = await prisma.contentType.create({
      data: { key: "thing", name: "Thing", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Thing", slug: "thing", data: {} },
    });
    const cart = await prisma.cart.create({ data: { userId: user.id } });
    await prisma.cartLine.create({
      data: { cartId: cart.id, productEntryId: product.id, unitPriceCents: 1000 },
    });
    await prisma.cart.update({
      where: { id: cart.id },
      data: { updatedAt: new Date(Date.now() - 3 * HOUR) },
    });
    if (options.hasBought) {
      await prisma.order.create({
        data: {
          orderNumber: "PAID-1",
          email: ADDRESS,
          userId: user.id,
          paymentStatus: "PAID",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });
    }
    return user;
  }

  /** Fire the one occurrence again, as the next offset would. */
  async function fireAgain() {
    await prisma.notificationDelivery.deleteMany();
    await prisma.notificationReminderOccurrence.updateMany({ data: { status: "PENDING" } });
    for (const occurrence of await occurrences()) await fireReminder(occurrence.id);
  }

  it("a previous customer who never subscribed is reminded, with a way out that works", async () => {
    const user = await idleBasket({ hasBought: true });

    await scanAndFire();

    expect(await deliveries("cart.abandoned_reminder")).toEqual([
      { recipient: ADDRESS, status: "QUEUED", error: null },
    ]);
    expect(await occurrences()).toMatchObject([{ status: "SENT" }]);

    // The link is the ACCOUNT's: there is no newsletter row to unsubscribe.
    expect(await prisma.newsletterSubscriber.count()).toBe(0);
    const link = /href="([^"]+\/notifications\/opt-out\/[^"]+)"/.exec(lastEmailHtml())?.[1];
    expect(link, "the rendered email carries the opt-out link").toBeDefined();
    expect(link!.startsWith(`${API}/notifications/opt-out/`)).toBe(true);

    // Following it, twice, switches marketing off for the account, once.
    for (const click of [1, 2]) {
      const res = await app.inject({ method: "GET", url: new URL(link!).pathname });
      expect(
        [res.statusCode, new URL(String(res.headers.location)).searchParams.get("status")],
        `click ${click}`,
      ).toEqual([302, "opted_out"]);
    }
    const rows = await prisma.notificationPreference.findMany({
      where: { userId: user.id, groupKey: "marketing" },
      select: { channelKind: true, enabled: true },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => !row.enabled)).toBe(true);
    expect(rows.map((row) => row.channelKind)).toContain("email");

    // And the next reminder is not sent, and the occurrence says why.
    await fireAgain();
    expect(await deliveries("cart.abandoned_reminder")).toEqual([
      { recipient: ADDRESS, status: "SKIPPED", error: "recipient switched off marketing on email" },
    ]);
    expect(await occurrences()).toMatchObject([
      { status: "SKIPPED", reason: "recipient switched off marketing on email" },
    ]);
  });

  it("an account that has bought nothing and consented to nothing is not, and the occurrence says so", async () => {
    await idleBasket({ hasBought: false });

    await scanAndFire();

    const refusal = "no marketing consent for a non-transactional message";
    expect(await deliveries("cart.abandoned_reminder")).toEqual([
      { recipient: ADDRESS, status: "SKIPPED", error: refusal },
    ]);
    // It said SENT until #1330.
    expect(await occurrences()).toMatchObject([{ status: "SKIPPED", reason: refusal }]);
  });

  it("a previous customer who unsubscribed from the newsletter has said no", async () => {
    await idleBasket({ hasBought: true });
    await prisma.newsletterSubscriber.create({
      data: { email: ADDRESS, consentStatus: "UNSUBSCRIBED" },
    });

    await scanAndFire();

    expect(await deliveries("cart.abandoned_reminder")).toMatchObject([{ status: "SKIPPED" }]);
    expect(await occurrences()).toMatchObject([{ status: "SKIPPED" }]);
  });

  it("a subscriber is written to on their consent, with the newsletter's own link", async () => {
    await idleBasket({ hasBought: true });
    await prisma.newsletterSubscriber.create({
      data: { email: ADDRESS, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

    await scanAndFire();

    expect(await deliveries("cart.abandoned_reminder")).toMatchObject([{ status: "QUEUED" }]);
    expect(lastEmailHtml()).toContain("/newsletter/unsubscribe/");
    expect(lastEmailHtml()).not.toContain("/notifications/opt-out/");
  });

  it("a forged link switches nothing off, and is answered like any other", async () => {
    const user = await idleBasket({ hasBought: true });
    const { marketingOptOutToken } =
      await import("../../src/services/notifications/marketing-opt-out.js");
    const real = marketingOptOutToken(user.id);
    const forged = `${real.slice(0, real.lastIndexOf("."))}.${"A".repeat(43)}`;

    const res = await app.inject({ method: "GET", url: `/notifications/opt-out/${forged}` });

    expect(res.statusCode).toBe(302);
    expect(new URL(String(res.headers.location)).searchParams.get("status")).toBe("invalid");
    expect(await prisma.notificationPreference.count({ where: { userId: user.id } })).toBe(0);
  });
});
