import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("admin form builder", () => {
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

  async function createField(body: Record<string, unknown>) {
    return app.inject({ method: "POST", url: "/admin/form-fields", headers: H(), payload: body });
  }

  describe("auth guard", () => {
    it("401s without a token and 403s for a customer", async () => {
      expect((await app.inject({ method: "GET", url: "/admin/form-fields" })).statusCode).toBe(401);
      const customer = await prisma.user.create({ data: { email: "c@example.com" } });
      const res = await app.inject({
        method: "GET",
        url: "/admin/form-fields",
        headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe("field definitions", () => {
    it("creates a text field and lists it", async () => {
      const created = await createField({ key: "full_name", label: "Full name", type: "TEXT" });
      expect(created.statusCode).toBe(201);
      expect(created.json().field).toMatchObject({ key: "full_name", type: "TEXT" });

      const list = await app.inject({ method: "GET", url: "/admin/form-fields", headers: H() });
      expect(list.json().fields).toHaveLength(1);
    });

    it("creates a select field with options", async () => {
      const res = await createField({
        key: "brand",
        label: "Preferred brand",
        type: "SELECT",
        options: [
          { value: "example-works", label: "Example Works" },
          { value: "alpine-goods", label: "Alpine Goods" },
        ],
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().field.options).toHaveLength(2);
    });

    // #833: the config refusal runs after the schema passed, so it is the service half of the
    // envelope — 422 VALIDATION_FAILED naming the field it failed at.
    it("rejects a choice field with no options (422)", async () => {
      const res = await createField({ key: "brand", label: "Brand", type: "SELECT" });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields).toHaveProperty("options");
      expect(res.json().error.details.fields.options).toMatch(/at least one option/i);
    });

    it("rejects a duplicate key (409)", async () => {
      await createField({ key: "full_name", label: "Full name", type: "TEXT" });
      const dup = await createField({ key: "full_name", label: "Name again", type: "TEXT" });
      expect(dup.statusCode).toBe(409);
    });

    it("updates a field", async () => {
      const created = await createField({ key: "msg", label: "Message", type: "TEXTAREA" });
      const id = created.json().field.id;
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/form-fields/${id}`,
        headers: H(),
        payload: { label: "Your message", maxLength: 500 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().field).toMatchObject({ label: "Your message", maxLength: 500 });
    });

    it("refuses to delete a field that's in use (409), allows it otherwise", async () => {
      const field = (
        await createField({ key: "full_name", label: "Full name", type: "TEXT" })
      ).json().field;
      // Unused → deletable.
      const spare = (await createField({ key: "spare", label: "Spare", type: "TEXT" })).json()
        .field;
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/admin/form-fields/${spare.id}`,
            headers: H(),
          })
        ).statusCode,
      ).toBe(204);

      // Assign `full_name` to a form, then deletion must 409.
      await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "contact-us", title: "Contact", fields: [{ fieldId: field.id }] },
      });
      const res = await app.inject({
        method: "DELETE",
        url: `/admin/form-fields/${field.id}`,
        headers: H(),
      });
      expect(res.statusCode).toBe(409);
    });
  });

  describe("forms", () => {
    async function seedTwoFields() {
      const name = (
        await createField({ key: "full_name", label: "Full name", type: "TEXT" })
      ).json().field;
      const email = (await createField({ key: "email", label: "Email", type: "EMAIL" })).json()
        .field;
      return { name, email };
    }

    it("creates a form with ordered field assignments", async () => {
      const { name, email } = await seedTwoFields();
      const res = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: {
          slug: "contact-us",
          title: "Contact us",
          status: "PUBLISHED",
          fields: [
            { fieldId: email.id, required: true, sortOrder: 1 },
            { fieldId: name.id, required: true, sortOrder: 0 },
          ],
        },
      });
      expect(res.statusCode).toBe(201);
      const form = res.json().form;
      // Returned ordered by sortOrder → name (0) before email (1).
      expect(form.fields.map((f: { key: string }) => f.key)).toEqual(["full_name", "email"]);
      expect(form.fields[0]).toMatchObject({ required: true, key: "full_name" });
    });

    it("stores notifyEmails (normalized) and rejects a malformed address (400)", async () => {
      const ok = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: {
          slug: "leads",
          title: "Leads",
          notifyEmails: ["Sales@Example.com", "sales@example.com"],
        },
      });
      expect(ok.statusCode).toBe(201);
      // Lower-cased + de-duplicated.
      expect(ok.json().form.notifyEmails).toEqual(["sales@example.com"]);

      const bad = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "leads2", title: "Leads 2", notifyEmails: ["not-an-email"] },
      });
      expect(bad.statusCode).toBe(400);
    });

    // #833: both refusals name `fields`, the request-body property they were read from.
    it("rejects an unknown fieldId (422) and a duplicate fieldId (422)", async () => {
      const { name } = await seedTwoFields();
      const unknown = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "f1", title: "F1", fields: [{ fieldId: "does-not-exist" }] },
      });
      expect(unknown.statusCode).toBe(422);
      expect(unknown.json().error.details.fields).toHaveProperty("fields");

      const dupe = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "f2", title: "F2", fields: [{ fieldId: name.id }, { fieldId: name.id }] },
      });
      expect(dupe.statusCode).toBe(422);
      expect(dupe.json().error.details.fields).toHaveProperty("fields");
    });

    it("rejects a duplicate slug (409)", async () => {
      await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "contact-us", title: "One" },
      });
      const dup = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "contact-us", title: "Two" },
      });
      expect(dup.statusCode).toBe(409);
    });

    it("replaces the field set on update", async () => {
      const { name, email } = await seedTwoFields();
      const created = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "contact-us", title: "Contact", fields: [{ fieldId: name.id }] },
      });
      const id = created.json().form.id;

      const updated = await app.inject({
        method: "PATCH",
        url: `/admin/forms/${id}`,
        headers: H(),
        payload: { title: "Contact us", fields: [{ fieldId: email.id }] },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json().form.title).toBe("Contact us");
      expect(updated.json().form.fields.map((f: { key: string }) => f.key)).toEqual(["email"]);
    });

    it("gets and deletes a form", async () => {
      const created = await app.inject({
        method: "POST",
        url: "/admin/forms",
        headers: H(),
        payload: { slug: "contact-us", title: "Contact" },
      });
      const id = created.json().form.id;
      expect(
        (await app.inject({ method: "GET", url: `/admin/forms/${id}`, headers: H() })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "DELETE", url: `/admin/forms/${id}`, headers: H() }))
          .statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ method: "GET", url: `/admin/forms/${id}`, headers: H() })).statusCode,
      ).toBe(404);
    });
  });
});
