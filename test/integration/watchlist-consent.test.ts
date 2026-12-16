import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = {
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { NOTIFICATION_GROUPS } = await import("../../src/services/notifications/events/groups.js");
const { getEventDefinition } = await import("../../src/services/notifications/events/registry.js");
const { defaultEnabledFor, describeNotificationPreferences } =
  await import("../../src/services/account/notification-preferences.service.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * #671's two halves, in one task (M55 T55.5, D-6).
 *
 * A watchlist alert reaches somebody who never consented to marketing and never
 * opened the preference surface. Those are two different mechanisms — the
 * consent record and the stored preference — and #671 failed on the first while
 * looking correct: membership reminders shipped consent-gated, the members who
 * needed them never got one, and it read as a working feature for months.
 *
 * So every assertion here goes through `notify()` and lands on the DELIVERY
 * ROWS. Asserting the `transactional` flag would prove only that somebody typed
 * it; `consent.ts` is the code that decides, and it is the code that was wrong.
 */

const WATCHER = "watcher@example.com";
const EVENTS = ["catalog.favourite_price_drop", "catalog.favourite_back_in_stock"] as const;

const DROP_CONTEXT = {
  product: "Chair",
  oldPrice: "120.00",
  newPrice: "90.00",
  currency: "EUR",
  url: "/products/x",
};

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

const jobs = () => mockQueues.notificationDeliveryQueue.add.mock.calls.map((c) => c[1]);

async function deliveriesFor(eventKey: string) {
  return prisma.notificationDelivery.findMany({
    where: { eventKey },
    select: { channelKind: true, status: true, error: true, recipient: true },
  });
}

describe("M55 T55.5 — the flag and the group agree (AC1)", () => {
  it.each(EVENTS)("%s is transactional, in a group that is not marketing", (key) => {
    const definition = getEventDefinition(key);
    expect(definition?.group).toBe("watchlist");
    expect(definition?.transactional).toBe(true);
    // Two statements of one fact, read at different times by different code.
    // `groups.test.ts` fails naming the event if they disagree; this says which
    // values they are meant to hold.
    expect(NOTIFICATION_GROUPS.watchlist.marketing).toBe(false);
    expect(NOTIFICATION_GROUPS.watchlist.mandatory).toBe(false);
  });

  it("declares inboxData explicitly rather than letting the provider guess (AC12)", () => {
    // Left off, the inbox stores whatever the render context happened to carry
    // — which is how a template variable added next year becomes a column of
    // somebody's inbox nobody decided to keep.
    expect(getEventDefinition("catalog.favourite_price_drop")?.inboxData).toEqual([
      "product",
      "oldPrice",
      "newPrice",
      "currency",
      "url",
    ]);
    expect(getEventDefinition("catalog.favourite_back_in_stock")?.inboxData).toEqual([
      "product",
      "url",
    ]);
  });
});

describe("M55 T55.5 — #671's two halves", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
  });
  afterAll(async () => resetDatabase());

  it("reaches somebody who has NEVER consented to marketing (AC2)", async () => {
    // No `NewsletterSubscriber` row at all, which is what `consent.ts` reads.
    // This is the exact path #671 failed on.
    await prisma.user.create({ data: { email: WATCHER, role: "CUSTOMER", locale: "en" } });
    expect(await prisma.newsletterSubscriber.count()).toBe(0);

    await notify("catalog.favourite_price_drop", DROP_CONTEXT, { user: WATCHER });

    const rows = await deliveriesFor("catalog.favourite_price_drop");
    const queued = rows.filter((r) => r.status === "QUEUED");
    expect(queued.length, "a watchlist alert was gated on marketing consent").toBeGreaterThan(0);
    expect(rows.every((r) => !r.error?.includes("marketing consent"))).toBe(true);
  });

  it("reaches somebody who has NEVER opened the preference surface (AC13)", async () => {
    const user = await prisma.user.create({
      data: { email: WATCHER, role: "CUSTOMER", locale: "en" },
    });
    // Not "somebody who opted in" — somebody with NO row at all, which is every
    // existing account on the day a new group ships. The default is what
    // decides whether this feature exists.
    expect(await prisma.notificationPreference.count({ where: { userId: user.id } })).toBe(0);

    await notify(
      "catalog.favourite_back_in_stock",
      { product: "Chair", url: "/p/x" },
      {
        user: WATCHER,
      },
    );

    const queued = (await deliveriesFor("catalog.favourite_back_in_stock")).filter(
      (r) => r.status === "QUEUED",
    );
    expect(queued.length, "a new group shipped switched off for everybody").toBeGreaterThan(0);
  });

  it("is switched ON by default and remains suppressible (AC14)", async () => {
    const user = await prisma.user.create({
      data: { email: WATCHER, role: "CUSTOMER", locale: "en" },
    });

    expect(defaultEnabledFor("watchlist")).toBe(true);
    const surface = await describeNotificationPreferences(user.id, (key) => key);
    const row = surface.find((g) => g.key === "watchlist");
    expect(row, "the group is absent from the preference surface").toBeTruthy();
    expect(row?.mandatory).toBe(false);
    expect(row?.marketing).toBe(false);
    // Every channel reads ON, and reads as a DEFAULT rather than as a stored
    // answer — the absence of a row must never be reported as a decision.
    expect(row?.channels.every((c) => c.enabled)).toBe(true);
    expect(row?.channels.every((c) => c.isDefault)).toBe(true);
  });

  it("honours a stored OFF, so the switch is not decorative", async () => {
    const user = await prisma.user.create({
      data: { email: WATCHER, role: "CUSTOMER", locale: "en" },
    });
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "watchlist",
        channelKind: "email",
        enabled: false,
        cadence: "realtime",
      },
    });

    await notify("catalog.favourite_price_drop", DROP_CONTEXT, { user: WATCHER });

    const email = (await deliveriesFor("catalog.favourite_price_drop")).find(
      (r) => r.channelKind === "email",
    );
    expect(email?.status).toBe("SKIPPED");
    expect(email?.error).toMatch(/switched off watchlist on email/);
  });
});

describe("M55 T55.5 — the message is rendered in the recipient's language (AC7)", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
  });

  it("renders the fa template, asserted on the rendered bytes", async () => {
    await prisma.user.create({ data: { email: WATCHER, role: "CUSTOMER", locale: "fa" } });
    await prisma.notificationTemplate.create({
      data: {
        eventKey: "catalog.favourite_price_drop",
        channelKind: "email",
        audience: "USER",
        locale: "fa",
        subject: "قیمت {{product}} کم شد",
        body: "<p>{{oldPrice}} → {{newPrice}}</p>",
      },
    });

    await notify("catalog.favourite_price_drop", DROP_CONTEXT, { user: WATCHER });

    // The BYTES, not the code path. A locale plugin that negotiates on `onSend`
    // leaves `request.localeCode` undefined in a handler, and the symptom is a
    // correct-looking English fallback — which an assertion over "which
    // function was called" cannot see.
    const [job] = jobs();
    expect(job?.locale).toBe("fa");
    expect(job?.rendered.email.subject).toBe("قیمت Chair کم شد");
    expect(job?.rendered.email.html).toContain("120.00 → 90.00");
    const delivery = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "catalog.favourite_price_drop" },
    });
    expect(delivery?.locale).toBe("fa");
  });
});
