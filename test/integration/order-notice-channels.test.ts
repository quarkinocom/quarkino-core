import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Job as BullJob } from "bullmq";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");

/**
 * The order and stock notices as a text and an inbox row, through the real
 * `notify()` pipeline (the queue is the only double).
 *
 * The text route is seeded off, so an upgrade does not start paying for a text
 * per order; switched on, the email goes to the address the ORDER holds and the
 * text and the inbox row to the ACCOUNT, nobody twice, and a guest is reached
 * by email alone with no skipped rows for the kinds that are not theirs.
 */
const SHIPPED = "order.shipped";
const ORDER_KINDS = ["sms", "inbox", "push"] as const;
const VARS = { orderNumber: "Q-1", trackingCode: "T-1", courier: "Post", estimatedDelivery: "" };

type Job = { to: string; channelKind: string };
const jobs = (): Job[] =>
  queues.notificationDeliveryQueue.add.mock.calls.map((call) => call[1] as Job);
const deliveries = (eventKey: string) =>
  prisma.notificationDelivery.findMany({
    where: { eventKey },
    select: { status: true, recipient: true, channelKind: true, error: true },
  });
const smsRoute = (eventKey: string) =>
  prisma.notificationEventChannel.findFirstOrThrow({
    where: { eventKey, channelKind: "sms", audience: "USER", position: 0 },
  });

let app: FastifyInstance;
let n = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncReferenceData(prisma, {
    modules: "all",
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  await setFeature("sms_notifications", true);
  await prisma.notificationChannel.createMany({
    data: [
      { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
      { name: "Inbox", type: "INBOX", isActive: true, config: {} },
      {
        name: "SMTP",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "no-reply@example.test",
        },
      },
    ],
  });
});

async function customer() {
  n += 1;
  return prisma.user.create({
    data: {
      email: `account-${process.pid}-${n}@example.test`,
      phone: `+4915112${String(100_000 + n)}`,
      phoneVerifiedAt: new Date(),
      locale: "en",
    },
  });
}
const orderEmail = () => `order-${process.pid}-${++n}@example.test`;

