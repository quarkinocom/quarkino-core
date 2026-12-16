import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Define "address" once (M58 T58.4, #193).
 *
 * ## The claim, and how it is asserted
 *
 * AC 1 says two surfaces using one set validate IDENTICALLY, and says it must
 * be asserted by running the same value through both rather than by reading the
 * code. `group` is accepted on exactly two surfaces — `content` and `spec` —
 * which is what makes that a claim about this system rather than about a future
 * one, and the first test below is that comparison.
 *
 * ## The evolution rules are the task
 *
 * A field set is a schema and every schema eventually changes. The three cases
 * are answered differently on purpose:
 *
 *   - **gains** a member: applied everywhere, stored values stay valid, the new
 *     member is absent-and-optional. Nothing to decide.
 *   - **loses** one: refused while entries still answer it, forced explicitly,
 *     audited when forced — and the values are RETAINED and become unreachable
 *     rather than deleted, because a member removed by mistake must not take
 *     the data with it.
 *   - 🔴 **retypes** one: refused outright, with no force path. `"12"` read as
 *     text and `"12"` read as a number are the same bytes and a different fact,
 *     and nothing downstream would report the change.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { validateContentData } = await import("../../src/services/content/field-validation.js");
const { resolveFields } = await import("../../src/services/content/entry-mappers.js");
const { validateSpecValues } = await import("../../src/services/spec/spec-validation.js");
const { toResolvedSpecKey } = await import("../../src/models/spec/spec.mappers.js");
const { classificationOf } = await import("../../src/services/privacy/personal-data.js");

let app: FastifyInstance;
let admin: { cookie: string };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  admin = await asAdmin(app);
});

const ADDRESS = [
  { key: "street", label: "Street", type: "TEXT", required: true },
  { key: "city", label: "City", type: "TEXT" },
  { key: "postcode", label: "Postcode", type: "TEXT", config: { maxLength: 8 } },
];

async function makeSet(members: unknown[] = ADDRESS, key = "address") {
  const res = await app.inject({
    method: "POST",
    url: "/admin/field-sets",
    headers: { cookie: admin.cookie },
    payload: { key, name: "Postal address", members },
  });
  expect(res.statusCode, res.payload).toBe(201);
  return res.json().fieldSet as { id: string; key: string; usedBy: number };
}

/** A content GROUP field that applies the set, attached to a type. */
async function applyToContent(setKey = "address") {
  const created = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: { cookie: admin.cookie },
    payload: { key: "billing", label: "Billing address", type: "GROUP", fieldSetKey: setKey },
  });
  expect(created.statusCode, created.payload).toBe(201);
  const field = created.json().field as { id: string; key: string };
  const type = await prisma.contentType.create({
    data: { key: "invoice", name: "Invoice", kind: "COLLECTION" },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: type.id, fieldId: field.id, sortOrder: 0 },
  });
  return { field, type };
}

const NO_IO = {
  resolveReferenceTypes: () => Promise.resolve(new Map<string, string>()),
  resolveAssetKinds: () => Promise.resolve(new Map()),
};

