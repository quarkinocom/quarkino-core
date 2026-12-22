import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Round 2 of #13, field definitions and their attachment to a type.
 * One `describe` per endpoint the finding is about.
 */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { cachedFacets } = await import("../../src/lib/cache/catalog-facets-cache.js");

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
  cookie = (await asAdmin(app)).cookie;
});

const unique = () => Math.random().toString(36).slice(2, 10);

const call = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, payload });

async function makeField(body: Record<string, unknown>) {
  const res = await call("POST", "/admin/content-fields", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().field as { id: string; key: string; fieldSetKey?: string | null };
}
async function makeType() {
  const res = await call("POST", "/admin/content-types", {
    key: `t_${unique()}`,
    name: "T",
    kind: "COLLECTION",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().contentType as { id: string; key: string };
}
const attach = (typeId: string, payload: object) =>
  call("POST", `/admin/content-types/${typeId}/fields`, payload);
async function entryWith(typeId: string, data: object) {
  return prisma.entry.create({
    data: { contentTypeId: typeId, slug: `e_${unique()}`, title: "One", data: data as never },
  });
}

describe("POST /admin/content-fields — F-338: the answer carries fieldSetKey", () => {
  it("🔴 F-338: a field made from a set answers the set's key, on create, read and list", async () => {
    const set = await call("POST", "/admin/field-sets", {
      key: "address",
      name: "Address",
      members: [{ key: "street", label: "Street", type: "TEXT" }],
    });
    expect(set.statusCode, set.body).toBe(201);
    const field = await makeField({
      key: "billing",
      label: "Billing",
      type: "GROUP",
      fieldSetKey: "address",
    });
    expect(field.fieldSetKey, "create answer").toBe("address");
    const read = await call("GET", `/admin/content-fields/${field.id}`);
    expect(read.json().field.fieldSetKey, "read answer").toBe("address");
    const plain = await makeField({ key: "plain", label: "Plain", type: "TEXT" });
    expect(plain.fieldSetKey, "a field without a set says null").toBeNull();
  });
});

describe("POST /admin/content-fields/{id}/deactivate — F-339: facets are refreshed", () => {
  it("🔴 F-339: deactivating a field drops the cached facet counts", async () => {
    const field = await makeField({ key: "colour", label: "Colour", type: "TEXT" });
    let computed = 0;
    const read = () =>
      cachedFacets({ probe: "f339" }, async () => {
        computed += 1;
        return { n: computed };
      });
    await read();
    await read();
    expect(computed, "the second read is served from the cache").toBe(1);
    const res = await call("POST", `/admin/content-fields/${field.id}/deactivate`);
    expect(res.statusCode, res.body).toBe(200);
    await read();
    expect(computed, "the deactivation did not refresh the facets").toBe(2);
  });
});

describe("POST /admin/content-fields — F-341: a target that does not exist is refused", () => {
  it("🔴 F-341: a REFERENCE to an unknown type and a TAXONOMY of an unknown taxonomy answer 422", async () => {
    const ref = await call("POST", "/admin/content-fields", {
      key: "r1",
      label: "R",
      type: "REFERENCE",
      config: { refContentTypeKey: "no_such_type" },
    });
    expect(ref.statusCode, ref.body).toBe(422);
    expect(ref.json().error.key).toBe("content.field_reference_unknown");
    const tax = await call("POST", "/admin/content-fields", {
      key: "t1",
      label: "T",
      type: "TAXONOMY",
      config: { taxonomyKey: "no_such_taxonomy" },
    });
    expect(tax.statusCode, tax.body).toBe(422);
    expect(tax.json().error.key).toBe("content.field_reference_unknown");
    // …inside a group, and on update.
    const nested = await call("POST", "/admin/content-fields", {
      key: "g1",
      label: "G",
      type: "GROUP",
      config: {
        subFields: [
          { key: "x", label: "X", type: "TAXONOMY", config: { taxonomyKey: "no_such_taxonomy" } },
        ],
      },
    });
    expect(nested.statusCode, nested.body).toBe(422);
    const ok = await makeField({
      key: "r2",
      label: "R",
      type: "REFERENCE",
      config: { refContentTypeKey: (await makeType()).key },
    });
    const upd = await call("PATCH", `/admin/content-fields/${ok.id}`, {
      config: { refContentTypeKey: "still_no_such_type" },
    });
    expect(upd.statusCode, upd.body).toBe(422);
    expect(upd.json().error.key).toBe("content.field_reference_unknown");
  });

  it("F-341: known targets are accepted", async () => {
    const type = await makeType();
    const tax = await call("POST", "/admin/taxonomies", { key: `tx_${unique()}`, name: "Tx" });
    expect(tax.statusCode, tax.body).toBe(201);
    await makeField({
      key: "rok",
      label: "R",
      type: "REFERENCE",
      config: { refContentTypeKey: type.key },
    });
    await makeField({
      key: "tok",
      label: "T",
      type: "TAXONOMY",
      config: { taxonomyKey: tax.json().taxonomy.key },
    });
  });
});

describe("PATCH /admin/content-fields/{id} — F-342: a stored null is not a value", () => {
  it("🔴 F-342: a type change is allowed when every stored value is null, refused when one is real", async () => {
    const field = await makeField({ key: "note", label: "Note", type: "TEXT" });
    const type = await makeType();
    expect((await attach(type.id, { fieldId: field.id })).statusCode).toBe(200);
    await entryWith(type.id, { note: null });
    const allowed = await call("PATCH", `/admin/content-fields/${field.id}`, { type: "NUMBER" });
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json().field.type).toBe("NUMBER");

    await entryWith(type.id, { note: 4 });
    const refused = await call("PATCH", `/admin/content-fields/${field.id}`, { type: "BOOLEAN" });
    expect(refused.statusCode, refused.body).toBe(409);
  });
});

describe("PATCH /admin/content-fields/{id} — F-343: a widening is audited", () => {
  it("🔴 F-343: widening SELECT to MULTISELECT leaves one audit row with the counts", async () => {
    const field = await makeField({
      key: "size",
      label: "Size",
      type: "SELECT",
      config: { options: [{ value: "s" }, { value: "m" }] },
    });
    const type = await makeType();
    expect((await attach(type.id, { fieldId: field.id })).statusCode).toBe(200);
    await entryWith(type.id, { size: "s" });
    await entryWith(type.id, { size: "m" });
    const res = await call("PATCH", `/admin/content-fields/${field.id}`, { type: "MULTISELECT" });
    expect(res.statusCode, res.body).toBe(200);
    const rows = await prisma.auditLog.findMany({
      where: { action: "content.field_widened", targetId: field.id },
    });
    expect(rows, "a widening rewrote entries and left no audit row").toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({
      from: "SELECT",
      to: "MULTISELECT",
      entriesMigrated: 2,
    });
  });
});

describe("POST /admin/content-types/{id}/fields — F-345: positions are claimed under a lock", () => {
  it("🔴 F-345: two attaches asking for one free position get two positions", async () => {
    const type = await makeType();
    const a = await makeField({ key: "fa", label: "A", type: "TEXT" });
    const b = await makeField({ key: "fb", label: "B", type: "TEXT" });
    const [r1, r2] = await Promise.all([
      attach(type.id, { fieldId: a.id }),
      attach(type.id, { fieldId: b.id }),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    const rows = await prisma.contentTypeField.findMany({ where: { contentTypeId: type.id } });
    expect(new Set(rows.map((r) => r.sortOrder)).size, "two fields share a position").toBe(2);
  });

  it("🔴 F-345: an attach waits for the lock the other position writers take", async () => {
    const type = await makeType();
    const a = await makeField({ key: "fa", label: "A", type: "TEXT" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`contentTypeId=${type.id}`}))`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const pending = attach(type.id, { fieldId: a.id });
    await new Promise((r) => setTimeout(r, 400));
    expect(
      await prisma.contentTypeField.count({ where: { contentTypeId: type.id } }),
      "the attach wrote while another writer held the position lock",
    ).toBe(0);
    release();
    await holder;
    expect((await pending).statusCode).toBe(200);
  });
});

describe("DELETE /admin/content-types/{id}/fields/{fieldId} — F-344: what still names the field", () => {
  const detach = (typeId: string, fieldId: string) =>
    call("DELETE", `/admin/content-types/${typeId}/fields/${fieldId}`);

  async function typeWithParent() {
    const type = await makeType();
    const parent = await makeField({
      key: "parent",
      label: "Parent",
      type: "REFERENCE",
      config: { refContentTypeKey: type.key },
    });
    expect((await attach(type.id, { fieldId: parent.id })).statusCode).toBe(200);
    return { type, parent };
  }

  it("🔴 F-344: a field a computed input reads cannot be detached", async () => {
    const type = await makeType();
    const hours = await makeField({ key: "hours", label: "Hours", type: "NUMBER" });
    const total = await makeField({ key: "total", label: "Total", type: "NUMBER" });
    expect((await attach(type.id, { fieldId: hours.id })).statusCode).toBe(200);
    const withComputed = await attach(type.id, {
      fieldId: total.id,
      computed: { op: "sum", args: [{ field: "hours" }, 1] },
    });
    expect(withComputed.statusCode, withComputed.body).toBe(200);
    const res = await detach(type.id, hours.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("content.field_referenced_by_type");
    expect(await prisma.contentTypeField.count({ where: { contentTypeId: type.id } })).toBe(2);
  });

  it("🔴 F-344: the field of inheritance and the breadcrumb parent cannot be detached", async () => {
    const { type, parent } = await typeWithParent();
    const set = await call("PATCH", `/admin/content-types/${type.id}`, {
      config: { inheritsFrom: { fieldKey: "parent" } },
    });
    expect(set.statusCode, set.body).toBe(200);
    const res = await detach(type.id, parent.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("content.field_referenced_by_type");

    const other = await makeType();
    const crumb = await makeField({
      key: "crumb",
      label: "Crumb",
      type: "REFERENCE",
      config: { refContentTypeKey: other.key },
    });
    expect((await attach(other.id, { fieldId: crumb.id })).statusCode).toBe(200);
    const set2 = await call("PATCH", `/admin/content-types/${other.id}`, {
      config: { breadcrumbParentField: "crumb" },
    });
    expect(set2.statusCode, set2.body).toBe(200);
    const res2 = await detach(other.id, crumb.id);
    expect(res2.statusCode, res2.body).toBe(409);
  });

  it("🔴 F-344: a field another type's reverse relation reads cannot be detached", async () => {
    const { type, parent } = await typeWithParent();
    const other = await makeType();
    const set = await call("PATCH", `/admin/content-types/${other.id}`, {
      config: {
        reverseRelations: [{ key: "kids", fromTypeKey: type.key, fromFieldKey: "parent" }],
      },
    });
    expect(set.statusCode, set.body).toBe(200);
    const res = await detach(type.id, parent.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("content.field_referenced_by_type");
  });

  it("F-344: a field nothing names is still detached", async () => {
    const { type, parent } = await typeWithParent();
    const res = await detach(type.id, parent.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.contentTypeField.count({ where: { contentTypeId: type.id } })).toBe(0);
  });
});

describe("GET /admin/field-metadata/content/{key} — F-346: help text", () => {
  it("🔴 F-346: a content field's help text is described, localised when a translation exists", async () => {
    const field = await makeField({
      key: "headline",
      label: "Headline",
      type: "TEXT",
      helpText: "Keep it short",
    });
    const type = await makeType();
    expect((await attach(type.id, { fieldId: field.id })).statusCode).toBe(200);
    await prisma.translation.create({
      data: {
        entityType: "contentField",
        entityId: field.id,
        field: "helpText",
        locale: "fa",
        value: "کوتاه بنویسید",
      },
    });
    const en = await call("GET", `/admin/field-metadata/content/${type.key}`);
    expect(en.statusCode, en.body).toBe(200);
    expect(en.json().fields[0].help).toBe("Keep it short");

    const fa = await call("GET", `/admin/field-metadata/content/${type.key}?locale=fa`);
    expect(fa.json().fields[0].help).toBe("کوتاه بنویسید");
  });
});
