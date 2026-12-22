import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * #20 (1470): a form's writes leave an audit row, as the other content writes
 * do. A form is what the public submits to, so who published, changed or
 * deleted one is a question owed an answer.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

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

const send = (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const rowsFor = (targetId: string) =>
  prisma.auditLog.findMany({ where: { targetId }, orderBy: { createdAt: "asc" } });

describe("POST/PATCH/DELETE /admin/forms — the form's writes are audited", () => {
  it("🔴 a form's create, update, publish and delete each leave a row with the actor", async () => {
    const admin = await asAdmin(app, ["forms:manage"]);
    const created = await send("POST", "/admin/forms/", admin.cookie, {
      slug: "audited",
      title: "Audited",
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().form.id as string;

    expect(
      (await send("PATCH", `/admin/forms/${id}`, admin.cookie, { title: "T2" })).statusCode,
    ).toBe(200);
    expect(
      (await send("PATCH", `/admin/forms/${id}`, admin.cookie, { status: "PUBLISHED" })).statusCode,
    ).toBe(200);
    expect(
      (await send("PATCH", `/admin/forms/${id}`, admin.cookie, { status: "DISABLED" })).statusCode,
    ).toBe(200);
    expect((await send("DELETE", `/admin/forms/${id}`, admin.cookie)).statusCode).toBe(204);

    const rows = await rowsFor(id);
    expect(rows.map((r) => r.action)).toEqual([
      "form.create",
      "form.update",
      "form.publish",
      "form.update",
      "form.delete",
    ]);
    for (const row of rows) {
      expect(row.actorId).toBe(admin.id);
      expect(row.targetType).toBe("form");
    }
    expect(rows[2]!.metadata).toMatchObject({ from: "DRAFT", to: "PUBLISHED" });
  });
});

describe("POST/PATCH/DELETE /admin/form-fields — the form field's writes are audited", () => {
  it("🔴 a field's create, update and delete each leave a row with the actor", async () => {
    const admin = await asAdmin(app, ["forms:manage"]);
    const created = await send("POST", "/admin/form-fields/", admin.cookie, {
      key: "company",
      label: "Company",
      type: "TEXT",
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().field.id as string;
    expect(
      (await send("PATCH", `/admin/form-fields/${id}`, admin.cookie, { label: "Firm" })).statusCode,
    ).toBe(200);
    expect((await send("DELETE", `/admin/form-fields/${id}`, admin.cookie)).statusCode).toBe(204);

    const rows = await rowsFor(id);
    expect(rows.map((r) => r.action)).toEqual([
      "form_field.create",
      "form_field.update",
      "form_field.delete",
    ]);
    for (const row of rows) expect(row.actorId).toBe(admin.id);
  });
});
