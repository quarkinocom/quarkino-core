import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";

/**
 * Saved export column sets, endpoint by endpoint (M57 T57.7, T30.155).
 *
 * ## What is asserted HERE, and what is deliberately not
 *
 * The case this feature exists to get right is not on this surface at all. A
 * preset is a shorthand and never a permission (D57.7), and the only way to see
 * whether that holds is to CITE one on an export and watch the gate treat it
 * exactly as it treats a hand-typed list. `test/integration/export-presets.ts`
 * does that, as a comparison between two responses, and it is not repeated
 * here — two tests of one rule disagree the day the rule changes, and the one
 * that lives beside the citation path is the one that should win.
 *
 * What this file owes is the class matrix over the five CRUD routes: who is
 * refused, what a malformed request gets, what a missing thing answers, and the
 * bounds. Two of those matter more here than they usually do.
 *
 * **The 404s are a comparison, not a status code.** A preset is a list of which
 * columns another operator finds interesting, and confirming that such a list
 * exists is the disclosure. So somebody else's id and an id that never existed
 * are asserted byte for byte, on every route that takes one.
 *
 * **The response must not name the owner.** It is the one field on the row that
 * would turn a private record into a way to learn who else has one.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asGuest, asUser } = await import("../../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
});

/**
 * `catalog.prices` is the vehicle for every creation-time check, and the reason
 * is a property of the definition rather than a preference: it declares no
 * `dynamicColumns`, so its column set is knowable without a run and an unknown
 * key is refused at creation. On an exporter whose columns depend on the
 * filters that refusal cannot be made, and asserting it there would be
 * asserting the opposite rule.
 */
const EXPORTER = "catalog.prices";
const OTHER_EXPORTER = "seo.redirects";

/** Both reachable from `content:manage`, which is what makes the pair usable. */
const CAPABILITY = "content:manage" as const;

/** The exporter's own column keys, read from the catalogue rather than pinned. */
async function columnsOf(cookie: string, key: string): Promise<string[]> {
  const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });
  expect(res.statusCode).toBe(200);
  const item = res.json().exporters.find((e: { key: string }) => e.key === key) as
    { columns: { key: string }[] } | undefined;
  expect(item, `the premise: this operator can see ${key}`).toBeTruthy();
  return item!.columns.map((column) => column.key);
}

async function save(cookie: string, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/export-presets/",
    headers: { cookie },
    payload: body,
  });
}

/** A saved preset belonging to this operator, with the exporter's first two columns. */
async function preset(cookie: string, name: string, exporterKey = EXPORTER) {
  const keys = await columnsOf(cookie, exporterKey);
  const res = await save(cookie, { exporterKey, name, columnKeys: keys.slice(0, 2) });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return res.json().preset as { id: string; name: string; columnKeys: string[] };
}

/** An id shaped like a real one that has never been issued. */
const NEVER_ISSUED = "clnever00000000000000000";

