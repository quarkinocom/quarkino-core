import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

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
    expect((await deliveries(SHIPPED)).filter((row) => row.status === "SKIPPED")).toEqual([]);
  });
});
