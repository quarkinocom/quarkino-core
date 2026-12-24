import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Accumulating a digest (M51 T51.5a, #346).
 *
 * Twenty events for one person in an hour are twenty messages, which is the
 * difference between a channel somebody reads and a channel somebody mutes. The
 * properties under test are the ones that are expensive to get wrong:
 *
 *  - 🔒 a MANDATORY group is never digested, and the list it reads is D51.1's
 *    rather than a second one — a password-change alert an hour late is worse
 *    than no digest at all;
 *  - the events inside a window keep their OWN delivery rows, so a digest never
 *    swallows what analytics needs to see (#346 AC8);
 *  - somebody who chose realtime, and somebody who chose nothing at all, are
 *    both unaffected — digesting is opt-in (D51.10).
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { digestWindowMinutesFor } = await import("../../src/services/notifications/digest/plan.js");
const { setFeature } = await import("../helpers/features.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const RECIPIENT = "batched@example.com";

beforeAll(async () => {
  // Nothing to build: this file drives `notify()` directly, which is the only
  // producer a digest has.
});
afterAll(async () => {
  await prisma.$disconnect();
});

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

async function recipient() {
  return prisma.user.create({
    data: { email: RECIPIENT, role: "CUSTOMER", emailVerifiedAt: new Date() },
  });
}

/** What this person asked for, on one group and one channel. */
async function choose(
  userId: string,
  groupKey: string,
  cadence: string,
  enabled = true,
  channelKind = "email",
) {
  await prisma.notificationPreference.create({
    data: { userId, groupKey, channelKind, enabled, cadence },
  });
}

const orderVars = { orderNumber: "A-1", formattedTotal: "10", trackingUrl: "" };

function windowsFor(userId: string) {
  return prisma.notificationDigestWindow.findMany({
    where: { userId },
    include: { items: { orderBy: { occurredAt: "asc" } } },
  });
}

describe("what accumulates, and what does not", () => {
  it("collects several events of one group into ONE window, in order (AC1)", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "hourly");

    await notify("order.confirmation", orderVars, { user: RECIPIENT });
    await notify("order.shipped", { ...orderVars, courier: "DHL" }, { user: RECIPIENT });
    await notify("order.delivered", orderVars, { user: RECIPIENT });

    const windows = await windowsFor(user.id);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.groupKey).toBe("order_lifecycle");
    expect(windows[0]!.items.map((i) => i.eventKey)).toEqual([
      "order.confirmation",
      "order.shipped",
      "order.delivered",
    ]);
    // Nothing was sent: the whole point is that the three become one message
    // when the window closes.
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("🔒 never digests a MANDATORY group, whatever the person chose (AC2)", async () => {
    const user = await recipient();
    // A row that would digest it if anything read it. `money` is mandatory, so
    // the API refuses to WRITE this — it is inserted directly, which is exactly
    // the case the send path's own check exists for.
    await choose(user.id, "money", "daily");

    await notify(
      "membership.charge_upcoming",
      { firstName: "A", planName: "Gold", amount: "€10", chargeAt: "tomorrow", card: "1234" },
      { user: RECIPIENT },
    );

    // Named rather than counted: a failure has to say WHICH group was digested.
    expect((await windowsFor(user.id)).map((w) => `${w.groupKey}/${w.channelKind}`)).toEqual([]);
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
  });

  it("keeps a delivery row for every event inside the window (AC6, #346 AC8)", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "hourly");

    await notify("order.confirmation", orderVars, { user: RECIPIENT });
    await notify("order.shipped", { ...orderVars, courier: "DHL" }, { user: RECIPIENT });

    // The email this person chose to batch. The inbox row, which no inbox
    // channel in this file can carry, is not the window's.
    const deliveries = await prisma.notificationDelivery.findMany({
      where: { userId: user.id, channelKind: "email" },
      orderBy: { createdAt: "asc" },
    });
    expect(deliveries.map((d) => `${d.eventKey}:${d.status}`)).toEqual([
      "order.confirmation:QUEUED",
      "order.shipped:QUEUED",
    ]);
    // And each is the row its item names, rather than a row that happens to
    // look right: the item is what a report would follow.
    const [window] = await windowsFor(user.id);
    expect(window!.items.map((i) => i.deliveryId).sort()).toEqual(
      deliveries.map((d) => d.id).sort(),
    );
  });

  it("sends individually to somebody who chose realtime (AC3)", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "realtime");

    await notify("order.confirmation", orderVars, { user: RECIPIENT });
    await notify("order.shipped", { ...orderVars, courier: "DHL" }, { user: RECIPIENT });

    expect((await windowsFor(user.id)).map((w) => `${w.groupKey}/${w.channelKind}`)).toEqual([]);
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(2);
  });

  it("sends individually to somebody who chose nothing — digesting is opt-in (D51.10)", async () => {
    await recipient();

    await notify("order.confirmation", orderVars, { user: RECIPIENT });

    expect(await prisma.notificationDigestWindow.count()).toBe(0);
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
  });

  it("accumulates nothing for somebody who switched the group OFF (AC4)", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "hourly", false);

    await notify("order.confirmation", orderVars, { user: RECIPIENT });

    // Nothing waiting and nothing sent — the preference is answered before the
    // window opens, not after it closes. The refusal is on the record.
    expect((await windowsFor(user.id)).map((w) => `${w.groupKey}/${w.channelKind}`)).toEqual([]);
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    const rows = await prisma.notificationDelivery.findMany({
      where: { recipient: RECIPIENT, channelKind: "email" },
    });
    expect(rows.map((r) => `${r.status}:${r.error}`)).toEqual([
      "SKIPPED:recipient switched off order_lifecycle on email",
    ]);
  });

  it("🔴 accumulates nothing on the text and the inbox either, for somebody who switched the group OFF there", async () => {
    // The order's own call: the email to the address, the text and the inbox
    // row to the account, with the text route switched on and a channel for
    // every kind, so only the person's answer can stop them.
    await setFeature("sms_notifications", true);
    await prisma.notificationEventChannel.updateMany({
      where: { eventKey: "order.confirmation", channelKind: "sms" },
      data: { isEnabled: true },
    });
    await prisma.notificationChannel.createMany({
      data: [
        { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
        { name: "Inbox", type: "INBOX", isActive: true, config: {} },
      ],
    });
    const user = await prisma.user.create({
      data: {
        email: RECIPIENT,
        role: "CUSTOMER",
        emailVerifiedAt: new Date(),
        phone: "+491511234567",
        phoneVerifiedAt: new Date(),
      },
    });
    for (const kind of ["email", "inbox", "sms"]) {
      await choose(user.id, "order_lifecycle", "hourly", false, kind);
    }

    await notify("order.confirmation", orderVars, {
      user: RECIPIENT,
      accounts: user.id,
      accountKinds: ["sms", "inbox", "push"],
    });

    expect((await windowsFor(user.id)).map((w) => `${w.groupKey}/${w.channelKind}`)).toEqual([]);
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    const rows = await prisma.notificationDelivery.findMany({ where: { userId: user.id } });
    expect(rows.map((r) => `${r.channelKind}:${r.status}:${r.error}`).sort()).toEqual([
      "email:SKIPPED:recipient switched off order_lifecycle on email",
      "inbox:SKIPPED:recipient switched off order_lifecycle on inbox",
      "sms:SKIPPED:recipient switched off order_lifecycle on sms",
    ]);
  });

  it("opens ONE window per group, per channel kind", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "hourly");
    await choose(user.id, "stock_and_holds", "hourly");

    await notify("order.confirmation", orderVars, { user: RECIPIENT });
    await notify(
      "inventory.back_in_stock",
      { product: "A chair", unsubscribeToken: "t" },
      { user: RECIPIENT },
    );

    const windows = await windowsFor(user.id);
    expect(windows.map((w) => `${w.groupKey}/${w.channelKind}`).sort()).toEqual([
      "order_lifecycle/email",
      "stock_and_holds/email",
    ]);
  });
});

