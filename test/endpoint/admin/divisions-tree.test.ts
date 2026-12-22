import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.country.createMany({ data: [{ code: "IR", name: "Iran", isEu: false }] });
  cookie = (await asAdmin(app)).cookie;
});

const URL = "/admin/divisions";
const call = (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, payload?: object) =>
  app.inject({ method, url: `${URL}${path}`, headers: { cookie }, payload });
const make = async (payload: Record<string, unknown>) => {
  const res = await call("POST", "", payload);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().division as { id: string; path: string };
};

/** A country with two provinces, each with a city; the cities may share a name. */
async function twoProvinces(cityName = "Tabriz") {
  const country = await make({ name: "Iran", level: "COUNTRY", countryCode: "IR" });
  const a = await make({ name: "East", level: "PROVINCE", parentId: country.id });
  const b = await make({ name: "West", level: "PROVINCE", parentId: country.id });
  const cityA = await make({ name: cityName, level: "CITY", parentId: a.id });
  return { country, a, b, cityA };
}

describe("PATCH /admin/divisions/{id}/move — F-321: a name already taken at the new place", () => {
  it("🔴 F-321: moving under a parent that holds the same name at that level is a 409", async () => {
    const { b, cityA } = await twoProvinces();
    await make({ name: "Tabriz", level: "CITY", parentId: b.id });

    const res = await call("PATCH", `/${cityA.id}/move`, { parentId: b.id });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("geo.sibling_name_taken");
    expect(res.json().error.message).toContain("Tabriz");
    const still = await prisma.division.findUniqueOrThrow({ where: { id: cityA.id } });
    expect(still.parentId, "the refused move still moved the place").not.toBe(b.id);
  });
});

describe("PATCH /admin/divisions/reorder — F-322: a subset, and sets above 500", () => {
  it("🔴 F-322: the listed places take the given order and the rest follow in theirs", async () => {
    const country = await make({ name: "Iran", level: "COUNTRY", countryCode: "IR" });
    const ids: string[] = [];
    for (const name of ["A", "B", "C", "D"]) {
      ids.push((await make({ name, level: "PROVINCE", parentId: country.id })).id);
    }
    const [a, b, c, d] = ids as [string, string, string, string];
    const res = await call("PATCH", "/reorder", { parentId: country.id, orderedIds: [d, b] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().divisions.map((x: { id: string }) => x.id)).toEqual([d, b, a, c]);
    const stored = await prisma.division.findMany({
      where: { parentId: country.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(stored.map((r) => r.id)).toEqual([d, b, a, c]);
    expect(stored.map((r) => r.sortOrder)).toEqual([0, 1, 2, 3]);
  });

  it("🔴 F-322: a set of more than 500 places can be ordered", async () => {
    const country = await make({ name: "Iran", level: "COUNTRY", countryCode: "IR" });
    const prefix = `${country.path}${country.id}/`;
    await prisma.division.createMany({
      data: Array.from({ length: 520 }, (_, i) => ({
        name: `P${i}`,
        level: "PROVINCE" as const,
        parentId: country.id,
        path: prefix,
        depth: 1,
        sortOrder: i,
      })),
    });
    const last = await prisma.division.findFirstOrThrow({
      where: { parentId: country.id, name: "P519" },
    });
    const res = await call("PATCH", "/reorder", { parentId: country.id, orderedIds: [last.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().divisions).toHaveLength(520);
    expect(res.json().divisions[0].id).toBe(last.id);
  });

  it("still refuses a place of another set and a repeated place", async () => {
    const { country, a, b } = await twoProvinces();
    const stranger = await prisma.division.findFirstOrThrow({ where: { parentId: a.id } });
    const foreign = await call("PATCH", "/reorder", {
      parentId: country.id,
      orderedIds: [stranger.id],
    });
    expect(foreign.statusCode).toBe(400);
    const dupe = await call("PATCH", "/reorder", {
      parentId: country.id,
      orderedIds: [b.id, b.id],
    });
    expect(dupe.statusCode).toBe(400);
  });
});

describe("DELETE /admin/divisions/{id} — F-323 zones and F-325 translations", () => {
  it("🔴 F-323: a place a shipping zone names is not deleted, and the zone is named", async () => {
    const { cityA } = await twoProvinces();
    const zone = await prisma.shippingZone.create({
      data: { name: "Tabriz courier", countryCodes: ["IR"], divisionIds: [cityA.id] },
    });
    const res = await call("DELETE", `/${cityA.id}`);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("geo.named_by_shipping_zone");
    expect(res.json().error.message).toContain("Tabriz courier");
    expect(await prisma.division.count({ where: { id: cityA.id } })).toBe(1);
    const kept = await prisma.shippingZone.findUniqueOrThrow({ where: { id: zone.id } });
    expect(kept.divisionIds).toEqual([cityA.id]);
  });

  it("🔴 F-325: deleting a place deletes its translations", async () => {
    const { cityA } = await twoProvinces();
    const tr = await call("PUT", `/${cityA.id}/translations/fa`, { name: "تبریز" });
    expect(tr.statusCode, tr.body).toBe(200);
    expect(await prisma.translation.count({ where: { entityType: "division" } })).toBe(1);

    const res = await call("DELETE", `/${cityA.id}`);
    expect(res.statusCode, res.body).toBe(204);
    expect(
      await prisma.translation.count({ where: { entityType: "division", entityId: cityA.id } }),
      "a translation row of the deleted place is left behind",
    ).toBe(0);
  });
});

describe("PATCH /admin/divisions/{id}/move — F-324: the subtree is read under the tree lock", () => {
  it("🔴 F-324: a child added while the lock is held is moved with its parent", async () => {
    const { b, cityA } = await twoProvinces();
    let pending!: ReturnType<typeof call>;
    let added = "";
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('divisions:tree'))`;
        pending = call("PATCH", `/${cityA.id}/move`, { parentId: b.id });
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the move never came to wait for the tree lock").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
        // A neighbourhood is added under the city while the move is held back.
        const hood = await tx.division.create({
          data: {
            name: "Hood",
            level: "NEIGHBOURHOOD",
            parentId: cityA.id,
            path: `${cityA.path}${cityA.id}/`,
            depth: 3,
          },
        });
        added = hood.id;
      },
      { timeout: 10_000 },
    );
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
    const hood = await prisma.division.findUniqueOrThrow({ where: { id: added } });
    const moved = await prisma.division.findUniqueOrThrow({ where: { id: cityA.id } });
    expect(hood.path, "the child kept the path from before the move").toBe(
      `${moved.path}${moved.id}/`,
    );
  });

  it("🔴 F-324: a create waits for the same lock", async () => {
    const { a } = await twoProvinces();
    let pending!: ReturnType<typeof call>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('divisions:tree'))`;
        pending = call("POST", "", { name: "Marand", level: "CITY", parentId: a.id });
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the create never came to wait for the tree lock").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
      },
      { timeout: 10_000 },
    );
    expect((await pending).statusCode).toBe(201);
  });
});
