import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The pixel and the click redirector (M30 T30.136, #778 — M51 T51.4c, D51.3).
 *
 * 🔴 THE SCENARIO CLASS IS AN ORACLE THAT MUST NOT EXIST.
 *
 * Both endpoints are public, unauthenticated, and fetched by software nobody
 * controls. The only thing an attacker wants from either is confirmation that a
 * particular message reached a particular person — so almost every case here is
 * about SAMENESS rather than about the happy path being correct. A forged token
 * must produce the same bytes as a real one, and the assertion is a comparison
 * between two responses rather than two expectations that happen to agree: the
 * failure being guarded against is somebody later adding a helpful reason to
 * one of them.
 *
 * 🔴 AND A REDIRECTOR IS A REDIRECTOR.
 *
 * The defence against an open redirect here is not a validator that refuses a
 * bad target. It is that there is nowhere to put one: a token names a delivery
 * and a link INDEX, and the destination is read from the array the send wrote.
 * That is asserted per target shape, because "we validate the URL" and "there
 * is no URL to validate" fail differently and only the second one holds when
 * somebody adds a query parameter next year.
 *
 * ## Why this file exists beside `test/integration/notification-tracking.test.ts`
 *
 * That file drives the SEND pipeline: it renders a message, asserts the pixel
 * and the rewritten links over the bytes, and asserts an excluded recipient
 * gets neither. Those are flow invariants and they stay there.
 *
 * This file is the two endpoints in isolation, with deliveries seeded directly
 * and tokens minted from them — no template, no channel, no send. That is the
 * difference that matters for an oracle test: a fixture built by sending a real
 * message can only ever produce tokens for messages that exist, and half of
 * what these endpoints promise is about tokens for messages that do not.
 */

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { TRACKING_BASE_URL_KEY, openToken, clickToken } =
  await import("../../../src/services/notifications/tracking/index.js");
const { tierFor } = await import("../../../src/config/rate-limit-tiers.js");
const { eraseUserData } = await import("../../../src/services/privacy/erasure.service.js");
const { personalData } = await import("../../../src/services/privacy/personal-data.js");

const BASE = "https://shop.test";
const DESTINATION = "https://shop.test/orders/1";

let app: FastifyInstance;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.setting.create({
    data: {
      key: TRACKING_BASE_URL_KEY,
      group: "notifications",
      label: "Tracking base URL",
      type: "URL",
      value: BASE,
    },
  });
});

/**
 * One delivery with two tracked links, written directly.
 *
 * No template, no channel, no send. The endpoints under test read exactly two
 * things — the delivery's id and its `trackedLinks` array — and building those
 * through the send pipeline would make the fixture depend on a dozen rules none
 * of these scenarios is about.
 */
async function delivery(links: string[] = [DESTINATION, "https://shop.test/help"]) {
  seq += 1;
  const user = await prisma.user.create({ data: { email: `reader-${seq}@example.test` } });
  const row = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.shipped",
      channelType: "EMAIL_SMTP",
      audience: "USER",
      recipient: user.email!,
      userId: user.id,
      status: "SENT",
      trackedLinks: links,
    },
  });
  return { delivery: row, user };
}

const get = (url: string) => app.inject({ method: "GET", url });

/**
 * Headers minus the ones that vary with REQUEST ORDER rather than with the token.
 *
 * 🔴 The exclusion is the risky part of an oracle test, because anything
 * excluded is somewhere a difference could hide. Two headers here genuinely
 * cannot match between any two successive requests — the clock and the rate
 * limiter's own counter — and neither is a function of whether the token names
 * anything. S2a proves that rather than assuming it: two requests with the SAME
 * valid token differ in exactly this set and no other.
 */
const VARIES_BY_REQUEST = ["date", "x-ratelimit-remaining", "x-ratelimit-reset"];

/** Every header key whose value differs between two responses. */
const differingHeaders = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => String(a[key]) !== String(b[key]))
    .sort();

