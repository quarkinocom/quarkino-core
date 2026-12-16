import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Mentions in an internal remark (M51 T51.7a, #228).
 *
 * 🔒 This is a disclosure feature wearing a convenience's clothes. A mention
 * notification says which record it is about and quotes part of what a
 * colleague said about it, so the mentioned operator's OWN read of that record
 * is checked before their address ever reaches `notify()`.
 *
 * The readability check is tested per TARGET TYPE rather than by one example,
 * because readability differs by target: three of the four are narrowed by
 * organisation and each is guarded by a different capability, so one passing
 * test is evidence about one branch of a four-way conditional.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { REMARKABLE } = await import("../../../src/services/remarks/remark.service.js");
const { mentionExcerpt, parseMentions } = await import("../../../src/services/remarks/mentions.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const post = (cookie: string, path: string, body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });
const patch = (cookie: string, path: string, body: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: path, headers: { cookie }, payload: body });

/** Every address `notify()` was asked to reach, in order. */
function notified(): string[] {
  return notifyMock.notify.mock.calls.map((call) => String((call[2] as { admin: string }).admin));
}

/** A content type, for the two targets that need one. */
async function contentType(key = "article") {
  return prisma.contentType.create({
    data: { key, name: key, kind: "COLLECTION" },
  });
}

/**
 * One of each remarkable target, so the readability check is exercised on all
 * four branches rather than on whichever one was convenient.
 */
async function targets() {
  const type = await contentType();
  const owner = await asUser(app);
  const [order, entry, subject, kase] = await Promise.all([
    prisma.order.create({
      data: {
        orderNumber: "ORD-M-0001",
        email: "buyer@x.test",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 1000,
        vatCents: 0,
      },
    }),
    prisma.entry.create({
      data: { contentTypeId: type.id, title: "A page", slug: "a-page", data: {} },
    }),
    asUser(app),
    prisma.case.create({
      data: { userId: owner.id, contentTypeId: type.id, trackingCode: "TRK-1" },
    }),
  ]);
  return {
    order: { type: "order", id: order.id },
    entry: { type: "entry", id: entry.id },
    user: { type: "user", id: subject.id },
    case: { type: "case", id: kase.id },
  } as const;
}

describe("who gets told (AC1, AC4, AC5)", () => {
  it("notifies a mentioned operator who can read the record", async () => {
    const author = await asAdmin(app);
    const marco = await asAdmin(app, [], { username: "marco" });
    const { user } = await targets();

    const res = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "@marco can you look at this one",
    });

    expect(res.statusCode).toBe(201);
    expect(notified()).toEqual([marco.email]);
    expect(res.json().mentionsNotDelivered).toEqual([]);
    // The remark the mention rode on is really there, with the text as sent:
    // a notification about a note that was never stored would point an operator
    // at nothing (#1037 — this file used to pass the round-trip rule on its
    // fixture imports alone).
    await expectPersisted(
      "remark",
      { id: res.json().id },
      { targetType: user.type, targetId: user.id, body: "@marco can you look at this one" },
    );
  });

  it("leaves an @string matching nobody as plain text, and says nothing about it (AC4)", async () => {
    const author = await asAdmin(app);
    const { user } = await targets();

    const res = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "@nobody_at_all please advise",
    });

    expect(notified()).toEqual([]);
    // Not reported as undelivered either: there is nothing to report, and
    // saying "that handle does not exist" is a way to enumerate handles.
    expect(res.json().mentionsNotDelivered).toEqual([]);
  });

  it("notifies somebody mentioned twice exactly once (AC5)", async () => {
    const author = await asAdmin(app);
    const marco = await asAdmin(app, [], { username: "marco" });
    const { user } = await targets();

    await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "@marco and again @marco",
    });

    expect(notified()).toEqual([marco.email]);
  });

  it("sends nothing when the author mentions themselves (AC6)", async () => {
    const author = await asAdmin(app, [], { username: "author" });
    const { user } = await targets();

    await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "note to self: @author",
    });

    expect(notified()).toEqual([]);
  });
});

describe("🔒 not notified about a record they cannot read (AC2), per target type", () => {
  for (const [target, capability] of Object.entries(REMARKABLE)) {
    it(`refuses a mention on a ${target}, and tells the author nothing about why`, async () => {
      const author = await asAdmin(app);
      // An operator who cannot read THIS kind of record, and can read others.
      const outsider = await asAdminWithout(app, capability, { username: "outsider" });
      const all = await targets();
      const chosen = all[target as keyof typeof all];

      const res = await post(author.cookie, `/admin/remarks/${chosen.type}/${chosen.id}`, {
        body: `@outsider this ${target} needs you`,
      });

      expect(res.statusCode).toBe(201);
      expect(notified()).toEqual([]);
      // The author is told the mention did not deliver — the handle, and not a
      // syllable about the capability (#228 AC3).
      const body = res.json() as { mentionsNotDelivered: string[] };
      expect(body.mentionsNotDelivered).toEqual(["outsider"]);
      expect(JSON.stringify(body)).not.toContain(capability);
      expect(JSON.stringify(body)).not.toContain(outsider.email);
    });
  }
});

describe("editing a remark (AC7)", () => {
  it("notifies the newly mentioned one and leaves the first alone", async () => {
    const author = await asAdmin(app);
    const marco = await asAdmin(app, [], { username: "marco" });
    const sara = await asAdmin(app, [], { username: "sara" });
    const { user } = await targets();

    const created = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, {
      body: "@marco please look",
    });
    expect(notified()).toEqual([marco.email]);
    vi.clearAllMocks();

    await patch(author.cookie, `/admin/remarks/${(created.json() as { id: string }).id}`, {
      body: "@marco please look — @sara too",
    });

    // Only the addition. Marco has already been told, and being told twice
    // about one note is the thing that makes people mute a channel.
    expect(notified()).toEqual([sara.email]);
  });
});

describe("what the notification carries (AC9)", () => {
  it("sends a reference and a short excerpt, never the whole note", async () => {
    const author = await asAdmin(app);
    await asAdmin(app, [], { username: "marco" });
    const { user } = await targets();
    const long = `@marco ${"a very long internal note ".repeat(20)}END`;

    const res = await post(author.cookie, `/admin/remarks/${user.type}/${user.id}`, { body: long });

    const context = notifyMock.notify.mock.calls[0]![1] as Record<string, string>;
    const excerpt = context.excerpt!;
    expect(context.targetType).toBe("user");
    expect(context.targetId).toBe(user.id);
    expect(context.remarkId).toBe((res.json() as { id: string }).id);
    // Short, and demonstrably not the note: the last word never travels.
    expect(excerpt.length).toBeLessThanOrEqual(141);
    expect(excerpt).not.toContain("END");
    expect(long).toContain("END");
  });
});

describe("parsing, in isolation", () => {
  it("does not read an email address in the body as a mention", () => {
    expect(parseMentions("write to marco@shop.test about it")).toEqual([]);
    expect(parseMentions("@marco write to marco@shop.test")).toEqual(["marco"]);
  });

  it("is case-insensitive and drops a trailing full stop", () => {
    expect(parseMentions("ask @Marco.")).toEqual(["marco"]);
  });

  it("cuts an excerpt on a word boundary", () => {
    const excerpt = mentionExcerpt(`${"word ".repeat(60)}tail`);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).not.toContain("wor…");
  });
});
