import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Field-level permission, end to end (M58 T58.3, #192).
 *
 * `test/unit/field-permission.test.ts` asserts the mechanism and the
 * one-place-per-direction rule. This file asserts the three things only a real
 * request can show, and each of them is a security claim rather than a
 * behavioural one:
 *
 *   🔒 AC 1 — the field is ABSENT from the response, not nulled, so its
 *   existence cannot be inferred.
 *
 *   🔴 AC 3 — the restricted operator's own save does not erase it. This is the
 *   test that fails on every implementation that stops at AC 1: the field is
 *   correctly hidden, the operator edits the headline, and the margin is gone
 *   for ever with a 200 in the log.
 *
 *   🔒 AC 8 — it cannot be recovered by FILTERING on it. "Absent from the
 *   response" and "not answerable by query" are different properties, and the
 *   second one is what stops thirty requests from reading the value the first
 *   one hid.
 *
 * ## The actor
 *
 * `content:manage` and nothing else. `orders.view` is the permission the
 * restricted field names — a real, reachable permission that this actor does
 * not hold, which is the honest shape: a field is restricted to a DIFFERENT
 * job, not to a permission invented for the test.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, giveSystemRole } =
  await import("../helpers/actors.js");
const { validateContentData } = await import("../../src/services/content/field-validation.js");
const { resolveFields } = await import("../../src/services/content/entry-mappers.js");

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

/** A type with an open field and one restricted to `orders.view` / `orders.edit`. */
async function seedRestrictedType() {
  const superAdmin = await asAdmin(app);
  const type = await prisma.contentType.create({
    data: { key: "offer", name: "Offer", kind: "COLLECTION" },
  });
  const headline = await prisma.contentFieldDefinition.create({
    data: { key: "headline", label: "Headline", type: "TEXT" },
  });
  const margin = await prisma.contentFieldDefinition.create({
    data: { key: "margin", label: "Margin", type: "NUMBER" },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: type.id, fieldId: headline.id, sortOrder: 0 },
  });
  const attached = await app.inject({
    method: "POST",
    url: `/admin/content-types/${type.id}/fields`,
    headers: { cookie: superAdmin.cookie },
    payload: {
      fieldId: margin.id,
      sortOrder: 1,
      readPermission: "orders.view",
      writePermission: "orders.edit",
    },
  });
  expect(attached.statusCode, attached.payload).toBe(200);

  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      slug: "winter",
      urlEncode: "winter-en",
      title: "Winter",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: { headline: "Winter sale", margin: 4200 },
    },
  });
  // Holds content but not orders — the operator this whole file is about.
  const editor = await asAdminWithCapability(app, ["content:manage"]);
  return { superAdmin, editor, type, entry };
}