describe("how long the window is (AC5)", () => {
  it("takes the person's cadence when it is longer than the group's", () => {
    // `order_lifecycle` declares 60. Daily is 1440, and the person wins.
    expect(
      digestWindowMinutesFor("order.confirmation", "email", [
        row("order_lifecycle", "email", "daily"),
      ]),
    ).toBe(1440);
  });

  it("floors it at the group's declared window when the person asks for less", () => {
    // `claim_progress` declares 240: hourly would send four thin messages
    // where one useful one was intended.
    expect(
      digestWindowMinutesFor("claim.raised", "email", [row("claim_progress", "email", "hourly")]),
    ).toBe(240);
  });

  it("is null for a group that declares no window, whatever the person chose", () => {
    expect(
      digestWindowMinutesFor("membership.charge_upcoming", "email", [
        row("money", "email", "daily"),
      ]),
    ).toBeNull();
  });

  it("closes the window from when it OPENED, and a later event does not extend it", async () => {
    const user = await recipient();
    await choose(user.id, "order_lifecycle", "hourly");

    await notify("order.confirmation", orderVars, { user: RECIPIENT });
    const [first] = await windowsFor(user.id);
    await notify("order.shipped", { ...orderVars, courier: "DHL" }, { user: RECIPIENT });
    const [second] = await windowsFor(user.id);

    expect(second!.closesAt.getTime()).toBe(first!.closesAt.getTime());
    expect(second!.items).toHaveLength(2);
  });
});

/** A stored preference, shaped as the resolver reads it. */
function row(groupKey: string, channelKind: string, cadence: string) {
  return {
    id: "x",
    userId: "u",
    groupKey,
    channelKind,
    enabled: true,
    cadence,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}
