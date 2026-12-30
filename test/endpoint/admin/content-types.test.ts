import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Admin content types and field attachment (M30 T30.30, issue #599).
 *
 * Seven endpoints over `ContentType` and its `ContentTypeField` join. This is
 * the schema the whole CMS reads through, and the bundle's weight is on the
 * three writes that touch the join: attach, detach and reorder.
 *
 * The reorder is the one to read first. It is genuinely **atomic** — one
 * transaction, so a failure leaves the previous order intact — and it is not
 * **total**: nothing checks that the list names every attached field, that the
 * ids belong to this type, or that they are distinct. AC2 asks for both, and
 * four malformed requests are accepted today (#843).
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");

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

async function otherCapabilityAdmin(): Promise<{ cookie: string }> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

function listTypes(headers: Record<string, string | undefined>, query = "") {
  return app.inject({ method: "GET", url: `/admin/content-types${query}`, headers });
}
function readType(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "GET", url: `/admin/content-types/${id}`, headers });
}
function createType(headers: Record<string, string | undefined>, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/admin/content-types", headers, payload });
}
function patchType(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "PATCH", url: `/admin/content-types/${id}`, headers, payload });
}
function attach(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "POST", url: `/admin/content-types/${id}/fields`, headers, payload });
}
function detach(headers: Record<string, string | undefined>, id: string, fieldId: string) {
  return app.inject({
    method: "DELETE",
    url: `/admin/content-types/${id}/fields/${fieldId}`,
    headers,
  });
}
function reorder(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: "PATCH",
    url: `/admin/content-types/${id}/fields/reorder`,
    headers,
    payload,
  });
}

/** A content field, through the endpoint, so the fixture cannot drift from the API. */
async function makeField(cookie: string, key: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: { cookie },
    payload: { key, label: key, type: "TEXT" },
  });
  expect(res.statusCode, `field create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().field.id as string;
}

async function makeType(cookie: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await createType(
    { cookie },
    { key: `t-${unique()}`, name: "Article", kind: "COLLECTION", ...extra },
  );
  expect(res.statusCode, `type create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().contentType.id as string;
}

/** A type with `keys.length` fields attached in order. Returns the field ids. */
async function typeWithFields(cookie: string, keys: string[]): Promise<[string, string[]]> {
  const typeId = await makeType(cookie);
  const ids: string[] = [];
  for (const key of keys) {
    const fieldId = await makeField(cookie, key);
    const res = await attach({ cookie }, typeId, { fieldId });
    expect(res.statusCode, `attach failed: ${res.body.slice(0, 200)}`).toBe(200);
    ids.push(fieldId);
  }
  return [typeId, ids];
}

/** The join rows as `(fieldId, sortOrder)`, ascending — the thing reorder writes. */
async function positions(typeId: string) {
  return prisma.contentTypeField.findMany({
    where: { contentTypeId: typeId },
    orderBy: { sortOrder: "asc" },
    select: { fieldId: true, sortOrder: true },
  });
}

// ---------------------------------------------------------------------------

