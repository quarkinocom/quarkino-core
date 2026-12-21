import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Open and click tracking (M51 T51.4c, #342, D51.3).
 *
 * The owner chose this over the narrower delivery-only option knowing what it
 * costs, so what is tested is the cost being paid, not the feature working:
 *
 *  - a recipient who opted out gets a body with **no pixel and unrewritten
 *    links** — asserted over the rendered bytes, because a flag that only stops
 *    a report being drawn is not an exclusion;
 *  - the redirector **cannot be aimed** — a target supplied as a query, a
 *    fragment or an extra path segment reaches nothing, per shape;
 *  - a forged token gets the **same bytes** as a real one, compared rather than
 *    judged similar;
 *  - an open is counted **once** however many proxies fetch the pixel.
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

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { TRACKING_BASE_URL_KEY, openToken, clickToken } =
  await import("../../src/services/notifications/tracking/index.js");

const { marketingOptOutUrl } =
  await import("../../src/services/notifications/marketing-opt-out.js");

const BASE = "https://shop.test";
const RECIPIENT = "reader@example.com";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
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

/** Turn tracking on for this test by giving the instance a public address. */
async function enableTracking() {
  await prisma.setting.create({
    data: {
      key: TRACKING_BASE_URL_KEY,
      group: "notifications",
      label: "Tracking base URL",
      type: "URL",
      value: BASE,
    },
  });
}

/** A template whose body carries a link we can watch being rewritten. */
async function templateWithLink() {
  await prisma.notificationTemplate.updateMany({
    where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
    data: {
      body: '<p>Your order <a href="https://shop.test/orders/1">is here</a>.</p>',
    },
  });
}

/**
 * Two links, because one cannot tell "a row per link" from "a row per message".
 * Found by sabotage: collapsing every click onto one linkRef passed the
 * single-link version of the test below.
 */
async function templateWithTwoLinks() {
  await prisma.notificationTemplate.updateMany({
    where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
    data: {
      body:
        '<p>Your order <a href="https://shop.test/orders/1">is here</a>, ' +
        'or <a href="https://shop.test/help">ask us</a>.</p>',
    },
  });
}

async function recipient(over: { trackingOptOut?: boolean } = {}) {
  return prisma.user.create({
    data: {
      email: RECIPIENT,
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
      trackingOptOut: over.trackingOptOut ?? false,
    },
  });
}

/** Send one order confirmation and return the delivery plus the rendered body. */
async function sendOne() {
  await notify(
    "order.confirmation",
    { orderNumber: "A-1", formattedTotal: "10", trackingUrl: "" },
    { user: RECIPIENT },
  );
  const delivery = await prisma.notificationDelivery.findFirstOrThrow({
    where: { eventKey: "order.confirmation", channelKind: "email" },
  });
  const job = queues.notificationDeliveryQueue.add.mock.calls.at(-1)?.[1] as
    { rendered: { email?: { html: string } } } | undefined;
  return { delivery, html: job?.rendered.email?.html ?? "" };
}

describe("what a tracked message looks like, and what an excluded one does not", () => {
  it("rewrites the links and appends a pixel", async () => {
    await enableTracking();
    await templateWithLink();
    await recipient();

    const { delivery, html } = await sendOne();

    expect(html).toContain(`${BASE}/notifications/track/click/`);
    expect(html).toContain(`${BASE}/notifications/track/open/`);
    // The destination is stored on the ROW, in the order the tokens index it.
    expect(delivery.trackedLinks).toEqual(["https://shop.test/orders/1"]);
    // And the original href is gone from the body, not merely accompanied.
    expect(html).not.toContain('href="https://shop.test/orders/1"');
  });

  it("🔴 F-243: stores a link with two parameters as the address it is, not as the HTML spells it", async () => {
    await enableTracking();
    // As HTML writes an `&` in an attribute, which is also how an interpolated
    // variable arrives (the renderer escapes it).
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
      data: {
        body:
          '<p><a href="https://shop.test/orders/1?utm_source=mail&amp;ref=a&#38;q=%26x&#x26;z=&quot;1">go</a></p>',
      },
    });
    await recipient();

    const { delivery } = await sendOne();

    expect(delivery.trackedLinks).toEqual([
      'https://shop.test/orders/1?utm_source=mail&ref=a&q=%26x&z="1',
    ]);
  });

  it("🔒 gives an excluded recipient no pixel and unrewritten links (D51.3.3)", async () => {
    await enableTracking();
    await templateWithLink();
    await recipient({ trackingOptOut: true });

    const { delivery, html } = await sendOne();

    // Over the BYTES, because an exclusion that only stops a report being drawn
    // is not an exclusion — the pixel would still have been fetched.
    expect(html).not.toContain("/notifications/track/");
    expect(html).toContain('href="https://shop.test/orders/1"');
    expect(delivery.trackedLinks).toEqual([]);
  });

  it("🔒 leaves both ways out raw: the newsletter's unsubscribe and the account's opt-out (F-063)", async () => {
    await enableTracking();
    const user = await recipient();
    // The link a soft opt-in message carries, built by the product's own
    // function, beside the newsletter's and an ordinary link.
    const optOut = marketingOptOutUrl(user.id, BASE);
    const unsubscribe = `${BASE}/newsletter/unsubscribe/raw-token`;
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: "order.confirmation", channelKind: "email", audience: "USER" },
      data: {
        body:
          '<p><a href="https://shop.test/orders/1">order</a> ' +
          `<a href="${optOut}">stop marketing</a> <a href="${unsubscribe}">unsubscribe</a></p>`,
      },
    });

    const { delivery, html } = await sendOne();

    expect(html, "the ordinary link is tracked").toContain(`${BASE}/notifications/track/click/`);
    expect(html, "the opt-out reaches the person as it was minted").toContain(`href="${optOut}"`);
    expect(html).toContain(`href="${unsubscribe}"`);
    expect(delivery.trackedLinks, "and neither way out is stored as a destination").toEqual([
      "https://shop.test/orders/1",
    ]);
  });

  it("🔒 never tracks a recipient with no account", async () => {
    await enableTracking();
    await templateWithLink();
    // No user row at all: `notify` addresses the guest path.
    await notify(
      "order.confirmation",
      { orderNumber: "A-1", formattedTotal: "10", trackingUrl: "" },
      { user: "stranger@example.com" },
    );

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.confirmation", channelKind: "email" },
    });
    // Nobody to hold the preference, nobody to withdraw it.
    expect(delivery?.trackedLinks ?? []).toEqual([]);
  });

  it("sends an untracked message when the instance has no public address", async () => {
    // No `enableTracking()`: the setting is absent, so tracking is OFF. Minting
    // a link nobody can follow into every email is worse than not tracking.
    await templateWithLink();
    await recipient();

    const { delivery, html } = await sendOne();

    expect(html).not.toContain("/notifications/track/");
    expect(delivery.trackedLinks).toEqual([]);
  });
});

