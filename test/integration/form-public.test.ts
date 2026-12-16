import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { FormStatus } = await import("../../src/generated/prisma/enums.js");

describe("public form definition", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  async function seedForm(status: (typeof FormStatus)[keyof typeof FormStatus]) {
    const name = await prisma.formFieldDefinition.create({
      data: { key: "full_name", label: "Full name", type: "TEXT" },
    });
    const brand = await prisma.formFieldDefinition.create({
      data: {
        key: "brand",
        label: "Preferred brand",
        type: "SELECT",
        options: [
          { value: "example-works", label: "Example Works" },
          { value: "alpine-goods", label: "Alpine Goods" },
        ],
      },
    });
    return prisma.form.create({
      data: {
        slug: "sales-enquiry",
        title: "Sales enquiry",
        description: "Tell us what you're after.",
        status,
        fields: {
          create: [
            { fieldId: name.id, required: true, sortOrder: 0 },
            { fieldId: brand.id, required: false, sortOrder: 1, labelOverride: "Brand" },
          ],
        },
      },
    });
  }

  it("returns a published form with ordered fields, options, and label overrides", async () => {
    await seedForm(FormStatus.PUBLISHED);
    const res = await app.inject({ method: "GET", url: "/forms/sales-enquiry" });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ slug: "sales-enquiry", title: "Sales enquiry" });
    expect(body.fields.map((f: { key: string }) => f.key)).toEqual(["full_name", "brand"]);
    expect(body.fields[0]).toMatchObject({ key: "full_name", required: true });
    expect(body.fields[1]).toMatchObject({ label: "Brand", type: "SELECT" });
    expect(body.fields[1].options).toHaveLength(2);
    // No internal ids leak into the public shape.
    expect(body.fields[0].id).toBeUndefined();
  });

  it("404s a draft form", async () => {
    await seedForm(FormStatus.DRAFT);
    const res = await app.inject({ method: "GET", url: "/forms/sales-enquiry" });
    expect(res.statusCode).toBe(404);
  });

  it("404s a disabled form", async () => {
    await seedForm(FormStatus.DISABLED);
    const res = await app.inject({ method: "GET", url: "/forms/sales-enquiry" });
    expect(res.statusCode).toBe(404);
  });

  it("404s an unknown slug", async () => {
    const res = await app.inject({ method: "GET", url: "/forms/nope" });
    expect(res.statusCode).toBe(404);
  });
});
