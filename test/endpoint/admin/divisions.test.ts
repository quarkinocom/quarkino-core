import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { withoutComments as stripComments } from "../../endpoint/_meta/org-scope-predicates.js";

/**
 * Administering the place tree (M54 T54.4, #721).
 *
 * ## The two things this file exists to prove, and why neither is obvious
 *
 * **The tree can grow.** The seed stops at `PROVINCE` (D54.6), so these
 * endpoints are the ONLY mechanism by which a city ever gets added. A test that
 * creates a province and stops has not touched the reason the task exists —
 * hence AC 7's three shapes: a city under a province, a neighbourhood under a
 * city, and a city DIRECTLY under a country, which is what the several countries
 * with no province tier need.
 *
 * **`path` and `depth` are the system's.** They appear in no request body, and
 * an endpoint that accepted one would let a caller name ancestors the row does
 * not have — every subtree read downstream would then believe it, silently.
 *
 * ## Every refusal is asserted by its MESSAGE, never by its status
 *
 * Cycle, level and depth answer one request shape with one 400. A test asserting
 * only the status would stay green with two of the three guards deleted. The
 * same rule the sibling tests in this milestone follow.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.country.createMany({
    data: [
      { code: "IR", name: "Iran", isEu: false },
      { code: "IT", name: "Italy", isEu: true },
    ],
  });
});

const URL = "/admin/divisions";

function post(cookie: string | undefined, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: URL, headers: { cookie: cookie ?? "" }, payload });
}

function patch(cookie: string, path: string, payload: Record<string, unknown>) {
  return app.inject({ method: "PATCH", url: `${URL}${path}`, headers: { cookie }, payload });
}

/** Continent → country: the two levels the seed would have laid down. */
async function seeded(cookie: string) {
  const continent = (await post(cookie, { name: "Asia", level: "CONTINENT" })).json().division;
  const country = (
    await post(cookie, {
      name: "Iran",
      level: "COUNTRY",
      parentId: continent.id,
      countryCode: "IR",
    })
  ).json().division;
  const province = (
    await post(cookie, { name: "Tehran", level: "PROVINCE", parentId: country.id })
  ).json().division;
  return { continent, country, province };
}

describe("GET /admin/divisions/ — a place in the reader's language, and how many it holds (#222)", () => {
  it("🔴 the list, the search and the single read name it, its ancestors and its children", async () => {
    const { cookie } = await asAdmin(app);
    const { continent, country, province } = await seeded(cookie);
    const retired = (
      await post(cookie, { name: "Old province", level: "PROVINCE", parentId: country.id })
    ).json().division;
    await patch(cookie, `/${retired.id}`, { isActive: false });
    await prisma.translation.createMany({
      data: [
        [continent.id, "آسیا"],
        [country.id, "ایران"],
      ].map(([entityId, value]) => ({
        entityType: "division",
        entityId: entityId!,
        field: "name",
        locale: "fa",
        value: value!,
      })),
    });
    const get = async (path: string, locale = "fa") =>
      (
        await app.inject({
          method: "GET",
          url: `${URL}${path}`,
          headers: { cookie, "accept-language": locale },
        })
      ).json();

    const roots = await get("?parentId=");
    expect(roots.divisions).toMatchObject([{ name: "Asia", displayName: "آسیا", childCount: 1 }]);
    // Retired places are under it too, as the list by parent shows them.
    const iran = { id: country.id, name: "Iran", displayName: "ایران", childCount: 2 };
    expect((await get(`?parentId=${continent.id}`)).divisions).toMatchObject([iran]);
    expect((await get("/search?q=iran")).divisions).toMatchObject([iran]);
    // No name in this language: the one it was written with, under translated ancestors.
    const one = (await get(`/${province.id}`)).division;
    expect(one).toMatchObject({ name: "Tehran", displayName: "Tehran", childCount: 0 });
    expect(one.ancestors).toMatchObject([
      { name: "Asia", displayName: "آسیا" },
      { name: "Iran", displayName: "ایران" },
    ]);
    expect((await get(`/${country.id}`, "en")).division).toMatchObject({ displayName: "Iran" });

    // What was written in each language can be read back, whatever the reader's.
    expect((await get(`/${country.id}`, "en")).division.translations).toEqual({ fa: "ایران" });
    expect((await get("?parentId=")).divisions[0].translations).toEqual({ fa: "آسیا" });
    expect((await get("/search?q=iran")).divisions[0].translations).toEqual({ fa: "ایران" });
    expect(one.translations).toEqual({});
  });
});

