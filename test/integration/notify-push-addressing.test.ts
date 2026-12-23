import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/**
 * A push event exists only here, and that is deliberate (#681 AC 5, AC 6, F68.6).
 *
 * The registry freezes its map at module load and offers no runtime seam, so the
 * only way to send a push at all is to extend it for this file. Declaring `push`
 * on a SHIPPED event would be the alternative, and #681 AC 6 forbids exactly
 * that: "no existing event's behaviour changes". The mock delegates every other
 * key to the real registry, so the 103 shipped events behave here as they do in
 * production — which is what makes the untouched-email case below meaningful
 * rather than a statement about a fixture.
 */
const { PUSH_EVENT } = vi.hoisted(() => ({ PUSH_EVENT: "test.push_only" }));

vi.mock("../../src/services/notifications/events/registry.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/notifications/events/registry.js")>();
  const { defineNotificationEvent } =
    await import("../../src/services/notifications/events/define.js");
  const pushEvent = defineNotificationEvent({
    key: PUSH_EVENT,
    label: "A push-only event",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    channels: ["WEB_PUSH"],
    variables: ["orderNumber"],
    defaults: { subject: "Order {{orderNumber}}", body: "Your order {{orderNumber}} has shipped." },
  });
  return {
    ...actual,
    allNotificationEvents: () => [...actual.allNotificationEvents(), pushEvent],
    everyNotificationEvent: () => [...actual.everyNotificationEvent(), pushEvent],
    getEventDefinition: (key: string) =>
      key === PUSH_EVENT ? pushEvent : actual.getEventDefinition(key),
    hasEventDefinition: (key: string) => key === PUSH_EVENT || actual.hasEventDefinition(key),
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { listPushSubscriptions } =
  await import("../../src/repositories/notifications/notification.repository.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Push is addressed to a PERSON, not to an address (M68 T68.4, #681).
 *
 * The defect: `resolveGroupRecipients` decided the destination with
 * `group.kind === "inbox" ? profile.id : address`, so push — whose provider
 * looks its devices up with `pushSubscription.findMany({ where: { userId } })`
 * — was handed an email address. It would have found no devices and delivered
 * to nobody, while the attempt row said it was sent. Silence, not an error.
 *
 * 🔴 SO THE ASSERTION IS THE LOOKUP, NOT THE FIELD. Checking that `to` "looks
 * like a user id" would pass against any id-shaped string. The test instead
 * performs the provider's own query with the destination the send produced and
 * requires the seeded device to come back — the exact step that returned an
 * empty list before this fix.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

async function pushChannel() {
  return prisma.notificationChannel.create({
    data: {
      name: "Web push · default",
      type: "WEB_PUSH",
      isDefault: true,
      isActive: true,
      config: {
        subject: "mailto:ops@example.test",
        publicKey: "BJ_test_public_key",
        privateKey: encryptSecret("test-private-key"),
      },
    },
  });
}

async function subscriber(email: string) {
  const user = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
  const device = await prisma.pushSubscription.create({
    data: {
      userId: user.id,
      endpoint: `https://push.test/${uid()}`,
      p256dh: encryptSecret("p256dh-key"),
      auth: encryptSecret("auth-key"),
      label: "Firefox on a laptop",
    },
  });
  return { user, device };
}

type Job = { to: string; channelKind: string; channelType?: string };
const jobs = (): Job[] =>
  mockQueues.notificationDeliveryQueue.add.mock.calls.map((call) => call[1] as Job);

describe("a push send addresses the person, not their email (#681)", () => {
  beforeEach(async () => {
    await resetDatabase();
    // A push is only sent while web push is on (M72 T72.9).
    await setFeature("web_push_notifications", true);
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("🔴 AC 5 — the destination finds the recipient's real device subscription", async () => {
    await pushChannel();
    const { user, device } = await subscriber(`pushy-${uid()}@example.com`);

    await notify(PUSH_EVENT, { orderNumber: "ORD-9" }, { user: user.email! });

    const queued = jobs();
    expect(queued, "one push job for one subscriber").toHaveLength(1);
    expect(queued[0]!.channelKind).toBe("push");

    // 🔴 THE PROVIDER'S OWN QUERY, with the destination the send produced.
    // `push.provider.ts` calls exactly this and treats an empty result as
    // "recipient has no registered push devices" — which is what an email
    // address produced, for everybody, forever.
    const found = await listPushSubscriptions(queued[0]!.to);
    expect(found.map((row) => row.id)).toEqual([device.id]);

    // And named, so a failure says WHICH identifier was sent rather than only
    // that the lookup came back empty.
    expect(queued[0]!.to).toBe(user.id);
    expect(queued[0]!.to).not.toBe(user.email);
  });

  it("🔒 AC 3 — a push recipient with no account is a recorded SKIP, not a send to nobody", async () => {
    await pushChannel();

    await notify(PUSH_EVENT, { orderNumber: "ORD-9" }, { user: "no-account@example.com" });

    // Nothing was queued. The wrong fix here is an attempt that reports success
    // having reached no device, which is the defect wearing a different hat.
    expect(jobs()).toHaveLength(0);

    const rows = await prisma.notificationDelivery.findMany({ where: { eventKey: PUSH_EVENT } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("SKIPPED");
    // The reason NAMES the kind. `inbox` and `push` skip for the same cause and
    // an operator reading the log has to be able to tell which channel went
    // quiet — the reason used to be hardcoded to "inbox" for both.
    expect(rows[0]!.error).toBe("no account for the push kind");
    expect(rows[0]!.channelKind).toBe("push");
  });

  it("🔒 AC 6 — the email path is untouched: an address, not an id", async () => {
    // The shipped registry, not the fixture: `order.confirmation` is one of the
    // 103 events this milestone does not change, and it resolves through the
    // same rewritten code. A kind that addresses an ADDRESS must still carry
    // the address even when the recipient HAS an account and an id was there
    // for the taking.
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
    const { user } = await subscriber(`emailed-${uid()}@example.com`);

    await notify(
      "order.confirmation",
      { orderNumber: "ORD-1", formattedTotal: "€100" },
      {
        user: user.email!,
      },
    );

    const queued = jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.channelKind).toBe("email");
    expect(queued[0]!.to).toBe(user.email);
    expect(queued[0]!.to).not.toBe(user.id);
  });
});

describe("a collapse key travels with the push it folds (D-011 K6)", () => {
  type Rendered = { rendered: { push?: { collapseKey?: string } } };
  const rendered = () =>
    mockQueues.notificationDeliveryQueue.add.mock.calls.map(
      (call) => (call[1] as Rendered).rendered,
    );

  beforeEach(async () => {
    await resetDatabase();
    await setFeature("web_push_notifications", true);
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await pushChannel();
  });

  it("is on the rendered push the worker sends", async () => {
    const { user } = await subscriber(`folded-${uid()}@example.com`);
    await notify(
      PUSH_EVENT,
      { orderNumber: "ORD-7" },
      { user: user.email!, collapseKey: "hd:cm1abc" },
    );
    expect(rendered().map((r) => r.push?.collapseKey)).toEqual(["hd:cm1abc"]);
  });

  it("absent, the push carries none", async () => {
    const { user } = await subscriber(`plain-${uid()}@example.com`);
    await notify(PUSH_EVENT, { orderNumber: "ORD-8" }, { user: user.email! });
    const [only] = rendered();
    expect(only?.push).toBeDefined();
    expect(only?.push).not.toHaveProperty("collapseKey");
  });

  it("one outside the pattern is dropped, and the push is still sent", async () => {
    const { user } = await subscriber(`toolong-${uid()}@example.com`);
    await notify(
      PUSH_EVENT,
      { orderNumber: "ORD-9" },
      { user: user.email!, collapseKey: "x".repeat(65) },
    );
    const [only] = rendered();
    expect(only?.push).toBeDefined();
    expect(only?.push).not.toHaveProperty("collapseKey");
  });
});
