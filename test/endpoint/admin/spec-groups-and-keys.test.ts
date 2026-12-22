import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The contents of a spec template: groups, typed keys, their ordering and their
 * per-locale labels (M30 T30.36, issue #605).
 *
 * Ten endpoints of deeply nested resources, so the theme the issue names — a
 * child id belonging to somebody else's parent — is the one the whole file is
 * built around: every scoping test seeds TWO forms, because with one form the
 * wrong-parent case cannot be constructed at all, and asserts the victim row
 * survived, because a 404 returned after a write looks identical from outside.
 *
 * The three shapes that are not repaired here, each skipped with its issue:
 *
 *   · #902 — a SELECT's option set can be shrunk under stored values, and the
 *     entry can then no longer be saved (this bundle's AC2, which does not hold);
 *   · #903 — create takes its sortOrder from count(), and both reorders guard
 *     membership without completeness, so a subset or a duplicate is accepted;
 *   · #885 — the group and key deletes leave their ids in the entry's disable
 *     lists, which are String[] columns no cascade can reach.
 *
 * #913 — a machine key unique per GROUP, so one form could hold two keys with
 * one name — was repaired in W7.20, and S7/S8 below is now its scenario rather
 * than its record. #912 — a group PATCH answering `keys: []` whatever the group
 * holds — was repaired in W7.12, and S3 is the same.
 *
 * Rules that already have an owner are referenced, not restated:
 * `test/integration/spec-i18n.test.ts` owns the localized rendering and the
 * compare matrix, and `test/integration/field-sets.test.ts` owns the named-shape
 * contract a GROUP key's members come from.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { updateKeyBodySchema } = await import("../../../src/models/spec/spec.schemas.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

type Headers = Record<string, string | undefined>;
type Row = Record<string, unknown>;

const post = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const patch = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "PATCH", url, headers, payload });
const put = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "PUT", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });
const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });

/** An admin whose capability set cannot reach spec templates at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

interface Form {
  id: string;
  key: string;
  H: Headers;
}

async function makeForm(H: Headers, payload: Row = {}): Promise<Form> {
  const key = (payload.key as string) ?? `f-${unique()}`;
  const res = await post(H, "/admin/spec-forms", { key, name: "Technical data", ...payload });
  expect(res.statusCode, `form create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { id: res.json().form.id as string, key, H };
}

const groupsUrl = (f: Form) => `/admin/spec-forms/${f.id}/groups`;
const keysUrl = (f: Form, groupId: string) => `${groupsUrl(f)}/${groupId}/keys`;

async function makeGroup(f: Form, payload: Row = {}): Promise<Row & { id: string }> {
  const res = await post(f.H, groupsUrl(f), { name: "Main", ...payload });
  expect(res.statusCode, `group create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().group;
}

async function makeKey(f: Form, groupId: string, payload: Row = {}): Promise<Row & { id: string }> {
  const res = await post(f.H, keysUrl(f, groupId), {
    key: `k-${unique()}`.replace(/-/g, "_"),
    label: "A key",
    type: "TEXT",
    ...payload,
  });
  expect(res.statusCode, `key create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().key;
}

/**
 * A routable content type resolving `formKey`, plus one published entry of it.
 * `locale` is a parameter because the public sheet resolves the ENTRY per locale
 * with no fallback — `?locale=fa` 404s unless a Persian entry with that slug
 * exists, which is the half of AC4 the criterion's own example leaves out.
 */
async function attachedEntry(H: Headers, formKey: string, locale?: string) {
  const typeKey = `ph-${unique()}`;
  const type = (
    await post(H, "/admin/content-types", {
      key: typeKey,
      name: "Phone",
      kind: "COLLECTION",
      isRoutable: true,
    })
  ).json().contentType;
  expect(
    (await patch(H, `/admin/content-types/${type.id}`, { config: { specFormKey: formKey } }))
      .statusCode,
  ).toBe(200);
  const slug = `e-${unique()}`;
  const entry = (
    await post(H, "/admin/entries", {
      contentTypeId: type.id,
      title: "Phone one",
      slug,
      data: {},
      ...(locale ? { locale } : {}),
    })
  ).json().entry;
  expect((await post(H, `/admin/entries/${entry.id}/publish`, {})).statusCode).toBeLessThan(300);
  return { typeKey, typeId: type.id as string, entryId: entry.id as string, slug };
}

const publicSheet = (typeKey: string, slug: string, query = "") =>
  app.inject({ method: "GET", url: `/content/${typeKey}/${slug}/specs${query}` });

interface Sheet {
  formKey: string | null;
  groups: {
    name?: string;
    keys: { key: string; label?: string; unit?: string | null; value?: unknown }[];
  }[];
}

/**
 * The stored positions, ascending. Returned as pairs so a collision is visible
 * in the failure message: `[["a",0],["b",0]]` says which two share a slot, where
 * a bare list of ids would only say the order was surprising.
 */
async function sortOrders(model: "specGroup" | "specKey", where: Row): Promise<[string, number][]> {
  const args = {
    where: where as never,
    orderBy: { sortOrder: "asc" },
    select: { id: true, sortOrder: true },
  } as const;
  const rows =
    model === "specGroup"
      ? await prisma.specGroup.findMany(args)
      : await prisma.specKey.findMany(args);
  return rows.map((r) => [r.id, r.sortOrder]);
}

// ---------------------------------------------------------------------------

describe("POST /admin/spec-forms/{id}/groups — appending a section to a template", () => {
  it("S1/S2/S3/S4 stores what it was given, appends in order, and has no uniqueness at all", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    const first = await makeGroup(f, { name: "Main" });
    await expectPersisted(
      "specGroup",
      { id: first.id },
      {
        formId: f.id,
        name: "Main",
        description: null,
        sortOrder: 0,
        isActive: true,
      },
    );

    const second = await makeGroup(f, { name: "Extras", description: "The rest", isActive: false });
    await expectPersisted(
      "specGroup",
      { id: second.id },
      {
        name: "Extras",
        description: "The rest",
        sortOrder: 1,
        isActive: false,
      },
    );

    // A group has no machine key and no unique constraint — two sections may
    // share a name, and that is a template, not a mistake to catch.
    const twin = await makeGroup(f, { name: "Main" });
    expect(twin.id).not.toBe(first.id);
    await expectRowCount("specGroup", { formId: f.id, name: "Main" }, 2);
  });

  it("S5 refuses a missing name, an empty one and an undeclared property", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    expectValidationError(await post(H, groupsUrl(f), {}), "name");
    expectValidationError(await post(H, groupsUrl(f), { name: "" }), "name");
    expectValidationError(await post(H, groupsUrl(f), { name: "X", sortOrder: 3 }), "sortOrder");
    await expectRowCount("specGroup", { formId: f.id }, 0);
  });

  it("S2/S6 reaches the public sheet once it has a key — an empty section is pruned", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const main = await makeGroup(f, { name: "Main" });
    await makeKey(f, main.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const { typeKey, slug } = await attachedEntry(H, f.key);

    const before = await publicSheet(typeKey, slug);
    expect(before.statusCode).toBe(200);
    expect((before.json() as Sheet).groups.map((g) => g.name)).toEqual(["Main"]);

    const extras = await makeGroup(f, { name: "Extras" });
    const retired = await makeGroup(f, { name: "Retired", isActive: false });
    await makeKey(f, retired.id, { key: "hidden", label: "Hidden", type: "TEXT" });

    // `getSpecSheetForEntry` pushes a group only `if (keys.length > 0)`, so a
    // heading with no keys is pruned rather than rendered empty.
    const empty = await publicSheet(typeKey, slug);
    expect((empty.json() as Sheet).groups.map((g) => g.name)).toEqual(["Main"]);

    await makeKey(f, extras.id, { key: "weight", label: "Weight", type: "NUMBER" });
    const after = await publicSheet(typeKey, slug);
    // The cache is keyed by the FORM, so any group or key write invalidates the
    // whole assembled tree: the section is there on the very next read.
    expect((after.json() as Sheet).groups.map((g) => g.name)).toEqual(["Main", "Extras"]);
    expect((after.json() as Sheet).groups[1]?.keys.map((k) => k.key)).toEqual(["weight"]);
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it("S7 a create after a delete does not reuse a live sortOrder (#903)", async () => {
    // createGroup used to take `sortOrder` from prisma.specGroup.count(), so
    // with groups at 0,1,2 deleting the middle left 0 and 2 and the next create
    // was handed 2 as well. Two groups then shared a position and their order
    // was whatever the database returned for a tie. `max + 1` is the whole fix,
    // and this is the only shape that tells the two apart — before a delete they
    // agree on every input.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const a = await makeGroup(f, { name: "A" });
    const b = await makeGroup(f, { name: "B" });
    const c = await makeGroup(f, { name: "C" });
    expect((await del(H, `${groupsUrl(f)}/${b.id}`)).statusCode).toBe(204);

    const d = await makeGroup(f, { name: "D" });
    const orders = await sortOrders("specGroup", { formId: f.id });
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
    expect(orders.find((pair) => pair[0] === d.id)?.[1]).toBe(3);
    expect([a.id, c.id]).toHaveLength(2);
  });

  it("S7b 🔴 six parallel creates produce six positions (#903 AC4)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    // Measured before the repair: `[0,0,0,0,4,5]`. `max + 1` alone does not fix
    // it — read-then-write is a check-then-act, and every aggregate that runs
    // before the first insert commits sees the same maximum. The scope is
    // serialised with `pg_advisory_xact_lock` inside the create's transaction.
    //
    // A unique index on `(formId, sortOrder)` was the alternative and is worse
    // here: it would refuse the total reorder, which renumbers row by row and
    // collides with itself half way through, and it cannot be added over the
    // rows that already tie.
    const made = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => post(H, groupsUrl(f), { name: `G${n}` })),
    );
    expect(made.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201, 201]);

    const orders = await sortOrders("specGroup", { formId: f.id });
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(6);
  });

  it("S8/S9/S10/S11 is closed to everyone but a spec admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    expectError(await post(H, `/admin/spec-forms/${MISSING}/groups`, { name: "X" }), 404);
    expectError(await post({}, groupsUrl(f), { name: "X" }), 401);
    expectError(await post(GARBAGE, groupsUrl(f), { name: "X" }), 401);
    expectError(await post(await otherAdmin(), groupsUrl(f), { name: "X" }), 403);
    await expectRowCount("specGroup", { formId: f.id }, 0);

    expectNoPii((await post(H, groupsUrl(f), { name: "X" })).json());
  });
});