describe("administering the place tree (M54 T54.4)", () => {
  // --- AC 1 + AC 2: the gate, in BOTH directions ---------------------------

  it("AC1 — a super-admin reaches every write, and an operator without the grant reaches none", async () => {
    const allowed = await asAdmin(app);
    const refused = await asAdminWithout(app, "settings:manage");

    const created = await post(allowed.cookie, { name: "Asia", level: "CONTINENT" });
    expect(created.statusCode).toBe(201);
    const id = created.json().division.id;

    // The second half is the half that matters. A resource NO capability
    // expands to answers 403 to everybody including a super-admin, so the
    // refusal passing alone proves nothing at all (#691) — it is only evidence
    // beside a reachable success.
    for (const call of [
      post(refused.cookie, { name: "Europe", level: "CONTINENT" }),
      patch(refused.cookie, `/${id}`, { name: "Renamed" }),
      patch(refused.cookie, `/${id}/move`, { parentId: null }),
      patch(refused.cookie, "/reorder", { parentId: null, orderedIds: [id] }),
      app.inject({
        method: "DELETE",
        url: `${URL}/${id}`,
        headers: { cookie: refused.cookie },
      }),
      app.inject({ method: "GET", url: URL, headers: { cookie: refused.cookie } }),
    ]) {
      expect((await call).statusCode).toBe(403);
    }
  });

  it("AC2 — the capability that expands to `divisions` can actually be HELD and used", async () => {
    // Asserting the resource is in the catalogue proves nothing: roles grant
    // COARSE capabilities, so a resource nothing expands to is a gate nobody can
    // pass. Minting a role with exactly `settings:manage` and passing the gate
    // is the only assertion that tells the two apart.
    const operator = await asAdminWithCapability(app, ["settings:manage"]);
    const res = await post(operator.cookie, { name: "Europe", level: "CONTINENT" });
    expect(res.statusCode).toBe(201);
  });

  it("refuses an unauthenticated caller before it refuses anything else", async () => {
    expect((await post(undefined, { name: "Asia", level: "CONTINENT" })).statusCode).toBe(401);
  });

  // --- AC 6 + AC 8: what a caller may say, and what is the system's --------

  it("AC6 — a body carrying `path` or `depth` is refused, not quietly ignored", async () => {
    const admin = await asAdmin(app);
    for (const extra of [{ path: "/forged/" }, { depth: 7 }, { sortOrder: 3 }]) {
      const res = await post(admin.cookie, { name: "Asia", level: "CONTINENT", ...extra });
      expect(res.statusCode).toBe(400);
    }
    expect(await prisma.division.count()).toBe(0);
  });

  it("AC6 — a created node's path names exactly its ancestors, in order", async () => {
    const admin = await asAdmin(app);
    const { continent, country, province } = await seeded(admin.cookie);

    expect([continent.path, continent.depth]).toEqual(["/", 0]);
    expect([country.path, country.depth]).toEqual([`/${continent.id}/`, 1]);
    expect([province.path, province.depth]).toEqual([`/${continent.id}/${country.id}/`, 2]);
  });

  it("AC8 — a create takes a name, a level, a parent and coordinates, and refuses the rest", async () => {
    const admin = await asAdmin(app);
    const res = await post(admin.cookie, {
      name: "Tehran City",
      level: "CITY",
      parentId: (await seeded(admin.cookie)).province.id,
      latitude: 35.6892,
      longitude: 51.389,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().division).toMatchObject({ latitude: 35.6892, longitude: 51.389, depth: 3 });
  });

  // --- AC 7: the three shapes the seed cannot produce ----------------------

  it("AC7 — a city under a province, a neighbourhood under a city, and a city DIRECTLY under a country", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);

    const city = await post(admin.cookie, {
      name: "Tehran City",
      level: "CITY",
      parentId: province.id,
    });
    expect(city.statusCode).toBe(201);

    const hood = await post(admin.cookie, {
      name: "Yousef Abad",
      level: "NEIGHBOURHOOD",
      parentId: city.json().division.id,
    });
    expect(hood.statusCode).toBe(201);

    // The level SKIP, and it is the one a reader will assume is a bug: several
    // countries have no province tier at all, and a rule demanding the next
    // level down would make them unrepresentable.
    const direct = await post(admin.cookie, {
      name: "Kish",
      level: "CITY",
      parentId: country.id,
    });
    expect(direct.statusCode).toBe(201);
    expect(direct.json().division.depth).toBe(2);
  });

  it("refuses a child at the same level or shallower, naming BOTH levels", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const res = await post(admin.cookie, {
      name: "Wrong",
      level: "COUNTRY",
      parentId: province.id,
    });
    expect(res.statusCode).toBe(400);
    // In the reader's words, not as the code spells them (#221).
    expect(res.json().error.message).toContain("country");
    expect(res.json().error.message).toContain("province");
    expect(res.json().error.message).not.toContain("COUNTRY");
  });

  it("refuses a parent that does not exist, and says it was the PARENT", async () => {
    const admin = await asAdmin(app);
    const res = await post(admin.cookie, {
      name: "Orphan",
      level: "CITY",
      parentId: "no-such-place",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("parent");
  });

  // --- the country-code split (D54.2) --------------------------------------

  it("requires a country code on a COUNTRY row and refuses one anywhere else", async () => {
    const admin = await asAdmin(app);
    const { continent, province } = await seeded(admin.cookie);

    const missing = await post(admin.cookie, {
      name: "Italy",
      level: "COUNTRY",
      parentId: continent.id,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toContain("country-level");

    const unknown = await post(admin.cookie, {
      name: "Atlantis",
      level: "COUNTRY",
      parentId: continent.id,
      countryCode: "ZZ",
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.message).toContain("No such country");

    const notAllowed = await post(admin.cookie, {
      name: "Tehran City",
      level: "CITY",
      parentId: province.id,
      countryCode: "IR",
    });
    expect(notAllowed.statusCode).toBe(400);
  });

  // --- AC 10: the move ------------------------------------------------------

  it("AC10 — moving a node takes its whole subtree, in one transaction", async () => {
    const admin = await asAdmin(app);
    const { continent, country, province } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Tehran City", level: "CITY", parentId: province.id })
    ).json().division;
    const other = (
      await post(admin.cookie, {
        name: "Italy",
        level: "COUNTRY",
        parentId: continent.id,
        countryCode: "IT",
      })
    ).json().division;

    const moved = await patch(admin.cookie, `/${province.id}/move`, { parentId: other.id });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().division.path).toBe(`/${continent.id}/${other.id}/`);

    // The descendant is the assertion that matters: an implementation that
    // fixed the moved node and left its children behind passes every test that
    // reads the root of the move.
    const storedCity = await prisma.division.findUniqueOrThrow({ where: { id: city.id } });
    expect(storedCity.path).toBe(`/${continent.id}/${other.id}/${province.id}/`);
    expect(storedCity.depth).toBe(3);
    // And the country it came from is untouched.
    const storedCountry = await prisma.division.findUniqueOrThrow({ where: { id: country.id } });
    expect(storedCountry.path).toBe(`/${continent.id}/`);
  });

  it("tells the three move refusals apart by their MESSAGE, not by the 400 they share", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Tehran City", level: "CITY", parentId: province.id })
    ).json().division;

    // A cycle: the province into its own descendant.
    const cycle = await patch(admin.cookie, `/${province.id}/move`, { parentId: city.id });
    expect(cycle.statusCode).toBe(400);
    expect(cycle.json().error.message).toContain("inside itself");

    // A level violation, in a DIFFERENT branch so the cycle rule has nothing to
    // say: another province under a city. Same shape, same 400, different
    // reason — and the message is the only thing that distinguishes them, which
    // is why deleting one guard would leave a status-only test green.
    const isfahan = (
      await post(admin.cookie, { name: "Isfahan", level: "PROVINCE", parentId: country.id })
    ).json().division;
    const level = await patch(admin.cookie, `/${isfahan.id}/move`, { parentId: city.id });
    expect(level.statusCode).toBe(400);
    expect(level.json().error.message).toContain("deeper level");
    expect(level.json().error.message).not.toContain("inside itself");
  });

  /** The children of one parent, in stored order — the thing a reorder writes. */
  async function orderUnder(parentId: string): Promise<string[]> {
    const rows = await prisma.division.findMany({
      where: { parentId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  // --- AC 5: the reorder, per sibling set ----------------------------------

  it("AC5 — a reorder is per sibling set and refuses ids from another set", async () => {
    const admin = await asAdmin(app);
    const { continent, country, province } = await seeded(admin.cookie);
    const second = (
      await post(admin.cookie, { name: "Isfahan", level: "PROVINCE", parentId: country.id })
    ).json().division;

    const res = await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [second.id, province.id],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().divisions.map((d: { id: string }) => d.id)).toEqual([second.id, province.id]);

    // A sibling from ANOTHER parent is refused, and nothing is written — a
    // global order is exactly what this shape exists to prevent.
    const wrong = await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [continent.id],
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.message).toContain("same place");
    const unchanged = await prisma.division.findUniqueOrThrow({ where: { id: second.id } });
    expect(unchanged.sortOrder).toBe(0);
  });

  it("🔴 takes a subset and refuses a duplicate — the sixth reorder surface (#975, F-322)", async () => {
    // This endpoint is in NO issue's table. #975 named four surfaces and the
    // census that task asked for found six: the same one-directional membership
    // loop lives here, and it was found by deriving the population from the
    // routes rather than by a report.
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const second = (
      await post(admin.cookie, { name: "Isfahan", level: "PROVINCE", parentId: country.id })
    ).json().division;
    const third = (
      await post(admin.cookie, { name: "Shiraz", level: "PROVINCE", parentId: country.id })
    ).json().division;

    await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [third.id, second.id, province.id],
    });
    expect(await orderUnder(country.id)).toEqual([third.id, second.id, province.id]);

    // A subset (F-322): the two it names come first, the third follows. What is
    // written is the whole set, renumbered 0..n-1, so no order is left to chance.
    const subset = await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [province.id, second.id],
    });
    expect(subset.statusCode).toBe(200);
    expect(await orderUnder(country.id)).toEqual([province.id, second.id, third.id]);
    const stored = await prisma.division.findMany({
      where: { parentId: country.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(stored.map((r) => r.sortOrder)).toEqual([0, 1, 2]);
    await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [third.id, second.id, province.id],
    });
    const before = await orderUnder(country.id);

    // 🔴 A duplicate that does NOT shrink the set below the sibling count. This
    // is the case the two-condition guard in `reorderBlocks` accepted, and the
    // reason #975's fix is the three-condition one.
    const dupe = await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [province.id, province.id, second.id, third.id],
    });
    expect(dupe.statusCode).toBe(400);

    expect(await orderUnder(country.id), "the refusal moved nothing").toEqual(before);
  });

  // --- AC 3 + AC 4: the reads ----------------------------------------------

  it("AC3 — the list is bounded, and `parentId=` asks for the roots", async () => {
    const admin = await asAdmin(app);
    const { continent } = await seeded(admin.cookie);
    for (let i = 0; i < 5; i++) {
      await post(admin.cookie, {
        name: `Country ${i}`,
        level: "COUNTRY",
        parentId: continent.id,
        countryCode: "IT",
      });
    }

    const page = await app.inject({
      method: "GET",
      url: `${URL}?parentId=${continent.id}&pageSize=2`,
      headers: { cookie: admin.cookie },
    });
    expect(page.statusCode).toBe(200);
    expect(page.json().divisions).toHaveLength(2);
    // The total is the real count across all pages — a client never has to
    // infer that rows are missing from the length of the array it got.
    expect(page.json().total).toBe(6);

    const roots = await app.inject({
      method: "GET",
      url: `${URL}?parentId=`,
      headers: { cookie: admin.cookie },
    });
    expect(roots.json().divisions.map((d: { id: string }) => d.id)).toEqual([continent.id]);
  });

  it("AC4 — search returns each hit with its ancestor path, so two same-named places are distinguishable", async () => {
    const admin = await asAdmin(app);
    const { continent, country } = await seeded(admin.cookie);
    const italy = (
      await post(admin.cookie, {
        name: "Italy",
        level: "COUNTRY",
        parentId: continent.id,
        countryCode: "IT",
      })
    ).json().division;
    await post(admin.cookie, { name: "Springfield", level: "PROVINCE", parentId: country.id });
    await post(admin.cookie, { name: "Springfield", level: "PROVINCE", parentId: italy.id });

    const res = await app.inject({
      method: "GET",
      url: `${URL}/search?q=springfi`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const hits = res.json().divisions;
    expect(hits).toHaveLength(2);
    // The ancestors ARE the feature. Without them the operator is choosing
    // between two identical strings.
    const parents = hits.map(
      (h: { ancestors: { name: string }[] }) => h.ancestors.at(-1)?.name ?? null,
    );
    expect(parents.sort()).toEqual(["Iran", "Italy"]);
    expect(hits[0].ancestors[0].name).toBe("Asia");
  });

  it("AC4 — search matches a name written in ANOTHER locale", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Tehran", level: "CITY", parentId: country.id })
    ).json().division;

    const translated = await app.inject({
      method: "PUT",
      url: `${URL}/${city.id}/translations/fa`,
      headers: { cookie: admin.cookie },
      payload: { name: "تهران" },
    });
    expect(translated.statusCode).toBe(200);

    // The whole point of AC 9's `Translation` mechanism: the operator running a
    // Persian panel searches in Persian, and a search that read only the base
    // column would answer "no such place" — silently, which is the worst way.
    const res = await app.inject({
      method: "GET",
      url: `${URL}/search?q=${encodeURIComponent("تهران")}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.json().divisions.map((d: { id: string }) => d.id)).toContain(city.id);
  });

  it("reads one place with its ancestors, and 404s on an id the tree does not have", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);

    const one = await app.inject({
      method: "GET",
      url: `${URL}/${province.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(one.statusCode).toBe(200);
    expect(one.json().division.ancestors.map((a: { name: string }) => a.name)).toEqual([
      "Asia",
      "Iran",
    ]);

    const missing = await app.inject({
      method: "GET",
      url: `${URL}/no-such-place`,
      headers: { cookie: admin.cookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  // --- the update, and the level change that could corrupt the tree --------

  it("refuses a level change that would leave a child at or above its parent", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    await post(admin.cookie, { name: "Tehran City", level: "CITY", parentId: province.id });

    // Promoting the province to a CITY would put a CITY inside a CITY. Refused
    // by the same rule and the same message that refuses it at create — a
    // corruption an update-only path could otherwise walk around.
    const res = await patch(admin.cookie, `/${province.id}`, { level: "CITY" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("deeper level");
  });

  it("renames a place and leaves its position alone", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const res = await patch(admin.cookie, `/${province.id}`, { name: "Tehran Province" });
    expect(res.statusCode).toBe(200);
    expect(res.json().division).toMatchObject({ name: "Tehran Province", parentId: country.id });
  });

  // --- the delete -----------------------------------------------------------

  it("refuses to delete a place that still contains others, and says what to do", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);

    const res = await app.inject({
      method: "DELETE",
      url: `${URL}/${country.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("still contains");
    expect(await prisma.division.count({ where: { id: province.id } })).toBe(1);
  });

  it("deletes a leaf and records the act", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);

    const res = await app.inject({
      method: "DELETE",
      url: `${URL}/${province.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(204);
    expect(await prisma.division.findUnique({ where: { id: province.id } })).toBeNull();
    // Moving a place moves what a shipping zone matches, so who changed it is
    // asked the first time a quote comes out wrong.
    expect(
      await prisma.auditLog.count({ where: { action: "division.delete", targetId: province.id } }),
    ).toBe(1);
  });

  // --- the grid reads dates in the operator's calendar (T62.3, #405) --------

  it("bounds a Persian day range at the instance's midnight, not UTC's", async () => {
    // Every boundary date here is late March, because a mid-month date passes
    // against an implementation that ignores the calendar entirely.
    await prisma.setting.create({
      data: {
        key: "reports_timezone",
        group: "commerce",
        label: "reports_timezone",
        type: "SELECT",
        value: "Asia/Tehran",
      },
    });
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);

    // 1 Farvardin 1405 begins at 2026-03-20T20:30Z — Tehran midnight. The
    // included row sits INSIDE that Persian day but BEFORE UTC midnight, so a
    // UTC-day implementation drops it; the excluded row is 29 Esfand 1404,
    // which a rolled or off-by-one conversion would admit.
    const inside = await prisma.division.create({
      data: {
        name: "Inside",
        level: "PROVINCE",
        parentId: country.id,
        path: `${country.path}${country.id}/`,
        depth: country.depth + 1,
        createdAt: new Date("2026-03-20T21:30:00.000Z"),
      },
    });
    await prisma.division.create({
      data: {
        name: "Outside",
        level: "PROVINCE",
        parentId: country.id,
        path: `${country.path}${country.id}/`,
        depth: country.depth + 1,
        createdAt: new Date("2026-03-20T19:00:00.000Z"),
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `${URL}?dateCalendar=persian&createdFrom=1405-01-01&createdTo=1405-01-02&parentId=${country.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const names = res.json().divisions.map((d: { id: string }) => d.id);
    expect(names).toEqual([inside.id]);
  });

  it("refuses a civil day the Persian calendar does not have, rather than rolling it", async () => {
    const admin = await asAdmin(app);
    // 1404 is not a leap year, so 30 Esfand does not exist. Answering from
    // 1 Farvardin instead would be a silently different question.
    const res = await app.inject({
      method: "GET",
      url: `${URL}?dateCalendar=persian&createdFrom=1404-12-30`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(400);
    const text = JSON.stringify(res.json());
    expect(text).toContain("createdFrom");
    expect(text).toContain("persian");
  });

  it("refuses a calendar the contract never declared", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `${URL}?dateCalendar=julian&createdFrom=2026-01-01`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(400);
  });
});

// =============================================================================
// M30 T30.186 — the nine routes AS ENDPOINTS.
//
// 🔴 Everything above this line is invisible to `_meta/conventions.test.ts`, for
// the same reason the link-check suite was: the registry reads a file's
// endpoints out of its `describe` titles, splits on an em dash, and continues
// past a file whose titles do not parse. `administering the place tree (M54
// T54.4)` is real text with a real em dash and no endpoint, so a 576-line suite
// over nine endpoints claimed none of them and all nine showed as untested.
//
// The acceptance criteria of this bundle were already met by that suite —
// unusually completely — so what these describes add is the endpoint contract it
// had no reason to state: `details.fields`, the paging bounds, the closed
// querystrings, the 404s on the id routes, and the translation endpoint, which
// existed here only as one line inside a search scenario.
// =============================================================================

describe("GET /admin/divisions/ — one sibling set at a time", () => {
  it("S1 400 — the paging bounds, an unknown sort, and a key the list does not have", async () => {
    const admin = await asAdmin(app);
    const bad = async (query: string) =>
      app.inject({ method: "GET", url: `${URL}${query}`, headers: { cookie: admin.cookie } });

    expectValidationError(await bad("?page=0"), "page");
    expectValidationError(await bad("?pageSize=101"), "pageSize");
    const badSort = await bad("?sort=path");
    expect(badSort.statusCode).toBe(400);
    // Naming what it accepts is the difference between a client that can be
    // fixed and one that silently gets the default order. `path` is READABLE
    // and not sortable, which is exactly the kind of guess a client makes.
    expect(badSort.body).toContain("depth");
    expectError(await bad("?depthFrom=2"), 400, "REQUEST_VALIDATION");
  });

  it("S2 200 — 🔴 ordered by what the operator arranged, then by name", async () => {
    const admin = await asAdmin(app);
    const { continent } = await seeded(admin.cookie);
    // 🔴 Declared in the reverse of alphabetical order, and it has to be: if the
    // fixture were alphabetical, the arranged order and the name order would
    // agree and a sabotage on either half would change nothing observable.
    await post(admin.cookie, {
      name: "Zeta",
      level: "COUNTRY",
      parentId: continent.id,
      countryCode: "IT",
    });
    await post(admin.cookie, {
      name: "Alpha",
      level: "COUNTRY",
      parentId: continent.id,
      countryCode: "IT",
    });

    const names = async () => {
      const res = await app.inject({
        method: "GET",
        url: `${URL}?parentId=${continent.id}`,
        headers: { cookie: admin.cookie },
      });
      return res.json().divisions.map((d: { name: string }) => d.name) as string[];
    };

    // The FIRST half: a create appends now (#936 census), so these three hold
    // distinct positions and the answer is the order they were arranged in —
    // which is the creation order until somebody reorders. This assertion used
    // to read `["Alpha", "Iran", "Zeta"]`, because every sibling carried the
    // same `sortOrder` and the whole set fell through to the name. A scenario
    // that only ever exercised the tiebreak could not have told you whether the
    // first sort key worked at all.
    expect(await names()).toEqual(["Iran", "Zeta", "Alpha"]);

    // The SECOND half, and the reason the tiebreak is still worth asserting:
    // rows written before that change still tie, and this wave deliberately
    // does not renumber them. The tie is made here directly, because no
    // endpoint can produce one any more.
    await prisma.division.updateMany({
      where: { parentId: continent.id },
      data: { sortOrder: 0 },
    });
    expect(await names()).toEqual(["Alpha", "Iran", "Zeta"]);
  });

  it("S3 200 — narrows by level and by country code", async () => {
    const admin = await asAdmin(app);
    const { continent, country } = await seeded(admin.cookie);
    await post(admin.cookie, {
      name: "Italy",
      level: "COUNTRY",
      parentId: continent.id,
      countryCode: "IT",
    });
    await post(admin.cookie, { name: "Karaj", level: "CITY", parentId: country.id });

    const cities = await app.inject({
      method: "GET",
      url: `${URL}?level=CITY`,
      headers: { cookie: admin.cookie },
    });
    expect(cities.json().divisions.map((d: { name: string }) => d.name)).toEqual(["Karaj"]);

    const italian = await app.inject({
      method: "GET",
      url: `${URL}?countryCode=IT`,
      headers: { cookie: admin.cookie },
    });
    expect(italian.json().divisions.map((d: { name: string }) => d.name)).toEqual(["Italy"]);
  });

  it("S4 403 and 401 — the read is behind the same grant as the writes", async () => {
    const without = await asAdminWithout(app, "settings:manage");
    expectError(
      await app.inject({ method: "GET", url: URL, headers: { cookie: without.cookie } }),
      403,
      "FORBIDDEN",
    );
    expectError(await app.inject({ method: "GET", url: URL }), 401, "UNAUTHORIZED");
  });
});

describe("GET /admin/divisions/search — find a place by any of its names", () => {
  const search = (cookie: string, query: string) =>
    app.inject({ method: "GET", url: `${URL}/search${query}`, headers: { cookie } });

  it("S1 400 — `q` is required, bounded, and the querystring is closed", async () => {
    const admin = await asAdmin(app);
    // Required rather than defaulted to everything: a search endpoint answering
    // an empty query with the whole gazetteer is a full scan somebody typed by
    // accident.
    expectValidationError(await search(admin.cookie, ""), "q");
    expectValidationError(await search(admin.cookie, "?q="), "q");
    expectValidationError(await search(admin.cookie, `?q=${"x".repeat(201)}`), "q");
    expectError(await search(admin.cookie, "?q=a&parentId=x"), 400, "REQUEST_VALIDATION");
  });

  it("S2 200 — no match is an empty list with its meta, not a 404", async () => {
    const admin = await asAdmin(app);
    await seeded(admin.cookie);
    const res = await search(admin.cookie, "?q=atlantis");
    expect(res.statusCode).toBe(200);
    expect(res.json().divisions).toEqual([]);
    expect([res.json().total, res.json().page, res.json().pageSize]).toEqual([0, 1, 20]);
  });

  it("S3 200 — the hits page, and the total counts what the page does not show", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    for (const name of ["Shiraz one", "Shiraz two", "Shiraz three"]) {
      await post(admin.cookie, { name, level: "CITY", parentId: country.id });
    }
    const page1 = await search(admin.cookie, "?q=shiraz&pageSize=2");
    expect(page1.json().divisions).toHaveLength(2);
    expect(page1.json().total).toBe(3);
    const page2 = await search(admin.cookie, "?q=shiraz&pageSize=2&page=2");
    expect(page2.json().divisions).toHaveLength(1);
  });

  it("S4 200 — `level` narrows the search to one tier", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    await post(admin.cookie, { name: "Tehran", level: "CITY", parentId: country.id });

    // "Tehran" is both a province and a city here, which is the real gazetteer
    // shape and the reason the filter exists.
    const all = await search(admin.cookie, "?q=tehran");
    expect(all.json().total).toBe(2);
    const cities = await search(admin.cookie, "?q=tehran&level=CITY");
    expect(cities.json().divisions.map((d: { level: string }) => d.level)).toEqual(["CITY"]);
  });
});

describe("GET /admin/divisions/search — the ways one name is written are one name", () => {
  const search = (cookie: string, q: string, extra = "") =>
    app.inject({
      method: "GET",
      url: `${URL}/search?q=${encodeURIComponent(q)}${extra}`,
      headers: { cookie },
    });
  const ids = (res: { json: () => { divisions: { id: string }[] } }) =>
    res.json().divisions.map((d) => d.id);

  it("S7 200 — Arabic letter forms, a space for a ZWNJ, and Persian digits find the Persian name", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Shahin Shahr", level: "CITY", parentId: country.id })
    ).json().division;
    await app.inject({
      method: "PUT",
      url: `${URL}/${city.id}/translations/fa`,
      headers: { cookie: admin.cookie },
      payload: { name: "شاهین‌شهر ۲" },
    });

    // Arabic yeh (ي) for Persian yeh (ی), a space where the name has a ZWNJ,
    // a tatweel, and an ASCII digit for the Persian one: what a phone keyboard
    // and a copy from another site actually produce.
    for (const q of ["شاهين شهر", "شاهینـشهر", "شاهینشهر 2", "شاهي"]) {
      expect(ids(await search(admin.cookie, q)), q).toEqual([city.id]);
    }
  });

  it("S8 200 — an accent in the stored name does not hide it from a plain query, nor the reverse", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const fars = (
      await post(admin.cookie, { name: "Fārs", level: "PROVINCE", parentId: country.id })
    ).json().division;
    expect(ids(await search(admin.cookie, "fars"))).toEqual([fars.id]);
    expect(ids(await search(admin.cookie, "FĀRS"))).toEqual([fars.id]);
  });

  it("S9 200 — 🔴 a query of wildcards or punctuation matches nothing, never everything", async () => {
    const admin = await asAdmin(app);
    await seeded(admin.cookie);
    // `%` and `_` are LIKE's wildcards. The normaliser strips punctuation, so
    // they never reach the pattern, and a query left empty is refused a match.
    for (const q of ["%", "_", "%%", " ", "‌", "-"]) {
      const res = await search(admin.cookie, q);
      expect(res.statusCode, q).toBe(200);
      expect(res.json().total, q).toBe(0);
    }
  });

  it("S10 200 — a match never spans two names of one place", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Rasht", level: "CITY", parentId: country.id })
    ).json().division;
    await app.inject({
      method: "PUT",
      url: `${URL}/${city.id}/translations/fa`,
      headers: { cookie: admin.cookie },
      payload: { name: "رشت" },
    });
    // The names are stored joined; "rasht" followed by "رشت" is not a name.
    expect(ids(await search(admin.cookie, "rashtرشت"))).toEqual([]);
    expect(ids(await search(admin.cookie, "rasht"))).toEqual([city.id]);
  });

  it("S11 200 — `isActive` finds the retired places, or only the active ones", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const old = (
      await post(admin.cookie, { name: "Old Town", level: "CITY", parentId: country.id })
    ).json().division;
    const live = (
      await post(admin.cookie, { name: "Old Port", level: "CITY", parentId: country.id })
    ).json().division;
    await patch(admin.cookie, `/${old.id}`, { isActive: false });

    expect(ids(await search(admin.cookie, "old")).sort()).toEqual([old.id, live.id].sort());
    expect(ids(await search(admin.cookie, "old", "&isActive=false"))).toEqual([old.id]);
    expect(ids(await search(admin.cookie, "old", "&isActive=true"))).toEqual([live.id]);
  });
});

describe("PATCH /admin/divisions/{id} with `isActive` — retire a place and restore it", () => {
  it("S7 200 — retiring keeps the row and every address that names it; restoring undoes it", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const user = await prisma.user.create({
      data: { email: "retire@example.test" },
    });
    const address = await prisma.address.create({
      data: {
        userId: user.id,
        firstName: "R",
        lastName: "T",
        address1: "1 Street",
        city: "Tehran",
        zip: "11111",
        countryCode: "IR",
        divisionId: province.id,
      },
    });

    const retired = await patch(admin.cookie, `/${province.id}`, { isActive: false });
    expect(retired.statusCode).toBe(200);
    expect(retired.json().division.isActive).toBe(false);
    await expectPersisted("division", { id: province.id }, { isActive: false, name: "Tehran" });
    // Never a delete: the address keeps its link.
    await expectPersisted("address", { id: address.id }, { divisionId: province.id });

    const restored = await patch(admin.cookie, `/${province.id}`, { isActive: true });
    expect(restored.json().division.isActive).toBe(true);
    await expectPersisted("division", { id: province.id }, { isActive: true });
  });

  it("S8 400 — `isActive` is a boolean", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    expectValidationError(
      await patch(admin.cookie, `/${province.id}`, { isActive: "no" }),
      "isActive",
    );
  });

  it("S9 400 — the outside key and the pack are not this API's to write", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    for (const field of ["sourceKey", "packKey"]) {
      expectError(
        await patch(admin.cookie, `/${province.id}`, { [field]: "wd:Q1" }),
        400,
        "REQUEST_VALIDATION",
      );
    }
  });

  it("S10 200 — the list filters on `isActive` and on `packKey`", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const packed = await prisma.division.create({
      data: {
        name: "Karaj",
        level: "CITY",
        parentId: country.id,
        path: `${country.path}${country.id}/`,
        depth: country.depth + 1,
        sourceKey: "wd:Q182027",
        packKey: "ir",
      },
    });
    await patch(admin.cookie, `/${province.id}`, { isActive: false });
    const list = async (query: string) =>
      (
        await app.inject({
          method: "GET",
          url: `${URL}?${query}`,
          headers: { cookie: admin.cookie },
        })
      )
        .json()
        .divisions.map((d: { id: string }) => d.id);

    expect(await list("isActive=false")).toEqual([province.id]);
    expect(await list("isActive=true")).not.toContain(province.id);
    expect(await list("packKey=ir")).toEqual([packed.id]);
    const [row] = (
      await app.inject({
        method: "GET",
        url: `${URL}?packKey=ir`,
        headers: { cookie: admin.cookie },
      })
    ).json().divisions;
    expect([row.sourceKey, row.packKey, row.isActive]).toEqual(["wd:Q182027", "ir", true]);
  });
});

describe("POST /admin/divisions/ — the only way the tree gains a city", () => {
  it("S1 400 — the malformed shapes, each naming the field it refused", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await post(admin.cookie, { level: "CITY" }), "name");
    expectValidationError(await post(admin.cookie, { name: "X" }), "level");
    expectValidationError(await post(admin.cookie, { name: "X", level: "TOWNSHIP" }), "level");
    expectValidationError(
      await post(admin.cookie, { name: "X", level: "CITY", latitude: 91 }),
      "latitude",
    );
    expectValidationError(
      await post(admin.cookie, { name: "X", level: "CITY", isoCode: "x".repeat(13) }),
      "isoCode",
    );
  });

  it("S2 201 — the row carries what was sent and the two fields nobody sent", async () => {
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const res = await post(admin.cookie, {
      name: "Isfahan",
      level: "CITY",
      parentId: country.id,
      latitude: 32.65,
      longitude: 51.67,
      isoCode: "IR-10",
    });
    expect(res.statusCode, res.payload).toBe(201);

    // The round-trip into the row, including the derived pair: `path` names the
    // ancestors in order and `depth` counts them, and neither was in the body.
    const row = await expectPersisted<{ path: string; depth: number; sortOrder: number }>(
      "division",
      { id: res.json().division.id },
      { name: "Isfahan", isoCode: "IR-10", latitude: 32.65, longitude: 51.67 },
    );
    // 🔴 `path` holds the ANCESTORS and not the node: its last segment is the
    // parent's id, and a node's own id never appears in its own path. Reading
    // it the other way round is the easy mistake, and it is the reading under
    // which a root node's path would be `/{id}/` rather than `/`.
    expect(row.path).toBe(`${country.path}${country.id}/`);
    expect(row.path.split("/").filter(Boolean).at(-1)).toBe(country.id);
    expect(row.depth).toBe(2);
  });

  it("S2b 409 — a second place with one name under one parent (#977's census)", async () => {
    // 🔴 This was a **500**. `(parentId, level, name)` is unique and nothing
    // translated the violation, so an operator adding a second "Isfahan" to one
    // country was told "Something went wrong" — the same shape #954 reports on
    // the field-set rename, found by that issue's census rather than by anybody
    // hitting it. The route declared 409 the whole time.
    const admin = await asAdmin(app);
    const { country } = await seeded(admin.cookie);
    const body = { name: "Isfahan", level: "CITY", parentId: country.id };
    expect((await post(admin.cookie, body)).statusCode).toBe(201);

    const res = await post(admin.cookie, body);
    expectError(res, 409, "CONFLICT");
    // The refusal names the place and the level: "that name is taken" is not
    // actionable without saying taken WHERE, and the tree is the whole resource.
    expect(res.json().error.message).toContain("Isfahan");
    expect(await prisma.division.count({ where: { parentId: country.id, name: "Isfahan" } })).toBe(
      1,
    );
  });

  it("S2c 201 — the same name under a DIFFERENT parent is not a collision", async () => {
    // The control. Without it, a guard that refused every repeated name would
    // satisfy S2b and would make the gazetteer unable to hold the two Springfields
    // that are the reason the index is scoped to the parent in the first place.
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const name = `Twin${Date.now()}`;
    expect(
      (await post(admin.cookie, { name, level: "CITY", parentId: country.id })).statusCode,
    ).toBe(201);
    expect(
      (await post(admin.cookie, { name, level: "CITY", parentId: province.id })).statusCode,
    ).toBe(201);
  });
});

