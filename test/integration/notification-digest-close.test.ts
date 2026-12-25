import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Closing a digest window (M51 T51.5b, #346).
 *
 * The properties here are the ones a reader or an accountant notices:
 *
 *  - a window of ONE delivers the ordinary message, never "1 update" as a
 *    wrapper (#346 AC2) — and it does so because there is nothing to
 *    concatenate, not because a branch checks the count;
 *  - 🔒 two workers closing the same window send ONCE, proven by racing the
 *    CLAIM rather than two whole sends, which serialise on the pool and pass
 *    for the wrong reason;
 *  - an item that cannot be rendered is omitted and the omission is on its own
 *    delivery row (#346 AC7);
 *  - each carried event is settled against its OWN attempt, and only the
 *    carrier's attempt carries a cost — one provider call was made.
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
const { closeDigestWindow, sweepDigestWindows } =
  await import("../../src/services/notifications/digest/close.js");
const { settleCarriedSiblings } =
  await import("../../src/services/notifications/digest/carriage.js");
const { claimWindowClose } =
  await import("../../src/repositories/notifications/digest.repository.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const RECIPIENT = "batched@example.com";
const orderVars = { orderNumber: "A-1", formattedTotal: "10", trackingUrl: "" };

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

/** A recipient who batches their order updates, with `count` events waiting. */
async function windowOf(count: number, locale = "en") {
  const user = await prisma.user.create({
    data: {
      email: RECIPIENT,
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
      locale,
    },
  });
  await prisma.notificationPreference.create({
    data: {
      userId: user.id,
      groupKey: "order_lifecycle",
      channelKind: "email",
      enabled: true,
      cadence: "hourly",
    },
  });
  const events = ["order.confirmation", "order.shipped", "order.delivered"].slice(0, count);
  for (const key of events) {
    await notify(key, { ...orderVars, courier: "DHL" }, { user: RECIPIENT });
  }
  const window = await prisma.notificationDigestWindow.findFirstOrThrow({
    where: { userId: user.id },
  });
  vi.clearAllMocks();
  return { user, window };
}

/** The message the close handed to the delivery queue. */
function queuedMessage() {
  const call = queues.notificationDeliveryQueue.add.mock.calls.at(-1);
  const data = call?.[1] as
    { deliveryId: string; rendered: { email?: { subject: string; html: string } } } | undefined;
  return { deliveryId: data?.deliveryId, email: data?.rendered.email };
}

describe("what the reader receives", () => {
  it("delivers a window of ONE as the ordinary message, not a digest of one (AC1)", async () => {
    const { window } = await windowOf(1);

    const report = await closeDigestWindow(window.id);

    expect(report).toMatchObject({ claimed: true, sent: true, carried: 1, omitted: 0 });
    // The event's own subject, verbatim — no count, no wrapper.
    expect(queuedMessage().email?.subject).toBe("Your Quarkino order is confirmed");
  });

  it("delivers several as ONE message containing all of them, in order (AC2)", async () => {
    const { window } = await windowOf(3);

    const report = await closeDigestWindow(window.id);

    expect(report).toMatchObject({ claimed: true, sent: true, carried: 3 });
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    const { email } = queuedMessage();
    expect(email?.subject).toBe("3 updates from Quarkino");
    // The order they occurred in, read off the body rather than off the rows.
    const positions = ["is confirmed", "has shipped", "has been delivered"].map((phrase) =>
      email!.html.indexOf(phrase),
    );
    expect(positions.every((at) => at >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("delivers several as ONE html document, not one per item (#1275)", async () => {
    const { window } = await windowOf(3);

    await closeDigestWindow(window.id);

    // Each item used to arrive wrapped in its own shell, so a digest of three
    // was three complete documents — three headers, three footers — joined by
    // a rule. The items are bodies now, and the shell goes on once.
    const html = queuedMessage().email!.html;
    expect(html.match(/<!doctype html>/gi)).toHaveLength(1);
    expect(html.match(/<\/html>/gi)).toHaveLength(1);
    expect(html.match(/&copy;/g), "one footer").toHaveLength(1);
  });

  it("wraps a window of ONE in the shell too — it is rendered bare like the rest", async () => {
    const { window } = await windowOf(1);

    await closeDigestWindow(window.id);

    const html = queuedMessage().email!.html;
    expect(html.match(/<!doctype html>/gi)).toHaveLength(1);
    expect(html).toContain("is confirmed");
  });

  it("declares the digest in the language of its items' copy (#1276)", async () => {
    await prisma.setting.create({
      data: {
        key: "i18n_enabled_locales",
        group: "i18n",
        label: "Enabled locales",
        type: "TEXT",
        value: "en,fa",
      },
    });
    for (const eventKey of ["order.confirmation", "order.shipped"]) {
      await prisma.notificationTemplate.create({
        data: {
          eventKey,
          channelKind: "email",
          audience: "USER",
          locale: "fa",
          subject: "به‌روزرسانی سفارش",
          body: "<p>{{orderNumber}}</p>",
        },
      });
    }
    const { window } = await windowOf(2, "fa");

    await closeDigestWindow(window.id);

    expect(queuedMessage().email!.html).toContain('<html lang="fa" dir="rtl">');
  });

  it("renders the wrapper in the recipient's own language (AC6)", async () => {
    await prisma.setting.create({
      data: {
        key: "i18n_enabled_locales",
        group: "i18n",
        label: "Enabled locales",
        type: "TEXT",
        value: "en,fa",
      },
    });
    const { window } = await windowOf(2, "fa");

    await closeDigestWindow(window.id);

    expect(queuedMessage().email?.subject).toBe("۲ به‌روزرسانی از Quarkino".replace("۲", "2"));
  });
});

describe("🔒 the window closes exactly once (AC3, AC4)", () => {
  it("lets exactly one of two concurrent closers send", async () => {
    const { window } = await windowOf(2);

    // A racer that has ALREADY written `closed_at` and is holding the row
    // uncommitted. The contender's UPDATE blocks on that lock rather than
    // reading around it — which is what makes this a race and not two calls in
    // a row. `Promise.all` over two closes would serialise on the pool and pass
    // even against check-then-write.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`UPDATE notification_digest_windows SET closed_at = now() WHERE id = ${window.id}`;
        await held;
      },
      { timeout: 20_000 },
    );

    // Give the holder time to take the lock, then start the contender and give
    // IT time to reach the blocked write before the holder commits.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const contender = closeDigestWindow(window.id);
    await new Promise((resolve) => setTimeout(resolve, 250));
    release();
    await holder;

    const report = await contender;
    expect(report.claimed).toBe(false);
    // And nothing was sent by the loser: the assertion is over the delivery
    // queue this window would have used, not over a global count.
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("does not send a window that is already closed, however often it is retried (AC4)", async () => {
    const { window } = await windowOf(2);

    const first = await closeDigestWindow(window.id);
    const second = await closeDigestWindow(window.id);
    const third = await closeDigestWindow(window.id);

    expect([first.sent, second.sent, third.sent]).toEqual([true, false, false]);
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
  });

  it("is open again when its job could not be enqueued, and the retry sends it (#1336)", async () => {
    const { window } = await windowOf(2);
    queues.notificationDeliveryQueue.add.mockRejectedValueOnce(new Error("redis down"));

    await expect(closeDigestWindow(window.id)).rejects.toThrow("redis down");
    expect(
      await prisma.notificationDigestWindow.findUniqueOrThrow({ where: { id: window.id } }),
    ).toMatchObject({ closedAt: null, deliveredAt: null });

    const retry = await closeDigestWindow(window.id);
    expect(retry).toMatchObject({ claimed: true, sent: true, carried: 2 });
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(2);
  });

  it("claims a window once even when two claims arrive together", async () => {
    const { window } = await windowOf(1);
    const [a, b] = await Promise.all([claimWindowClose(window.id), claimWindowClose(window.id)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });
});

describe("what happens to what cannot be sent (AC5, AC7)", () => {
  it("omits an item the code no longer declares, records it, and sends the rest", async () => {
    const { user, window } = await windowOf(2);
    // An event that was retired while the window was open. Deleting the
    // TEMPLATE is not this case — the resolver falls back to the event's own
    // built-in default, which is the behaviour a shop relies on — so the item
    // that genuinely cannot be rendered is one naming an event the registry no
    // longer has.
    const orphan = await prisma.notificationDelivery.create({
      data: {
        eventKey: "order.retired_in_a_later_milestone",
        channelType: "EMAIL_SMTP",
        channelKind: "email",
        audience: "USER",
        recipient: RECIPIENT,
        locale: "en",
        status: "QUEUED",
        userId: user.id,
      },
    });
    await prisma.notificationDigestItem.create({
      data: {
        windowId: window.id,
        deliveryId: orphan.id,
        eventKey: orphan.eventKey,
        payload: {},
      },
    });

    const report = await closeDigestWindow(window.id);

    expect(report).toMatchObject({ sent: true, carried: 2, omitted: 1 });
    const skipped = await prisma.notificationDelivery.findMany({
      // The window is an email one; the inbox rows, with no inbox channel here, are not its.
      where: { userId: user.id, status: "SKIPPED", channelKind: "email" },
    });
    expect(skipped.map((row) => `${row.eventKey}:${row.error}`)).toEqual([
      "order.retired_in_a_later_milestone:could not be rendered when the digest closed",
    ]);
  });

  it("settles every carried event against its own attempt, and costs only the carrier", async () => {
    const { user, window } = await windowOf(3);
    await closeDigestWindow(window.id);
    const carrierId = queuedMessage().deliveryId!;

    const settled = await settleCarriedSiblings(carrierId, { sent: true });

    expect(settled).toBe(2);
    const rows = await prisma.notificationDelivery.findMany({
      where: { userId: user.id, channelKind: "email" },
      include: { attemptLog: true },
      orderBy: { createdAt: "asc" },
    });
    // The two passengers are SENT with one attempt each; the carrier is still
    // QUEUED here because the real worker is what sends it.
    const passengers = rows.filter((row) => row.id !== carrierId);
    expect(passengers.map((row) => `${row.status}/${row.attemptLog.length}`)).toEqual([
      "SENT/1",
      "SENT/1",
    ]);
    // One provider call was made, so no PASSENGER attempt may carry a cost, a
    // channel or a receipt state that waits for a callback. The figures are
    // printed rather than counted: a cost of zero and a cost of nothing are the
    // same number here and a different mistake.
    expect(
      passengers.flatMap((row) =>
        row.attemptLog.map((a) => ({
          units: a.units,
          costMinor: a.costMinor,
          channelId: a.channelId,
          receiptState: a.receiptState,
        })),
      ),
    ).toEqual([
      { units: 0, costMinor: 0, channelId: null, receiptState: "not_supported" },
      { units: 0, costMinor: 0, channelId: null, receiptState: "not_supported" },
    ]);
  });
});

describe("it rides the clock that already exists (AC8, D51.6)", () => {
  it("enqueues due windows and leaves the ones that are not", async () => {
    const { window } = await windowOf(1);
    const enqueued: string[] = [];

    const before = await sweepDigestWindows(new Date(), async (id) => void enqueued.push(id));
    expect(before).toEqual({ due: 0 });

    const after = await sweepDigestWindows(
      new Date(window.closesAt.getTime() + 1000),
      async (id) => void enqueued.push(id),
    );
    expect(after).toEqual({ due: 1 });
    expect(enqueued).toEqual([window.id]);
  });
});