describe("PATCH /admin/spec-forms/{id}/groups/{groupId} — renaming and retiring a section", () => {
  it("S1/S2/S8 writes only what it was sent", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main", description: "First" });

    expect((await patch(H, `${groupsUrl(f)}/${g.id}`, { name: "Renamed" })).statusCode).toBe(200);
    await expectPersisted(
      "specGroup",
      { id: g.id },
      {
        name: "Renamed",
        description: "First",
        sortOrder: 0,
        isActive: true,
      },
    );

    expect((await patch(H, `${groupsUrl(f)}/${g.id}`, { description: null })).statusCode).toBe(200);
    await expectPersisted("specGroup", { id: g.id }, { name: "Renamed", description: null });

    // `{}` names nothing to write, and is refused since #1058 — asserted with
    // the row, so the refusal is also shown to have written nothing.
    expect((await patch(H, `${groupsUrl(f)}/${g.id}`, {})).statusCode).toBe(400);
    await expectPersisted("specGroup", { id: g.id }, { name: "Renamed", description: null });
  });

  it("S3 answers with the group's real keys — a rename is not a delete (#912)", async () => {
    // 🔴 `updateSpecGroupForAdmin` used to map the bare updated row with
    // `{ keys: [] }` — correct in the CREATE one function above, where a group
    // genuinely has none, and a lie here. `keys` is in
    // `specGroupSchema.required`, so the body did not omit them: it positively
    // asserted the group was empty, and a client merging the 200 into its store
    // to apply an optimistic rename emptied the group in its own view.
    //
    // THREE keys, not none and not one. An empty group passes either way — the
    // old body and the new one are both `[]` — so a fixture without keys is a
    // fixture that cannot tell the repair from the defect. Three also catches
    // the next mistake after this one: a re-read that loses the ORDER.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f);
    await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    await makeKey(f, g.id, { key: "cpu", label: "CPU", type: "TEXT" });
    await makeKey(f, g.id, { key: "gpu", label: "GPU", type: "TEXT" });

    const res = await patch(H, `${groupsUrl(f)}/${g.id}`, { name: "Renamed" });
    expect(res.statusCode).toBe(200);

    const body = res.json().group as { name: string; keys: { key: string }[] };
    expect(body.name, "the rename itself still lands").toBe("Renamed");
    expect(
      body.keys.map((k) => k.key),
      "in the group's own order",
    ).toEqual(["ram", "cpu", "gpu"]);

    // And the body agrees with the read beside it, which is the property the
    // client was relying on when it merged.
    await expectRowCount("specKey", { groupId: g.id }, 3);
    const detail = await get(H, `/admin/spec-forms/${f.id}`);
    expect(detail.json().form.groups[0].keys.map((k: { key: string }) => k.key)).toEqual([
      "ram",
      "cpu",
      "gpu",
    ]);
  });

  it("S4 retires the section reversibly — the sheet loses it, every value survives", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const { typeKey, slug, entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [ram.id]: 8 } })).statusCode,
    ).toBe(200);

    expect((await patch(H, `${groupsUrl(f)}/${g.id}`, { isActive: false })).statusCode).toBe(200);
    expect((await publicSheet(typeKey, slug)).json().groups).toEqual([]);
    await expectPersisted("specValue", { specKeyId: ram.id }, { value: 8 });

    expect((await patch(H, `${groupsUrl(f)}/${g.id}`, { isActive: true })).statusCode).toBe(200);
    const back = (await publicSheet(typeKey, slug)).json() as Sheet;
    expect(back.groups.map((x) => x.name)).toEqual(["Main"]);
    expect(back.groups[0]?.keys[0]).toMatchObject({ key: "ram", value: 8 });
  });

  it("S5 refuses an empty name and an undeclared property", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });

    expectValidationError(await patch(H, `${groupsUrl(f)}/${g.id}`, { name: "" }), "name");
    expectValidationError(await patch(H, `${groupsUrl(f)}/${g.id}`, { sortOrder: 9 }), "sortOrder");
    await expectPersisted("specGroup", { id: g.id }, { name: "Main", sortOrder: 0 });
  });

  it("S6/S7 🔴 AC1 — a group of ANOTHER form is a 404, and that group is untouched", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const mine = await makeForm(H);
    const theirs = await makeForm(H);
    const victim = await makeGroup(theirs, { name: "Theirs" });

    expectError(await patch(H, `${groupsUrl(mine)}/${victim.id}`, { name: "Stolen" }), 404);
    await expectPersisted("specGroup", { id: victim.id }, { formId: theirs.id, name: "Theirs" });

    expectError(await patch(H, `${groupsUrl(mine)}/${MISSING}`, { name: "X" }), 404);
    expectError(
      await patch(H, `/admin/spec-forms/${MISSING}/groups/${victim.id}`, { name: "X" }),
      404,
    );
    await expectPersisted("specGroup", { id: victim.id }, { name: "Theirs" });
  });

  it("S9/S10/S11 is closed to everyone but a spec admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const url = `${groupsUrl(f)}/${g.id}`;

    expectError(await patch({}, url, { name: "X" }), 401);
    expectError(await patch(GARBAGE, url, { name: "X" }), 401);
    expectError(await patch(await otherAdmin(), url, { name: "X" }), 403);
    await expectPersisted("specGroup", { id: g.id }, { name: "Main" });

    expectNoPii((await patch(H, url, { name: "Fine" })).json());
  });
});

describe("DELETE /admin/spec-forms/{id}/groups/{groupId} — the cascade, and the ids it leaves behind", () => {
  it("S1/S2/S3 takes its keys and their values, and nothing else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const doomed = await makeGroup(f, { name: "Doomed" });
    const keeper = await makeGroup(f, { name: "Keeper" });
    const ram = await makeKey(f, doomed.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const cpu = await makeKey(f, keeper.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { typeKey, slug, entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [ram.id]: 8, [cpu.id]: "i7" } }))
        .statusCode,
    ).toBe(200);
    const before = await publicSheet(typeKey, slug);
    expect((before.json() as Sheet).groups.map((g) => g.name)).toEqual(["Doomed", "Keeper"]);

    expect((await del(H, `${groupsUrl(f)}/${doomed.id}`)).statusCode).toBe(204);

    await expectGone("specGroup", { id: doomed.id });
    await expectGone("specKey", { id: ram.id });
    await expectGone("specValue", { specKeyId: ram.id });
    // The sibling's whole branch survives — a cascade one level too wide would
    // take it and the 204 would look identical.
    await expectPersisted("specKey", { id: cpu.id }, { groupId: keeper.id });
    await expectPersisted("specValue", { specKeyId: cpu.id }, { value: "i7" });

    const after = await publicSheet(typeKey, slug);
    expect((after.json() as Sheet).groups.map((g) => g.name)).toEqual(["Keeper"]);
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it("S4/S5 🔴 AC1 — a group of ANOTHER form is a 404 and survives, and so does a second delete", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const mine = await makeForm(H);
    const theirs = await makeForm(H);
    const victim = await makeGroup(theirs, { name: "Theirs" });
    const victimKey = await makeKey(theirs, victim.id, {
      key: "ram",
      label: "RAM",
      type: "NUMBER",
    });

    expectError(await del(H, `${groupsUrl(mine)}/${victim.id}`), 404);
    await expectPersisted("specGroup", { id: victim.id }, { formId: theirs.id });
    await expectPersisted("specKey", { id: victimKey.id }, { groupId: victim.id });

    const g = await makeGroup(mine, { name: "Mine" });
    expect((await del(H, `${groupsUrl(mine)}/${g.id}`)).statusCode).toBe(204);
    expectError(await del(H, `${groupsUrl(mine)}/${g.id}`), 404);
    expectError(await del(H, `${groupsUrl(mine)}/${MISSING}`), 404);
    expectError(await del(H, `/admin/spec-forms/${MISSING}/groups/${victim.id}`), 404);
  });

  it("S6 🔴 #885 — a deleted group does not survive in an entry's disabledGroupIds", async () => {
    // EntrySpec.disabledGroupIds is a String[] with no relation, so no cascade
    // can reach inside it — the delete prunes it explicitly, in the same
    // transaction, so there is no window where one has happened and the other
    // has not. GET /admin/entries/{id}/specs then hands the client an id
    // that PUT of that same body refuses with a 400 — an admin who opens the
    // spec tab and presses save without touching anything cannot save.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const keep = await makeGroup(f, { name: "Keep" });
    const doomed = await makeGroup(f, { name: "Doomed" });
    await makeKey(f, keep.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { disabledGroupIds: [doomed.id] }))
        .statusCode,
    ).toBe(200);

    expect((await del(H, `${groupsUrl(f)}/${doomed.id}`)).statusCode).toBe(204);

    const view = await get(H, `/admin/entries/${entryId}/specs`);
    expect(view.json().disabledGroupIds, "the deleted group is still listed").not.toContain(
      doomed.id,
    );
    const replay = await put(H, `/admin/entries/${entryId}/specs`, {
      values: view.json().values,
      disabledGroupIds: view.json().disabledGroupIds,
      disabledKeyIds: view.json().disabledKeyIds,
    });
    expect(replay.statusCode, "the spec read must return a body its own write accepts").toBe(200);
  });

  it("S6b 🔴 deleting a group prunes its KEYS from disabledKeyIds too (#885)", async () => {
    // Two lists, and a group delete reaches both. An entry may have turned off
    // one key of a group somebody later deleted whole — pruning only
    // `disabledGroupIds` leaves that key id behind and the round trip is still
    // broken, with the obvious half of the repair in place.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const doomed = await makeGroup(f, { name: "Doomed" });
    const keep = await makeGroup(f, { name: "Keep" });
    const insideDoomed = await makeKey(f, doomed.id, { key: "ram", label: "RAM", type: "NUMBER" });
    await makeKey(f, keep.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { disabledKeyIds: [insideDoomed.id] }))
        .statusCode,
    ).toBe(200);

    expect((await del(H, `${groupsUrl(f)}/${doomed.id}`)).statusCode).toBe(204);

    const view = await get(H, `/admin/entries/${entryId}/specs`);
    expect(view.json().disabledKeyIds, "a key of the deleted group is still listed").not.toContain(
      insideDoomed.id,
    );
    const replay = await put(H, `/admin/entries/${entryId}/specs`, {
      values: view.json().values,
      disabledGroupIds: view.json().disabledGroupIds,
      disabledKeyIds: view.json().disabledKeyIds,
    });
    expect(replay.statusCode).toBe(200);
  });

  it("S7/S8 is closed to everyone but a spec admin", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const url = `${groupsUrl(f)}/${g.id}`;

    expectError(await del({}, url), 401);
    expectError(await del(GARBAGE, url), 401);
    expectError(await del(await otherAdmin(), url), 403);
    await expectPersisted("specGroup", { id: g.id }, { name: "Main" });
  });
});