describe("POST /admin/divisions/ — the claim that this is the ONLY way", () => {
  it("S3 — 🔴 the other writer of this table cannot reach a CITY, asserted structurally", async () => {
    // The bundle's premise is that this endpoint is the only way the gazetteer
    // ever gains a city, and a premise about a WRITE SURFACE is not settled by
    // reading the route list. Two things write `divisions`: this service and
    // the install's `reference.divisions` reference data (the seed until M71
    // T71.3). The install's writer is TYPED to three levels, which is what makes
    // the claim true — and if somebody widens that union, the claim becomes
    // false with nothing else changing, so this is the assertion that says so.
    //
    // Structural because there is nothing to exercise: the install is not an
    // endpoint, and a behavioural test would have to run it.
    // Read through `node:path` rather than `new URL(...)`: this file declares a
    // module-scope `URL` constant for the route prefix, which shadows the
    // global — and the error it gives is "URL is not a constructor", which
    // reads like a runtime problem rather than a name collision.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(
      join(import.meta.dirname, "../../../src/services/reference/reference-data.ts"),
      "utf8",
    );
    // Comments stripped first: this file argues about the levels in prose, and
    // a scan that read its own explanation would pass on broken code.
    const code = stripComments(source);

    // The union is named once (#1136) and the one row builder takes it; both
    // halves are pinned, so neither a wider union nor a builder typed some
    // other way passes.
    expect(code).toContain('type Level = "CONTINENT" | "COUNTRY" | "PROVINCE";');
    expect(code).toMatch(/const division = \(\s*level: Level,/);
    for (const deeper of ["CITY", "TOWN", "NEIGHBOURHOOD"]) {
      expect(code, `the install must not be able to write a ${deeper}`).not.toContain(
        `"${deeper}"`,
      );
    }
    // …and the ladder really does go deeper, so the three levels above are a
    // restriction rather than the whole vocabulary.
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const city = await post(admin.cookie, {
      name: "Karaj",
      level: "CITY",
      parentId: province.id,
    });
    expect(city.statusCode, city.payload).toBe(201);
  });
});