describe("GET /admin/export-presets/ — this operator's own saved column sets", () => {
  it("lists their own, filtered by exporter and unfiltered", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    await preset(cookie, "Weekly prices", EXPORTER);
    await preset(cookie, "Redirect audit", OTHER_EXPORTER);

    const all = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie },
    });
    expect(all.statusCode).toBe(200);
    expect(
      all
        .json()
        .presets.map((p: { name: string }) => p.name)
        .sort(),
    ).toEqual(["Redirect audit", "Weekly prices"]);

    const filtered = await app.inject({
      method: "GET",
      url: `/admin/export-presets/?exporterKey=${EXPORTER}`,
      headers: { cookie },
    });
    expect(filtered.json().presets).toHaveLength(1);
    expect(filtered.json().presets[0].exporterKey).toBe(EXPORTER);
  });

  it("answers the empty set rather than a 404", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().presets).toEqual([]);
  });

  it("🔴 shows one operator nothing of another's, and says nothing about them", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    await preset(theirs.cookie, "Their private set");

    const res = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie: mine.cookie },
    });
    expect(res.json().presets).toEqual([]);
    // The premise: there IS a row to have leaked.
    expect(await prisma.exportColumnPreset.count()).toBe(1);
  });

  it("🔴 never names the owner, on any row", async () => {
    // The one field on this row that would turn a private record into a way to
    // learn who else has one. Two layers hold it: the renderer does not emit
    // it, and the response schema carries `additionalProperties: false`.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const saved = await preset(cookie, "Weekly prices");

    const list = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie },
    });
    const one = await app.inject({
      method: "GET",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
    });

    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id: saved.id } });
    expect(row.ownerId, "the premise: the row HAS an owner to leak").toBeTruthy();
    for (const res of [list, one]) {
      expect(res.body).not.toContain(row.ownerId);
      expect(res.body).not.toContain("ownerId");
      expect(res.body).not.toContain("owner_id");
    }
  });

  it("refuses an undeclared query parameter, and an empty exporter key", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    for (const query of ["?nonsense=1", "?exporterKey="]) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/export-presets/${query}`,
        headers: { cookie },
      });
      expectValidationError(res);
    }
  });

  it("🔴 is 404 for an exporter this operator may not run, identically to one that does not exist", async () => {
    // The catalogue answers by omission, and this surface must not confirm what
    // it withheld. `people.customers` is real and invisible to this operator;
    // the other key is not real at all. Compared byte for byte.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const invisible = await app.inject({
      method: "GET",
      url: "/admin/export-presets/?exporterKey=people.customers",
      headers: { cookie },
    });
    const unreal = await app.inject({
      method: "GET",
      url: "/admin/export-presets/?exporterKey=catalog.no_such_thing",
      headers: { cookie },
    });

    expect(invisible.statusCode).toBe(404);
    expect(unreal.statusCode).toBe(404);
    expect(invisible.body, "an exporter withheld must look like one that never was").toBe(
      unreal.body,
    );
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({ method: "GET", url: "/admin/export-presets/" });
    expect(asGuest().cookie).toBeUndefined();
    expect(guest.statusCode).toBe(401);

    const user = await asUser(app);
    const customer = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie: user.cookie },
    });
    expect(customer.statusCode).toBe(403);
  });
});

describe("POST /admin/export-presets/ — save a column set", () => {
  it("saves two different sets, and reads each back through its own route", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const keys = await columnsOf(cookie, EXPORTER);

    const one = await save(cookie, {
      exporterKey: EXPORTER,
      name: "Just the reference",
      columnKeys: [keys[0]!],
    });
    const several = await save(cookie, {
      exporterKey: EXPORTER,
      name: "Everything",
      columnKeys: keys,
    });
    expect(one.statusCode).toBe(201);
    expect(several.statusCode).toBe(201);

    // The round trip: what was written is what is read back, through a
    // different route and from the row itself.
    const read = await app.inject({
      method: "GET",
      url: `/admin/export-presets/${several.json().preset.id}`,
      headers: { cookie },
    });
    expect(read.json().preset.columnKeys).toEqual(keys);
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({
      where: { id: one.json().preset.id },
    });
    expect(row.columnKeys).toEqual([keys[0]]);
    expect(row.exporterKey).toBe(EXPORTER);
  });

  it("🔴 keeps a name with combining marks and RTL text byte for byte", async () => {
    // A name is free text an operator types, and this instance is bilingual.
    // Round-tripped through the row rather than only through the response,
    // because a normalising write would still echo what it was sent.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const keys = await columnsOf(cookie, EXPORTER);
    const NAME = "قیمت‌های هفتگی — Café ́ list";

    const res = await save(cookie, {
      exporterKey: EXPORTER,
      name: NAME,
      columnKeys: [keys[0]!],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().preset.name).toBe(NAME);
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({
      where: { id: res.json().preset.id },
    });
    expect(row.name).toBe(NAME);
  });

  it.each([
    ["no exporterKey", { name: "x", columnKeys: ["reference"] }],
    ["no name", { exporterKey: EXPORTER, columnKeys: ["reference"] }],
    ["no columnKeys", { exporterKey: EXPORTER, name: "x" }],
    [
      "a field the body does not declare",
      { exporterKey: EXPORTER, name: "x", columnKeys: ["reference"], ownerId: "someone" },
    ],
    ["an empty name", { exporterKey: EXPORTER, name: "", columnKeys: ["reference"] }],
    [
      "a name past the bound",
      { exporterKey: EXPORTER, name: "n".repeat(121), columnKeys: ["reference"] },
    ],
  ])("refuses %s, naming the field", async (_label, payload) => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await save(cookie, payload);
    expectValidationError(res);
  });

  it("🔴 refuses a whitespace-only name, which the schema's minLength cannot see", async () => {
    // `minLength: 1` is satisfied by a space. The service trims and refuses,
    // which is the check that actually decides — and the two are easy to
    // mistake for one another because both answer 400.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const keys = await columnsOf(cookie, EXPORTER);
    const res = await save(cookie, {
      exporterKey: EXPORTER,
      name: "   ",
      columnKeys: [keys[0]!],
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.exportColumnPreset.count(), "nothing was stored as an empty name").toBe(0);
  });

  it("refuses an empty column list, a duplicate key and a column this exporter lacks", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const keys = await columnsOf(cookie, EXPORTER);

    const empty = await save(cookie, { exporterKey: EXPORTER, name: "a", columnKeys: [] });
    const duplicate = await save(cookie, {
      exporterKey: EXPORTER,
      name: "b",
      columnKeys: [keys[0]!, keys[0]!],
    });
    const unknown = await save(cookie, {
      exporterKey: EXPORTER,
      name: "c",
      columnKeys: ["not_a_column_of_this_exporter"],
    });

    expect(empty.statusCode).toBe(400);
    expect(duplicate.statusCode).toBe(400);
    expect(unknown.statusCode).toBe(400);
    // The unknown column is NAMED, so the operator can fix it without guessing.
    expect(unknown.body).toContain("not_a_column_of_this_exporter");
    expect(await prisma.exportColumnPreset.count()).toBe(0);
  });

  it("refuses a column list past the declared bound", async () => {
    // Two bounds agree on 200 — `maxItems` on the schema and
    // `PRESET_COLUMNS_MAX` in the service — and the schema fires first. The
    // service's is not dead: it guards a caller that reaches `savePreset`
    // without the route, which is what the import path and the seed do.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await save(cookie, {
      exporterKey: EXPORTER,
      name: "Too many",
      columnKeys: Array.from({ length: 201 }, (_, i) => `c${i}`),
    });
    expectValidationError(res);
    expect(await prisma.exportColumnPreset.count()).toBe(0);
  });

  it("🔴 refuses the same name twice for one exporter, and allows it under another", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const mine = await columnsOf(cookie, EXPORTER);
    const other = await columnsOf(cookie, OTHER_EXPORTER);

    const first = await save(cookie, {
      exporterKey: EXPORTER,
      name: "Weekly",
      columnKeys: [mine[0]!],
    });
    expect(first.statusCode).toBe(201);

    const again = await save(cookie, {
      exporterKey: EXPORTER,
      name: "Weekly",
      columnKeys: [mine[1]!],
    });
    expectError(again, 409);

    // The constraint is (owner, exporter, name) — so the same word under a
    // different exporter is a different preset, not a collision.
    const elsewhere = await save(cookie, {
      exporterKey: OTHER_EXPORTER,
      name: "Weekly",
      columnKeys: [other[0]!],
    });
    expect(elsewhere.statusCode).toBe(201);

    // And a different owner's "Weekly" is theirs.
    const stranger = await asAdminWithCapability(app, [CAPABILITY]);
    const strangerKeys = await columnsOf(stranger.cookie, EXPORTER);
    const theirs = await save(stranger.cookie, {
      exporterKey: EXPORTER,
      name: "Weekly",
      columnKeys: [strangerKeys[0]!],
    });
    expect(theirs.statusCode).toBe(201);
  });

  it("🔴 is 404 for an exporter it may not run, identically to one that does not exist", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const invisible = await save(cookie, {
      exporterKey: "people.customers",
      name: "x",
      columnKeys: ["email"],
    });
    const unreal = await save(cookie, {
      exporterKey: "catalog.no_such_thing",
      name: "x",
      columnKeys: ["email"],
    });

    expect(invisible.statusCode).toBe(404);
    expect(unreal.body).toBe(invisible.body);
    expect(await prisma.exportColumnPreset.count()).toBe(0);
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({
      method: "POST",
      url: "/admin/export-presets/",
      payload: { exporterKey: EXPORTER, name: "x", columnKeys: ["reference"] },
    });
    expect(guest.statusCode).toBe(401);

    const user = await asUser(app);
    const customer = await app.inject({
      method: "POST",
      url: "/admin/export-presets/",
      headers: { cookie: user.cookie },
      payload: { exporterKey: EXPORTER, name: "x", columnKeys: ["reference"] },
    });
    expect(customer.statusCode).toBe(403);
  });
});

describe("GET /admin/export-presets/{id} — one saved column set", () => {
  it("returns the operator's own, with the columns in the order they were saved", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const saved = await preset(cookie, "Weekly prices");

    const res = await app.inject({
      method: "GET",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().preset).toMatchObject({
      id: saved.id,
      name: "Weekly prices",
      exporterKey: EXPORTER,
      columnKeys: saved.columnKeys,
    });
  });

  it("🔴 answers another operator's id exactly as it answers one that never existed", async () => {
    // Not merely "both 404". A later change adding a reason to one of them —
    // "that preset is not yours" — has to fail here, and only a comparison
    // catches it.
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const hidden = await preset(theirs.cookie, "Their set");

    const get = (id: string) =>
      app.inject({
        method: "GET",
        url: `/admin/export-presets/${id}`,
        headers: { cookie: mine.cookie },
      });

    const somebodyElses = await get(hidden.id);
    const neverWas = await get(NEVER_ISSUED);

    expect(somebodyElses.statusCode).toBe(404);
    expectError(somebodyElses, 404);
    expect(neverWas.body, "somebody else's must look like one that never was").toBe(
      somebodyElses.body,
    );
  });

  it("refuses an id past the declared bound", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/export-presets/${"x".repeat(65)}`,
      headers: { cookie },
    });
    expectValidationError(res);
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({ method: "GET", url: `/admin/export-presets/${NEVER_ISSUED}` });
    expect(guest.statusCode).toBe(401);
    const user = await asUser(app);
    const customer = await app.inject({
      method: "GET",
      url: `/admin/export-presets/${NEVER_ISSUED}`,
      headers: { cookie: user.cookie },
    });
    expect(customer.statusCode).toBe(403);
  });
});