describe("POST /admin/spec-forms/{id}/groups/{groupId}/keys — a typed key in a section", () => {
  it("S1/S2 stores the type's own fields and reaches the public sheet", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });

    const ram = await makeKey(f, g.id, {
      key: "ram",
      label: "RAM",
      type: "NUMBER",
      unit: "GB",
      config: { min: 1, max: 64, required: true },
    });
    await expectPersisted(
      "specKey",
      { id: ram.id },
      {
        groupId: g.id,
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
        sortOrder: 0,
        isActive: true,
      },
    );
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: ram.id } })).config).toEqual({
      min: 1,
      max: 64,
      required: true,
    });

    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue", "red"],
    });
    // Deduped, order preserved.
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: colour.id } })).options).toEqual([
      "red",
      "blue",
    ]);
    expect(colour.sortOrder).toBe(1);

    const { typeKey, slug } = await attachedEntry(H, f.key);
    const sheet = (await publicSheet(typeKey, slug)).json() as Sheet;
    expect(sheet.groups[0]?.keys.map((k) => k.key)).toEqual(["ram", "colour"]);
  });

  it("S3 takes a GROUP key's members from a named field set", async () => {
    // The set's own contract — identical validation across surfaces, a refused
    // member type, a member that gains or loses values — is owned by
    // test/integration/field-sets.test.ts (M58 T58.4). This asserts only that
    // the spec surface can create one at all.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const setKey = `addr_${unique()}`;
    const created = await post(H, "/admin/field-sets", {
      key: setKey,
      name: "Address",
      members: [
        { key: "street", label: "Street", type: "text", required: true },
        { key: "city", label: "City", type: "text" },
      ],
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);

    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const res = await post(H, keysUrl(f, g.id), {
      key: "billing",
      label: "Billing",
      type: "GROUP",
      fieldSetKey: setKey,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const row = await prisma.specKey.findFirstOrThrow({ where: { id: res.json().key.id } });
    expect(row.fieldSetKey).toBe(setKey);
    expect((row.config as { subFields?: { key: string }[] }).subFields?.map((m) => m.key)).toEqual([
      "street",
      "city",
    ]);
  });

  it("S4/S5/S6 rejects what the schema forbids and silently blanks what the type ignores", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const url = keysUrl(f, g.id);

    // A service refusal: BAD_REQUEST, and deliberately NOT the REQUEST_VALIDATION
    // envelope — there are no details.fields, because no schema rejected it.
    const empty = await post(H, url, { key: "c", label: "C", type: "SELECT", options: [] });
    const envelope = expectError(empty, 400, "BAD_REQUEST");
    expect(envelope.details?.fields).toBeUndefined();

    expectValidationError(await post(H, url, { key: "Ram Size", label: "R", type: "TEXT" }), "key");
    expectValidationError(await post(H, url, { key: "ram", label: "R" }), "type");
    expectValidationError(await post(H, url, { key: "ram", label: "R", type: "COLOUR" }), "type");
    await expectRowCount("specKey", { groupId: g.id }, 0);

    // Accepted and dropped: `unit` lives only on NUMBER and `options` only on
    // SELECT/MULTISELECT. The request succeeds and the values are not there.
    const note = await makeKey(f, g.id, {
      key: "note",
      label: "Note",
      type: "TEXT",
      unit: "GB",
      options: ["a", "b"],
    });
    await expectPersisted("specKey", { id: note.id }, { unit: null });
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: note.id } })).options).toEqual([]);
  });

  it("S7/S8 is unique per FORM — the second is a 409 wherever it is put (#913)", async () => {
    // issue #913
    // 🔴 The cousin used to be a 201: the 409 was re-thrown from
    // @@unique([groupId, key]) and inherited that scope, so one form held two
    // keys called "ram" and the flat /admin/field-metadata/spec/{key} surface
    // reported two fields under one key — a list an admin form renderer is
    // built from, in which the two are indistinguishable. §6.10 took option A:
    // the key is unique where the contract is flat.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const one = await makeGroup(f, { name: "One" });
    const two = await makeGroup(f, { name: "Two" });
    const first = await makeKey(f, one.id, { key: "ram", label: "RAM one", type: "NUMBER" });

    const dup = await post(H, keysUrl(f, one.id), { key: "ram", label: "RAM2", type: "NUMBER" });
    expectError(dup, 409, "CONFLICT");
    await expectPersisted("specKey", { id: first.id }, { label: "RAM one" });
    await expectRowCount("specKey", { groupId: one.id }, 1);

    const cousin = await post(H, keysUrl(f, two.id), {
      key: "ram",
      label: "RAM two",
      type: "NUMBER",
    });
    expectError(cousin, 409, "CONFLICT");
    await expectRowCount("specKey", { key: "ram", formId: f.id }, 1);

    // The scope moved out one level; it did not become global. A second FORM
    // may still call a key "ram" — and this is the half that fails if somebody
    // "fixes" the constraint by making the key globally unique.
    const other = await makeForm(H);
    const otherGroup = await makeGroup(other, { name: "One" });
    const elsewhere = await post(H, keysUrl(other, otherGroup.id), {
      key: "ram",
      label: "RAM elsewhere",
      type: "NUMBER",
    });
    expect(elsewhere.statusCode, "another form is its own namespace").toBe(201);

    // And the contract this was all for: the flat surface answers with one
    // field per key. Read through the endpoint, because the flattening is what
    // #913 is about — a document assembled group by group cannot show it.
    const document = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/spec/${f.key}`,
      headers: H,
    });
    expect(document.statusCode).toBe(200);
    const keys = (document.json().fields as { key: string }[]).map((field) => field.key);
    expect(keys).toEqual([...new Set(keys)]);
    expect(keys.filter((key) => key === "ram")).toHaveLength(1);
  });

  it("S9 a key created after a delete does not reuse a live sortOrder (#903)", async () => {
    // createKey took `sortOrder` from prisma.specKey.count(), exactly as
    // createGroup did, and collided the same way. One level down, one scope
    // narrower: a key's siblings are its GROUP's keys, not its form's.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    await makeKey(f, g.id, { key: "a", label: "A", type: "TEXT" });
    const b = await makeKey(f, g.id, { key: "b", label: "B", type: "TEXT" });
    await makeKey(f, g.id, { key: "c", label: "C", type: "TEXT" });
    expect((await del(H, `${keysUrl(f, g.id)}/${b.id}`)).statusCode).toBe(204);

    await makeKey(f, g.id, { key: "d", label: "D", type: "TEXT" });
    const orders = await sortOrders("specKey", { groupId: g.id });
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
  });

  it("S9b 🔴 six parallel key creates produce six positions, per group (#903 AC4)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const one = await makeGroup(f, { name: "One" });
    const two = await makeGroup(f, { name: "Two" });

    // Both groups at once, because the lock is keyed on the SCOPE: keys going
    // into two different groups must not wait for each other, and each group's
    // own six must still come out distinct. A lock keyed on the form would pass
    // the distinctness half of this and quietly serialise the whole form.
    const made = await Promise.all([
      ...[1, 2, 3, 4, 5, 6].map((n) =>
        post(H, keysUrl(f, one.id), { key: `a_${n}`, label: `A${n}`, type: "TEXT" }),
      ),
      ...[1, 2, 3, 4, 5, 6].map((n) =>
        post(H, keysUrl(f, two.id), { key: `b_${n}`, label: `B${n}`, type: "TEXT" }),
      ),
    ]);
    expect(
      made.every((r) => r.statusCode === 201),
      made.map((r) => r.statusCode).join(),
    ).toBe(true);

    for (const g of [one, two]) {
      const orders = await sortOrders("specKey", { groupId: g.id });
      expect(
        new Set(orders.map((pair) => pair[1])).size,
        `positions collide in ${String(g.name)}: ${JSON.stringify(orders)}`,
      ).toBe(6);
    }
  });

  it("S10/S11 🔴 AC1 — a group of ANOTHER form is a 404, and gains no key", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const mine = await makeForm(H);
    const theirs = await makeForm(H);
    const victim = await makeGroup(theirs, { name: "Theirs" });

    expectError(
      await post(H, keysUrl(mine, victim.id), { key: "x", label: "X", type: "TEXT" }),
      404,
    );
    await expectRowCount("specKey", { groupId: victim.id }, 0);

    expectError(await post(H, keysUrl(mine, MISSING), { key: "x", label: "X", type: "TEXT" }), 404);
    expectError(
      await post(H, `/admin/spec-forms/${MISSING}/groups/${victim.id}/keys`, {
        key: "x",
        label: "X",
        type: "TEXT",
      }),
      404,
    );
  });

  it("S12/S13/S14 is closed to everyone but a spec admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const url = keysUrl(f, g.id);
    const body = { key: "ram", label: "RAM", type: "NUMBER" };

    expectError(await post({}, url, body), 401);
    expectError(await post(GARBAGE, url, body), 401);
    expectError(await post(await otherAdmin(), url, body), 403);
    await expectRowCount("specKey", { groupId: g.id }, 0);

    expectNoPii((await post(H, url, body)).json());
  });
});

describe("PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId} — what may change and what may not", () => {
  it("S1/S2/S11 edits the label without disturbing the unit, and moves the unit both ways", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER", unit: "GB" });
    const url = `${keysUrl(f, g.id)}/${ram.id}`;

    // `buildKeyWrite` only writes `unit` when the caller sent one — an edit that
    // silently wiped it on every unrelated PATCH would be invisible here.
    expect((await patch(H, url, { label: "Memory" })).statusCode).toBe(200);
    await expectPersisted("specKey", { id: ram.id }, { label: "Memory", unit: "GB" });

    expect((await patch(H, url, { unit: null })).statusCode).toBe(200);
    await expectPersisted("specKey", { id: ram.id }, { label: "Memory", unit: null });
    expect((await patch(H, url, { unit: "kg" })).statusCode).toBe(200);
    await expectPersisted("specKey", { id: ram.id }, { unit: "kg" });

    // `{}` is refused since #1058, and writes nothing.
    expect((await patch(H, url, {})).statusCode).toBe(400);
    await expectPersisted("specKey", { id: ram.id }, { label: "Memory", unit: "kg" });
  });

  it("S3 retires the cell reversibly and keeps the stored value", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const cpu = await makeKey(f, g.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { typeKey, slug, entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [ram.id]: 8, [cpu.id]: "i7" } }))
        .statusCode,
    ).toBe(200);

    expect((await patch(H, `${keysUrl(f, g.id)}/${ram.id}`, { isActive: false })).statusCode).toBe(
      200,
    );
    const hidden = (await publicSheet(typeKey, slug)).json() as Sheet;
    expect(hidden.groups[0]?.keys.map((k) => k.key)).toEqual(["cpu"]);
    await expectPersisted("specValue", { specKeyId: ram.id }, { value: 8 });

    expect((await patch(H, `${keysUrl(f, g.id)}/${ram.id}`, { isActive: true })).statusCode).toBe(
      200,
    );
    const back = (await publicSheet(typeKey, slug)).json() as Sheet;
    expect(back.groups[0]?.keys.find((k) => k.key === "ram")?.value).toBe(8);
  });

  it("S4 widens a SELECT's options and the stored value still saves", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [colour.id]: "blue" } }))
        .statusCode,
    ).toBe(200);

    const res = await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, {
      options: ["red", "blue", "green"],
    });
    expect(res.statusCode).toBe(200);
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: colour.id } })).options).toEqual([
      "red",
      "blue",
      "green",
    ]);
    // A widening leaves every stored answer valid — the entry still saves.
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [colour.id]: "blue" } }))
        .statusCode,
    ).toBe(200);
  });

  it("S5/S6/S7 keeps key and type immutable, refuses an emptied SELECT, blanks what the stored type ignores", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });
    const note = await makeKey(f, g.id, { key: "note", label: "Note", type: "TEXT" });

    // Immutability is the schema's: neither property is declared, and
    // additionalProperties is false, so neither reaches a handler.
    expectValidationError(
      await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { key: "other" }),
      "key",
    );
    expectValidationError(
      await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { type: "TEXT" }),
      "type",
    );
    await expectPersisted("specKey", { id: colour.id }, { key: "colour", type: "SELECT" });

    const emptied = await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { options: [] });
    expectError(emptied, 400, "BAD_REQUEST");
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: colour.id } })).options).toEqual([
      "red",
      "blue",
    ]);

    // The type is re-read from the row, so these are judged against TEXT
    // whatever the caller believes — accepted, and blanked.
    expect(
      (await patch(H, `${keysUrl(f, g.id)}/${note.id}`, { options: ["a"], unit: "GB" })).statusCode,
    ).toBe(200);
    await expectPersisted("specKey", { id: note.id }, { unit: null });
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: note.id } })).options).toEqual([]);
  });

  it("S8 🔴 #902 AC2 — a SELECT's options must not be shrunk under stored values", async () => {
    // `buildKeyWrite` never consulted SpecValue, so the shrink was a 200. The
    // stored "blue" survived, the public sheet rendered it (`localizeSpecValue`
    // falls back to the raw value, which is right for an untranslated option and
    // indistinguishable from a removed one), the admin view returned it, and PUT
    // of that same view was a 422 — the entry frozen, with nothing saying why.
    // Refused now, with no `force`: there is no value to migrate to, and
    // clearing the values is data loss spelled differently.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });
    const { entryId, typeKey, slug } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [colour.id]: "blue" } }))
        .statusCode,
    ).toBe(200);

    const shrunk = await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { options: ["red"] });
    expect(
      shrunk.statusCode,
      "removing an option an entry holds must be refused, or forced explicitly",
    ).toBe(409);
    expect(JSON.stringify(shrunk.json()), "the refusal must name what it would orphan").toContain(
      "blue",
    );

    const view = await get(H, `/admin/entries/${entryId}/specs`);
    const replay = await put(H, `/admin/entries/${entryId}/specs`, { values: view.json().values });
    expect(replay.statusCode, "the spec read must return a body its own write accepts").toBe(200);

    // AC2 on the surface the defect actually reaches. The public sheet is where
    // a retired option keeps rendering, and it is the only place a reader would
    // ever see it — the admin view is allowed to show what is stored.
    //
    // The sheet carries VALUES, not the vocabulary, which is exactly why the
    // defect is invisible there: "blue" renders identically whether it is a live
    // option or a retired one. So the check is the membership itself — every
    // value the public sheet renders must still be one the key offers.
    const sheet = await publicSheet(typeKey, slug);
    expect(sheet.statusCode).toBe(200);
    const rendered = (
      sheet.json() as { groups: { keys: { key: string; value: unknown }[] }[] }
    ).groups
      .flatMap((group) => group.keys)
      .find((k) => k.key === "colour");
    expect(rendered?.value).toBe("blue");

    const stored = await prisma.specKey.findUniqueOrThrow({ where: { id: colour.id } });
    const options = stored.options as string[];
    expect(options, "the refusal must have left the vocabulary alone").toEqual(["red", "blue"]);
    expect(options, "the public sheet renders a value the vocabulary does not contain").toContain(
      rendered?.value,
    );
  });

  it("🔴 F-174 — removing a member of a GROUP key's items is refused while answers hold it, at any level", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const members = [
      { key: "label", label: "Label", type: "text" },
      {
        key: "place",
        label: "Place",
        type: "GROUP",
        config: {
          subFields: [
            { key: "street", label: "Street", type: "text" },
            { key: "city", label: "City", type: "text" },
          ],
        },
      },
    ];
    const grp = await makeKey(f, g.id, {
      key: "stops",
      label: "Stops",
      type: "GROUP",
      config: { subFields: members },
    });
    const { entryId } = await attachedEntry(H, f.key);
    await prisma.specValue.create({
      data: {
        entryId,
        specKeyId: grp.id,
        value: [{ label: "A", place: [{ street: "Via Roma 1" }] }],
      },
    });
    const url = `${keysUrl(f, g.id)}/${grp.id}`;

    // A member of the first level.
    const first = await patch(H, url, { config: { subFields: [members[1]] } });
    expect(first.statusCode, "a member an answer holds must not leave silently").toBe(409);
    expect(JSON.stringify(first.json())).toContain("label");

    // A member of the nested group: the first level is unchanged, so a compare
    // of first levels sees nothing leave.
    const nestedWithout = {
      ...members[1],
      config: { subFields: [{ key: "city", label: "City", type: "text" }] },
    };
    const nested = await patch(H, url, { config: { subFields: [members[0], nestedWithout] } });
    expect(nested.statusCode, "a nested member an answer holds must not leave silently").toBe(409);
    expect(JSON.stringify(nested.json())).toContain("place.street");

    // The member nobody answered goes without ceremony.
    const free = await patch(H, url, {
      config: {
        subFields: [
          members[0],
          {
            ...members[1],
            config: { subFields: [{ key: "street", label: "Street", type: "text" }] },
          },
        ],
      },
    });
    expect(free.statusCode, free.body.slice(0, 300)).toBe(200);
    const stored = await prisma.specValue.findFirstOrThrow({ where: { specKeyId: grp.id } });
    expect(JSON.stringify(stored.value)).toContain("Via Roma 1");
  });

  it("🔴 F-179 — saving the sheet keeps the answers of a retired key and of a former category", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const cpu = await makeKey(f, g.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { entryId, typeId } = await attachedEntry(H, f.key);
    const url = `/admin/entries/${entryId}/specs`;
    expect((await put(H, url, { values: { [ram.id]: 8, [cpu.id]: "i7" } })).statusCode).toBe(200);

    // A retired key: the next save of the sheet must not take its answer.
    expect((await patch(H, `${keysUrl(f, g.id)}/${ram.id}`, { isActive: false })).statusCode).toBe(
      200,
    );
    expect((await put(H, url, { values: { [cpu.id]: "i9" } })).statusCode).toBe(200);
    const kept = await prisma.specValue.findMany({ where: { entryId } });
    expect(
      kept.find((v) => v.specKeyId === ram.id)?.value,
      "the answer of a retired key must wait for the key to come back",
    ).toBe(8);
    expect(kept.find((v) => v.specKeyId === cpu.id)?.value).toBe("i9");
    // …and it is still there when the key returns.
    expect((await patch(H, `${keysUrl(f, g.id)}/${ram.id}`, { isActive: true })).statusCode).toBe(
      200,
    );
    const back = await get(H, url);
    expect(back.json().values[ram.id]).toBe(8);

    // A former category: the type now resolves another form.
    const other = await makeForm(H);
    const og = await makeGroup(other, { name: "Other" });
    const weight = await makeKey(other, og.id, { key: "weight", label: "Weight", type: "NUMBER" });
    expect(
      (await patch(H, `/admin/content-types/${typeId}`, { config: { specFormKey: other.key } }))
        .statusCode,
    ).toBe(200);
    expect((await put(H, url, { values: { [weight.id]: 2 } })).statusCode).toBe(200);
    const after = await prisma.specValue.findMany({ where: { entryId } });
    expect(
      after.map((v) => v.specKeyId).sort(),
      "the answers of the form the entry used to have must survive a save under the new one",
    ).toEqual([cpu.id, ram.id, weight.id].sort());
  });

  it("S8b an option nobody chose is retired without ceremony (#902 AC4)", async () => {
    // The guard consults only the REMOVED set, so an ordinary vocabulary edit
    // costs one set difference and no queries. A guard that made every option
    // edit expensive would be traded away the first time somebody noticed.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue", "green"],
    });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [colour.id]: "blue" } }))
        .statusCode,
    ).toBe(200);

    // "green" is unchosen: removing it is a 200. And adding, then reordering,
    // are both 200 — the three ordinary edits this must not make expensive.
    const url = `${keysUrl(f, g.id)}/${colour.id}`;
    expect((await patch(H, url, { options: ["red", "blue"] })).statusCode).toBe(200);
    expect((await patch(H, url, { options: ["red", "blue", "teal"] })).statusCode).toBe(200);
    expect((await patch(H, url, { options: ["teal", "blue", "red"] })).statusCode).toBe(200);
    await expectPersisted("specKey", { id: colour.id }, { options: ["teal", "blue", "red"] });
  });

  it("S8c a MULTISELECT's stored array is seen by the same count (#902)", async () => {
    // 🔴 A `SELECT` stores the bare string and a `MULTISELECT` stores an array
    // of them, in one column. A count that only handled the scalar would answer
    // 0 for every multi-valued key and read as a clean bill of health.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const tags = await makeKey(f, g.id, {
      key: "tags",
      label: "Tags",
      type: "MULTISELECT",
      options: ["red", "blue", "green"],
    });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [tags.id]: ["red", "green"] } }))
        .statusCode,
    ).toBe(200);

    const url = `${keysUrl(f, g.id)}/${tags.id}`;
    // "blue" is in nobody's array; "green" is in one.
    expect((await patch(H, url, { options: ["red", "green"] })).statusCode).toBe(200);
    const shrunk = await patch(H, url, { options: ["red"] });
    expectError(shrunk, 409, "CONFLICT");
    expect(shrunk.json().error.message).toContain("green");
  });

  it("S8d the refusal names EVERY option it would orphan, and the total (#902)", async () => {
    // A refusal naming one of three tells an operator to clear one thing and
    // meet the same 409 twice more. The count is what makes it judgeable.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue", "green"],
    });
    const first = await attachedEntry(H, f.key);
    const second = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${first.entryId}/specs`, { values: { [colour.id]: "blue" } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await put(H, `/admin/entries/${second.entryId}/specs`, { values: { [colour.id]: "green" } }))
        .statusCode,
    ).toBe(200);

    const res = await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { options: ["red"] });
    expectError(res, 409, "CONFLICT");
    const message = res.json().error.message as string;
    expect(message).toContain("blue");
    expect(message).toContain("green");
    expect(message).toMatch(/\b2\b/);
  });

  it("S8e key and type stay out of the update body — the obvious wrong repair (#902 AC5)", async () => {
    // They are already immutable, and the tempting way to "fix" a vocabulary an
    // operator has outgrown is to let them retype the key. This pins the
    // schema, because that change would pass every other test in this file.
    const declared = Object.keys(updateKeyBodySchema.properties);
    expect(declared).not.toContain("key");
    expect(declared).not.toContain("type");
    expect(updateKeyBodySchema.additionalProperties).toBe(false);

    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red"],
    });
    expectValidationError(
      await patch(H, `${keysUrl(f, g.id)}/${colour.id}`, { key: "shade" }),
      "key",
    );
  });

  it("S9/S10 🔴 AC1 — a key of ANOTHER group is a 404, and keeps its label", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const mine = await makeGroup(f, { name: "Mine" });
    const theirs = await makeGroup(f, { name: "Theirs" });
    const victim = await makeKey(f, theirs.id, { key: "ram", label: "Theirs", type: "NUMBER" });
    const otherForm = await makeForm(H);

    expectError(await patch(H, `${keysUrl(f, mine.id)}/${victim.id}`, { label: "Stolen" }), 404);
    await expectPersisted("specKey", { id: victim.id }, { groupId: theirs.id, label: "Theirs" });

    expectError(await patch(H, `${keysUrl(f, mine.id)}/${MISSING}`, { label: "X" }), 404);
    expectError(
      await patch(H, `${keysUrl(otherForm, theirs.id)}/${victim.id}`, { label: "X" }),
      404,
    );
    expectError(
      await patch(H, `/admin/spec-forms/${MISSING}/groups/${theirs.id}/keys/${victim.id}`, {
        label: "X",
      }),
      404,
    );
    await expectPersisted("specKey", { id: victim.id }, { label: "Theirs" });
  });

  it("S12/S13/S14 is closed to everyone but a spec admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const k = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const url = `${keysUrl(f, g.id)}/${k.id}`;

    expectError(await patch({}, url, { label: "X" }), 401);
    expectError(await patch(GARBAGE, url, { label: "X" }), 401);
    expectError(await patch(await otherAdmin(), url, { label: "X" }), 403);
    await expectPersisted("specKey", { id: k.id }, { label: "RAM" });

    expectNoPii((await patch(H, url, { label: "Fine" })).json());
  });
});

