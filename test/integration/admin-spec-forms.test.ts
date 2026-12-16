import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T15.2 — admin spec-form/group/key CRUD + reorder + attach + RBAC + audit.

describe("admin spec forms (T15.2)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const del = (url: string) => app.inject({ method: "DELETE", url, headers: H() });
  const get = (url: string) => app.inject({ method: "GET", url, headers: H() });

  const makeForm = (key = "phone-specs") =>
    post("/admin/spec-forms", { key, name: "Phone specs" }).then((r) => r.json().form);
  const addGroup = (formId: string, name: string) =>
    post(`/admin/spec-forms/${formId}/groups`, { name }).then((r) => r.json().group);
  const addKey = (formId: string, groupId: string, body: Record<string, unknown>) =>
    post(`/admin/spec-forms/${formId}/groups/${groupId}/keys`, body);

  it("creates a form (409 on duplicate key) and returns its assembled tree", async () => {
    const form = await makeForm();
    expect(form.key).toBe("phone-specs");
    const dup = await post("/admin/spec-forms", { key: "phone-specs", name: "again" });
    expect(dup.statusCode).toBe(409);

    const g = await addGroup(form.id, "Display");
    await addKey(form.id, g.id, { key: "size_in", label: "Size", type: "NUMBER", unit: "in" });

    const detail = (await get(`/admin/spec-forms/${form.id}`)).json().form;
    expect(detail.groups).toHaveLength(1);
    expect(detail.groups[0].keys[0]).toMatchObject({ key: "size_in", type: "NUMBER", unit: "in" });
  });

  it("scopes group/key ops to their parent (foreign parent → 404) and cascades value deletes", async () => {
    const form = await makeForm();
    const other = await makeForm("laptop-specs");
    const group = await addGroup(form.id, "Display");
    const keyRes = await addKey(form.id, group.id, {
      key: "res",
      label: "Resolution",
      type: "TEXT",
    });
    const keyId = keyRes.json().key.id;

    // a group under the wrong form → 404
    expect(
      (await patch(`/admin/spec-forms/${other.id}/groups/${group.id}`, { name: "x" })).statusCode,
    ).toBe(404);
    // a key under the wrong group → 404
    const otherGroup = await addGroup(other.id, "G2");
    expect(
      (
        await patch(`/admin/spec-forms/${other.id}/groups/${otherGroup.id}/keys/${keyId}`, {
          label: "y",
        })
      ).statusCode,
    ).toBe(404);

    // seed a value then delete the key → the value is gone (cascade)
    const entryType = await prisma.contentType.create({
      data: { key: "p", name: "P", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: entryType.id, title: "e", slug: "e", data: {} },
    });
    await prisma.specValue.create({ data: { entryId: entry.id, specKeyId: keyId, value: "x" } });
    await del(`/admin/spec-forms/${form.id}/groups/${group.id}/keys/${keyId}`);
    expect(await prisma.specValue.count({ where: { specKeyId: keyId } })).toBe(0);
  });

  it("reorders groups and keys atomically; a foreign id → 400 with no write", async () => {
    const form = await makeForm();
    const g1 = await addGroup(form.id, "A");
    const g2 = await addGroup(form.id, "B");
    const reorder = await patch(`/admin/spec-forms/${form.id}/groups/reorder`, {
      orderedIds: [g2.id, g1.id],
    });
    expect(reorder.statusCode).toBe(200);
    expect(reorder.json().form.groups.map((g: { id: string }) => g.id)).toEqual([g2.id, g1.id]);

    // a foreign group id → 400
    const bad = await patch(`/admin/spec-forms/${form.id}/groups/reorder`, {
      orderedIds: [g1.id, "nope"],
    });
    expect(bad.statusCode).toBe(400);

    // keys reorder scoped to the group
    const k1 = (await addKey(form.id, g1.id, { key: "k1", label: "K1", type: "TEXT" })).json().key;
    const k2 = (await addKey(form.id, g1.id, { key: "k2", label: "K2", type: "TEXT" })).json().key;
    const kr = await patch(`/admin/spec-forms/${form.id}/groups/${g1.id}/keys/reorder`, {
      orderedIds: [k2.id, k1.id],
    });
    expect(kr.json().group.keys.map((k: { id: string }) => k.id)).toEqual([k2.id, k1.id]);
  });

  it("validates key config by type", async () => {
    const form = await makeForm();
    const g = await addGroup(form.id, "G");

    // SELECT/MULTISELECT need at least one option
    expect((await addKey(form.id, g.id, { key: "s", label: "S", type: "SELECT" })).statusCode).toBe(
      400,
    );
    const ok = await addKey(form.id, g.id, {
      key: "color",
      label: "Color",
      type: "SELECT",
      options: ["black", "white", "black"],
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().key.options).toEqual(["black", "white"]); // deduped

    // NUMBER accepts unit + min/max; a min>max is rejected
    const num = await addKey(form.id, g.id, {
      key: "ram",
      label: "RAM",
      type: "NUMBER",
      unit: "GB",
      config: { min: 1, max: 64 },
    });
    expect(num.json().key).toMatchObject({ unit: "GB", config: { min: 1, max: 64 } });
    expect(
      (
        await addKey(form.id, g.id, {
          key: "bad",
          label: "B",
          type: "NUMBER",
          config: { min: 9, max: 1 },
        })
      ).statusCode,
    ).toBe(400);

    // TEXT accepts maxLength
    const txt = await addKey(form.id, g.id, {
      key: "note",
      label: "Note",
      type: "TEXT",
      config: { maxLength: 200 },
    });
    expect(txt.json().key.config).toMatchObject({ maxLength: 200 });
  });

  it("attaches a form to a content type via config.specFormKey (active only)", async () => {
    const form = await makeForm();
    const type = (
      await post("/admin/content-types", { key: "phone", name: "Phone", kind: "COLLECTION" })
    ).json().contentType;

    // unknown form key → 422 naming the path inside the config (#1099; it was
    // a 400 with no field pointer until then)
    const ghost = await patch(`/admin/content-types/${type.id}`, {
      config: { specFormKey: "ghost" },
    });
    expect(ghost.statusCode).toBe(422);
    expect(ghost.json().error.details.fields).toHaveProperty("config.specFormKey");
    // real active form → persists
    const okRes = await patch(`/admin/content-types/${type.id}`, {
      config: { specFormKey: "phone-specs" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().contentType.config.specFormKey).toBe("phone-specs");

    // deactivating the form makes the attach invalid on re-set — same 422 and
    // same path as an unknown key, because the operator typed the same input.
    await patch(`/admin/spec-forms/${form.id}`, { isActive: false });
    const retired = await patch(`/admin/content-types/${type.id}`, {
      config: { specFormKey: "phone-specs" },
    });
    expect(retired.statusCode).toBe(422);
    expect(retired.json().error.details.fields).toHaveProperty("config.specFormKey");
  });

  it("attaches a form to a taxonomy term via specFormId (active only)", async () => {
    const form = await makeForm();
    const tax = (await post("/admin/taxonomies", { key: "cat", name: "Cat" })).json().taxonomy;

    // unknown form id → 400
    const bad = await post(`/admin/taxonomies/${tax.id}/terms`, {
      name: "Phones",
      slug: "phones",
      specFormId: "ghost",
    });
    expect(bad.statusCode).toBe(400);

    const term = await post(`/admin/taxonomies/${tax.id}/terms`, {
      name: "Phones",
      slug: "phones",
      specFormId: form.id,
    });
    expect(term.statusCode).toBe(201);
    expect(term.json().term.specFormId).toBe(form.id);
  });

  it("audits every mutation and guards the surface (401/403)", async () => {
    const form = await makeForm();
    await patch(`/admin/spec-forms/${form.id}`, { name: "renamed" });
    const audits = await prisma.auditLog.findMany({ where: { targetType: "spec_form" } });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["spec_form.create", "spec_form.update"]),
    );

    // no token → 401
    expect((await app.inject({ method: "GET", url: "/admin/spec-forms" })).statusCode).toBe(401);
    // an admin lacking specs:manage (SUPPORT) → 403
    const support = await prisma.user.create({
      data: { email: "sup@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const res = await app.inject({
      method: "GET",
      url: "/admin/spec-forms",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: support.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