describe("POST /admin/content-types/ — the most permanent write in the CMS", () => {
  it("S1/S2 creates two different shapes and reads each back", async () => {
    const { cookie } = await asAdmin(app);

    const collectionKey = `t-${unique()}`;
    const collection = await createType(
      { cookie },
      { key: collectionKey, name: "Article", kind: "COLLECTION" },
    );
    expect(collection.statusCode).toBe(201);
    expect(collection.json().contentType.fields).toEqual([]);
    await expectPersisted(
      "contentType",
      { key: collectionKey },
      {
        kind: "COLLECTION",
        isActive: true,
        isRoutable: false,
        searchable: false,
      },
    );

    const singletonKey = `t-${unique()}`;
    const singleton = await createType(
      { cookie },
      {
        key: singletonKey,
        name: "Homepage",
        kind: "SINGLETON",
        isRoutable: true,
        searchable: true,
        description: "The one page there is only one of",
      },
    );
    expect(singleton.statusCode).toBe(201);
    // Both flags persisted rather than silently defaulted — the create is the
    // only place `kind` is ever decided.
    await expectPersisted(
      "contentType",
      { key: singletonKey },
      {
        kind: "SINGLETON",
        isRoutable: true,
        searchable: true,
        description: "The one page there is only one of",
      },
    );
  });

  it("S3 refuses a duplicate key with 409 and leaves the original alone", async () => {
    const { cookie } = await asAdmin(app);
    const key = `t-${unique()}`;
    await createType({ cookie }, { key, name: "First", kind: "COLLECTION" });

    expectError(
      await createType({ cookie }, { key, name: "Second", kind: "SINGLETON" }),
      409,
      "CONFLICT",
    );

    const rows = await prisma.contentType.findMany({ where: { key } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "First", kind: "COLLECTION" });
  });

  it("S4/S5/S6 refuses a malformed body by name, and creates nothing", async () => {
    const { cookie } = await asAdmin(app);

    expectValidationError(
      await createType({ cookie }, { key: "Bad Key", name: "X", kind: "COLLECTION" }),
      "key",
    );
    expectValidationError(await createType({ cookie }, { key: "ok", kind: "COLLECTION" }), "name");
    expectValidationError(
      await createType({ cookie }, { key: "ok", name: "X", kind: "WAT" }),
      "kind",
    );
    expectValidationError(
      await createType({ cookie }, { key: "ok", name: "X", kind: "COLLECTION", nonsense: 1 }),
      "nonsense",
    );
    // `config` is not a create-time property: a type has no fields yet, so
    // there is nothing for `inheritsFrom` to point at. It arrives via PATCH,
    // which is where the referential checks live.
    expectValidationError(
      await createType({ cookie }, { key: "ok", name: "X", kind: "COLLECTION", config: {} }),
      "config",
    );

    expect(await prisma.contentType.count()).toBe(0);
  });

  it("S8 makes key and kind permanent — there is no rename and no delete", async () => {
    const { cookie } = await asAdmin(app);
    const key = `t-${unique()}`;
    const created = await createType({ cookie }, { key, name: "Article", kind: "COLLECTION" });
    const id = created.json().contentType.id as string;

    // The guarantee is that these properties are ABSENT from the update schema,
    // which is a guarantee an added line removes with nothing to fail. So it is
    // asserted, and the row is checked afterwards rather than trusting the 400.
    expectValidationError(await patchType({ cookie }, id, { key: "renamed" }), "key");
    expectValidationError(await patchType({ cookie }, id, { kind: "SINGLETON" }), "kind");
    await expectPersisted("contentType", { id }, { key, kind: "COLLECTION" });
  });

  it("S7/S9 refuses a guest, a garbage token and the wrong capability, creating nothing", async () => {
    const body = { key: `t-${unique()}`, name: "Article", kind: "COLLECTION" };

    expectError(await createType({}, body), 401);
    expectError(await createType(GARBAGE, body), 401);
    expectError(await createType(await otherCapabilityAdmin(), body), 403, "FORBIDDEN");
    expectError(await createType({ cookie: (await asUser(app)).cookie }, body), 403);

    expect(await prisma.contentType.count()).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/content-types/ — the directory, which hides nothing", () => {
  it("S1/S2 lists every kind, and filters to one", async () => {
    const { cookie } = await asAdmin(app);
    await makeType(cookie);
    await makeType(cookie);
    await makeType(cookie, { kind: "SINGLETON", name: "Homepage" });

    const all = await listTypes({ cookie });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBe(3);

    const singletons = await listTypes({ cookie }, "?kind=SINGLETON");
    expect(singletons.json().total).toBe(1);
    expect(singletons.json().contentTypes[0].kind).toBe("SINGLETON");
  });

  it("S3 still lists a deactivated type — unlike the field picker", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    expect((await patchType({ cookie }, id, { isActive: false })).statusCode).toBe(200);

    // `GET /admin/content-fields/` defaults to hiding inactive rows and takes
    // `includeInactive`. This list has neither: a retired type is administered,
    // not offered, so it stays visible with the flag on it.
    const res = await listTypes({ cookie });
    expect(res.json().total).toBe(1);
    expect(res.json().contentTypes[0].isActive).toBe(false);
  });

  it("S4 answers an empty catalogue with an empty set, not a 404", async () => {
    const { cookie } = await asAdmin(app);
    const res = await listTypes({ cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ contentTypes: [], total: 0 });
  });

  it("S5/S6 pages without repeating or losing a row", async () => {
    const { cookie } = await asAdmin(app);
    for (let i = 0; i < 3; i += 1) await makeType(cookie);

    const first = await listTypes({ cookie }, "?pageSize=2&page=1");
    const second = await listTypes({ cookie }, "?pageSize=2&page=2");
    expect(first.json().total).toBe(3);

    const seen = [...first.json().contentTypes, ...second.json().contentTypes] as { id: string }[];
    expect(new Set(seen.map((t) => t.id)).size).toBe(3);

    const past = await listTypes({ cookie }, "?pageSize=2&page=50");
    expect(past.statusCode).toBe(200);
    expect(past.json().contentTypes).toEqual([]);
    expect(past.json().total).toBe(3);
  });

  it("S7/S8 refuses bad bounds, unknown parameters and an unknown kind by name", async () => {
    const { cookie } = await asAdmin(app);
    expectValidationError(await listTypes({ cookie }, "?page=0"), "page");
    expectValidationError(await listTypes({ cookie }, "?pageSize=99999"), "pageSize");
    expectValidationError(await listTypes({ cookie }, "?bogus=1"), "bogus");
    // An unknown kind is a bad request, not an empty page — the difference
    // between "nothing matched" and "you asked wrongly".
    expectValidationError(await listTypes({ cookie }, "?kind=NOPE"), "kind");
  });

  it("S11/S12 translates the display name and never the key", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie, { name: "Article" });
    const key = (await prisma.contentType.findUniqueOrThrow({ where: { id } })).key;
    await prisma.translation.create({
      data: {
        entityType: "contentType",
        entityId: id,
        field: "name",
        locale: "fa",
        value: "مقاله",
      },
    });

    const farsi = await listTypes({ cookie }, "?locale=fa");
    expect(farsi.statusCode).toBe(200);
    expect(farsi.json().contentTypes[0].name).toBe("مقاله");
    expect(farsi.headers["content-language"]).toBe("fa");
    // The key addresses every public URL and is never translated.
    expect(farsi.json().contentTypes[0].key).toBe(key);

    const unknown = await listTypes({ cookie }, "?locale=zz");
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json().contentTypes[0].name).toBe("Article");
  });

  it("S9/S10 refuses a guest, a garbage token, the wrong capability and a customer", async () => {
    expectError(await listTypes({}), 401);
    expectError(await listTypes(GARBAGE), 401);
    expectError(await listTypes(await otherCapabilityAdmin()), 403);
    expectError(await listTypes({ cookie: (await asUser(app)).cookie }), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/content-types/{id} — the record the whole CMS reads through", () => {
  it("S1/S2 returns the ordered fields with their per-assignment options", async () => {
    const { cookie } = await asAdmin(app);
    const empty = await makeType(cookie);
    expect((await readType({ cookie }, empty)).json().contentType.fields).toEqual([]);

    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta"]);
    const extra = await makeField(cookie, "gamma");
    expect(
      (await attach({ cookie }, typeId, { fieldId: extra, required: true, labelOverride: "Third" }))
        .statusCode,
    ).toBe(200);

    const res = await readType({ cookie }, typeId);
    expect(res.statusCode).toBe(200);
    const fields = res.json().contentType.fields as Record<string, unknown>[];
    expect(fields.map((f) => f.key)).toEqual(["alpha", "beta", "gamma"]);
    // The assignment's own options, not just the field ids — this response is
    // what the panel builds the whole field editor from.
    expect(fields[2]).toMatchObject({ required: true, labelOverride: "Third" });
    expect(ids).toHaveLength(2);
  });

  it("S3 returns searchable, which the list omits", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie, { searchable: true });

    expect((await readType({ cookie }, id)).json().contentType.searchable).toBe(true);
    // Reading the flag off the LIST would assert nothing: the list row does not
    // carry it, so `undefined` would compare equal to a missing value.
    expect((await listTypes({ cookie })).json().contentTypes[0].searchable).toBeUndefined();
  });

  it("S4 still returns a deactivated type", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    await patchType({ cookie }, id, { isActive: false });

    const res = await readType({ cookie }, id);
    expect(res.statusCode).toBe(200);
    expect(res.json().contentType.isActive).toBe(false);
  });

  it("S5 answers 404 for a missing id and for one that is not a cuid", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await readType({ cookie }, MISSING), 404, "NOT_FOUND");
    expectError(await readType({ cookie }, "not-an-id-at-all"), 404, "NOT_FOUND");
  });

  it("S6/S7/S8 refuses the unauthenticated and unprivileged, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);

    expectError(await readType({}, id), 401);
    expectError(await readType(GARBAGE, id), 401);
    expectError(await readType(await otherCapabilityAdmin(), id), 403);
    expectError(await readType({ cookie: (await asUser(app)).cookie }, id), 403);

    expectNoPii((await readType({ cookie }, id)).json());
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/content-types/{id} — everything except the two things that matter most", () => {
  it("🔴 F-042 — sale rules are not written through the type's config, and survive a config without them", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    const stored = { enabled: true, values: { min_quantity: 2 } };
    await prisma.contentType.update({ where: { id }, data: { config: { sale: stored } } });
    const saleOf = async () =>
      (
        (await prisma.contentType.findUniqueOrThrow({ where: { id } })).config as {
          sale?: unknown;
        } | null
      )?.sale;

    // A rule the sale-rules endpoint would check against the registry, the
    // caller's capabilities and its range, written here with a shape check only.
    const changed = await patchType({ cookie }, id, {
      config: { sale: { enabled: true, values: { min_quantity: -500 } } },
    });
    expect(expectError(changed, 422, "VALIDATION_FAILED").details?.fieldKeys).toEqual({
      "config.sale": "content.sale_rules_have_their_own_endpoint",
    });
    expect(await saleOf()).toEqual(stored);

    // Sent back as read, it is accepted: a panel saves the whole config.
    const same = await patchType({ cookie }, id, { config: { sale: stored } });
    expect(same.statusCode, same.body.slice(0, 240)).toBe(200);

    // A config without them, or none at all, keeps them.
    expect((await patchType({ cookie }, id, { config: { searchFields: [] } })).statusCode).toBe(
      200,
    );
    expect(await saleOf()).toEqual(stored);
    expect((await patchType({ cookie }, id, { config: null })).statusCode).toBe(200);
    expect(await saleOf()).toEqual(stored);
  });

  it("🔴 #1112 — a case type's form is the instance's, never one organisation's", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    const b = await prisma.organization.create({
      data: { key: `org-b-${Math.random().toString(36).slice(2, 8)}`, name: "B" },
    });
    const formIn = async (organizationId?: string) => {
      const slug = `intake-${Math.random().toString(36).slice(2, 8)}`;
      await prisma.form.create({
        data: {
          slug,
          title: "Intake",
          status: "PUBLISHED",
          ...(organizationId ? { organizationId } : {}),
        },
      });
      return slug;
    };
    const caseConfig = (formSlug: string) => ({
      config: {
        case: {
          enabled: true,
          label: "Case",
          formSlug,
          statuses: ["draft", "submitted"],
          initialStatus: "draft",
          terminalStatuses: ["submitted"],
        },
      },
    });

    const refused = await patchType({ cookie }, id, caseConfig(await formIn(b.id)));
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.details.fields).toHaveProperty("config.case.formSlug");
    const ours = await patchType({ cookie }, id, caseConfig(await formIn()));
    expect([ours.statusCode, ours.body.slice(0, 200)]).toEqual([200, ours.body.slice(0, 200)]);
  });

  it("S1/S2 applies two different payloads and leaves key and kind alone", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    const before = await prisma.contentType.findUniqueOrThrow({ where: { id } });

    expect(
      (await patchType({ cookie }, id, { name: "Long read", description: "Essays" })).statusCode,
    ).toBe(200);
    await expectPersisted(
      "contentType",
      { id },
      {
        name: "Long read",
        description: "Essays",
        key: before.key,
        kind: before.kind,
      },
    );

    expect(
      (await patchType({ cookie }, id, { isRoutable: true, isActive: false })).statusCode,
    ).toBe(200);
    await expectPersisted("contentType", { id }, { isRoutable: true, isActive: false });
    // Retirement does not hide the type from its own directory.
    expect((await listTypes({ cookie })).json().total).toBe(1);
  });

  it("S3 flipping searchable changes what the public search returns", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie, { searchable: true, isRoutable: true });
    await prisma.entry.create({
      data: {
        contentTypeId: id,
        slug: `zebra-${unique()}`,
        title: "Zebra crossing report",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

    // End to end through the PUBLIC endpoint, not through the column. A column
    // assertion would pass against a search that ignores the flag entirely,
    // which is the failure worth catching.
    expect((await app.inject({ method: "GET", url: "/search/?q=Zebra" })).json().total).toBe(1);

    expect((await patchType({ cookie }, id, { searchable: false })).statusCode).toBe(200);
    await expectPersisted("contentType", { id }, { searchable: false });
    expect((await app.inject({ method: "GET", url: "/search/?q=Zebra" })).json().total).toBe(0);
  });

  it("S4 refuses a config reference that names nothing real, and writes nothing", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);

    const res = await patchType({ cookie }, id, {
      config: { inheritsFrom: { fieldKey: "nope" } },
    });
    // Past AJV, so it is the SERVICE half of the envelope — 422 carrying the
    // path inside the config that failed (#1099). This scenario used to record
    // the opposite, a bare 400 with `details.fields` undefined, annotated "the
    // #833 family, asserted as it stands": #833 moved the four FIELD-config
    // surfaces and deliberately left the TYPE config behind. It is the same
    // request body and the same operator, so the shape is now the same too.
    const envelope = expectFieldValidationError(res, "config.inheritsFrom.fieldKey");
    expect(envelope.message).toContain("a field that links to another entry");
    expect(envelope.message).not.toContain("{");

    // The column is still NULL — never written. The DTO presents an unset
    // config as `{}`, so asserting the API's view here would have compared a
    // normalised value and said nothing about whether the write landed.
    await expectPersisted("contentType", { id }, { config: null });
    expect((await readType({ cookie }, id)).json().contentType.config).toEqual({});
  });

  it("S4 names every offending reference at once, reaching inside the array (#1099)", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);

    // Three independent references, each naming nothing: one plain property,
    // one nested, and one inside a list. None is a consequence of another, so
    // an operator porting a config from another instance should be told about
    // all three rather than about the first of three requests.
    const res = await patchType({ cookie }, id, {
      config: {
        breadcrumbParentField: "nope",
        specFormKey: `missing-${unique()}`,
        reverseRelations: [
          { key: "children", fromTypeKey: `no-such-type-${unique()}`, fromFieldKey: "parent" },
        ],
      },
    });
    const envelope = expectFieldValidationError(res);
    expect(Object.keys(envelope.details?.fields ?? {}).sort()).toEqual([
      "config.breadcrumbParentField",
      "config.reverseRelations[0].fromTypeKey",
      "config.specFormKey",
    ]);
    // A plural falls back to the generic sentence; a single offender keeps its
    // own, which S4 above asserts. Either way nothing is written.
    expect(envelope.message).not.toContain("{");
    await expectPersisted("contentType", { id }, { config: null });
  });

  it("S4c the fields a card carries: named fields of this type a card can carry, kept, and every other refused by path", async () => {
    const { cookie } = await asAdmin(app);
    const [id] = await typeWithFields(cookie, ["unit", "badge"]);
    const picture = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie },
      payload: { key: "picture", label: "Picture", type: "IMAGE" },
    });
    expect((await attach({ cookie }, id, { fieldId: picture.json().field.id })).statusCode).toBe(
      200,
    );

    const refused = await patchType({ cookie }, id, {
      config: { card: { fields: ["unit", "nope", "picture"] } },
    });
    const envelope = expectFieldValidationError(refused);
    expect(envelope.details?.fields).toEqual({
      "config.card.fields[1]": expect.stringContaining("nope"),
      "config.card.fields[2]": expect.stringContaining("picture"),
    });
    expectFieldValidationError(
      await patchType({ cookie }, id, { config: { card: { fields: ["unit", "unit"] } } }),
      "config.card.fields[1]",
    );
    await expectPersisted("contentType", { id }, { config: null });

    const kept = await patchType({ cookie }, id, {
      config: { card: { fields: ["badge", "unit"] } },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    await expectPersisted(
      "contentType",
      { id },
      { config: { card: { fields: ["badge", "unit"] } } },
    );
    expect((await readType({ cookie }, id)).json().contentType.config.card).toEqual({
      fields: ["badge", "unit"],
    });
  });

  it("S4d where a type's entries live: a pattern ending in its slug is kept, one that could not lead back is refused by path", async () => {
    const { cookie } = await asAdmin(app);
    const [id] = await typeWithFields(cookie, ["unit"]);

    for (const pathPattern of ["/{slug}/page", "/c/{locale}/{slug}"]) {
      const refused = await patchType({ cookie }, id, { config: { pathPattern } });
      expect(expectFieldValidationError(refused).details?.fields, pathPattern).toEqual({
        "config.pathPattern": expect.any(String),
      });
    }
    expectFieldValidationError(
      await patchType({ cookie }, id, {
        config: {
          hierarchy: { enabled: true, maxDepth: 3, composedUrls: true },
          pathPattern: "/c/{slug}",
        },
      }),
      "config.pathPattern",
    );
    await expectPersisted("contentType", { id }, { config: null });

    const kept = await patchType({ cookie }, id, {
      config: { pathPattern: "/collections/{slug}" },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    await expectPersisted(
      "contentType",
      { id },
      { config: { pathPattern: "/collections/{slug}" } },
    );
    expect((await readType({ cookie }, id)).json().contentType.config.pathPattern).toBe(
      "/collections/{slug}",
    );
  });

  it("S6 refuses an unknown property and an empty name by name", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    expectValidationError(await patchType({ cookie }, id, { nonsense: 1 }), "nonsense");
    expectValidationError(await patchType({ cookie }, id, { name: "" }), "name");
  });

  it("S7 answers 404 for a missing id and for one that is not a cuid", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await patchType({ cookie }, MISSING, { name: "X" }), 404, "NOT_FOUND");
    expectError(await patchType({ cookie }, "not-an-id-at-all", { name: "X" }), 404, "NOT_FOUND");
  });

  it("S8/S9 refuses the unauthenticated and unprivileged, leaving the row byte-identical", async () => {
    const { cookie } = await asAdmin(app);
    const id = await makeType(cookie);
    const before = await prisma.contentType.findUniqueOrThrow({ where: { id } });

    expectError(await patchType({}, id, { name: "Hijacked" }), 401);
    expectError(await patchType(GARBAGE, id, { name: "Hijacked" }), 401);
    expectError(await patchType(await otherCapabilityAdmin(), id, { name: "Hijacked" }), 403);
    expectError(
      await patchType({ cookie: (await asUser(app)).cookie }, id, { name: "Hijacked" }),
      403,
    );

    // `updatedAt` too: a refused write that touched the row on its way to the
    // 403 would still be caught.
    expect(await prisma.contentType.findUniqueOrThrow({ where: { id } })).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/content-types/{id}/fields — the best-guarded write in the bundle", () => {
  it("🔴 F-229 — an omitted `required` takes the definition's requiredByDefault; a sent one wins", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const mandatory = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie },
      payload: { key: "must_have", label: "Must", type: "TEXT", requiredByDefault: true },
    });
    const mandatoryId = mandatory.json().field.id as string;
    const other = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie },
      payload: { key: "must_too", label: "Must too", type: "TEXT", requiredByDefault: true },
    });
    const otherId = other.json().field.id as string;

    expect((await attach({ cookie }, typeId, { fieldId: mandatoryId })).statusCode).toBe(200);
    await expectPersisted(
      "contentTypeField",
      { contentTypeId: typeId, fieldId: mandatoryId },
      { required: true },
    );
    expect(
      (await attach({ cookie }, typeId, { fieldId: otherId, required: false })).statusCode,
    ).toBe(200);
    await expectPersisted(
      "contentTypeField",
      { contentTypeId: typeId, fieldId: otherId },
      { required: false },
    );
  });

  it("🔴 F-229 — a deactivated definition cannot be attached, and is named by the 422", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const fieldId = await makeField(cookie, "retired_one");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/admin/content-fields/${fieldId}/deactivate`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(200);

    const res = await attach({ cookie }, typeId, { fieldId });
    expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe("content.field_inactive");
    await expectRowCount("contentTypeField", { contentTypeId: typeId }, 0);
  });

  it("S1/S2 attaches two fields, appending each after the last", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const alpha = await makeField(cookie, "alpha");
    const beta = await makeField(cookie, "beta");

    expect((await attach({ cookie }, typeId, { fieldId: alpha })).statusCode).toBe(200);
    await expectPersisted(
      "contentTypeField",
      { contentTypeId: typeId, fieldId: alpha },
      {
        sortOrder: 0,
        required: false,
      },
    );

    const second = await attach({ cookie }, typeId, {
      fieldId: beta,
      required: true,
      labelOverride: "Subtitle",
    });
    expect(second.statusCode).toBe(200);
    await expectPersisted(
      "contentTypeField",
      { contentTypeId: typeId, fieldId: beta },
      {
        sortOrder: 1,
        required: true,
        labelOverride: "Subtitle",
      },
    );
    // The response is the whole type, not the assignment — what the builder
    // re-renders from.
    expect(second.json().contentType.fields).toHaveLength(2);
  });

  it("S2b #1109 — a computation nested three deep is taken, and a bad op deep inside it is not", async () => {
    // The computation schema refers to itself, and since #1109 it is a SHARED
    // schema the route names by reference, so both halves of the recursion are
    // asserted through the endpoint: a legal nesting validates, and an op
    // outside the enum is refused where only the recursive reference reaches it.
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const nested = (op: string) => ({
      op: "concat",
      args: ["a", { op: "coalesce", args: [null, { op, args: ["b", "c"] }] }],
    });

    const taken = await attach({ cookie }, typeId, {
      fieldId: await makeField(cookie, "alpha"),
      computed: nested("concat"),
    });
    expect(taken.statusCode, taken.body).toBe(200);
    await expectPersisted(
      "contentTypeField",
      { contentTypeId: typeId },
      { computed: nested("concat") },
    );

    const refused = await attach({ cookie }, typeId, {
      fieldId: await makeField(cookie, "beta"),
      computed: nested("eval"),
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().error.code).toBe("REQUEST_VALIDATION");
  });

  it("S3 writes an explicit sortOrder verbatim — nothing normalises positions (#1088)", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha"]);
    const beta = await makeField(cookie, "beta");

    expect((await attach({ cookie }, typeId, { fieldId: beta, sortOrder: 7 })).statusCode).toBe(
      200,
    );
    // A FREE explicit position is still written verbatim, and contiguity is
    // still not promised: the type now sits at 0 and 7. What #1088 changed is
    // only what happens when the requested position is already taken — see S3b
    // — and the invariant that would make positions contiguous is on #843.
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 7]);
  });

  it("S3b 🔴 #1088 — a colliding explicit sortOrder does not write a duplicate", async () => {
    // It used to be taken on trust: `sortOrder: body.sortOrder ?? type.fields.length`
    // never looked at the positions already stored, so two fields could sit on
    // one ordinal and the builder's order became whatever the database felt
    // like returning.
    //
    // Not a 409: attaching a field is an act the operator asked for, and
    // refusing it over an ordinal they cannot see is a wall. It lands after the
    // last one, and the reorder endpoint — which validates a whole permutation,
    // the only context in which a position means anything — stays the way to
    // place a field precisely.
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha", "beta"]);
    const gamma = await makeField(cookie, "gamma");

    expect((await attach({ cookie }, typeId, { fieldId: gamma, sortOrder: 0 })).statusCode).toBe(
      200,
    );
    const after = (await positions(typeId)).map((p) => p.sortOrder);
    expect(after, "two fields were written onto one position").toEqual([...new Set(after)]);
    expect(after).toEqual([0, 1, 2]);
  });

  it("S3c 🔴 #1088 — the default lands after the last, not on the COUNT, after a detach", async () => {
    // The half that bites without anybody doing anything unusual.
    // `type.fields.length` is the next free position only while the positions
    // are a gapless 0..n-1. Detach the middle of 0,1,2 and the count is 2 —
    // which is taken — so the next attach collided with an existing field
    // every time, silently.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta", "gamma"]);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1, 2]);

    const detached = await app.inject({
      method: "DELETE",
      url: `/admin/content-types/${typeId}/fields/${ids[1]}`,
      headers: { cookie },
    });
    expect(detached.statusCode, detached.body.slice(0, 200)).toBeLessThan(300);

    const delta = await makeField(cookie, "delta");
    expect((await attach({ cookie }, typeId, { fieldId: delta })).statusCode).toBe(200);

    const after = (await positions(typeId)).map((p) => p.sortOrder);
    expect(after, "the default collided with the field at the count's position").toEqual([
      ...new Set(after),
    ]);
    expect(after).toEqual([0, 2, 3]);
  });

  it("S4 refuses the same field twice with 409, leaving one assignment", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha"]);

    expectError(await attach({ cookie }, typeId, { fieldId: ids[0] }), 409, "CONFLICT");
    expect(await prisma.contentTypeField.count({ where: { contentTypeId: typeId } })).toBe(1);
  });

  it("S5 refuses a visibleWhen naming a field the type does not have", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha"]);
    const beta = await makeField(cookie, "beta");

    // Refused at DEFINITION time: a condition naming nothing, found while
    // validating a record, is somebody else's save failing for a reason they
    // did not cause and cannot fix.
    const res = await attach({ cookie }, typeId, {
      fieldId: beta,
      visibleWhen: { field: "no_such_field", equals: "yes" },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(await prisma.contentTypeField.count({ where: { contentTypeId: typeId } })).toBe(1);
  });

  it("S6/S7 refuses an unknown field id and a malformed body, attaching nothing", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);

    // The two halves of one envelope, side by side (#1099). An id that is
    // ABSENT is a schema failure — 400 `REQUEST_VALIDATION` from AJV — and an
    // id that is PRESENT and names no row is a service failure — 422
    // `VALIDATION_FAILED`. Different layer, different status, and the same
    // `details.fields` naming `fieldId`, which is the half a panel renders
    // from. It used to be a bare 400 with no pointer at all.
    expectFieldValidationError(await attach({ cookie }, typeId, { fieldId: MISSING }), "fieldId");
    expectValidationError(await attach({ cookie }, typeId, {}), "fieldId");
    expectValidationError(
      await attach({ cookie }, typeId, { fieldId: MISSING, nonsense: 1 }),
      "nonsense",
    );

    expect(await prisma.contentTypeField.count({ where: { contentTypeId: typeId } })).toBe(0);
  });

  it("S8 answers 404 for a type that does not exist", async () => {
    const { cookie } = await asAdmin(app);
    const alpha = await makeField(cookie, "alpha");
    expectError(await attach({ cookie }, MISSING, { fieldId: alpha }), 404, "NOT_FOUND");
  });

  it("S9/S10 refuses the unauthenticated and unprivileged, attaching nothing", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const alpha = await makeField(cookie, "alpha");

    expectError(await attach({}, typeId, { fieldId: alpha }), 401);
    expectError(await attach(GARBAGE, typeId, { fieldId: alpha }), 401);
    expectError(await attach(await otherCapabilityAdmin(), typeId, { fieldId: alpha }), 403);

    expect(await prisma.contentTypeField.count({ where: { contentTypeId: typeId } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/content-types/{id}/fields/{fieldId} — #349: edited where it is attached", () => {
  const edit = (cookie: string, typeId: string, fieldId: string, payload: object) =>
    app.inject({
      method: "PATCH",
      url: `/admin/content-types/${typeId}/fields/${fieldId}`,
      headers: { cookie },
      payload,
    });

  it("🔴 changes what is sent and keeps the rest, also on a field another one's condition names", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, [alpha]] = await typeWithFields(cookie, ["alpha"]);
    const beta = await makeField(cookie, "beta");
    await attach({ cookie }, typeId, {
      fieldId: beta,
      visibleWhen: { field: "alpha", equals: "yes" },
      group: "seo",
    });
    const before = await positions(typeId);

    // A detach is a 409 here, so there was no way to change it at all.
    const res = await edit(cookie, typeId, alpha!, { required: true, labelOverride: "First" });
    expect(res.statusCode, res.body).toBe(200);
    const where = (fieldId: string) => ({
      contentTypeId_fieldId: { contentTypeId: typeId, fieldId },
    });
    expect(await prisma.contentTypeField.findUniqueOrThrow({ where: where(alpha!) })).toMatchObject(
      { required: true, labelOverride: "First", group: null },
    );
    expect(await positions(typeId)).toEqual(before);

    expect((await edit(cookie, typeId, beta, { labelOverride: "Second" })).statusCode).toBe(200);
    expect(await prisma.contentTypeField.findUniqueOrThrow({ where: where(beta) })).toMatchObject({
      group: "seo",
      visibleWhen: { field: "alpha", equals: "yes" },
    });
    expect((await edit(cookie, typeId, beta, { visibleWhen: null })).statusCode).toBe(200);
    expect(await prisma.contentTypeField.findUniqueOrThrow({ where: where(beta) })).toMatchObject({
      group: "seo",
      visibleWhen: null,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "content_type.config_update", targetId: typeId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.metadata).toMatchObject({ field: "beta", changed: ["visibleWhen"] });
  });

  it("holds a condition and a permission to what an attach holds them to", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, [alpha, beta]] = await typeWithFields(cookie, ["alpha", "beta"]);
    expect(
      (await edit(cookie, typeId, beta!, { visibleWhen: { field: "alpha", equals: 1 } }))
        .statusCode,
    ).toBe(200);
    for (const [body, key] of [
      [{ visibleWhen: { field: "beta", equals: 1 } }, "field.condition_cycle"],
      [{ visibleWhen: { field: "nowhere", equals: 1 } }, "field.condition_unknown_field"],
      [{ readPermission: "no_such.permission" }, "field.permission_unknown"],
    ] as const) {
      const res = await edit(cookie, typeId, alpha!, body);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.body).toContain(key);
    }
    expect(
      (await edit(cookie, typeId, alpha!, {})).statusCode,
      "an empty change is no change",
    ).toBe(400);
  });

  it("is a 404 for a field that is not attached, and needs content_types.edit from the root", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha"]);
    const loose = await makeField(cookie, "loose");
    expectError(await edit(cookie, typeId, loose, { required: true }), 404, "NOT_FOUND");
    const other = await otherCapabilityAdmin();
    expectError(await edit(other.cookie, typeId, loose, { required: true }), 403, "FORBIDDEN");
  });
});

describe("DELETE /admin/content-types/{id}/fields/{fieldId} — one guard, about the wrong subject", () => {
  it("S1/S2 detaches a field and leaves its neighbour alone", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta"]);

    const res = await detach({ cookie }, typeId, ids[0]!);
    expect(res.statusCode).toBe(200);
    await expectGone("contentTypeField", { contentTypeId: typeId, fieldId: ids[0] });
    expect((res.json().contentType.fields as { key: string }[]).map((f) => f.key)).toEqual([
      "beta",
    ]);

    // The field DEFINITION survives the detach — only the assignment goes.
    await expectPersisted("contentFieldDefinition", { id: ids[0] }, { key: "alpha" });
    await expectPersisted("contentTypeField", { contentTypeId: typeId, fieldId: ids[1] }, {});
  });

  it("S3 refuses a detach another field's condition depends on, keeping both", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha"]);
    const beta = await makeField(cookie, "beta");
    expect(
      (
        await attach({ cookie }, typeId, {
          fieldId: beta,
          visibleWhen: { field: "alpha", equals: "yes" },
        })
      ).statusCode,
    ).toBe(200);

    // Removing a field is how a condition comes to name one that does not
    // exist, without anybody editing a condition — which a write-time check on
    // conditions alone could never have caught.
    const res = await detach({ cookie }, typeId, ids[0]!);
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.message).toMatch(/beta/);
    expect(await prisma.contentTypeField.count({ where: { contentTypeId: typeId } })).toBe(2);
  });

  it("S4 detaches a field holding entry values and REPORTS the count (#844)", async () => {
    // The operator asked for this removal — unlike #825's rename, where they
    // asked for a label change and got a schema migration — so it is reported
    // rather than refused. The values are unreferenced, not destroyed, and a
    // re-attach reaches them again.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta"]);
    for (const title of ["One", "Two"]) {
      await prisma.entry.create({
        data: {
          contentTypeId: typeId,
          slug: `e_${unique()}`,
          title,
          data: { alpha: "value here", beta: "other" },
        },
      });
    }
    // A third entry that never answered `alpha`: the count is of entries HOLDING
    // a value, not of entries of the type, and those two numbers have to differ
    // or the assertion cannot tell them apart.
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        slug: `e_${unique()}`,
        title: "Three",
        data: { beta: "other" },
      },
    });

    const res = await detach({ cookie }, typeId, ids[0]!);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().orphanedValues).toBe(2);
    await expectGone("contentTypeField", { contentTypeId: typeId, fieldId: ids[0] });
    // Unreferenced, not destroyed — the sentence the count exists to make true.
    const rows = await prisma.entry.findMany({ where: { contentTypeId: typeId } });
    expect(
      rows.filter((r) => (r.data as Record<string, unknown>).alpha !== undefined),
    ).toHaveLength(2);
  });

  it("S4b scopes the count to THIS type, not to every entry sharing the definition (#844)", async () => {
    // A field definition is shared. Detaching it here changes nothing for any
    // other type that uses it, so a count over all entries would report a
    // consequence this act does not have — worse than no count, because an
    // operator told "400 entries" when 12 are theirs has been told something
    // false.
    const { cookie } = await asAdmin(app);
    const [mine, ids] = await typeWithFields(cookie, ["alpha"]);
    const theirs = await makeType(cookie);
    expect((await attach({ cookie }, theirs, { fieldId: ids[0] })).statusCode).toBe(200);

    await prisma.entry.create({
      data: { contentTypeId: mine, slug: `e_${unique()}`, title: "Mine", data: { alpha: "a" } },
    });
    for (const title of ["T1", "T2", "T3"]) {
      await prisma.entry.create({
        data: { contentTypeId: theirs, slug: `e_${unique()}`, title, data: { alpha: "a" } },
      });
    }

    const res = await detach({ cookie }, mine, ids[0]!);
    expect(res.statusCode).toBe(200);
    expect(res.json().orphanedValues).toBe(1);
    // And the other type still has the field attached — a shared definition is
    // not detached from everybody.
    expect(
      await prisma.contentTypeField.count({ where: { contentTypeId: theirs, fieldId: ids[0] } }),
    ).toBe(1);
  });

  it("S4c reports 0 rather than omitting the count when nothing is orphaned (#844)", async () => {
    // A count that appears only when it is interesting is a count a client has
    // to guess about. Zero is an answer.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha"]);

    const res = await detach({ cookie }, typeId, ids[0]!);
    expect(res.statusCode).toBe(200);
    expect(res.json().orphanedValues).toBe(0);
  });

  it("S5 answers 404 for a field that was never attached (#844)", async () => {
    // `detachField` is a `deleteMany`, which succeeds having matched nothing, so
    // a caller with the wrong field id used to be told the same thing as one
    // with the right id — a 200 carrying a content type that never held the
    // field. The type's own 404 was checked before the delete and did work,
    // which is why this looked covered.
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha"]);
    const unattached = await makeField(cookie, "orphan");

    expectError(await detach({ cookie }, typeId, unattached), 404, "NOT_FOUND");
    expectError(await detach({ cookie }, typeId, MISSING), 404, "NOT_FOUND");
  });

  it("S6 answers 404 for a type that does not exist", async () => {
    const { cookie } = await asAdmin(app);
    const alpha = await makeField(cookie, "alpha");
    expectError(await detach({ cookie }, MISSING, alpha), 404, "NOT_FOUND");
  });

  it("S7/S8 refuses the unauthenticated and unprivileged, and the assignment survives", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha"]);

    expectError(await detach({}, typeId, ids[0]!), 401);
    expectError(await detach(GARBAGE, typeId, ids[0]!), 401);
    expectError(await detach(await otherCapabilityAdmin(), typeId, ids[0]!), 403);

    await expectPersisted("contentTypeField", { contentTypeId: typeId, fieldId: ids[0] }, {});
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/content-types/{id}/fields/reorder — atomic, and not total", () => {
  it("S1/S2/S3 applies two complete permutations, contiguously, and reads back", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta", "gamma"]);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1, 2]);

    const reversed = [...ids].reverse();
    const first = await reorder({ cookie }, typeId, { fieldIds: reversed });
    expect(first.statusCode).toBe(200);
    expect(await positions(typeId)).toEqual(
      reversed.map((fieldId, sortOrder) => ({ fieldId, sortOrder })),
    );
    // The response and the record agree — this endpoint returns the whole type.
    expect((first.json().contentType.fields as { key: string }[]).map((f) => f.key)).toEqual([
      "gamma",
      "beta",
      "alpha",
    ]);
    expect(
      ((await readType({ cookie }, typeId)).json().contentType.fields as { key: string }[]).map(
        (f) => f.key,
      ),
    ).toEqual(["gamma", "beta", "alpha"]);

    // A second, different permutation — not one golden case.
    const rotated = [ids[1]!, ids[2]!, ids[0]!];
    expect((await reorder({ cookie }, typeId, { fieldIds: rotated })).statusCode).toBe(200);
    expect(await positions(typeId)).toEqual(
      rotated.map((fieldId, sortOrder) => ({ fieldId, sortOrder })),
    );
  });

  it("S4 refuses a subset that leaves two fields sharing a position (#843)", async () => {
    // Measured today: 200, and `alpha` and `gamma` both end up at position 0.
    // The rendered order is then decided by whatever tiebreaker the query
    // applies, so two reads of the same type can disagree.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta", "gamma"]);

    expectError(await reorder({ cookie }, typeId, { fieldIds: [ids[2]!] }), 400);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1, 2]);
  });

  it("S5 refuses an id not attached to this type (#843)", async () => {
    // Today the unknown id is silently ignored by the scoped `updateMany`.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta"]);

    expectError(await reorder({ cookie }, typeId, { fieldIds: [...ids, MISSING] }), 400);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1]);
  });

  it("S6 refuses a duplicated id (#843)", async () => {
    // Today: 200, and because the repeated id is written twice the whole set
    // ends up at 1,2,3 rather than 0,1,2.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta", "gamma"]);

    expectError(
      await reorder({ cookie }, typeId, { fieldIds: [ids[0]!, ids[0]!, ids[1]!, ids[2]!] }),
      400,
    );
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1, 2]);
  });

  it("S7 refuses a field belonging to another content type (#843)", async () => {
    // The sharpest of the four. The scoped `updateMany` correctly refuses to
    // write across types — and the foreign id still CONSUMES an index, so
    // naming somebody else's field shifts this type's whole order by one. The
    // guard against the cross-type write is what produces the cross-type effect.
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta", "gamma"]);
    const [, otherIds] = await typeWithFields(cookie, ["delta"]);

    expectError(await reorder({ cookie }, typeId, { fieldIds: [otherIds[0]!, ...ids] }), 400);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1, 2]);
  });

  it("S7b refuses an empty list, which used to mean nothing at all (#843)", async () => {
    // The issue's fourth measured row. `{ fieldIds: [] }` answered 200 and left
    // every position untouched — a request that says "this is the new order"
    // and describes no order. It is a subset of the attached set like any other.
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha", "beta"]);

    expectError(await reorder({ cookie }, typeId, { fieldIds: [] }), 400);
    expect((await positions(typeId)).map((p) => p.sortOrder)).toEqual([0, 1]);
  });

  it("S8 refuses a malformed body by name", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId] = await typeWithFields(cookie, ["alpha"]);

    expectValidationError(await reorder({ cookie }, typeId, { fieldIds: "nope" }), "fieldIds");
    expectValidationError(await reorder({ cookie }, typeId, {}), "fieldIds");
    expectValidationError(
      await reorder({ cookie }, typeId, { fieldIds: [], nonsense: 1 }),
      "nonsense",
    );
  });

  it("S9 answers 404 for a type that does not exist", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await reorder({ cookie }, MISSING, { fieldIds: [] }), 404, "NOT_FOUND");
  });

  it("S10/S11 refuses the unauthenticated and unprivileged, leaving the order alone", async () => {
    const { cookie } = await asAdmin(app);
    const [typeId, ids] = await typeWithFields(cookie, ["alpha", "beta"]);
    const reversed = [...ids].reverse();

    expectError(await reorder({}, typeId, { fieldIds: reversed }), 401);
    expectError(await reorder(GARBAGE, typeId, { fieldIds: reversed }), 401);
    expectError(await reorder(await otherCapabilityAdmin(), typeId, { fieldIds: reversed }), 403);

    expect(await positions(typeId)).toEqual(
      ids.map((fieldId, sortOrder) => ({ fieldId, sortOrder })),
    );
  });
});

describe("🔒 #1449 — a content type is the instance's to create and change", () => {
  // A type has no organisation: every organisation's entries are of the same
  // types, and its fields and their order decide how each one is written and
  // composed. A tenant's operator holding `content:manage` reshaped all of
  // them. The rule is #1448's: acting in the root organisation, or holding the
  // permission with `:all_orgs`.
  async function tenant(scope: "" | "@all_orgs" = "") {
    const key = `org${unique()}`;
    const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
    return asOperatorIn(app, organization, [`content:manage${scope}` as "content:manage"]);
  }

  /** What a write could change, read back whole. */
  async function snapshot(typeId: string) {
    return {
      type: await prisma.contentType.findUniqueOrThrow({ where: { id: typeId } }),
      fields: await positions(typeId),
    };
  }

  type Call = (
    headers: Record<string, string>,
    typeId: string,
    fieldIds: string[],
    spare: string,
  ) => ReturnType<typeof createType>;
  const ROUTES: ReadonlyArray<readonly [string, Call]> = [
    ["POST /", (h) => createType(h, { key: `t-${unique()}`, name: "Theirs", kind: "COLLECTION" })],
    ["PATCH /{id}", (h, id) => patchType(h, id, { name: "Renamed" })],
    ["POST /{id}/fields", (h, id, _f, spare) => attach(h, id, { fieldId: spare })],
    ["PATCH /{id}/fields/reorder", (h, id, f) => reorder(h, id, { fieldIds: [...f].reverse() })],
    ["DELETE /{id}/fields/{fieldId}", (h, id, f) => detach(h, id, f[0]!)],
  ];

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const { cookie } = await asAdmin(app);
      const [typeId, fieldIds] = await typeWithFields(cookie, [`a_${unique()}`, `b_${unique()}`]);
      const spare = await makeField(cookie, `c_${unique()}`);
      const before = await snapshot(typeId);
      const types = await prisma.contentType.count();
      const operator = await tenant();

      const res = await call(operator.headers, typeId, fieldIds, spare);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("content.types_are_the_instances");
      expect(await snapshot(typeId)).toEqual(before);
      expect(await prisma.contentType.count()).toBe(types);
    },
  );

  it.each(ROUTES)("lets the instance's operator %s: acting in the root", async (_route, call) => {
    const { cookie } = await asAdmin(app);
    const [typeId, fieldIds] = await typeWithFields(cookie, [`a_${unique()}`, `b_${unique()}`]);
    const spare = await makeField(cookie, `c_${unique()}`);
    const res = await call({ cookie }, typeId, fieldIds, spare);
    expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
  });

  it("lets a tenant's operator holding the permission `:all_orgs` change one", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const supervisor = await tenant("@all_orgs");
    const res = await patchType(supervisor.headers, typeId, { name: "Renamed" });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("contentType", { id: typeId }, { name: "Renamed" });
  });

  it("still lets a tenant's operator read the types", async () => {
    const { cookie } = await asAdmin(app);
    const typeId = await makeType(cookie);
    const operator = await tenant();
    expect((await listTypes(operator.headers)).statusCode).toBe(200);
    expect((await readType(operator.headers, typeId)).statusCode).toBe(200);
  });
});
