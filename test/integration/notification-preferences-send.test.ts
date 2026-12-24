import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The send path honours what a person decided (M51 T51.2c, #341 AC2/AC4/AC5/AC7).
 *
 * A preference nothing reads is a switch wired to nothing, so these assertions
 * are all about `notify()` rather than about the endpoint — and they are over
 * the SPECIFIC delivery rows each send would touch. A global count is the wrong
 * instrument here: one `notify()` writes several rows for several reasons, and
 * the question is always which one is missing rather than how many there are.
 */

const RECIPIENT = "prefs@example.com";

async function seedDefaultChannel() {
  return prisma.notificationChannel.create({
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
}

/**
 * The inbox is a channel like any other since M41 T41.3a, so it needs a
 * configured row before an event routes to it. Without this the multi-kind
 * assertions below would silently become single-kind ones and prove nothing
 * about "the other channels still deliver".
 */
async function seedInboxChannel() {
  return prisma.notificationChannel.create({
    data: { name: "Inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
  });
}

async function seedRecipient() {
  return prisma.user.create({
    data: { email: RECIPIENT, role: "CUSTOMER", emailVerifiedAt: new Date() },
  });
}

/** Every delivery this event wrote for this person, by channel kind. */
async function deliveriesFor(eventKey: string) {
  const rows = await prisma.notificationDelivery.findMany({
    where: { eventKey, OR: [{ recipient: RECIPIENT }, { recipientKind: "USER" }] },
    select: { channelKind: true, status: true, error: true, recipient: true },
  });
  return rows;
}

const CASE_CONTEXT = {
  caseNumber: "CASE-1",
  statusLabel: "Reviewed",
  firstName: "Ada",
  documentName: "passport",
  reference: "CASE-1",
};

describe("notify() honours a per-group, per-channel preference", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
    await seedInboxChannel();
  });

  afterAll(async () => resetDatabase());

  it("sends on every routed kind when nothing is stored (#341 AC4, AC7)", async () => {
    await seedRecipient();
    await notify("case.status_changed", CASE_CONTEXT, { user: RECIPIENT });

    const rows = await deliveriesFor("case.status_changed");
    const kinds = rows
      .filter((r) => r.status === "QUEUED")
      .map((r) => r.channelKind)
      .sort();
    // The precondition for every assertion below: this event genuinely routes
    // to more than one kind. Without it, "the other channels still deliver" is
    // a claim about an empty set.
    expect(kinds).toEqual(["email", "inbox"]);
    expect(rows.every((r) => r.error === null)).toBe(true);
  });

  it("suppresses ONE kind and leaves the others delivering (#341 AC2)", async () => {
    const user = await seedRecipient();
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "case_progress",
        channelKind: "inbox",
        enabled: false,
        cadence: "realtime",
      },
    });

    await notify("case.status_changed", CASE_CONTEXT, { user: RECIPIENT });
    const rows = await deliveriesFor("case.status_changed");

    const inbox = rows.find((r) => r.channelKind === "inbox")!;
    const email = rows.find((r) => r.channelKind === "email")!;

    // The suppression is a RECORDED DECISION, not an absent row — which is what
    // makes "why did this person not get it" answerable at all (#341 AC5).
    expect(inbox.status, "inbox").toBe("SKIPPED");
    expect(inbox.error).toMatch(/switched off case_progress on inbox/);
    // Labelled, because the way this fails is a resolver that stopped matching
    // on the channel kind — and then the failure is about EMAIL while every
    // word in the test is about the inbox.
    expect(email.status, "email — a row about the inbox reached it").toBe("QUEUED");
    expect(email.error).toBeNull();
  });

  it("suppresses every kind when every kind is switched off", async () => {
    const user = await seedRecipient();
    for (const channelKind of ["email", "inbox"]) {
      await prisma.notificationPreference.create({
        data: {
          userId: user.id,
          groupKey: "case_progress",
          channelKind,
          enabled: false,
          cadence: "realtime",
        },
      });
    }
    await notify("case.status_changed", CASE_CONTEXT, { user: RECIPIENT });

    const rows = await deliveriesFor("case.status_changed");
    expect(rows).toHaveLength(2);
    // Each kind records its OWN skip, so the answer is per channel rather than
    // one row standing for a decision made twice.
    expect(rows.every((r) => r.status === "SKIPPED")).toBe(true);
    expect(rows.map((r) => r.channelKind).sort()).toEqual(["email", "inbox"]);
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("🔒 sends a MANDATORY event despite a row that would suppress it (#341 AC3)", async () => {
    const user = await seedRecipient();
    // A row that should never have been written — by an older client, or by a
    // group that has since become mandatory. The resolver checks mandatory
    // BEFORE it reads anything stored, so this cannot take effect.
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "account_security",
        channelKind: "email",
        enabled: false,
        cadence: "realtime",
      },
    });

    await notify(
      "auth.new_device",
      { deviceLabel: "Chrome", ip: "1.2.3.4", when: "now" },
      {
        user: RECIPIENT,
      },
    );

    const rows = await deliveriesFor("auth.new_device");
    expect(rows.length).toBeGreaterThan(0);
    // Asserted as the rows themselves rather than as a boolean: a security
    // alert that did not go out is worth a failure that says WHY it did not,
    // and `expected false to be true` says nothing a reader can act on.
    expect(rows.map((r) => ({ status: r.status, error: r.error }))).toEqual(
      rows.map(() => ({ status: "QUEUED", error: null })),
    );
  });

  /**
   * D51.2, refined: the opt-in a marketing group needs is the CONSENT RECORD.
   *
   * Two assertions, and the pair is the point. Without the first, M51 would
   * quietly mute every newsletter subscriber it inherited — an opt-in the person
   * already gave, refused because they had not given a second one. Without the
   * second, "the switch turns it off" would be an untested claim.
   */
  it("delivers marketing to a subscriber who never touched the switch (D51.2)", async () => {
    await seedRecipient();
    await prisma.newsletterSubscriber.create({
      data: { email: RECIPIENT, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

    await notify(
      "cart.abandoned_reminder",
      { itemCount: "2" },
      { user: RECIPIENT, unsubscribeBaseUrl: "https://api.example.test" },
    );

    const rows = await deliveriesFor("cart.abandoned_reminder");
    expect(rows.map((r) => ({ status: r.status, error: r.error }))).toEqual([
      { status: "QUEUED", error: null },
    ]);
  });

  it("lets that same subscriber switch the marketing group off (#341 AC2)", async () => {
    const user = await seedRecipient();
    await prisma.newsletterSubscriber.create({
      data: { email: RECIPIENT, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "marketing",
        channelKind: "email",
        enabled: false,
        cadence: "realtime",
      },
    });

    await notify(
      "cart.abandoned_reminder",
      { itemCount: "2" },
      { user: RECIPIENT, unsubscribeBaseUrl: "https://api.example.test" },
    );

    const rows = await deliveriesFor("cart.abandoned_reminder");
    expect(rows.map((r) => ({ status: r.status, error: r.error }))).toEqual([
      { status: "SKIPPED", error: "recipient switched off marketing on email" },
    ]);
  });

  it("still honours an answer given under M34's flat bag (#341, D51.7)", async () => {
    const user = await seedRecipient();
    // No M51 row at all — only the old JSON bag. Somebody who set this before
    // this milestone must keep the answer, or the migration silently un-mutes
    // every account that had opted out.
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { "notifications.order_updates": false } },
    });

    await notify(
      "order.shipped",
      { orderNumber: "ORD-1", trackingCode: "T1", courier: "DHL", estimatedDelivery: "soon" },
      { user: RECIPIENT },
    );

    // The email: the answer was given about email, and the inbox row is its own kind.
    const rows = (await deliveriesFor("order.shipped")).filter((r) => r.channelKind === "email");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("SKIPPED");
    expect(rows[0]!.error).toMatch(/notifications\.order_updates/);
  });

  it("lets the newer row win over the older bag when both speak", async () => {
    const user = await seedRecipient();
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { "notifications.order_updates": false } },
    });
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "order_lifecycle",
        channelKind: "email",
        enabled: true,
        cadence: "realtime",
      },
    });

    await notify(
      "order.shipped",
      { orderNumber: "ORD-1", trackingCode: "T1", courier: "DHL", estimatedDelivery: "soon" },
      { user: RECIPIENT },
    );

    const rows = (await deliveriesFor("order.shipped")).filter((r) => r.channelKind === "email");
    expect(rows).toHaveLength(1);
    // The explicit group switch is the more specific and more recent statement,
    // so it decides. Without a fixed order the two stores would disagree and
    // which won would depend on the shape of the request that wrote them.
    expect(rows[0]!.status).toBe("QUEUED");
  });

  it("leaves a guest recipient's path untouched (#341 AC7)", async () => {
    // No account at all, so nothing to read a preference from. This is the
    // regression that a preference lookup returning `undefined` would cause if
    // the resolver treated a missing profile as a suppression.
    await notify(
      "order.confirmation",
      { orderNumber: "ORD-9", formattedTotal: "€1" },
      {
        anonymous: { address: "guest@example.com", originType: "order", originId: "o1" },
        // As the order's own producer calls it: a guest has no account, so the
        // text and the inbox are not theirs and write nothing at all.
        accountKinds: ["sms", "inbox", "push"],
      },
    );
    const rows = await prisma.notificationDelivery.findMany({
      where: { eventKey: "order.confirmation", recipient: "guest@example.com" },
      select: { status: true, recipientKind: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "QUEUED", recipientKind: "ANONYMOUS" });
  });
});