describe("PATCH /admin/export-presets/{id} — rename it, or change what is in it", () => {
  it("renames, re-columns, and reads back what it wrote", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const keys = await columnsOf(cookie, EXPORTER);
    const saved = await preset(cookie, "Weekly prices");

    const renamed = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
      payload: { name: "Monthly prices" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().preset.name).toBe("Monthly prices");
    // The columns were not named, so they are unchanged rather than cleared.
    expect(renamed.json().preset.columnKeys).toEqual(saved.columnKeys);

    const recolumned = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
      payload: { columnKeys: keys.slice(0, 3) },
    });
    expect(recolumned.statusCode).toBe(200);

    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id: saved.id } });
    expect(row.name, "the rename survived the re-column").toBe("Monthly prices");
    expect(row.columnKeys).toEqual(keys.slice(0, 3));
  });

  it("refuses a body that changes nothing, and one naming a column the exporter lacks", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const saved = await preset(cookie, "Weekly prices");

    const empty = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
      payload: {},
    });
    expectValidationError(empty);

    const bogus = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
      payload: { columnKeys: ["not_a_column_of_this_exporter"] },
    });
    expect(bogus.statusCode).toBe(400);
    expect(bogus.body).toContain("not_a_column_of_this_exporter");

    // Neither attempt changed the row.
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id: saved.id } });
    expect(row.name).toBe("Weekly prices");
    expect(row.columnKeys).toEqual(saved.columnKeys);
  });

  it("🔴 refuses a rename onto a name this operator already uses for this exporter", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    await preset(cookie, "Weekly prices");
    const second = await preset(cookie, "Monthly prices");

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${second.id}`,
      headers: { cookie },
      payload: { name: "Weekly prices" },
    });
    expectError(res, 409);
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id: second.id } });
    expect(row.name, "the refused rename left the row alone").toBe("Monthly prices");
  });

  it("🔴 answers another operator's id exactly as it answers one that never existed", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const hidden = await preset(theirs.cookie, "Their set");

    const patch = (id: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/export-presets/${id}`,
        headers: { cookie: mine.cookie },
        payload: { name: "Mine now" },
      });

    const somebodyElses = await patch(hidden.id);
    const neverWas = await patch(NEVER_ISSUED);

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body).toBe(somebodyElses.body);
    // And the attempt did not reach the row.
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id: hidden.id } });
    expect(row.name).toBe("Their set");
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${NEVER_ISSUED}`,
      payload: { name: "x" },
    });
    expect(guest.statusCode).toBe(401);
    const user = await asUser(app);
    const customer = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${NEVER_ISSUED}`,
      headers: { cookie: user.cookie },
      payload: { name: "x" },
    });
    expect(customer.statusCode).toBe(403);
  });
});