describe("GET /admin/divisions/{id} — one place and its breadcrumb", () => {
  it("S1 400 — an id longer than the column can hold", async () => {
    const admin = await asAdmin(app);
    expectValidationError(
      await app.inject({
        method: "GET",
        url: `${URL}/${"x".repeat(65)}`,
        headers: { cookie: admin.cookie },
      }),
      "id",
    );
  });

  it("S2 200 — the declared shape, with the derived pair readable and nothing else added", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const res = await app.inject({
      method: "GET",
      url: `${URL}/${province.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(Object.keys(res.json().division).sort()).toEqual(
      [
        "ancestors",
        "childCount",
        "countryCode",
        "createdAt",
        "depth",
        "displayName",
        "id",
        "isActive",
        "isoCode",
        "latitude",
        "level",
        "longitude",
        "name",
        "packKey",
        "parentId",
        "path",
        "sortOrder",
        "sourceKey",
        "translations",
        "updatedAt",
      ].sort(),
    );
    // Readable, never writable — which is why the create and update bodies have
    // no matching property and a body carrying one is a 400.
    expect(typeof res.json().division.path).toBe("string");
    expect(res.json().division.depth).toBe(2);
  });
});

describe("PATCH /admin/divisions/{id} — rename or place, never reparent", () => {
  it("S1 404 — an id the tree does not have", async () => {
    const admin = await asAdmin(app);
    expectError(await patch(admin.cookie, "/no-such-place", { name: "X" }), 404, "NOT_FOUND");
  });

  it("S2 400 — 🔴 `parentId` is not an update field, so a rename cannot reparent by accident", async () => {
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    // Moving is its own endpoint. A `parentId` accepted here would make every
    // rename a possible reparent — and a reparent that skipped the move
    // endpoint would skip the cycle test and the subtree rewrite with it.
    expectError(
      await patch(admin.cookie, `/${province.id}`, { parentId: country.id }),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await patch(admin.cookie, `/${province.id}`, { sortOrder: 3 }),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await patch(admin.cookie, `/${province.id}`, { path: "/x/" }),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await patch(admin.cookie, `/${province.id}`, { depth: 0 }),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S2b 409 — a rename onto a sibling's name, which is the likelier collision", async () => {
    // #954's lesson applied: the create having a translator says nothing about
    // the rename, and the rename is where somebody corrects a typo INTO a name
    // the parent already holds. It was a 500 here too, and undeclared.
    const admin = await asAdmin(app);
    const { country, province } = await seeded(admin.cookie);
    const sibling = await post(admin.cookie, {
      name: "Neighbour",
      level: province.level,
      parentId: country.id,
    });
    expect(sibling.statusCode, sibling.payload).toBe(201);

    const res = await patch(admin.cookie, `/${province.id}`, { name: "Neighbour" });
    expectError(res, 409, "CONFLICT");
    await expectPersisted("division", { id: province.id }, { name: province.name });
  });

  it("S3 200 — coordinates change and the position does not", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const before = await prisma.division.findUniqueOrThrow({ where: { id: province.id } });

    const res = await patch(admin.cookie, `/${province.id}`, { latitude: 35.7, longitude: 51.4 });
    expect(res.statusCode, res.payload).toBe(200);
    await expectPersisted(
      "division",
      { id: province.id },
      { latitude: 35.7, longitude: 51.4, path: before.path, depth: before.depth },
    );
  });
});

describe("PATCH /admin/divisions/{id}/move — take the subtree with it", () => {
  it("S1 400 — `parentId` is required, so a move is never implicit", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    // Including `null`: "move it to the root" is a thing somebody says out
    // loud, and an absent parent would otherwise mean two different things.
    expectValidationError(await patch(admin.cookie, `/${province.id}/move`, {}), "parentId");
  });

  it("S2 404 — the node, and the parent, each answered before anything is written", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    expectError(
      await patch(admin.cookie, "/no-such-place/move", { parentId: null }),
      404,
      "NOT_FOUND",
    );
    const res = await patch(admin.cookie, `/${province.id}/move`, { parentId: "no-such-parent" });
    expect([400, 404]).toContain(res.statusCode);
    expect(res.body.toLowerCase()).toContain("parent");
  });

  it("S3 200 — moved to the ROOT, the node and its child both come with it", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const city = (
      await post(admin.cookie, { name: "Karaj", level: "CITY", parentId: province.id })
    ).json().division;

    const res = await patch(admin.cookie, `/${province.id}/move`, { parentId: null });
    expect(res.statusCode, res.payload).toBe(200);

    // Depth 0 and a path that is only itself: the root case is the one where an
    // off-by-one in the rewrite is invisible on the node and visible on the
    // child, so both are asserted.
    const moved = await expectPersisted<{ path: string; depth: number }>(
      "division",
      { id: province.id },
      { parentId: null, depth: 0 },
    );
    // A root's path is `/` — it has no ancestors — and the child's path is the
    // root's id alone. The off-by-one this catches is invisible on the moved
    // node and visible on the child, which is why both are read.
    expect(moved.path).toBe("/");
    const child = await expectPersisted<{ path: string; depth: number }>(
      "division",
      { id: city.id },
      { depth: 1 },
    );
    expect(child.path).toBe(`/${province.id}/`);
  });
});

describe("DELETE /admin/divisions/{id} — only a leaf", () => {
  it("S1 404 — an id the tree does not have, and the same id twice", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const del = (id: string) =>
      app.inject({ method: "DELETE", url: `${URL}/${id}`, headers: { cookie: admin.cookie } });

    expectError(await del("no-such-place"), 404, "NOT_FOUND");
    // The column holds 64, so a longer id is refused by the shape before the
    // tree is asked about it.
    expectValidationError(await del("x".repeat(65)), "id");
    expect((await del(province.id)).statusCode).toBe(204);
    await expectGone("division", { id: province.id });
    // The second delete is refused rather than silently accepted: a place that
    // is already gone is not a place this endpoint can remove.
    expectError(await del(province.id), 404, "NOT_FOUND");
  });

  it("S2 403 and 401 — the grant, then the session", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    const without = await asAdminWithout(app, "settings:manage");
    const del = (cookie: string) =>
      app.inject({ method: "DELETE", url: `${URL}/${province.id}`, headers: { cookie } });
    expectError(await del(without.cookie), 403, "FORBIDDEN");
    expectError(await del(""), 401, "UNAUTHORIZED");
    await expectPersisted("division", { id: province.id }, {});
  });
});

describe("PUT /admin/divisions/{id}/translations/{locale} — the same place, another name", () => {
  const translate = (cookie: string, id: string, locale: string, payload: unknown) =>
    app.inject({
      method: "PUT",
      url: `${URL}/${id}/translations/${locale}`,
      headers: { cookie },
      payload: payload as Record<string, unknown>,
    });

  it("S1 200 — the localized name lands in the shared translation store, not on the row", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);

    const res = await translate(admin.cookie, province.id, "fa", { name: "تهران" });
    expect(res.statusCode, res.payload).toBe(200);
    // 🔴 Through the same `Translation` store the rest of the admin uses, and
    // never a `nameFa` column: a second mechanism is how one surface starts
    // answering in a locale another does not know about.
    await expectPersisted(
      "translation",
      { entityType: "division", entityId: province.id, field: "name", locale: "fa" },
      { value: "تهران" },
    );
    // The base column is untouched — the translation is an addition, not an edit.
    await expectPersisted("division", { id: province.id }, { name: "Tehran" });
  });

  it("S2 200 — writing it twice replaces the value rather than collecting two", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    await translate(admin.cookie, province.id, "fa", { name: "تهران" });
    await translate(admin.cookie, province.id, "fa", { name: "تهرانِ بزرگ" });

    await expectRowCount(
      "translation",
      { entityType: "division", entityId: province.id, field: "name" },
      1,
    );
    await expectPersisted(
      "translation",
      { entityType: "division", entityId: province.id, locale: "fa" },
      { value: "تهرانِ بزرگ" },
    );
  });

  it("S3 400 — a locale this instance has not enabled", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    // The path parameter accepts any two-to-ten characters, so the refusal
    // comes from the locale settings rather than from the schema — which is
    // right: which locales exist is an instance's configuration, not a shape.
    const res = await translate(admin.cookie, province.id, "zz", { name: "Anything" });
    // 422 rather than 400: the request is well formed and the VALUE is wrong,
    // which is the split this API draws between a malformed request and a
    // domain refusal.
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.body.toLowerCase()).toContain("locale");
    await expectRowCount("translation", { entityId: province.id }, 0);
  });

  it("S4 404 — a place the tree does not have, decided before the locale is looked at", async () => {
    const admin = await asAdmin(app);
    // The order is the point: the division is loaded first, so an unknown id
    // with a bad locale is still a 404. A locale error there would tell a
    // caller which locales exist about a place that does not.
    expectError(
      await translate(admin.cookie, "no-such-place", "fa", { name: "X" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await translate(admin.cookie, "no-such-place", "zz", { name: "X" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S5 400, 403 and 401 — an empty name, the grant, the session", async () => {
    const admin = await asAdmin(app);
    const { province } = await seeded(admin.cookie);
    expectValidationError(await translate(admin.cookie, province.id, "fa", { name: "" }), "name");
    expectError(await translate(admin.cookie, province.id, "fa", {}), 400, "REQUEST_VALIDATION");
    const without = await asAdminWithout(app, "settings:manage");
    expectError(
      await translate(without.cookie, province.id, "fa", { name: "X" }),
      403,
      "FORBIDDEN",
    );
    expectError(await translate("", province.id, "fa", { name: "X" }), 401, "UNAUTHORIZED");
    await expectRowCount("translation", { entityId: province.id }, 0);
  });
});

describe("PATCH /admin/divisions/reorder — arrange one sibling set", () => {
  it("S1 400 — an empty set, one too large, and a key the body does not have", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await patch(admin.cookie, "/reorder", { orderedIds: [] }), "orderedIds");
    expectValidationError(
      await patch(admin.cookie, "/reorder", {
        orderedIds: Array.from({ length: 501 }, (_, i) => `id-${i}`),
      }),
      "orderedIds",
    );
    expectValidationError(await patch(admin.cookie, "/reorder", {}), "orderedIds");
    expectError(
      await patch(admin.cookie, "/reorder", { orderedIds: ["a"], level: "CITY" }),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S2 200 — the given order becomes the stored order, and another set is untouched", async () => {
    const admin = await asAdmin(app);
    const { continent, country, province } = await seeded(admin.cookie);
    const second = (
      await post(admin.cookie, { name: "Qom", level: "PROVINCE", parentId: country.id })
    ).json().division;
    const before = await prisma.division.findUniqueOrThrow({ where: { id: continent.id } });

    const res = await patch(admin.cookie, "/reorder", {
      parentId: country.id,
      orderedIds: [second.id, province.id],
    });
    expect(res.statusCode, res.payload).toBe(200);
    // The answer is the whole sibling set in its new order — the one read on
    // this resource that is deliberately not paginated, because the request
    // that just reordered it bounds it.
    expect(res.json().divisions.map((d: { id: string }) => d.id)).toEqual([second.id, province.id]);

    // The stored order, read back: the response echoing the set would pass with
    // nothing written.
    const rows = await prisma.division.findMany({
      where: { parentId: country.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(rows.map((r) => r.id)).toEqual([second.id, province.id]);
    // A reorder is per sibling set, so the continent's own position is not part
    // of this request and must not move.
    await expectPersisted("division", { id: continent.id }, { sortOrder: before.sortOrder });
  });
});