describe("🔒 the click redirector cannot be aimed (D51.3.4)", () => {
  async function trackedDelivery() {
    await enableTracking();
    await templateWithLink();
    await recipient();
    const { delivery } = await sendOne();
    return delivery;
  }

  it("resolves only to the destination stored with the message", async () => {
    const delivery = await trackedDelivery();

    const res = await app.inject({
      method: "GET",
      url: `/notifications/track/click/${clickToken(delivery.id, 0)}`,
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://shop.test/orders/1");
  });

  it("ignores a caller-supplied target in every shape it could take", async () => {
    const delivery = await trackedDelivery();
    const token = clickToken(delivery.id, 0);

    for (const suffix of [
      "?url=https://evil.test",
      "?to=https://evil.test",
      "?next=//evil.test",
      "#https://evil.test",
      "/https://evil.test",
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/notifications/track/click/${token}${suffix}`,
      });
      // The property is not "it redirects somewhere specific" — an extra path
      // segment does not even match this route, and a 404 with no `location`
      // is a perfectly good way to reach nobody. The property is that the
      // supplied host never appears in the answer, in any of them.
      expect(JSON.stringify(res.headers), suffix).not.toContain("evil.test");
      expect(res.body, suffix).not.toContain("evil.test");
      expect([200, 302, 404], suffix).toContain(res.statusCode);
    }
  });

  it("sends an index that is not plain decimal digits nowhere", async () => {
    const delivery = await trackedDelivery();
    const valid = clickToken(delivery.id, 0);
    const signature = valid.split(".")[2];

    for (const spelling of ["0x0", " 0", "1e0", "00"]) {
      const res = await app.inject({
        method: "GET",
        url: `/notifications/track/click/${delivery.id}.${spelling}.${signature}`,
      });
      expect(res.headers.location, spelling).toBe(BASE);
    }
  });
});

describe("🔒 neither endpoint is an oracle (D51.3.5)", () => {
  it("returns the same pixel bytes for a forged token as for a real one", async () => {
    await enableTracking();
    await templateWithLink();
    await recipient();
    const { delivery } = await sendOne();

    const real = await app.inject({
      method: "GET",
      url: `/notifications/track/open/${openToken(delivery.id)}`,
    });
    const forged = await app.inject({
      method: "GET",
      url: "/notifications/track/open/not-a-real-token.abcdef",
    });

    // A comparison, so a later change that returns anything different for one
    // of them fails here rather than shipping an oracle.
    expect({
      status: forged.statusCode,
      body: forged.body,
      type: forged.headers["content-type"],
      length: forged.headers["content-length"],
      cache: forged.headers["cache-control"],
    }).toEqual({
      status: real.statusCode,
      body: real.body,
      type: real.headers["content-type"],
      length: real.headers["content-length"],
      cache: real.headers["cache-control"],
    });
    expect(real.statusCode).toBe(200);
  });

  it("redirects a forged click token exactly as it redirects a real one to the base", async () => {
    await enableTracking();
    await templateWithLink();
    await recipient();
    const { delivery } = await sendOne();
    // A delivery whose stored destination IS the base URL, so the two responses
    // can be compared byte for byte rather than merely described as similar.
    await prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: { trackedLinks: [BASE] },
    });

    const real = await app.inject({
      method: "GET",
      url: `/notifications/track/click/${clickToken(delivery.id, 0)}`,
    });
    const forged = await app.inject({
      method: "GET",
      url: "/notifications/track/click/nope.0.abcdef",
    });

    expect({
      status: forged.statusCode,
      location: forged.headers.location,
      cache: forged.headers["cache-control"],
      body: forged.body,
    }).toEqual({
      status: real.statusCode,
      location: real.headers.location,
      cache: real.headers["cache-control"],
      body: real.body,
    });
  });
});

describe("an open is counted once, whatever fetches the pixel (AC10)", () => {
  it("records one row for many fetches, including concurrent ones", async () => {
    await enableTracking();
    await templateWithLink();
    await recipient();
    const { delivery } = await sendOne();
    const url = `/notifications/track/open/${openToken(delivery.id)}`;

    await Promise.all([
      app.inject({ method: "GET", url }),
      app.inject({ method: "GET", url }),
      app.inject({ method: "GET", url }),
    ]);
    await app.inject({ method: "GET", url });

    const rows = await prisma.notificationTrackingEvent.findMany({
      where: { deliveryId: delivery.id },
    });
    expect(rows.map((r) => ({ kind: r.kind, linkRef: r.linkRef }))).toEqual([
      { kind: "open", linkRef: "" },
    ]);
  });

  it("counts a click per link rather than per fetch", async () => {
    await enableTracking();
    await templateWithTwoLinks();
    await recipient();
    const { delivery } = await sendOne();
    const first = `/notifications/track/click/${clickToken(delivery.id, 0)}`;
    const second = `/notifications/track/click/${clickToken(delivery.id, 1)}`;

    // The first link twice, the second once: two links, three fetches.
    await app.inject({ method: "GET", url: first });
    await app.inject({ method: "GET", url: first });
    await app.inject({ method: "GET", url: second });

    // The rows themselves, not a count. A count cannot tell three fetches
    // collapsed onto one link from two links recorded once each.
    const rows = await prisma.notificationTrackingEvent.findMany({
      where: { deliveryId: delivery.id, kind: "click" },
      orderBy: { linkRef: "asc" },
    });
    expect(rows.map((r) => r.linkRef)).toEqual(["0", "1"]);
  });
});

describe("a preview never mints a tracking token", () => {
  it("🔒 leaves the links alone, because nobody receives a preview", async () => {
    await enableTracking();
    await templateWithLink();
    const admin = await prisma.user.create({
      data: { email: "ops@x.com", role: "ADMIN", emailVerifiedAt: new Date() },
    });
    const { giveSystemRole } = await import("../helpers/actors.js");
    await giveSystemRole(admin.id, "super_admin");

    const res = await app.inject({
      method: "POST",
      url: "/admin/notifications/events/order.confirmation/templates/email/preview",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` },
      payload: { audience: "USER" },
    });

    expect(res.statusCode).toBe(200);
    // A preview that rewrote links would mint tokens for a message nobody
    // receives, and the first person to open the preview would be recorded as
    // having read a message that was never sent.
    expect(res.json().html).not.toContain("/notifications/track/");
    expect(await prisma.notificationTrackingEvent.count()).toBe(0);
  });
});