describe("DELETE /admin/export-presets/{id} — forget a column set", () => {
  it("deletes it, and says 404 on the second attempt rather than 204", async () => {
    // Not idempotent, deliberately: a 204 for a preset that is not there would
    // be the same answer somebody else's id gets, and this route's 404 is what
    // makes "it was not yours" and "it is gone" the same statement.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const saved = await preset(cookie, "Weekly prices");

    const first = await app.inject({
      method: "DELETE",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
    });
    expect(first.statusCode).toBe(204);
    expect(first.body).toBe("");
    // The round trip: gone from the row, and gone from the list.
    expect(await prisma.exportColumnPreset.findUnique({ where: { id: saved.id } })).toBeNull();
    const listed = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie },
    });
    expect(listed.json().presets).toEqual([]);

    const again = await app.inject({
      method: "DELETE",
      url: `/admin/export-presets/${saved.id}`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(404);
  });

  it("🔴 answers another operator's id exactly as it answers one that never existed, and leaves it", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const hidden = await preset(theirs.cookie, "Their set");

    const remove = (id: string) =>
      app.inject({
        method: "DELETE",
        url: `/admin/export-presets/${id}`,
        headers: { cookie: mine.cookie },
      });

    const somebodyElses = await remove(hidden.id);
    const neverWas = await remove(NEVER_ISSUED);

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body).toBe(somebodyElses.body);
    expect(
      await prisma.exportColumnPreset.findUnique({ where: { id: hidden.id } }),
      "the row survived the attempt",
    ).not.toBeNull();
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({
      method: "DELETE",
      url: `/admin/export-presets/${NEVER_ISSUED}`,
    });
    expect(guest.statusCode).toBe(401);
    const user = await asUser(app);
    const customer = await app.inject({
      method: "DELETE",
      url: `/admin/export-presets/${NEVER_ISSUED}`,
      headers: { cookie: user.cookie },
    });
    expect(customer.statusCode).toBe(403);
  });
});
