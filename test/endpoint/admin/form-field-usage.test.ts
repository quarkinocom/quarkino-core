import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * GET /admin/form-fields/{id}/forms — #135: which forms use a question.
 *   → docs/endpoints/scenarios/admin-forms/GET_admin_form-fields_id_forms.md
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (id: string, cookie?: string) =>
  app.inject({
    method: "GET",
    url: `/admin/form-fields/${id}/forms`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const question = (key: string) =>
  prisma.formFieldDefinition.create({ data: { key, label: key, type: "TEXT" } });
const form = (slug: string, status: "DRAFT" | "PUBLISHED", fieldId: string, required = false) =>
  prisma.form.create({
    data: {
      slug,
      title: `Title ${slug}`,
      status,
      fields: { create: [{ fieldId, sortOrder: 3, required }] },
    },
  });

describe("GET /admin/form-fields/{id}/forms — #135: which forms use this question", () => {
  it("🔴 #135: names each form that carries the question, with its status and how it is used", async () => {
    const admin = await asAdmin(app);
    const used = await question("full_name");
    const other = await question("phone");
    await form("contact-us", "PUBLISHED", used.id, true);
    await form("draft-form", "DRAFT", used.id);
    await form("elsewhere", "PUBLISHED", other.id);
    const res = await get(used.id, admin.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.forms.map((f: { slug: string }) => f.slug).sort()).toEqual([
      "contact-us",
      "draft-form",
    ]);
    expect(body.forms.find((f: { slug: string }) => f.slug === "contact-us")).toMatchObject({
      title: "Title contact-us",
      status: "PUBLISHED",
      required: true,
      sortOrder: 3,
    });
  });

  it("#135: an unused question answers an empty list, and is what the delete would accept", async () => {
    const admin = await asAdmin(app);
    const unused = await question("unused");
    const res = await get(unused.id, admin.cookie);
    expect(res.json()).toEqual({ forms: [], total: 0 });
  });

  it("#135: the count agrees with what the delete refuses on", async () => {
    const admin = await asAdmin(app);
    const used = await question("agree");
    await form("f1", "DRAFT", used.id);
    const usage = (await get(used.id, admin.cookie)).json();
    const del = await app.inject({
      method: "DELETE",
      url: `/admin/form-fields/${used.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(usage.total).toBeGreaterThan(0);
    expectError(del, 409, "CONFLICT");
  });

  it("#135: an unknown question is 404", async () => {
    const admin = await asAdmin(app);
    expect(expectError(await get("nope", admin.cookie), 404, "NOT_FOUND").key).toBe(
      "form.field_not_found",
    );
  });

  it("#135: a company's operator sees only its own organisation's forms", async () => {
    const used = await question("shared");
    await form("root-form", "PUBLISHED", used.id);
    const organization = await prisma.organization.create({
      data: { key: `org${Math.random().toString(36).slice(2, 10)}`, name: "Tenant" },
    });
    await prisma.form.create({
      data: {
        slug: "tenant-form",
        title: "Theirs",
        organizationId: organization.id,
        fields: { create: [{ fieldId: used.id }] },
      },
    });
    const operator = await asOperatorIn(app, organization, ["forms:manage"]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/form-fields/${used.id}/forms`,
      headers: operator.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().forms.map((f: { slug: string }) => f.slug)).toEqual(["tenant-form"]);
  });

  it("#135: a guest is 401, a customer 403, an operator without forms:manage 403", async () => {
    const used = await question("gate");
    expect((await get(used.id)).statusCode).toBe(401);
    expect((await get(used.id, (await asUser(app)).cookie)).statusCode).toBe(403);
    expect(
      (await get(used.id, (await asAdminWithout(app, "forms:manage")).cookie)).statusCode,
    ).toBe(403);
  });
});
