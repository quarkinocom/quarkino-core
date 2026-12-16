import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T1.4 — admin CRUD for content types and fields (e2e via app.inject).

describe("admin content types & fields", () => {
  let app: FastifyInstance;
  let adminCookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  const field = (body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/content-fields", headers: H(), payload: body });
  const type = (body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/content-types", headers: H(), payload: body });

  describe("auth guard", () => {
    it("401s without a token and 403s for a customer", async () => {
      expect((await app.inject({ method: "GET", url: "/admin/content-types" })).statusCode).toBe(
        401,
      );
      const customer = await prisma.user.create({ data: { email: "c@example.com" } });
      const res = await app.inject({
        method: "GET",
        url: "/admin/content-types",
        headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe("field definitions", () => {
    it("creates a TEXT field and lists it", async () => {
      const created = await field({ key: "headline", label: "Headline", type: "TEXT" });
      expect(created.statusCode).toBe(201);
      expect(created.json().field).toMatchObject({ key: "headline", type: "TEXT" });

      const list = await app.inject({ method: "GET", url: "/admin/content-fields", headers: H() });
      expect(list.json().fields).toHaveLength(1);
    });

    it("rejects a duplicate key with 409", async () => {
      await field({ key: "headline", label: "H", type: "TEXT" });
      expect((await field({ key: "headline", label: "H2", type: "TEXT" })).statusCode).toBe(409);
    });

    // #833: the per-type rule runs after the schema passed — AJV cannot express it, because
    // the shape required depends on `type`. So it is the service half of the envelope: 422,
    // naming the config member that is missing.
    it("enforces per-type config: SELECT/REFERENCE/GROUP require their extras", async () => {
      const sel = await field({ key: "sel", label: "Sel", type: "SELECT" });
      expect(sel.statusCode).toBe(422);
      expect(sel.json().error.details.fields).toHaveProperty("config.options");

      const ref = await field({ key: "ref", label: "Ref", type: "REFERENCE" });
      expect(ref.statusCode).toBe(422);
      expect(ref.json().error.details.fields).toHaveProperty("config.refContentTypeKey");

      const grp = await field({ key: "grp", label: "Grp", type: "GROUP" });
      expect(grp.statusCode).toBe(422);
      expect(grp.json().error.details.fields).toHaveProperty("config.subFields");

      const okSelect = await field({
        key: "sel",
        label: "Sel",
        type: "SELECT",
        config: { options: [{ value: "a", label: "A" }] },
      });
      expect(okSelect.statusCode).toBe(201);
      expect(okSelect.json().field.config.options).toHaveLength(1);
    });

    it("rejects GROUP nesting deeper than 2 levels", async () => {
      const res = await field({
        key: "deep",
        label: "Deep",
        type: "GROUP",
        config: {
          subFields: [
            {
              key: "l2",
              type: "GROUP",
              config: { subFields: [{ key: "l3", type: "GROUP", config: { subFields: [] } }] },
            },
          ],
        },
      });
      expect(res.statusCode).toBe(422);
      // #833: the pointer is built as the validator descends, so the operator is told which
      // nested member broke the cap and not merely that "the config" did.
      expect(res.json().error.details.fields).toHaveProperty(
        "config.subFields[0].config.subFields[0].config.subFields",
      );
    });

    it("deactivates a field and hides it from the default picker", async () => {
      const f = (await field({ key: "x", label: "X", type: "TEXT" })).json().field;
      await app.inject({
        method: "POST",
        url: `/admin/content-fields/${f.id}/deactivate`,
        headers: H(),
      });
      const list = await app.inject({ method: "GET", url: "/admin/content-fields", headers: H() });
      expect(list.json().fields).toHaveLength(0);
      const all = await app.inject({
        method: "GET",
        url: "/admin/content-fields?includeInactive=true",
        headers: H(),
      });
      expect(all.json().fields).toHaveLength(1);
    });
  });

  describe("content types", () => {
    it("creates a type, rejects duplicate key, and reads it back", async () => {
      const created = await type({ key: "landing", name: "Landing", kind: "COLLECTION" });
      expect(created.statusCode).toBe(201);
      const id = created.json().contentType.id;

      expect((await type({ key: "landing", name: "Dup", kind: "SINGLETON" })).statusCode).toBe(409);

      const got = await app.inject({
        method: "GET",
        url: `/admin/content-types/${id}`,
        headers: H(),
      });
      expect(got.json().contentType).toMatchObject({ key: "landing", kind: "COLLECTION" });
    });

    it("refuses a body that tries to change key or kind", async () => {
      const id = (await type({ key: "blog", name: "Blog", kind: "COLLECTION" })).json().contentType
        .id;
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/content-types/${id}`,
        headers: H(),
        payload: { name: "Journal", key: "hacked", kind: "BLOCK" },
      });
      // Until BUG-API-01 `key` and `kind` were stripped and this returned 200,
      // so an attempt to re-key a content type read as a successful rename.
      expect(res.statusCode).toBe(400);
      const fields = res.json().error.details.fields;
      expect(Object.keys(fields).some((f) => f === "key" || f === "kind")).toBe(true);
      // Neither the forbidden fields nor the legal rename were applied.
      const after = await prisma.contentType.findUniqueOrThrow({ where: { id } });
      expect(after).toMatchObject({ key: "blog", kind: "COLLECTION", name: "Blog" });
    });

    it("attaches, reorders, and detaches fields; rejects a duplicate attach", async () => {
      const typeId = (await type({ key: "landing", name: "L", kind: "COLLECTION" })).json()
        .contentType.id;
      const f1 = (await field({ key: "headline", label: "Headline", type: "TEXT" })).json().field;
      const f2 = (await field({ key: "subtitle", label: "Subtitle", type: "TEXT" })).json().field;

      const attach = (fieldId: string) =>
        app.inject({
          method: "POST",
          url: `/admin/content-types/${typeId}/fields`,
          headers: H(),
          payload: { fieldId },
        });

      await attach(f1.id);
      const afterSecond = await attach(f2.id);
      expect(afterSecond.json().contentType.fields.map((x: { key: string }) => x.key)).toEqual([
        "headline",
        "subtitle",
      ]);

      // Duplicate attach -> 409.
      expect((await attach(f1.id)).statusCode).toBe(409);

      // Reorder.
      const reordered = await app.inject({
        method: "PATCH",
        url: `/admin/content-types/${typeId}/fields/reorder`,
        headers: H(),
        payload: { fieldIds: [f2.id, f1.id] },
      });
      expect(reordered.json().contentType.fields.map((x: { key: string }) => x.key)).toEqual([
        "subtitle",
        "headline",
      ]);

      // A field attached to a type cannot be hard-deleted.
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/admin/content-fields/${f1.id}`,
            headers: H(),
          })
        ).statusCode,
      ).toBe(409);

      // Detach, then delete succeeds.
      await app.inject({
        method: "DELETE",
        url: `/admin/content-types/${typeId}/fields/${f1.id}`,
        headers: H(),
      });
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/admin/content-fields/${f1.id}`,
            headers: H(),
          })
        ).statusCode,
      ).toBe(204);
    });
  });
});