describe("DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId} — deleting an answer", () => {
  it("S1/S2/S3 takes the key's values and only the key's values", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const doomed = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const keeper = await makeKey(f, g.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { typeKey, slug, entryId } = await attachedEntry(H, f.key);
    expect(
      (
        await put(H, `/admin/entries/${entryId}/specs`, {
          values: { [doomed.id]: 8, [keeper.id]: "i7" },
        })
      ).statusCode,
    ).toBe(200);
    const before = await publicSheet(typeKey, slug);

    expect((await del(H, `${keysUrl(f, g.id)}/${doomed.id}`)).statusCode).toBe(204);

    await expectGone("specKey", { id: doomed.id });
    await expectGone("specValue", { specKeyId: doomed.id });
    await expectPersisted("specKey", { id: keeper.id }, { key: "cpu" });
    await expectPersisted("specValue", { specKeyId: keeper.id }, { value: "i7" });

    const after = await publicSheet(typeKey, slug);
    const sheet = after.json() as Sheet;
    expect(sheet.groups.map((x) => x.name)).toEqual(["Main"]);
    expect(sheet.groups[0]?.keys.map((k) => k.key)).toEqual(["cpu"]);
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it("S4/S5 🔴 AC1 — a key of ANOTHER group is a 404 and survives with its values", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const mine = await makeGroup(f, { name: "Mine" });
    const theirs = await makeGroup(f, { name: "Theirs" });
    const victim = await makeKey(f, theirs.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { values: { [victim.id]: 8 } })).statusCode,
    ).toBe(200);

    expectError(await del(H, `${keysUrl(f, mine.id)}/${victim.id}`), 404);
    await expectPersisted("specKey", { id: victim.id }, { groupId: theirs.id });
    await expectPersisted("specValue", { specKeyId: victim.id }, { value: 8 });

    const own = await makeKey(f, mine.id, { key: "cpu", label: "CPU", type: "TEXT" });
    expect((await del(H, `${keysUrl(f, mine.id)}/${own.id}`)).statusCode).toBe(204);
    expectError(await del(H, `${keysUrl(f, mine.id)}/${own.id}`), 404);
    expectError(await del(H, `${keysUrl(f, mine.id)}/${MISSING}`), 404);
  });

  it("S6 🔴 #885 — a deleted key does not survive in an entry's disabledKeyIds", async () => {
    // Same String[] column and the same absent cascade as the group delete, and
    // the same consequence it used to have: the entry's spec read returned an id
    // its own write refused with a 400.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const doomed = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    await makeKey(f, g.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const { entryId } = await attachedEntry(H, f.key);
    expect(
      (await put(H, `/admin/entries/${entryId}/specs`, { disabledKeyIds: [doomed.id] })).statusCode,
    ).toBe(200);

    expect((await del(H, `${keysUrl(f, g.id)}/${doomed.id}`)).statusCode).toBe(204);

    const view = await get(H, `/admin/entries/${entryId}/specs`);
    expect(view.json().disabledKeyIds, "the deleted key is still listed").not.toContain(doomed.id);
    const replay = await put(H, `/admin/entries/${entryId}/specs`, {
      values: view.json().values,
      disabledGroupIds: view.json().disabledGroupIds,
      disabledKeyIds: view.json().disabledKeyIds,
    });
    expect(replay.statusCode, "the spec read must return a body its own write accepts").toBe(200);
  });

  it("S7/S8 is closed to everyone but a spec admin", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const k = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const url = `${keysUrl(f, g.id)}/${k.id}`;

    expectError(await del({}, url), 401);
    expectError(await del(GARBAGE, url), 401);
    expectError(await del(await otherAdmin(), url), 403);
    await expectPersisted("specKey", { id: k.id }, { key: "ram" });
  });
});