describe("a named shape, applied (T58.4)", () => {
  it("🔴 AC 1 — the same set validates identically on content and on spec", async () => {
    await makeSet();
    const { type } = await applyToContent();

    // The spec half: a GROUP key applying the same set.
    const form = await prisma.specForm.create({ data: { key: "sheet", name: "Sheet" } });
    const group = await prisma.specGroup.create({
      data: { formId: form.id, name: "Shipping" },
    });
    const created = await app.inject({
      method: "POST",
      url: `/admin/spec-forms/${form.id}/groups/${group.id}/keys`,
      headers: { cookie: admin.cookie },
      payload: { key: "billing", label: "Billing address", type: "GROUP", fieldSetKey: "address" },
    });
    expect(created.statusCode, created.payload).toBe(201);

    // One value, both engines. Compared rather than eyeballed: the members were
    // written once, so the two answers can only differ if the shape did.
    const value = [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }];
    const loaded = await prisma.contentType.findUniqueOrThrow({
      where: { id: type.id },
      include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
    });
    const content = await validateContentData(resolveFields(loaded), { billing: value }, NO_IO);
    expect(content.errors).toEqual({});

    const keys = (await prisma.specKey.findMany({ where: { groupId: group.id } })).map(
      toResolvedSpecKey,
    );
    const spec = validateSpecValues(keys, { [keys[0]!.id]: value });

    expect(spec.errors).toEqual({});
    expect(spec.values[keys[0]!.id]).toEqual(content.values.billing);

    // …and a value that is wrong is wrong on both, with the same path.
    const badContent = await validateContentData(
      resolveFields(loaded),
      { billing: [{ city: "Milano" }] },
      NO_IO,
    );
    const badSpec = validateSpecValues(keys, { [keys[0]!.id]: [{ city: "Milano" }] });
    expect(Object.keys(badContent.errors)).toContain("billing[0].street");
    expect(Object.keys(badSpec.errors).join()).toContain("[0].street");
  });

  it("🔒 AC 2 — a set carrying a type the surface does not accept is refused, naming the member", async () => {
    // An image is a perfectly good content member and is not a spec member:
    // `SURFACE_TYPES` gives a spec six simple types and `group`.
    await makeSet([...ADDRESS, { key: "photo", label: "Photo", type: "IMAGE" }], "with_photo");

    const form = await prisma.specForm.create({ data: { key: "sheet", name: "Sheet" } });
    const group = await prisma.specGroup.create({
      data: { formId: form.id, name: "G" },
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/spec-forms/${form.id}/groups/${group.id}/keys`,
      headers: { cookie: admin.cookie },
      payload: { key: "billing", label: "Billing", type: "GROUP", fieldSetKey: "with_photo" },
    });

    expect(res.statusCode).toBe(422);
    const body = JSON.stringify(res.json());
    expect(body, "the refusal must name the member, not just the set").toContain("photo");
  });

  it("AC 3 — a set that GAINS a member leaves stored values valid, and the member is optional", async () => {
    const set = await makeSet();
    const { type } = await applyToContent();
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: "one",
        urlEncode: "one-en",
        title: "One",
        data: { billing: [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }] },
      },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/field-sets/${set.id}`,
      headers: { cookie: admin.cookie },
      payload: { members: [...ADDRESS, { key: "country", label: "Country", type: "TEXT" }] },
    });
    expect(res.statusCode, res.payload).toBe(200);

    // The definition took the new member without being touched…
    const definition = await prisma.contentFieldDefinition.findFirstOrThrow({
      where: { key: "billing" },
    });
    const members = (definition.config as { subFields?: { key: string }[] }).subFields ?? [];
    expect(members.map((m) => m.key)).toEqual(["street", "city", "postcode", "country"]);

    // …and the entry that predates it still validates, with `country` absent.
    const loaded = await prisma.contentType.findUniqueOrThrow({
      where: { id: type.id },
      include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
    });
    const { errors, values } = await validateContentData(
      resolveFields(loaded),
      entry.data as Record<string, unknown>,
      NO_IO,
    );
    expect(errors).toEqual({});
    expect((values.billing as { country?: unknown }[])[0]?.country ?? null).toBeNull();
  });

  it("🔴 AC 3 — removing a member with stored values is refused, then forced, and the values SURVIVE", async () => {
    const set = await makeSet();
    const { type } = await applyToContent();
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: "one",
        urlEncode: "one-en",
        title: "One",
        data: { billing: [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }] },
      },
    });

    const without = ADDRESS.filter((member) => member.key !== "postcode");
    const refused = await app.inject({
      method: "PATCH",
      url: `/admin/field-sets/${set.id}`,
      headers: { cookie: admin.cookie },
      payload: { members: without },
    });
    expect(refused.statusCode).toBe(409);
    expect(JSON.stringify(refused.json()), "the refusal must name what it would orphan").toContain(
      "postcode",
    );

    const forced = await app.inject({
      method: "PATCH",
      url: `/admin/field-sets/${set.id}`,
      headers: { cookie: admin.cookie },
      payload: { members: without, force: true },
    });
    expect(forced.statusCode, forced.payload).toBe(200);

    // Retained and unreachable, not deleted. A member removed by mistake must
    // not take the data with it — the row still holds the answer, and putting
    // the member back makes it readable again.
    const entry = await prisma.entry.findFirstOrThrow({ where: { slug: "one" } });
    const stored = (entry.data as { billing: Record<string, unknown>[] }).billing[0];
    expect(stored?.postcode).toBe("20121");
  });

  it("🔴 AC 4 — a member whose TYPE changes is refused, with no force path", async () => {
    const set = await makeSet();
    await applyToContent();

    const retyped = ADDRESS.map((member) =>
      member.key === "postcode" ? { ...member, type: "NUMBER" } : member,
    );
    for (const payload of [{ members: retyped }, { members: retyped, force: true }]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/field-sets/${set.id}`,
        headers: { cookie: admin.cookie },
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(422);
      expect(JSON.stringify(res.json())).toContain("postcode");
    }

    // Unchanged — the refusal ran before anything was written.
    const after = await prisma.fieldSet.findUniqueOrThrow({ where: { id: set.id } });
    const members = after.members as { key: string; type: string }[];
    expect(members.find((m) => m.key === "postcode")?.type).toBe("TEXT");
  });

  it("🔒 AC 5 — a duplicate member key is refused with both positions, and two sources are refused", async () => {
    const duplicate = await app.inject({
      method: "POST",
      url: "/admin/field-sets",
      headers: { cookie: admin.cookie },
      payload: {
        key: "broken",
        name: "Broken",
        members: [
          { key: "city", label: "City", type: "TEXT" },
          { key: "city", label: "Town", type: "TEXT" },
        ],
      },
    });
    expect(duplicate.statusCode).toBe(422);
    expect(JSON.stringify(duplicate.json())).toContain("city");

    // A definition that declares its own members AND names a set has two
    // sources for one shape. Refused rather than resolved by a precedence rule
    // nobody would remember.
    await makeSet();
    const both = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie: admin.cookie },
      payload: {
        key: "billing",
        label: "Billing",
        type: "GROUP",
        fieldSetKey: "address",
        config: { subFields: [{ key: "line1", label: "Line 1", type: "TEXT" }] },
      },
    });
    expect(both.statusCode).toBe(409);
  });

  it("AC 6 — the metadata reports the set BESIDE the expansion", async () => {
    await makeSet();
    const { type } = await applyToContent();

    const res = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode, res.payload).toBe(200);
    const field = (res.json().fields as { key: string; fieldSet: string; config: unknown }[])[0];
    expect(field?.fieldSet).toBe("address");
    // Beside, not instead: a panel that knows nothing about field sets renders
    // the group exactly as it always did.
    const config = field?.config as { subFields?: { key: string }[] };
    expect(config.subFields?.map((m) => m.key)).toEqual(["street", "city", "postcode"]);
  });

  it("🔴 AC 8 — a member's condition is evaluated PER ITEM, and composes with the owner's", async () => {
    // The only thing "a sibling" can mean inside a repeatable set is the other
    // answers in the same row, so that is what a member's condition reads. The
    // composition with the owner's is an AND by construction: a member of a
    // hidden group is never reached, so most restrictive wins without a rule
    // having to say so.
    await makeSet([
      { key: "has_flat", label: "Has a flat number?", type: "BOOLEAN" },
      {
        key: "flat",
        label: "Flat",
        type: "TEXT",
        required: true,
        visibleWhen: { field: "has_flat", equals: true },
      },
    ]);
    const { type } = await applyToContent();
    const loaded = await prisma.contentType.findUniqueOrThrow({
      where: { id: type.id },
      include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
    });
    const fields = resolveFields(loaded);

    // Row one answers the flag and the member is required; row two does not,
    // and the member's `required` does not apply to it.
    const both = await validateContentData(
      fields,
      { billing: [{ has_flat: true, flat: "3B" }, { has_flat: false }] },
      NO_IO,
    );
    expect(both.errors).toEqual({});

    // …and the same row without the answer fails, per item, at its own path.
    const missing = await validateContentData(fields, { billing: [{ has_flat: true }] }, NO_IO);
    expect(Object.keys(missing.errors)).toEqual(["billing[0].flat"]);

    // A value submitted for a hidden member is refused, not stored: the row
    // says the question was not asked.
    const sneaked = await validateContentData(
      fields,
      { billing: [{ has_flat: false, flat: "3B" }] },
      NO_IO,
    );
    expect(Object.keys(sneaked.errors)).toEqual(["billing[0].flat"]);
  });

  it("🔒 AC 7 — a member's personal-data answer is its ROW's, on every surface", async () => {
    // This codebase classifies personal data per MODEL, and a member lives
    // inside the owning row's JSON — `Entry.data`, `SpecValue.value` — so it
    // cannot carry a different answer than the row that holds it. That is what
    // makes the classification travel with the set rather than with the
    // surface: there is no third place for it to be stated, and a field set
    // deliberately does not introduce one.
    //
    // Asserted on both surfaces the set reaches, and on the SET itself, which
    // holds member keys, labels and types and no person's data.
    for (const model of ["Entry", "SpecValue", "FieldSet"]) {
      expect(classificationOf(model), `${model} has no classification`).toBeDefined();
    }
    expect(classificationOf("FieldSet")?.holds).toBe("none");
  });

  it("a set nothing applies can be deleted; one in use cannot", async () => {
    const set = await makeSet();
    await applyToContent();

    const inUse = await app.inject({
      method: "DELETE",
      url: `/admin/field-sets/${set.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(inUse.statusCode).toBe(409);

    const spare = await makeSet(ADDRESS, "contact");
    const gone = await app.inject({
      method: "DELETE",
      url: `/admin/field-sets/${spare.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(gone.statusCode).toBe(204);
  });
});