describe("a field only some operators may read (T58.3)", () => {
  it("🔒 AC 1 — the field is absent from the response, identically to one that does not exist", async () => {
    const { superAdmin, editor, entry } = await seedRestrictedType();

    const restricted = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: editor.cookie },
    });
    expect(restricted.statusCode, restricted.payload).toBe(200);
    const data = restricted.json().entry.data as Record<string, unknown>;
    // Absent, not null: a null says the field exists and is empty, which is a
    // fact about a value this actor is not entitled to.
    expect("margin" in data).toBe(false);
    expect(data.headline).toBe("Winter sale");

    // …and an actor who DOES hold it sees the value, so the rule is not simply
    // "nobody sees this field".
    const allowed = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: superAdmin.cookie },
    });
    expect(allowed.json().entry.data.margin).toBe(4200);
  });

  it("🔴 AC 3 — the restricted operator's own save does not erase what they never saw", async () => {
    // The classic field-permission data-loss bug. They fetch, they edit the
    // headline, they put it back — and what they were never shown is not in
    // what they sent.
    const { superAdmin, editor, entry } = await seedRestrictedType();

    const fetched = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: editor.cookie },
    });
    const asSeen = fetched.json().entry.data as Record<string, unknown>;

    const saved = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: editor.cookie },
      payload: { data: { ...asSeen, headline: "Spring sale" } },
    });
    expect(saved.statusCode, saved.payload).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: superAdmin.cookie },
    });
    expect(after.json().entry.data.headline).toBe("Spring sale");
    expect(
      after.json().entry.data.margin,
      "the restricted operator's save erased a field they were never shown",
    ).toBe(4200);
  });

  it("🔴 asks what the writer holds in the organisation, not at the root (#222)", async () => {
    const { entry } = await seedRestrictedType();
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    await prisma.entry.update({ where: { id: entry.id }, data: { organizationId: shop.id } });
    const write = async (headers: Record<string, string>) =>
      app.inject({
        method: "PATCH",
        url: `/admin/entries/${entry.id}`,
        headers,
        payload: { data: { headline: "Spring sale", margin: 1 } },
      });

    // Orders are theirs at the root, and not in the shop.
    const editor = await asOperatorIn(app, shop, ["content:manage"]);
    await giveSystemRole(editor.id, "super_admin");
    expect((await write(editor.headers)).statusCode).toBe(422);
    // Theirs in the shop, and nothing at the root.
    const both = await asOperatorIn(app, shop, ["content:manage", "orders:manage"]);
    const saved = await write(both.headers);
    expect(saved.statusCode, saved.payload).toBe(200);
    expect(saved.json().entry.data.margin).toBe(1);
  });

  it("🔒 AC 2 — a write that CONTAINS the field is refused, not silently dropped", async () => {
    const { superAdmin, editor, entry } = await seedRestrictedType();

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: editor.cookie },
      payload: { data: { headline: "Spring sale", margin: 1 } },
    });

    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json())).toContain("margin");
    // Nothing was written — not the refused field, and not the one beside it.
    const after = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: superAdmin.cookie },
    });
    expect(after.json().entry.data).toMatchObject({ headline: "Winter sale", margin: 4200 });
  });

  it("🔒 AC 4 — the metadata omits the field, and never names the permission", async () => {
    const { editor, type } = await seedRestrictedType();

    const res = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: editor.cookie },
    });

    expect(res.statusCode, res.payload).toBe(200);
    const keys = (res.json().fields as { key: string }[]).map((field) => field.key);
    expect(keys).toEqual(["headline"]);
    // Naming the permission would turn the document into a map of the
    // permission model: the reader would learn both that the field exists and
    // exactly what to ask for.
    expect(res.payload).not.toContain("orders.view");
    expect(res.payload).not.toContain("orders.edit");
  });

  it("🔒 AC 8 — the value cannot be recovered by filtering on it", async () => {
    // "Absent from the response" and "not answerable by query" are different
    // properties. Without this one the caller cannot see the margin but can ask
    // whether it is greater than 4000, and binary-search it out.
    const { type } = await seedRestrictedType();

    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}?filter=${encodeURIComponent(
        JSON.stringify({ field: "margin", op: "gt", value: 4000 }),
      )}`,
    });

    expect(res.statusCode, res.payload).toBe(400);
    // …while an unrestricted field is still filterable, so the refusal is the
    // permission and not a broken filter.
    const open = await app.inject({
      method: "GET",
      url: `/content/${type.key}?filter=${encodeURIComponent(
        JSON.stringify({ field: "headline", op: "eq", value: "Winter sale" }),
      )}`,
    });
    expect(open.statusCode, open.payload).toBe(200);
    expect(open.json().entries).toHaveLength(1);
  });

  it("🔒 AC 5 — a field naming a permission no role can hold is refused at write time", async () => {
    const superAdmin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "broken", name: "Broken", kind: "COLLECTION" },
    });
    const field = await prisma.contentFieldDefinition.create({
      data: { key: "secret", label: "Secret", type: "TEXT" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.id}/fields`,
      headers: { cookie: superAdmin.cookie },
      payload: { fieldId: field.id, readPermission: "not_a_resource.view" },
    });

    // #691 is what the other answer costs: a permission nothing grants refuses
    // everybody including a super-admin, and the field is then
    // indistinguishable from a broken one.
    expect(res.statusCode).toBe(422);
    expect(await prisma.contentTypeField.count({ where: { fieldId: field.id } })).toBe(0);
  });

  it("🔒 AC 7 — a bundle-shaped write carries the whole record, permission or not", async () => {
    // A bundle is a COPY of the record, and a redacted copy re-imported is
    // silent data loss — AC 3's bug arriving through a different door. A
    // data-subject export is the other case: operator permission is a statement
    // about operators and has no opinion about whether a person may have their
    // own data.
    //
    // Both run with FULL_FIELD_ACCESS, which is what "no access argument"
    // means, and this asserts that default rather than the storage: it is the
    // line that would break if somebody made the argument mandatory.
    const { type } = await seedRestrictedType();
    const loaded = await prisma.contentType.findUniqueOrThrow({
      where: { id: type.id },
      include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
    });

    const { values, errors } = await validateContentData(
      resolveFields(loaded),
      { headline: "Imported", margin: 999 },
      {
        resolveReferenceTypes: () => Promise.resolve(new Map()),
        resolveAssetKinds: () => Promise.resolve(new Map()),
      },
    );

    expect(errors).toEqual({});
    expect(values.margin, "an import must not silently drop a restricted field").toBe(999);
  });
});