describe("PATCH /admin/spec-forms/{id}/groups/reorder — the order of the sections", () => {
  it("S1/S2/S3 renumbers atomically and the public sheet follows, ETag and all", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const a = await makeGroup(f, { name: "A" });
    const b = await makeGroup(f, { name: "B" });
    const c = await makeGroup(f, { name: "C" });
    for (const [g, k] of [
      [a, "ka"],
      [b, "kb"],
      [c, "kc"],
    ] as const) {
      await makeKey(f, g.id, { key: k, label: k.toUpperCase(), type: "TEXT" });
    }
    const { typeKey, slug } = await attachedEntry(H, f.key);
    const before = await publicSheet(typeKey, slug);
    expect((before.json() as Sheet).groups.map((g) => g.name)).toEqual(["A", "B", "C"]);

    const res = await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [c.id, a.id, b.id] });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().form.groups.map((g: { name: string }) => g.name)).toEqual(["C", "A", "B"]);
    expect(await sortOrders("specGroup", { formId: f.id })).toEqual([
      [c.id, 0],
      [a.id, 1],
      [b.id, 2],
    ]);

    const after = await publicSheet(typeKey, slug);
    expect((after.json() as Sheet).groups.map((g) => g.name)).toEqual(["C", "A", "B"]);
    // The digest is over the payload; asserting the two differ rather than
    // pinning either avoids a second source for something the body decides.
    expect(after.headers.etag).not.toBe(before.headers.etag);

    // Re-sending the same order is the same state.
    expect(
      (await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [c.id, a.id, b.id] })).statusCode,
    ).toBe(200);
    expect(await sortOrders("specGroup", { formId: f.id })).toEqual([
      [c.id, 0],
      [a.id, 1],
      [b.id, 2],
    ]);
  });

  it("S4/S5/S8 refuses an empty list, a foreign group and a body the group update would take", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const a = await makeGroup(f, { name: "A" });
    const b = await makeGroup(f, { name: "B" });
    const theirs = await makeForm(H);
    const foreign = await makeGroup(theirs, { name: "Foreign" });

    expectValidationError(
      await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [] }),
      "orderedIds",
    );
    expectValidationError(
      await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [a.id], extra: 1 }),
      "extra",
    );

    // A group of another form is a BAD_REQUEST, not a 404 — it is a bad body,
    // not a missing resource — and NEITHER form moves.
    const res = await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [b.id, foreign.id] });
    expectError(res, 400, "BAD_REQUEST");
    expect(await sortOrders("specGroup", { formId: f.id })).toEqual([
      [a.id, 0],
      [b.id, 1],
    ]);
    await expectPersisted("specGroup", { id: foreign.id }, { sortOrder: 0, formId: theirs.id });

    // `{"name":"x"}` is a body the group UPDATE accepts and this route does not.
    // A 400 here is the proof that /groups/reorder is not being read as
    // /groups/:groupId with groupId = "reorder", which would 404 instead.
    const shadow = await patch(H, `${groupsUrl(f)}/reorder`, { name: "x" });
    expectError(shadow, 400, "REQUEST_VALIDATION");
  });

  it("S6/S7 a reorder must be a permutation, not merely a subset of members (#903)", async () => {
    // The guard checked membership (`every id belongs to this form`) and never
    // completeness, so a subset renumbered what it named and left the rest
    // sharing a position, and a duplicate was accepted. `assertPermutation`
    // (#975) adds the third condition, inside the transaction that renumbers.
    // 🔴 The counterpart this issue named as the model to copy —
    // entry-block.repository.ts — compares set SIZES, which accepts [a,a,b,c]
    // over {a,b,c}. Copying it would have brought the duplicate case with it.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const a = await makeGroup(f, { name: "A" });
    const b = await makeGroup(f, { name: "B" });
    const c = await makeGroup(f, { name: "C" });

    const subset = await patch(H, `${groupsUrl(f)}/reorder`, { orderedIds: [a.id, b.id] });
    expect(subset.statusCode, "a partial order leaves two groups sharing a position").toBe(400);
    const dupe = await patch(H, `${groupsUrl(f)}/reorder`, {
      orderedIds: [a.id, a.id, b.id, c.id],
    });
    expect(dupe.statusCode, "a duplicated id is not a permutation").toBe(400);

    const orders = await sortOrders("specGroup", { formId: f.id });
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
  });

  it("S9/S10/S11/S12 is closed to everyone but a spec admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const a = await makeGroup(f, { name: "A" });
    const b = await makeGroup(f, { name: "B" });
    const url = `${groupsUrl(f)}/reorder`;
    const body = { orderedIds: [b.id, a.id] };

    expectError(await patch(H, `/admin/spec-forms/${MISSING}/groups/reorder`, body), 404);
    expectError(await patch({}, url, body), 401);
    expectError(await patch(GARBAGE, url, body), 401);
    expectError(await patch(await otherAdmin(), url, body), 403);
    expect(await sortOrders("specGroup", { formId: f.id })).toEqual([
      [a.id, 0],
      [b.id, 1],
    ]);

    expectNoPii((await patch(H, url, body)).json());
  });
});

