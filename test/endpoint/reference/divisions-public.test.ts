import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The place tree a storefront's address form reads (`/reference/divisions…`).
 *
 * Public and read-only. Two promises are what these tests hold it to:
 *
 * - **only what a customer may pick**: a retired place, and everything under
 *   it, is left out of all three reads, and of the provinces list;
 * - **in the customer's language**: names, ancestors included, as the
 *   provinces list serves them (F-227).
 */
const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");
const { plantDivisionTree, nameInPersian } = await import("../../helpers/division-tree.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");

let app: FastifyInstance;
let tree: Awaited<ReturnType<typeof plantDivisionTree>>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await prisma.setting.create({
    data: {
      key: "i18n_active_locales",
      group: "locales",
      label: "Active locales",
      type: "TEXT",
      value: JSON.stringify(["en", "fa"]),
    },
  });
  await bustLocaleConfig();
  tree = await plantDivisionTree();
});

const get = (url: string) => app.inject({ method: "GET", url });
const ids = (res: { json: () => { divisions: { id: string }[] } }) =>
  res.json().divisions.map((d) => d.id);
const retire = (id: string) => prisma.division.update({ where: { id }, data: { isActive: false } });

describe("GET /reference/divisions — the places inside a place", () => {
  it("S1 200 — a province's cities, in the operator's order, each saying whether to ask further", async () => {
    const res = await get(`/reference/divisions?parentId=${tree.tehranProvince.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(ids(res)).toEqual([tree.tehran.id, tree.shemiran.id]);
    const [tehran, shemiran] = res.json().divisions;
    expect(tehran).toMatchObject({ level: "CITY", name: "Tehran", hasChildren: true });
    expect(shemiran.hasChildren).toBe(false);
    expect(tehran.ancestors.map((a: { name: string }) => a.name)).toEqual([
      "Asia",
      "Iran",
      "Tehran",
    ]);
    expect([res.json().total, res.json().page]).toEqual([2, 1]);
  });

  it("S2 200 — 🔴 a retired place is left out, and a parent whose only child is retired has none", async () => {
    await retire(tree.tajrish.id);
    await retire(tree.shemiran.id);
    const cities = await get(`/reference/divisions?parentId=${tree.tehranProvince.id}`);
    expect(ids(cities)).toEqual([tree.tehran.id]);
    expect(cities.json().divisions[0].hasChildren).toBe(false);
  });

  it("S3 404 — a retired parent, a place under one, and an id the tree does not have", async () => {
    await retire(tree.tehranProvince.id);
    for (const parentId of [tree.tehranProvince.id, tree.tehran.id, "no-such-place"]) {
      expectError(await get(`/reference/divisions?parentId=${parentId}`), 404, "NOT_FOUND");
    }
  });

  it("S4 400 — `parentId` is required, and the querystring is closed", async () => {
    expectValidationError(await get("/reference/divisions"), "parentId");
    expectError(
      await get(`/reference/divisions?parentId=${tree.iran.id}&level=CITY`),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S5 200 — names, ancestors included, are in the request's language", async () => {
    await nameInPersian(tree.tehran.id, "تهران");
    await nameInPersian(tree.iran.id, "ایران");
    const res = await get(`/reference/divisions?parentId=${tree.tehranProvince.id}&locale=fa`);
    const [tehran, shemiran] = res.json().divisions;
    expect(tehran.name).toBe("تهران");
    // No Persian name: the base name stands, never a blank.
    expect(shemiran.name).toBe("Shemiran");
    expect(tehran.ancestors[1].name).toBe("ایران");
  });
});

describe("GET /reference/divisions/search — a customer types the start of their city", () => {
  it("S1 200 — inside a country, a name that starts with the query comes first", async () => {
    // The province and the city named Tehran both start with "teh": the
    // shallower first.
    const res = await get("/reference/divisions/search?q=teh&country=IR");
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual([tree.tehranProvince.id, tree.tehran.id]);
    const inside = await get("/reference/divisions/search?q=ran&country=IR&level=CITY");
    // Both cities contain "ran"; neither starts with it, so by name.
    expect(ids(inside)).toEqual([tree.shemiran.id, tree.tehran.id]);
  });

  it("S2 200 — the prefix match wins over the shallower place", async () => {
    const city = await prisma.division.create({
      data: {
        name: "Rasht",
        level: "CITY",
        parentId: tree.fars.id,
        path: `${tree.fars.path}${tree.fars.id}/`,
        depth: tree.fars.depth + 1,
      },
    });
    // A province named "Karasht" would sort first by depth; the city that
    // STARTS with the query is what a customer typing it means.
    await prisma.division.create({
      data: {
        name: "Karasht",
        level: "PROVINCE",
        parentId: tree.iran.id,
        path: `${tree.iran.path}${tree.iran.id}/`,
        depth: tree.iran.depth + 1,
      },
    });
    const res = await get("/reference/divisions/search?q=rasht&country=IR");
    expect(ids(res)[0]).toBe(city.id);
  });

  it("S3 200 — `within` scopes the search to one place, and another country's places never match", async () => {
    const res = await get(`/reference/divisions/search?q=t&within=${tree.tehranProvince.id}`);
    expect(ids(res)).toContain(tree.tajrish.id);
    expect(ids(res)).not.toContain(tree.tehranProvince.id);
    const italy = await get("/reference/divisions/search?q=teh&country=IT");
    expect(ids(italy)).toEqual([]);
  });

  it("S4 200 — a Persian query, with an Arabic yeh, finds the Persian name", async () => {
    await nameInPersian(tree.shemiran.id, "شمیران");
    const res = await get(
      `/reference/divisions/search?q=${encodeURIComponent("شمير")}&country=IR&locale=fa`,
    );
    expect(ids(res)).toEqual([tree.shemiran.id]);
    expect(res.json().divisions[0].name).toBe("شمیران");
  });

  it("S5 200 — 🔴 a retired place and everything under it are not found", async () => {
    await retire(tree.tehran.id);
    const res = await get("/reference/divisions/search?q=t&country=IR");
    expect(ids(res)).not.toContain(tree.tehran.id);
    expect(ids(res)).not.toContain(tree.tajrish.id);
  });

  it("S6 400 — a scope is required, and `within` must be inside `country`", async () => {
    const none = expectError(await get("/reference/divisions/search?q=teh"), 400);
    expect(none.key).toBe("geo.search_scope_required");
    const crossed = expectError(
      await get(`/reference/divisions/search?q=teh&country=IT&within=${tree.tehran.id}`),
      400,
    );
    expect(crossed.key).toBe("geo.within_outside_country");
    expectValidationError(await get("/reference/divisions/search?country=IR"), "q");
    expectValidationError(
      await get(`/reference/divisions/search?q=${"x".repeat(101)}&country=IR`),
      "q",
    );
  });

  it("S7 404 — a country the tree does not have, and a retired place to search within", async () => {
    expectError(await get("/reference/divisions/search?q=a&country=FR"), 404);
    await retire(tree.tehranProvince.id);
    expectError(
      await get(`/reference/divisions/search?q=a&within=${tree.tehranProvince.id}`),
      404,
      "NOT_FOUND",
    );
  });

  it("S8 200 — a query of punctuation matches nothing", async () => {
    const res = await get(`/reference/divisions/search?q=${encodeURIComponent("%")}&country=IR`);
    expect(res.json().total).toBe(0);
  });
});

describe("GET /reference/divisions/{id} — one place, to prefill an address form", () => {
  it("S1 200 — the place with its ancestors, in the request's language", async () => {
    await nameInPersian(tree.tehranProvince.id, "تهران");
    const res = await get(`/reference/divisions/${tree.tajrish.id}?locale=fa`);
    expect(res.statusCode).toBe(200);
    const division = res.json().division;
    expect(Object.keys(division).sort()).toEqual(
      ["ancestors", "hasChildren", "id", "isoCode", "level", "name"].sort(),
    );
    expect(division.ancestors.map((a: { level: string; name: string }) => a.name)).toEqual([
      "Asia",
      "Iran",
      "تهران",
      "Tehran",
    ]);
    expect(division.hasChildren).toBe(false);
  });

  it("S2 404 — a retired place, one under a retired place, and an unknown id", async () => {
    await retire(tree.tehran.id);
    for (const id of [tree.tehran.id, tree.tajrish.id, "no-such-place"]) {
      expectError(await get(`/reference/divisions/${id}`), 404, "NOT_FOUND");
    }
    expectValidationError(await get(`/reference/divisions/${"x".repeat(65)}`), "id");
  });
});

describe("GET /reference/countries/{code}/provinces — the first list of the form", () => {
  it("S1 200 — each province carries its place id, and a retired one is left out", async () => {
    await retire(tree.fars.id);
    const res = await get("/reference/countries/IR/provinces");
    expect(res.json().provinces).toEqual([
      { id: tree.tehranProvince.id, code: "IR-23", name: "Tehran" },
    ]);
  });
});
