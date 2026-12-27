import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * `notify()` drops an event whose feature is off (M72 T72.9 AC2).
 *
 * A route group gated on a feature answers 404 while it is off, and its
 * notifications kept going out: an operator reply, a moderation decision, a
 * reminder from a sweep. An event now names the feature it belongs to, and
 * while that feature is off nothing is written for it, and the drop is logged
 * with the event's key.
 */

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
const { setFeature } = await import("../helpers/features.js");
const { logger } = await import("../../src/lib/logger.js");
const { everyNotificationEvent } =
  await import("../../src/services/notifications/events/registry.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const DROPPED = "notify() dropped: the feature it belongs to is off";
/** The deliveries of an event, on one channel kind when the event has several. */
const deliveries = (eventKey: string, channelKind?: string) =>
  prisma.notificationDelivery.count({
    where: { eventKey, ...(channelKind ? { channelKind } : {}) },
  });

beforeEach(async () => {
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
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
afterEach(() => vi.restoreAllMocks());
afterAll(async () => resetDatabase());

describe("an event whose feature is off is dropped before anything is written (AC2)", () => {
  it("drops a review's decision with reviews off, and sends a comment's", async () => {
    await setFeature("reviews", false);
    const info = vi.spyOn(logger, "info");

    await notify(
      "ugc.approved",
      { kind: "review", entryTitle: "The bag" },
      { user: "author@example.com", dedupeKey: "ugc-approved-r" },
    );
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await deliveries("ugc.approved")).toBe(0);
    expect(info).toHaveBeenCalledWith({ eventKey: "ugc.approved", feature: "reviews" }, DROPPED);

    // The same event, about a comment, belongs to comments, which is on.
    await notify(
      "ugc.approved",
      { kind: "comment", entryTitle: "The bag" },
      { user: "author@example.com", dedupeKey: "ugc-approved-c" },
    );
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect(await deliveries("ugc.approved")).toBe(1);
  });

  it("drops an event that names its feature outright", async () => {
    await setFeature("public_profiles", false);
    const info = vi.spyOn(logger, "info");
    await notify("profile.approved", { handle: "maya" }, { user: "maya@example.com" });
    expect(await deliveries("profile.approved")).toBe(0);
    expect(info).toHaveBeenCalledWith(
      { eventKey: "profile.approved", feature: "public_profiles" },
      DROPPED,
    );

    // Back on, the next one is sent: nothing was held, and nothing is owed.
    await setFeature("public_profiles", true);
    await notify("profile.approved", { handle: "maya" }, { user: "maya@example.com" });
    expect(await deliveries("profile.approved")).toBe(1);
  });

  it("sends a UGC event that does not say what it is about", async () => {
    await setFeature("reviews", false);
    await setFeature("comments", false);
    // The direction a producer that forgot `kind` fails in: a mail too many.
    await notify("ugc.approved", { entryTitle: "The bag" }, { user: "author@example.com" });
    expect(await deliveries("ugc.approved")).toBe(1);
  });

  it("sends the news of what already happened, whatever the switches say", async () => {
    // Checkout off stops new orders; it does not stop telling a buyer about theirs.
    await setFeature("checkout", false);
    await notify(
      "order.confirmation",
      { orderNumber: "ORD-1", formattedTotal: "€100" },
      { user: "buyer@example.com", dedupeKey: "order-1" },
    );
    expect(await deliveries("order.confirmation", "email")).toBe(1);
  });
});

describe("which events a switch silences", () => {
  it("names each one's feature, and leaves money, security and contracts untagged", () => {
    const tagged = Object.fromEntries(
      everyNotificationEvent()
        .filter((event) => typeof event.feature === "string")
        .map((event) => [event.key, event.feature]),
    );
    expect(tagged).toEqual({
      "newsletter.confirm": "newsletter",
      "form.submission_ack": "forms",
      "form.admin_reply": "forms",
      "form.lead_notification": "forms",
      // #182 C6, C10: the requester's acknowledgement and answer, off with the
      // requester's tickets. The operator's notices are untagged: the desk works
      // without that feature.
      "helpdesk.ticket_received": "helpdesk_tickets",
      "helpdesk.reply_waiting": "helpdesk_tickets",
      "helpdesk.reply_waiting_guest": "helpdesk_tickets",
      "helpdesk.ticket_auto_solved": "helpdesk_tickets",
      "helpdesk.ticket_auto_solved_guest": "helpdesk_tickets",
      // #183 D3: the transcript a widget visitor asks for, off with the widget's chat.
      "helpdesk.chat_transcript": "helpdesk_chat",
      // #183 D8: the chat's notices to the desk (assigned, waiting, the visitor
      // wrote) and to a signed-in requester (the agent replied), off with the
      // widget's chat. Unlike the ticket notices, the desk's are tagged too.
      "helpdesk.chat_assigned": "helpdesk_chat",
      "helpdesk.chat_waiting": "helpdesk_chat",
      "helpdesk.chat_visitor_message": "helpdesk_chat",
      "helpdesk.chat_agent_replied": "helpdesk_chat",
      // #340: a guest away from their chat.
      "helpdesk.chat_reply_waiting_guest": "helpdesk_chat",
      "case.submitted": "cases",
      "case.status_changed": "cases",
      "case.document_reviewed": "cases",
      "case.submitted.ops": "cases",
      "profile.approved": "public_profiles",
      "profile.rejected": "public_profiles",
      "catalog.favourite_price_drop": "catalog",
      "catalog.favourite_back_in_stock": "catalog",
      "inventory.back_in_stock": "catalog",
      "commerce.exchange_rate.stale": "catalog",
      "commerce.tax_rate.expiring": "catalog",
      "commerce.shipping_rate.unquotable": "shipping",
      "cart.abandoned_reminder": "cart",
      "customer.dormant_reminder": "checkout",
    });

    const byKind = everyNotificationEvent().filter((event) => typeof event.feature === "function");
    expect(byKind.map((event) => event.key).sort()).toEqual([
      "ugc.approved",
      "ugc.rejected",
      "ugc.replied",
      "ugc.reported.ops",
      "ugc.submitted.ops",
    ]);
    for (const event of byKind) {
      const featureOf = event.feature as (context: Record<string, unknown>) => string | undefined;
      expect(featureOf({ kind: "review" }), event.key).toBe("reviews");
      expect(featureOf({ kind: "comment" }), event.key).toBe("comments");
      // Each passes the variable it is told apart by.
      expect(event.variables, event.key).toContain("kind");
    }
  });
});