describe("PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder — the order within a section", () => {
  it("S1/S2/S3 renumbers, answers with the group's REAL keys, and leaves the sibling alone", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const other = await makeGroup(f, { name: "Other" });
    const x = await makeKey(f, g.id, { key: "x", label: "X", type: "TEXT" });
    const y = await makeKey(f, g.id, { key: "y", label: "Y", type: "TEXT" });
    const z = await makeKey(f, g.id, { key: "z", label: "Z", type: "TEXT" });
    const p = await makeKey(f, other.id, { key: "p", label: "P", type: "TEXT" });
    const q = await makeKey(f, other.id, { key: "q", label: "Q", type: "TEXT" });
    const { typeKey, slug } = await attachedEntry(H, f.key);
    const before = await publicSheet(typeKey, slug);

    const res = await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [z.id, x.id, y.id] });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    // Unlike its PATCH-a-group sibling (#912), this one re-reads: the body is
    // the group's real keys, in the new order.
    expect(res.json().group.keys.map((k: { key: string }) => k.key)).toEqual(["z", "x", "y"]);
    expect(await sortOrders("specKey", { groupId: g.id })).toEqual([
      [z.id, 0],
      [x.id, 1],
      [y.id, 2],
    ]);
    expect(await sortOrders("specKey", { groupId: other.id })).toEqual([
      [p.id, 0],
      [q.id, 1],
    ]);

    const after = await publicSheet(typeKey, slug);
    const sheet = after.json() as Sheet;
    expect(sheet.groups[0]?.keys.map((k) => k.key)).toEqual(["z", "x", "y"]);
    expect(sheet.groups[1]?.keys.map((k) => k.key)).toEqual(["p", "q"]);
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it("S4/S5/S8 refuses an empty list, a cousin key and a body the key update would take", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const other = await makeGroup(f, { name: "Other" });
    const x = await makeKey(f, g.id, { key: "x", label: "X", type: "TEXT" });
    const y = await makeKey(f, g.id, { key: "y", label: "Y", type: "TEXT" });
    const cousin = await makeKey(f, other.id, { key: "p", label: "P", type: "TEXT" });

    expectValidationError(
      await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [] }),
      "orderedIds",
    );
    expectValidationError(
      await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [x.id], extra: 1 }),
      "extra",
    );

    // A key of another group of the SAME form — the closest wrong id there is.
    expectError(
      await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [y.id, cousin.id] }),
      400,
      "BAD_REQUEST",
    );
    expect(await sortOrders("specKey", { groupId: g.id })).toEqual([
      [x.id, 0],
      [y.id, 1],
    ]);
    await expectPersisted("specKey", { id: cousin.id }, { groupId: other.id, sortOrder: 0 });

    // `{"label":"x"}` is valid for the key UPDATE and undeclared here, so a 400
    // proves /keys/reorder holds the path; a shadowed route would 404 for a key
    // called "reorder".
    expectError(
      await patch(H, `${keysUrl(f, g.id)}/reorder`, { label: "x" }),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S6/S7 a key reorder must be a permutation of the group's keys (#903)", async () => {
    // Identical in shape to the group reorder, one level down.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const x = await makeKey(f, g.id, { key: "x", label: "X", type: "TEXT" });
    const y = await makeKey(f, g.id, { key: "y", label: "Y", type: "TEXT" });
    const z = await makeKey(f, g.id, { key: "z", label: "Z", type: "TEXT" });

    expect(
      (await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [x.id, y.id] })).statusCode,
      "a partial order leaves two keys sharing a position",
    ).toBe(400);
    expect(
      (await patch(H, `${keysUrl(f, g.id)}/reorder`, { orderedIds: [x.id, x.id, y.id, z.id] }))
        .statusCode,
      "a duplicated id is not a permutation",
    ).toBe(400);

    const orders = await sortOrders("specKey", { groupId: g.id });
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
  });

  it("S9/S10/S11/S12 🔴 AC1 — a group of another form is a 404, and the surface is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const x = await makeKey(f, g.id, { key: "x", label: "X", type: "TEXT" });
    const y = await makeKey(f, g.id, { key: "y", label: "Y", type: "TEXT" });
    const theirs = await makeForm(H);
    const url = `${keysUrl(f, g.id)}/reorder`;
    const body = { orderedIds: [y.id, x.id] };

    expectError(await patch(H, `${keysUrl(theirs, g.id)}/reorder`, body), 404);
    expectError(await patch(H, `${keysUrl(f, MISSING)}/reorder`, body), 404);
    expectError(
      await patch(H, `/admin/spec-forms/${MISSING}/groups/${g.id}/keys/reorder`, body),
      404,
    );

    expectError(await patch({}, url, body), 401);
    expectError(await patch(GARBAGE, url, body), 401);
    expectError(await patch(await otherAdmin(), url, body), 403);
    expect(await sortOrders("specKey", { groupId: g.id })).toEqual([
      [x.id, 0],
      [y.id, 1],
    ]);

    expectNoPii((await patch(H, url, body)).json());
  });
});