describe("GET /notifications/track/open/{token} — the pixel that answers nothing", () => {
  it("S1 200 — a 1×1 GIF, uncacheable, with its own length declared", async () => {
    const { delivery: row } = await delivery();

    const res = await get(`/notifications/track/open/${openToken(row.id)}`);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/gif");
    expect(res.headers["cache-control"]).toContain("no-store");
    // A real GIF, and the declared length is the payload's own rather than a
    // number written down beside it. (The source comment says 43 bytes; the
    // constant decodes to 42. Harmless, because `content-length` is computed —
    // but a test that repeated the comment's number would have been asserting
    // the comment.)
    expect(res.rawPayload.subarray(0, 6).toString("ascii")).toBe("GIF89a");
    expect(res.headers["content-length"]).toBe(String(res.rawPayload.length));
  });

  it("S2a 🔴 the only headers that move between two identical requests are the clock and the counter", async () => {
    const { delivery: row } = await delivery();
    const token = openToken(row.id);

    const first = await get(`/notifications/track/open/${token}`);
    const second = await get(`/notifications/track/open/${token}`);

    // This is what licenses the exclusion in S2 and S10. Without it, excluding
    // a header to make an oracle test pass is indistinguishable from excluding
    // the header where the oracle lives.
    const moved = differingHeaders(first.headers, second.headers);
    expect(
      moved.every((key) => VARIES_BY_REQUEST.includes(key)),
      moved.join(", "),
    ).toBe(true);
    // Non-vacuous: something DID move, so the comparison is live rather than
    // comparing two identical objects and proving nothing.
    expect(moved.length).toBeGreaterThan(0);
  });

  it("S2 🔴 a forged, malformed and unknown token each get the SAME response as a real one", async () => {
    const { delivery: row } = await delivery();
    const real = await get(`/notifications/track/open/${openToken(row.id)}`);
    const realSignature = openToken(row.id).split(".").at(-1)!;

    const forgeries = {
      "a real delivery with a wrong signature": `${row.id}.deadbeef`,
      "a delivery that does not exist, correctly shaped": `no-such-delivery.${realSignature}`,
      "not a token at all": "just-some-text",
      "empty-ish": ".",
    };

    for (const [what, token] of Object.entries(forgeries)) {
      const forged = await get(`/notifications/track/open/${token}`);
      // Compared, not judged similar. Two separate expectations that happen to
      // agree today would let somebody add a reason to one of these next year
      // and leave this file green.
      expect(forged.statusCode, what).toBe(real.statusCode);
      expect(forged.rawPayload.equals(real.rawPayload), what).toBe(true);
      // Bounded by the SAME set S2a established for two identical valid
      // requests — never "these headers are excluded", which is how a test
      // comes to exclude the header the oracle lives in.
      const moved = differingHeaders(forged.headers, real.headers);
      expect(
        moved.every((key) => VARIES_BY_REQUEST.includes(key)),
        `${what}: ${moved}`,
      ).toBe(true);
    }
  });

  it("S3 🔴 an open is recorded once however many times the pixel is fetched", async () => {
    const { delivery: row } = await delivery();
    const token = openToken(row.id);

    // Concurrently, because that is how it happens: a mail client, a corporate
    // proxy and an image cache fetch the same pixel at the same moment. A
    // check-then-insert loses this race every time and it is the reason the
    // uniqueness is a constraint rather than a prior read.
    await Promise.all(Array.from({ length: 8 }, () => get(`/notifications/track/open/${token}`)));
    await get(`/notifications/track/open/${token}`);

    const events = await prisma.notificationTrackingEvent.findMany({
      where: { deliveryId: row.id, kind: "open" },
    });
    expect(events).toHaveLength(1);
  });

  it("S3a 🔴 the once-per-delivery rule is a UNIQUE CONSTRAINT, not a prior read", async () => {
    // 🔴 Why this exists, and it was found by sabotage rather than foreseen:
    // replacing the insert-and-catch in `recordTrackingEvent` with a
    // check-then-insert left S3 green on three consecutive runs. Eight injected
    // requests through one Node event loop do not lose the race; every proxy in
    // a mail path, on separate connections, does.
    //
    // So the assertion is the MECHANISM, taken from an outside witness the
    // wrong implementation cannot satisfy. `information_schema` does not care
    // how the application code is written.
    // Prisma's `@@unique` becomes a UNIQUE INDEX rather than a table
    // constraint, so `pg_constraint` is the wrong witness and reports nothing —
    // which would have failed this test for the right reason with the wrong
    // message.
    const indexes = await prisma.$queryRaw<{ definition: string }[]>`
      SELECT indexdef AS definition FROM pg_indexes
      WHERE tablename = 'notification_tracking_events'
    `;
    // Filtered here rather than in the SQL: the pattern belongs where it can be
    // read beside what it is looking for, and an empty result from a `LIKE`
    // this test got subtly wrong would fail with the right message for the
    // wrong reason.
    const unique = indexes
      .map((row) => row.definition)
      .filter((definition) => definition.startsWith("CREATE UNIQUE INDEX"))
      .find((definition) => definition.includes("delivery_id"));

    expect(
      unique,
      "no unique index over (delivery_id, kind, link_ref): the once-per-delivery rule is being kept by application code, which loses the race a pixel is always in (AC 4)",
    ).toBeDefined();
    for (const column of ["delivery_id", "kind", "link_ref"]) {
      expect(unique!, column).toContain(column);
    }

    // And the database really does refuse the duplicate, rather than the
    // constraint merely existing over some other columns.
    const { delivery: row } = await delivery();
    await prisma.notificationTrackingEvent.create({
      data: { deliveryId: row.id, kind: "open", linkRef: "" },
    });
    await expect(
      prisma.notificationTrackingEvent.create({
        data: { deliveryId: row.id, kind: "open", linkRef: "" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("S4 the recorded event names the delivery and holds no recipient of its own", async () => {
    const { delivery: row, user } = await delivery();
    await get(`/notifications/track/open/${openToken(row.id)}`);

    const [event] = await prisma.notificationTrackingEvent.findMany({
      where: { deliveryId: row.id },
    });
    expect(event!.deliveryId).toBe(row.id);
    // The address is on the delivery and does not want a second copy — a
    // tracking event that carried it would be the same personal datum stored
    // twice, in a table with a shorter retention window than the one it copies.
    expect(JSON.stringify(event)).not.toContain(user.email);
    expect(JSON.stringify(event)).not.toContain(user.id);
  });

  it("S5 🔴 a forged token records nothing", async () => {
    await delivery();
    await get("/notifications/track/open/forged.token");
    expect(await prisma.notificationTrackingEvent.count()).toBe(0);
  });

  it("S6 200 — no credentials, because a mail client carries none", async () => {
    const { delivery: row } = await delivery();
    const res = await get(`/notifications/track/open/${openToken(row.id)}`);
    expect(res.statusCode).toBe(200);
    // And a cookie changes nothing: there is no session to have.
    const withCookie = await app.inject({
      method: "GET",
      url: `/notifications/track/open/${openToken(row.id)}`,
      headers: { cookie: "access_token=garbage-not-a-token" },
    });
    expect(withCookie.statusCode).toBe(200);
    expect(withCookie.rawPayload.equals(res.rawPayload)).toBe(true);
  });

  it("S7 🔴 it never answers JSON, and carries the public-unauthenticated tier", async () => {
    const { delivery: row } = await delivery();
    const res = await get(`/notifications/track/open/${openToken(row.id)}`);

    expect(res.headers["content-type"]).not.toContain("json");
    expect(() => JSON.parse(res.body)).toThrow();
    // The tier is DERIVED from the endpoint's auth rather than declared, so it
    // cannot be forgotten — but it can be changed by adding a `security` block,
    // which would silently move a public endpoint onto an authenticated tier.
    expect(tierFor("GET /notifications/track/open/{token}", "public", "GET").tier).toBe(
      "public-unauthenticated",
    );
  });
});

describe("GET /notifications/track/click/{token} — a redirector with nowhere to aim it", () => {
  it("S8 302 — to the destination stored when the message was sent", async () => {
    const { delivery: row } = await delivery();

    const res = await get(`/notifications/track/click/${clickToken(row.id, 0)}`);

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(DESTINATION);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("S9 the index selects, so a second link is a second destination", async () => {
    const { delivery: row } = await delivery();

    const first = await get(`/notifications/track/click/${clickToken(row.id, 0)}`);
    const second = await get(`/notifications/track/click/${clickToken(row.id, 1)}`);

    expect(first.headers.location).toBe(DESTINATION);
    expect(second.headers.location).toBe("https://shop.test/help");
    // An index past the end of the array is not an error — it is the same
    // answer a forged token gets, for the same reason.
    const past = await get(`/notifications/track/click/${clickToken(row.id, 9)}`);
    expect(past.headers.location).toBe(BASE);
  });

  it("S10 🔴 a forged token is answered exactly as a real one that resolves to the base", async () => {
    const { delivery: row } = await delivery([BASE]);
    const real = await get(`/notifications/track/click/${clickToken(row.id, 0)}`);
    const forged = await get("/notifications/track/click/forged.0.deadbeef");

    expect(forged.statusCode).toBe(real.statusCode);
    expect(forged.body).toBe(real.body);
    expect(forged.headers.location).toBe(real.headers.location);
    const moved = differingHeaders(forged.headers, real.headers);
    expect(
      moved.every((key) => VARIES_BY_REQUEST.includes(key)),
      moved.join(", "),
    ).toBe(true);
  });

  it("S11 🔴 a caller-supplied target reaches nothing, in every shape it could take", async () => {
    const { delivery: row } = await delivery();
    const token = clickToken(row.id, 0);

    for (const suffix of [
      "?url=https://evil.test",
      "?to=https://evil.test",
      "?next=//evil.test",
      "?location=https://evil.test",
      "#https://evil.test",
      "/https://evil.test",
      "%2Fhttps://evil.test",
    ]) {
      const res = await get(`/notifications/track/click/${token}${suffix}`);
      // The property is not "it redirects somewhere specific" — an extra path
      // segment does not match this route at all, and a 404 with no `location`
      // reaches nobody perfectly well. The property is that the supplied host
      // never appears in the answer, in any of them.
      expect(JSON.stringify(res.headers), suffix).not.toContain("evil.test");
      expect(res.body, suffix).not.toContain("evil.test");
      expect([200, 302, 404], suffix).toContain(res.statusCode);
    }
  });

  it("S12 🔴 the index is decimal digits only", async () => {
    const { delivery: row } = await delivery();
    const signature = clickToken(row.id, 0).split(".")[2];

    // Every one of these is a spelling of zero or one that some parser
    // somewhere accepts. `Number(" 1")` is 1, `Number("0x1")` is 1, `Number("1e0")`
    // is 1 — and an index parsed loosely is an index an attacker can search.
    for (const spelling of ["0x0", " 0", "1e0", "00", "+0", "0.0", "-0"]) {
      const res = await get(`/notifications/track/click/${row.id}.${spelling}.${signature}`);
      expect(res.headers.location, spelling).toBe(BASE);
    }
    // Non-vacuous: plain `0` does resolve, or the loop above proves only that
    // this fixture never resolves anything.
    const plain = await get(`/notifications/track/click/${row.id}.0.${signature}`);
    expect(plain.headers.location).toBe(DESTINATION);
  });

  it("S13 a click is recorded per link, not per fetch", async () => {
    const { delivery: row } = await delivery();

    await get(`/notifications/track/click/${clickToken(row.id, 0)}`);
    await get(`/notifications/track/click/${clickToken(row.id, 0)}`);
    await get(`/notifications/track/click/${clickToken(row.id, 1)}`);

    const events = await prisma.notificationTrackingEvent.findMany({
      where: { deliveryId: row.id, kind: "click" },
      orderBy: { linkRef: "asc" },
    });
    expect(events.map((e) => e.linkRef)).toEqual(["0", "1"]);
  });

  it("S15 🔴 a tracking event is personal data, and it goes when the person does", async () => {
    const { delivery: row, user } = await delivery();
    await get(`/notifications/track/open/${openToken(row.id)}`);
    await get(`/notifications/track/click/${clickToken(row.id, 0)}`);
    expect(await prisma.notificationTrackingEvent.count({ where: { deliveryId: row.id } })).toBe(2);

    // The classification is the single declaration, and it is what the export
    // and the erasure both read. Asserted here because this bundle owns the
    // feature that creates the rows: a later change that reclassified them as
    // engine telemetry would leave them behind on erasure and nothing else in
    // this file would notice.
    const declared = personalData()["NotificationTrackingEvent"]!;
    // The union narrows on `holds`, which is the point of its shape: a model
    // classified as holding nothing has no export or erasure policy to state,
    // so reclassifying this one would not leave a stale policy behind — it
    // would make these two fields stop existing.
    expect(declared.holds).toBe("personal");
    if (declared.holds !== "personal") throw new Error("unreachable — asserted above");
    expect(declared.export).toBe("full");
    // DELETE, not tombstone: a delivery is the instance's send log and survives
    // as proof that somebody was told. An OPEN is a record of what the PERSON
    // did, answers no dispute, and nothing is owed to anybody by keeping it.
    expect(declared.erase).toBe("delete");

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email }),
    );

    expect(await prisma.notificationTrackingEvent.count({ where: { deliveryId: row.id } })).toBe(0);
  });

  it("S14 🔴 it never answers JSON, and carries the public-unauthenticated tier", async () => {
    const { delivery: row } = await delivery();
    const res = await get(`/notifications/track/click/${clickToken(row.id, 0)}`);

    expect(res.statusCode).toBe(302);
    // No content type at all, which is better than declaring one: a 302 with an
    // empty body has nothing to describe, and a declared `application/json`
    // would put this endpoint into the JSON envelope and pagination contracts
    // it cannot satisfy.
    expect(res.headers["content-type"]).toBeUndefined();
    expect(res.body).toBe("");
    expect(tierFor("GET /notifications/track/click/{token}", "public", "GET").tier).toBe(
      "public-unauthenticated",
    );
  });
});
