import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Every reserved entry slug earns its reservation, and nothing else is taken
 * (#959, §6.9 option A).
 *
 * 🔴 The set is DERIVED from the route table, so the interesting failure is not
 * "the list is wrong" but "the derivation reserves a word that shadows nothing"
 * or "a word that shadows is not reserved". Both are asserted here against the
 * router itself rather than against a list: for each reserved name the shadow is
 * demonstrated, and for each static segment that is NOT reserved the absence of
 * a shadow is demonstrated too.
 *
 * The rows are written directly, because the admin writer refuses these slugs —
 * `test/endpoint/admin/entries.test.ts` S6b owns that refusal. What this file
 * owns is the question behind it: which names actually cost an entry its
 * address.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { reservedEntrySlugs } = await import("../../src/routes/content/reserved-slugs.js");

const uid = () => Math.random().toString(36).slice(2, 10);

describe("the names the public content router takes from an entry (#959)", () => {
  let app: FastifyInstance;
  let typeKey: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    typeKey = `t${uid()}`;
    await prisma.contentType.create({
      data: { key: typeKey, name: "Page", kind: "COLLECTION", isRoutable: true },
    });
  });

  async function publish(slug: string) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: typeKey } });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        urlEncode: `${slug}-${uid()}`,
        locale: "en",
        status: "PUBLISHED",
        data: {},
      },
    });
  }

  const get = (path: string) =>
    app.inject({ method: "GET", url: path, remoteAddress: "203.0.113.41" });

  /**
   * The names demonstrated below, one test each.
   *
   * 🔴 This is what keeps the derivation honest. A loop over
   * `reservedEntrySlugs()` asserting "something about this address differs"
   * cannot fail for the right reason — every shadow looks different, so the
   * only condition broad enough to cover them all is broad enough to be
   * satisfied by an unrelated 404. So each name gets its own demonstration of
   * its own shadow, and the set is asserted to be exactly the demonstrated
   * ones: a name that starts being reserved without somebody showing what it
   * costs fails here.
   */
  const DEMONSTRATED = ["by-url", "filters"];

  it("🔴 reserves exactly the names demonstrated below, and no others", () => {
    expect(reservedEntrySlugs()).toEqual([...DEMONSTRATED].sort());
  });

  it("🔴 `filters` costs the entry its canonical address", async () => {
    const entry = await publish("filters");

    const canonical = await get(`/content/${typeKey}/filters`);
    expect(canonical.statusCode).toBe(200);
    // A valid-looking document of an unrelated shape, which is what made this
    // silent: the panel reported a successful publish and the public address
    // reported a successful read.
    expect(canonical.body).not.toContain(entry.id);
    expect(canonical.json().surface).toBe("content_list");

    // The control: any other slug answers with the entry at that same address.
    const ordinary = await publish("ordinary");
    const its = await get(`/content/${typeKey}/ordinary`);
    expect(its.statusCode).toBe(200);
    expect(its.body).toContain(ordinary.id);

    // …and the shadowed entry is not LOST, which is what makes this a routing
    // collision rather than a missing document.
    const byUrl = await get(`/content/${typeKey}/by-url/${entry.urlEncode}`);
    expect(byUrl.statusCode).toBe(200);
    expect(byUrl.body).toContain(entry.id);
  });

  it("🔴 `by-url` costs the entry every one of its sub-paths", async () => {
    const entry = await publish("by-url");
    const other = await publish("neighbour");

    // Its own address still resolves — `/:typeKey/by-url/:urlEncode` is three
    // segments, so the two-segment read reaches `/:typeKey/:slug`.
    const canonical = await get(`/content/${typeKey}/by-url`);
    expect(canonical.statusCode).toBe(200);
    expect(canonical.body).toContain(entry.id);

    // 🔴 And then every sub-path under it is read as a url-key lookup instead.
    // Asked for one entry's sub-resource, the router answers with a DIFFERENT
    // entry — which is the sharpest form this collision takes.
    const hijacked = await get(`/content/${typeKey}/by-url/${other.urlEncode}`);
    expect(hijacked.statusCode).toBe(200);
    expect(hijacked.body).toContain(other.id);
    expect(hijacked.body).not.toContain(entry.id);

    // The control: the same address under any other slug is not a url-key
    // lookup, so it finds nothing.
    const ordinary = await publish("ordinary");
    const under = await get(`/content/${typeKey}/ordinary/${other.urlEncode}`);
    expect(under.statusCode).toBe(404);
    expect(under.body).not.toContain(other.id);
    expect(under.body).not.toContain(ordinary.id);
  });

  it("🔴 `specs` is a static segment and is deliberately NOT reserved", async () => {
    // The control, and the reason the derivation is a collision rule rather
    // than "any static segment where a slug sits". `/:typeKey/specs/compare`
    // ends in a LITERAL, and no entry sub-route is named `compare`, so an entry
    // slugged `specs` loses nothing. Reserving it would refuse an operator a
    // perfectly good word — §6.9's own objection to option A.
    expect(reservedEntrySlugs()).not.toContain("specs");

    const entry = await publish("specs");
    const canonical = await get(`/content/${typeKey}/specs`);
    expect(canonical.statusCode).toBe(200);
    expect(canonical.body).toContain(entry.id);

    // Its own sub-paths resolve too, including the one whose name matches the
    // static segment.
    const own = await get(`/content/${typeKey}/specs/specs`);
    expect(own.statusCode).toBe(200);

    // And the compare route is undisturbed by the entry sitting under its name.
    const compare = await get(`/content/${typeKey}/specs/compare?slugs=specs`);
    expect(compare.statusCode).toBe(200);
  });
});