describe("PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale} — the section heading", () => {
  it("S1/S2/S4/S6 writes each field independently and answers with the base row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main", description: "Base" });
    const url = `${groupsUrl(f)}/${g.id}/translations/fa`;

    const res = await put(H, url, { name: "اصلی", description: "توضیح" });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted(
      "translation",
      { entityType: "specGroup", entityId: g.id, field: "name", locale: "fa" },
      { value: "اصلی" },
    );
    await expectPersisted(
      "translation",
      { entityType: "specGroup", entityId: g.id, field: "description", locale: "fa" },
      { value: "توضیح" },
    );

    // The response is the row as it was loaded BEFORE the write, so it carries
    // the base name and the section's real keys (F-608; this group has none, so
    // `[]` is the true answer here). A round trip read from it would
    // conclude nothing had happened.
    expect(res.json().group.name).toBe("Main");
    expect(res.json().group.keys).toEqual([]);

    // Only the field that was sent is touched.
    expect((await put(H, url, { name: "اصلی۲" })).statusCode).toBe(200);
    await expectPersisted(
      "translation",
      { entityType: "specGroup", entityId: g.id, field: "name", locale: "fa" },
      { value: "اصلی۲" },
    );
    await expectPersisted(
      "translation",
      { entityType: "specGroup", entityId: g.id, field: "description", locale: "fa" },
      { value: "توضیح" },
    );

    expect((await put(H, url, {})).statusCode).toBe(200);
    await expectRowCount("translation", { entityType: "specGroup", entityId: g.id }, 2);
  });

  it("S3 reaches the Persian spec sheet — which needs a Persian ENTRY, not only a Persian group", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER" });
    expect(
      (await put(H, `${groupsUrl(f)}/${g.id}/translations/fa`, { name: "اصلی" })).statusCode,
    ).toBe(200);

    // The sheet is reached through the entry, and findEntryBySlug matches the
    // locale exactly with no fallback: an English-only entry 404s at ?locale=fa.
    const en = await attachedEntry(H, f.key);
    expect((await publicSheet(en.typeKey, en.slug)).json().groups[0].name).toBe("Main");
    expect((await publicSheet(en.typeKey, en.slug, "?locale=fa")).statusCode).toBe(404);

    const fa = await attachedEntry(H, f.key, "fa");
    const sheet = (await publicSheet(fa.typeKey, fa.slug, "?locale=fa")).json() as Sheet;
    expect(sheet.groups[0]?.name).toBe("اصلی");
  });

  it("S5/S7/S8 gates the locale, the parent and the surface", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const theirs = await makeForm(H);
    const victim = await makeGroup(theirs, { name: "Theirs" });

    const disabled = await put(H, `${groupsUrl(f)}/${g.id}/translations/zz`, { name: "x" });
    const envelope = expectError(disabled, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("locale");
    await expectRowCount("translation", { entityType: "specGroup", entityId: g.id }, 0);

    expectError(await put(H, `${groupsUrl(f)}/${victim.id}/translations/fa`, { name: "x" }), 404);
    await expectRowCount("translation", { entityType: "specGroup", entityId: victim.id }, 0);
    expectError(await put(H, `${groupsUrl(f)}/${MISSING}/translations/fa`, { name: "x" }), 404);
    expectError(
      await put(H, `/admin/spec-forms/${MISSING}/groups/${g.id}/translations/fa`, { name: "x" }),
      404,
    );
  });

  it("S9/S10 is closed to everyone but a spec admin", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const url = `${groupsUrl(f)}/${g.id}/translations/fa`;

    expectError(await put({}, url, { name: "x" }), 401);
    expectError(await put(GARBAGE, url, { name: "x" }), 401);
    expectError(await put(await otherAdmin(), url, { name: "x" }), 403);
    await expectRowCount("translation", { entityType: "specGroup", entityId: g.id }, 0);
  });
});

