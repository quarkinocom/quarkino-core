import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Round 2 of #13, field sets. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { cachedFacets } = await import("../../src/lib/cache/catalog-facets-cache.js");
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const cache = await import("../../src/lib/cache/content-page-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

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

const ADDRESS = [
  { key: "street", label: "Street", type: "TEXT", required: true },
  { key: "city", label: "City", type: "TEXT" },
];

async function makeSet(members: unknown[] = ADDRESS, key = "address") {
  const res = await call("POST", "/admin/field-sets", { key, name: "Address", members });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().fieldSet as { id: string; key: string };
}
async function makeGroupField(setKey = "address", key = "billing") {
  const res = await call("POST", "/admin/content-fields", {
    key,
    label: "Billing",
    type: "GROUP",
    fieldSetKey: setKey,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().field as { id: string; key: string };
}
/** A routable layout type with one published entry, its page composed and cached. */
async function cachedPageOfTypeWith(fieldId: string) {
  const type = await prisma.contentType.create({
    data: {
      key: `landing_${unique()}`,
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
      config: { layout: { enabled: true } },
    },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: type.id, fieldId, sortOrder: 0 },
  });
  const entry = await prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "Home",
      slug: "home",
      urlEncode: "home",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
  await getContentPage(type.key, "home", {});
  const cached = () => cache.getCachedPage(type.key, "home", "en");
  expect(await cached(), "the page must be cached before the write").not.toBeNull();
  return { type, entry, cached };
}

describe("PATCH /admin/field-sets/{id} — F-347: pages and facets follow a set edit", () => {
  it("🔴 F-347: a set edit drops what was composed from the fields that follow it", async () => {
    const set = await makeSet();
    const field = await makeGroupField();
    const { cached } = await cachedPageOfTypeWith(field.id);
    let computed = 0;
    const facets = () => cachedFacets({ probe: "f347" }, async () => ++computed);
    await facets();
    await facets();
    expect(computed).toBe(1);

    const res = await call("PATCH", `/admin/field-sets/${set.id}`, {
      members: [...ADDRESS, { key: "zip", label: "Zip", type: "TEXT" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const after = await cached();
    expect(after === null || after.stale === true, "the cached page is as it was").toBe(true);
    await facets();
    expect(computed, "the facets are as they were").toBe(2);
  });
});

describe("PATCH /admin/field-sets/{id} — F-348: the audit row names the set", () => {
  it("🔴 F-348: a forced removal is audited against the field set, not a content field", async () => {
    const set = await makeSet();
    const field = await makeGroupField();
    const type = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "T", kind: "COLLECTION" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id, sortOrder: 0 },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: "one",
        title: "One",
        data: { billing: [{ street: "x", city: "Milano" }] },
      },
    });
    const res = await call("PATCH", `/admin/field-sets/${set.id}`, {
      members: ADDRESS.filter((m) => m.key !== "city"),
      force: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "content.item_field_removed" },
    });
    expect(row.targetType).toBe("field_set");
    expect(row.targetId).toBe(set.id);
    expect(row.metadata).toMatchObject({ fieldSetKey: "address" });
  });
});

describe("PATCH /admin/field-sets/{id} — F-349: a retyped owner is followed", () => {
  it("🔴 F-349: a definition retyped away from GROUP does not keep a pointer that blocks the set", async () => {
    const set = await makeSet();
    const field = await makeGroupField();
    // The state a retype used to leave: a TEXT definition still naming the set.
    await prisma.contentFieldDefinition.update({
      where: { id: field.id },
      data: { type: "TEXT", config: {} },
    });

    const renamed = await call("PATCH", `/admin/field-sets/${set.id}`, { key: "postal" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const stored = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: field.id },
    });
    expect(stored.fieldSetKey, "the pointer still names the old key").toBeNull();
    expect((await call("DELETE", `/admin/field-sets/${set.id}`)).statusCode).toBe(204);
  });

  it("🔴 F-349: retyping a definition away from GROUP clears its set", async () => {
    await makeSet();
    const field = await makeGroupField();
    const res = await call("PATCH", `/admin/content-fields/${field.id}`, { type: "TEXT" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().field.fieldSetKey).toBeNull();
  });
});

describe("POST /admin/field-sets — F-350: members are checked as a field is", () => {
  it("🔴 F-350: a member whose config is invalid answers 422, on create and on update", async () => {
    const bad = [{ key: "size", label: "Size", type: "SELECT" }];
    const created = await call("POST", "/admin/field-sets", {
      key: "sizes",
      name: "Sizes",
      members: bad,
    });
    expect(created.statusCode, created.body).toBe(422);
    expect(await prisma.fieldSet.count()).toBe(0);

    const set = await makeSet();
    const updated = await call("PATCH", `/admin/field-sets/${set.id}`, { members: bad });
    expect(updated.statusCode, updated.body).toBe(422);
    const stored = await prisma.fieldSet.findUniqueOrThrow({ where: { id: set.id } });
    expect((stored.members as unknown[]).length, "the bad members were stored").toBe(2);
  });

  it("F-350: a member naming a taxonomy that does not exist is refused", async () => {
    const res = await call("POST", "/admin/field-sets", {
      key: "tagged",
      name: "Tagged",
      members: [{ key: "tag", label: "Tag", type: "TAXONOMY", config: { taxonomyKey: "nope" } }],
    });
    expect(res.statusCode, res.body).toBe(422);
  });
});