describe("order and stock notices by text and inbox", () => {
  it("🔴 seeds the text route off and the inbox route on, for every order and stock notice", async () => {
    for (const key of [
      "order.confirmation",
      "order.shipped",
      "order.delivered",
      "order.cancelled",
      "order.state_changed",
      "reservation.expiring",
      "inventory.back_in_stock",
    ]) {
      expect((await smsRoute(key)).isEnabled, key).toBe(false);
      const inbox = await prisma.notificationEventChannel.findFirstOrThrow({
        where: { eventKey: key, channelKind: "inbox", audience: "USER", position: 0 },
      });
      expect(inbox.isEnabled, key).toBe(true);
    }
  });

  it("with the text route off, an account order is an email to the order's address and an inbox row", async () => {
    const account = await customer();
    const address = orderEmail();
    await notify(SHIPPED, VARS, {
      user: address,
      accounts: account.id,
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    expect(
      jobs()
        .map((job) => [job.channelKind, job.to])
        .sort(),
    ).toEqual(
      [
        ["email", address],
        ["inbox", account.id],
      ].sort(),
    );
  });

  it("🔴 a text route that is off writes no delivery and queues nothing, whoever is addressed", async () => {
    const account = await customer();
    // The order's own call, and a call that names an address alone, the shape
    // a text could never reach: an off route answers neither with a row.
    await notify(SHIPPED, VARS, {
      user: orderEmail(),
      accounts: account.id,
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    await notify(SHIPPED, VARS, { user: orderEmail(), dedupeKey: `t-${n}` });
    expect((await deliveries(SHIPPED)).filter((row) => row.channelKind === "sms")).toEqual([]);
    expect(jobs().filter((job) => job.channelKind === "sms")).toEqual([]);
  });

  it("🔴 switched on: the text goes to the account's phone, the email to the order's address only, nothing skipped", async () => {
    await prisma.notificationEventChannel.update({
      where: { id: (await smsRoute(SHIPPED)).id },
      data: { isEnabled: true },
    });
    const account = await customer();
    const address = orderEmail();
    await notify(SHIPPED, VARS, {
      user: address,
      accounts: account.id,
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    expect(
      jobs()
        .map((job) => [job.channelKind, job.to])
        .sort(),
    ).toEqual(
      [
        ["email", address],
        ["inbox", account.id],
        ["sms", account.phone],
      ].sort(),
    );
    const rows = await deliveries(SHIPPED);
    expect(rows.filter((row) => row.status === "SKIPPED")).toEqual([]);
    // The account's own email address is not written to as well.
    expect(rows.map((row) => row.recipient)).not.toContain(account.email);
  });

  it("🔴 the kill switch stops the text and nothing else", async () => {
    await prisma.notificationEventChannel.update({
      where: { id: (await smsRoute(SHIPPED)).id },
      data: { isEnabled: true },
    });
    await setFeature("sms_notifications", false);
    const account = await customer();
    const address = orderEmail();
    await notify(SHIPPED, VARS, {
      user: address,
      accounts: account.id,
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    const kinds = jobs().map((job) => job.channelKind);
    expect(kinds).not.toContain("sms");
    expect(kinds.sort()).toEqual(["email", "inbox"]);
  });

  it("a guest order is an email alone, with no skipped rows for the account kinds", async () => {
    await prisma.notificationEventChannel.update({
      where: { id: (await smsRoute(SHIPPED)).id },
      data: { isEnabled: true },
    });
    const address = orderEmail();
    await notify(SHIPPED, VARS, {
      anonymous: { address, originType: "order", originId: "o-1" },
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    expect(jobs().map((job) => [job.channelKind, job.to])).toEqual([["email", address]]);
    // No inbox row, no text row, not even a skipped one: a guest has neither.
    expect(
      (await deliveries(SHIPPED)).map((row) => [row.channelKind, row.status, row.recipient]),
    ).toEqual([["email", "QUEUED", address]]);
  });
});

describe("an instance that had its own routing before the upgrade", () => {
  const routes = (eventKey: string) =>
    prisma.notificationEventChannel.findMany({
      where: { eventKey, audience: "USER" },
      orderBy: [{ channelKind: "asc" }, { position: "asc" }],
      select: { channelKind: true, position: true, isEnabled: true, channelId: true },
    });

  it("🔴 keeps the operator's routing as it was, and adds the text route off and the inbox route on", async () => {
    // Before the upgrade the event had an email route only, and the operator
    // had switched it off and given it a fallback on a channel of their own.
    const smtp = await prisma.notificationChannel.findFirstOrThrow({
      where: { type: "EMAIL_SMTP" },
    });
    // Neither route had ever been written: no row, and nothing in the ledger
    // (a row the ledger remembers and the table lacks is an operator's delete).
    await prisma.notificationEventChannel.deleteMany({
      where: { eventKey: SHIPPED, channelKind: { in: ["sms", "inbox"] } },
    });
    await prisma.referenceDataLedger.deleteMany({
      where: {
        definition: "notifications.routes",
        rowKey: { in: [`${SHIPPED}:sms:USER`, `${SHIPPED}:inbox:USER`] },
      },
    });
    await prisma.notificationEventChannel.updateMany({
      where: { eventKey: SHIPPED, channelKind: "email", audience: "USER", position: 0 },
      data: { isEnabled: false },
    });
    await prisma.notificationEventChannel.create({
      data: {
        eventKey: SHIPPED,
        channelKind: "email",
        audience: "USER",
        position: 1,
        channelId: smtp.id,
      },
    });

    await syncReferenceData(prisma, {
      modules: "all",
      only: ["notifications.events", "notifications.routes", "notifications.templates"],
    });

    expect(await routes(SHIPPED)).toEqual([
      { channelKind: "email", position: 0, isEnabled: false, channelId: null },
      { channelKind: "email", position: 1, isEnabled: true, channelId: smtp.id },
      { channelKind: "inbox", position: 0, isEnabled: true, channelId: null },
      { channelKind: "sms", position: 0, isEnabled: false, channelId: null },
    ]);
  });

  it("🔴 leaves a text route the operator switched on, on", async () => {
    await prisma.notificationEventChannel.update({
      where: { id: (await smsRoute(SHIPPED)).id },
      data: { isEnabled: true },
    });
    await syncReferenceData(prisma, {
      modules: "all",
      only: ["notifications.events", "notifications.routes", "notifications.templates"],
    });
    expect((await smsRoute(SHIPPED)).isEnabled).toBe(true);
  });
});

describe("order and stock texts on a gateway that sends approved patterns", () => {
  /** The only text gateway: one that sends patterns. Never reached by these tests. */
  async function patternGateway() {
    await prisma.notificationChannel.updateMany({
      where: { type: "SMS_TWILIO" },
      data: { isActive: false },
    });
    return prisma.notificationChannel.create({
      data: {
        name: "IPPanel",
        type: "SMS_IPPANEL",
        isActive: true,
        destinationMatch: [],
        config: { apiKey: encryptSecret("a-key"), fromNumber: "+983000505" },
      },
    });
  }
  async function shippedText() {
    await prisma.notificationEventChannel.update({
      where: { id: (await smsRoute(SHIPPED)).id },
      data: { isEnabled: true },
    });
    const account = await customer();
    await notify(SHIPPED, VARS, {
      user: orderEmail(),
      accounts: account.id,
      accountKinds: ORDER_KINDS,
      dedupeKey: `t-${n}`,
    });
    const call = queues.notificationDeliveryQueue.add.mock.calls.find(
      (args) => (args[1] as Job).channelKind === "sms",
    );
    if (!call) throw new Error("no text was queued");
    return call[1] as NotificationDeliveryJobData;
  }

  it("🔴 every order and stock notice is seeded to go as a pattern", async () => {
    for (const key of [
      "order.confirmation",
      "order.edited",
      "order.handed_to_courier",
      "order.shipped",
      "order.out_for_delivery",
      "order.delivered",
      "order.cancelled",
      "order.state_changed",
      "order.withdrawal",
      "reservation.expiring",
      "inventory.back_in_stock",
    ]) {
      const event = await prisma.notificationEvent.findUniqueOrThrow({ where: { key } });
      expect(event.smsForm, key).toBe("pattern");
    }
  });

  it("🔴 with no pattern registered, the text fails on the delivery log saying why, and nothing is sent", async () => {
    const gateway = await patternGateway();
    const data = await shippedText();
    expect(data.patterns).toEqual({ form: "pattern", byChannel: {} });

    await processNotificationDelivery({
      data,
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as BullJob<NotificationDeliveryJobData>).catch(() => undefined);

    const delivery = await prisma.notificationDelivery.findUniqueOrThrow({
      where: { id: data.deliveryId },
      include: { attemptLog: true },
    });
    expect(delivery.status).toBe("FAILED");
    expect(delivery.error).toBe(
      "this event is sent as a pattern and none is bound on this channel",
    );
    expect(delivery.attemptLog).toMatchObject([
      { channelId: gateway.id, outcome: "REFUSED", error: delivery.error },
    ]);
  });

  it("with a pattern registered, the text is that pattern, fed by the event's variables", async () => {
    const gateway = await patternGateway();
    await prisma.notificationChannelPattern.create({
      data: {
        channelId: gateway.id,
        eventKey: SHIPPED,
        audience: "USER",
        locale: "en",
        patternRef: "shipped-code",
        params: [
          { param: "order", variable: "orderNumber" },
          { param: "tracking", variable: "trackingCode" },
        ],
      },
    });
    const data = await shippedText();
    expect(data.patterns?.byChannel[gateway.id]).toMatchObject({
      shape: "pattern",
      patternRef: "shipped-code",
      values: { order: "Q-1", tracking: "T-1" },
    });
  });

  it("🔴 a text by approved pattern says every value as a Persian reader reads it, and none is blank", async () => {
    const toman = { symbol: "تومان", symbolPosition: "AFTER", minorUnit: 0 } as const;
    await prisma.currency.upsert({
      where: { code: "IRT" },
      update: { ...toman, isActive: true },
      create: { code: "IRT", name: "Toman", ...toman },
    });
    await bustCurrencyCache();
    await prisma.notificationChannel.deleteMany({ where: { type: "SMS_TWILIO" } });
    const gateway = await prisma.notificationChannel.create({
      data: { name: "IPPanel", type: "SMS_IPPANEL", isActive: true, isDefault: true, config: {} },
    });
    const bound = {
      [SHIPPED]: ["orderNumber", "trackingCode", "courier", "estimatedDelivery"],
      "order.placed": ["orderNumber", "formattedTotal"],
      "order.cancelled": ["orderNumber", "refundNote"],
    };
    for (const [eventKey, variables] of Object.entries(bound)) {
      await prisma.notificationChannelPattern.create({
        data: {
          channelId: gateway.id,
          eventKey,
          audience: "USER",
          locale: "fa",
          patternRef: `p-${eventKey}`,
          params: variables.map((variable) => ({ param: variable, variable })),
        },
      });
      await prisma.notificationEventChannel.update({
        where: { id: (await smsRoute(eventKey)).id },
        data: { isEnabled: true },
      });
    }
    const account = await customer();
    await prisma.user.update({ where: { id: account.id }, data: { locale: "fa" } });
    const values = async (eventKey: string, facts: Record<string, string>) => {
      queues.notificationDeliveryQueue.add.mockClear();
      await notify(eventKey, facts, {
        accounts: account.id,
        accountKinds: ORDER_KINDS,
        locale: "fa",
        dedupeKey: `t-${++n}`,
      });
      const job = queues.notificationDeliveryQueue.add.mock.calls
        .map((call) => call[1] as NotificationDeliveryJobData)
        .find((one) => one.channelKind === "sms");
      return job?.patterns?.byChannel[gateway.id]?.values;
    };
    const orderNumber = "Q-1";
    expect(
      await values(SHIPPED, {
        orderNumber,
        trackingCode: "",
        courier: "",
        estimatedDelivery: "2026-12-24",
      }),
    ).toEqual({
      orderNumber,
      trackingCode: "ثبت نشده",
      courier: "پیک",
      estimatedDelivery: "۲۴ دسامبر ۲۰۲۶",
    });
    expect(await values("order.placed", { orderNumber, formattedTotal: "IRT 840000" })).toEqual({
      orderNumber,
      formattedTotal: "۸۴۰٬۰۰۰ تومان",
    });
    expect(await values("order.cancelled", { orderNumber, refundNote: "" })).toEqual({
      orderNumber,
      refundNote: "-",
    });
  });
});