describe("PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale} — the label, the unit and the options", () => {
  it("S1/S2/S4/S8 writes label, unit and option labels, and leaves the stored options alone", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER", unit: "GB" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });

    const res = await put(H, `${keysUrl(f, g.id)}/${ram.id}/translations/fa`, {
      label: "حافظه",
      unit: "گیگابایت",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted(
      "translation",
      { entityType: "specKey", entityId: ram.id, field: "label", locale: "fa" },
      { value: "حافظه" },
    );
    await expectPersisted(
      "translation",
      { entityType: "specKey", entityId: ram.id, field: "unit", locale: "fa" },
      { value: "گیگابایت" },
    );
    // The body is the key as it was loaded before the write.
    expect(res.json().key.label).toBe("RAM");

    expect(
      (
        await put(H, `${keysUrl(f, g.id)}/${colour.id}/translations/fa`, {
          options: { red: "قرمز", blue: "آبی" },
        })
      ).statusCode,
    ).toBe(200);
    // The whole map is ONE row under field "options", not a row per value — so
    // the write is a replace and not a merge, and S2 asserts both halves.
    const optionRow = await expectPersisted<{ value: string }>("translation", {
      entityType: "specKey",
      entityId: colour.id,
      field: "options",
      locale: "fa",
    });
    expect(JSON.parse(optionRow.value)).toEqual({ red: "قرمز", blue: "آبی" });
    await expectRowCount("translation", { entityType: "specKey", entityId: colour.id }, 1);

    expect(
      (
        await put(H, `${keysUrl(f, g.id)}/${colour.id}/translations/fa`, {
          options: { blue: "آبی" },
        })
      ).statusCode,
    ).toBe(200);
    const replaced = await expectPersisted<{ value: string }>("translation", {
      entityType: "specKey",
      entityId: colour.id,
      field: "options",
    });
    expect(JSON.parse(replaced.value), "the map replaces, it does not merge").toEqual({
      blue: "آبی",
    });

    // Only the rendered label is localized; the canonical option set is untouched.
    expect((await prisma.specKey.findFirstOrThrow({ where: { id: colour.id } })).options).toEqual([
      "red",
      "blue",
    ]);

    expect((await put(H, `${keysUrl(f, g.id)}/${ram.id}/translations/fa`, {})).statusCode).toBe(
      200,
    );
    await expectRowCount("translation", { entityType: "specKey", entityId: ram.id }, 2);
  });

  it("S3 🔴 AC4 — the Persian sheet renders label, unit and the SELECT's localized option", async () => {
    // The compare matrix half of AC4, the fallback rule and the batching are
    // owned by test/integration/spec-i18n.test.ts; this asserts that THIS
    // endpoint's write is what those reads pick up.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const ram = await makeKey(f, g.id, { key: "ram", label: "RAM", type: "NUMBER", unit: "GB" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });
    const fa = await attachedEntry(H, f.key, "fa");
    expect(
      (
        await put(H, `/admin/entries/${fa.entryId}/specs`, {
          values: { [ram.id]: 8, [colour.id]: "blue" },
        })
      ).statusCode,
    ).toBe(200);

    await put(H, `${keysUrl(f, g.id)}/${ram.id}/translations/fa`, {
      label: "حافظه",
      unit: "گیگابایت",
    });
    await put(H, `${keysUrl(f, g.id)}/${colour.id}/translations/fa`, {
      label: "رنگ",
      options: { blue: "آبی" },
    });

    const sheet = (await publicSheet(fa.typeKey, fa.slug, "?locale=fa")).json() as Sheet;
    const cells = sheet.groups[0]?.keys ?? [];
    expect(cells.find((k) => k.key === "ram")).toMatchObject({
      label: "حافظه",
      unit: "گیگابایت",
      value: 8,
    });
    expect(cells.find((k) => k.key === "colour")).toMatchObject({ label: "رنگ", value: "آبی" });
    // The persisted value stays canonical — only the rendered cell is localized.
    await expectPersisted("specValue", { specKeyId: colour.id }, { value: "blue" });
  });

  it("S5/S6/S7 refuses an option label with no option, a malformed body and a disabled locale", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const g = await makeGroup(f, { name: "Main" });
    const colour = await makeKey(f, g.id, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    });
    const url = `${keysUrl(f, g.id)}/${colour.id}/translations/fa`;

    // Parity is a service decision, so it is BAD_REQUEST with no details.fields.
    // The route's comment claimed 422 for it until W7.8 (#921) — both statuses
    // are declared here and both are reachable, for two DIFFERENT conditions,
    // so the wrong claim could never have failed anything. The message names
    // the value. (Whether this should be a 422 with the field named is §6.3's
    // question, decided in W7.14.)
    const parity = await put(H, url, { options: { red: "قرمز", green: "سبز" } });
    const envelope = expectError(parity, 400, "BAD_REQUEST");
    expect(envelope.details?.fields).toBeUndefined();
    expect(envelope.message).toContain("green");
    // Nothing is written, not even the half of the map that was valid.
    await expectRowCount("translation", { entityType: "specKey", entityId: colour.id }, 0);

    expectValidationError(await put(H, url, { label: "" }), "label");
    expectValidationError(await put(H, url, { nope: "x" }), "nope");

    const disabled = await put(H, `${keysUrl(f, g.id)}/${colour.id}/translations/zz`, {
      label: "x",
    });
    const bad = expectError(disabled, 422, "VALIDATION_FAILED");
    expect(Object.keys(bad.details?.fields ?? {})).toContain("locale");
    await expectRowCount("translation", { entityType: "specKey", entityId: colour.id }, 0);
  });

  it("S9/S10/S11/S12 🔴 AC1 — a key of another group is a 404, and the surface is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const mine = await makeGroup(f, { name: "Mine" });
    const theirs = await makeGroup(f, { name: "Theirs" });
    const victim = await makeKey(f, theirs.id, { key: "ram", label: "RAM", type: "NUMBER" });
    const own = await makeKey(f, mine.id, { key: "cpu", label: "CPU", type: "TEXT" });
    const url = `${keysUrl(f, mine.id)}/${own.id}/translations/fa`;

    expectError(
      await put(H, `${keysUrl(f, mine.id)}/${victim.id}/translations/fa`, { label: "x" }),
      404,
    );
    await expectRowCount("translation", { entityType: "specKey", entityId: victim.id }, 0);
    expectError(
      await put(H, `${keysUrl(f, mine.id)}/${MISSING}/translations/fa`, { label: "x" }),
      404,
    );
    expectError(
      await put(H, `${keysUrl(f, MISSING)}/${own.id}/translations/fa`, { label: "x" }),
      404,
    );
    expectError(
      await put(
        H,
        `/admin/spec-forms/${MISSING}/groups/${mine.id}/keys/${own.id}/translations/fa`,
        {
          label: "x",
        },
      ),
      404,
    );

    expectError(await put({}, url, { label: "x" }), 401);
    expectError(await put(GARBAGE, url, { label: "x" }), 401);
    expectError(await put(await otherAdmin(), url, { label: "x" }), 403);
    await expectRowCount("translation", { entityType: "specKey", entityId: own.id }, 0);
  });
});

describe("PATCH /admin/spec-forms/{id} — a spec form, its groups and its keys are the instance's to change (F-041)", () => {
  // A spec form has no organisation: one row serves every organisation of the
  // instance, and so do its groups and keys. Acting in the root organisation,
  // or holding the permission with `:all_orgs`.

  const unique = () => Math.random().toString(36).slice(2, 10);
  async function tenant(scope: "" | "@all_orgs" = "") {
    const { asOperatorIn } = await import("../../helpers/actors.js");
    const key = `org${unique()}`;
    const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
    return asOperatorIn(app, organization, [`specs:manage${scope}` as "content:manage"]);
  }

  async function seeded() {
    const H: Headers = { cookie: (await asAdmin(app)).cookie };
    const form = await makeForm(H);
    const group = await makeGroup(form);
    const otherGroup = await makeGroup(form, { name: "Second" });
    const key = await makeKey(form, group.id);
    const otherKey = await makeKey(form, group.id);
    return { H, form, group, otherGroup, key, otherKey };
  }

  type Seed = Awaited<ReturnType<typeof seeded>>;
  const ROUTES: ReadonlyArray<
    readonly [string, (headers: Headers, s: Seed) => ReturnType<typeof post>]
  > = [
    [
      "POST /admin/spec-forms",
      (h) => post(h, "/admin/spec-forms", { key: `t-${unique()}`, name: "Theirs" }),
    ],
    [
      "PATCH /admin/spec-forms/{id}",
      (h, s) => patch(h, `/admin/spec-forms/${s.form.id}`, { name: "Renamed" }),
    ],
    ["DELETE /admin/spec-forms/{id}", (h, s) => del(h, `/admin/spec-forms/${s.form.id}`)],
    ["POST /admin/spec-forms/{id}/groups", (h, s) => post(h, groupsUrl(s.form), { name: "New" })],
    [
      "PATCH /admin/spec-forms/{id}/groups/{groupId}",
      (h, s) => patch(h, `${groupsUrl(s.form)}/${s.group.id}`, { name: "Renamed" }),
    ],
    [
      "DELETE /admin/spec-forms/{id}/groups/{groupId}",
      (h, s) => del(h, `${groupsUrl(s.form)}/${s.otherGroup.id}`),
    ],
    [
      "PATCH /admin/spec-forms/{id}/groups/reorder",
      (h, s) =>
        patch(h, `${groupsUrl(s.form)}/reorder`, { orderedIds: [s.otherGroup.id, s.group.id] }),
    ],
    [
      "POST /admin/spec-forms/{id}/groups/{groupId}/keys",
      (h, s) =>
        post(h, keysUrl(s.form, s.group.id), { key: `k_${unique()}`, label: "New", type: "TEXT" }),
    ],
    [
      "PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}",
      (h, s) => patch(h, `${keysUrl(s.form, s.group.id)}/${s.key.id}`, { label: "Renamed" }),
    ],
    [
      "DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}",
      (h, s) => del(h, `${keysUrl(s.form, s.group.id)}/${s.key.id}`),
    ],
    [
      "PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder",
      (h, s) =>
        patch(h, `${keysUrl(s.form, s.group.id)}/reorder`, {
          orderedIds: [s.otherKey.id, s.key.id],
        }),
    ],
    [
      "PUT /admin/spec-forms/{id}/translations/{locale}",
      (h, s) => put(h, `/admin/spec-forms/${s.form.id}/translations/fa`, { name: "داده" }),
    ],
    [
      "PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}",
      (h, s) => put(h, `${groupsUrl(s.form)}/${s.group.id}/translations/fa`, { name: "اصلی" }),
    ],
    [
      "PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}",
      (h, s) =>
        put(h, `${keysUrl(s.form, s.group.id)}/${s.key.id}/translations/fa`, { label: "کلید" }),
    ],
  ];
  const rows = async () => ({
    forms: await prisma.specForm.findMany({ orderBy: { key: "asc" } }),
    groups: await prisma.specGroup.findMany({ orderBy: { id: "asc" } }),
    keys: await prisma.specKey.findMany({ orderBy: { id: "asc" } }),
  });

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const s = await seeded();
      const before = await rows();
      const operator = await tenant();
      const res = await call(operator.headers, s);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("spec.forms_are_the_instances");
      expect(await rows()).toEqual(before);
    },
  );

  it.each(ROUTES)(
    "lets the instance's operator on %s: acting in the root",
    async (_route, call) => {
      const s = await seeded();
      const res = await call(s.H, s);
      expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
    },
  );

  it("lets a tenant's operator holding the permission `:all_orgs` rename one", async () => {
    const s = await seeded();
    const supervisor = await tenant("@all_orgs");
    const res = await ROUTES[1]![1](supervisor.headers, s);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("specForm", { id: s.form.id }, { name: "Renamed" });
  });
});
