import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * Three ways the form builder lost the visitors' answers (#15: F-191, F-192, F-193).
 *
 * The scenarios the builder's own files already hold (`forms.test.ts`,
 * `form-fields.test.ts`) are not repeated; these are the ones that only exist
 * because a question's key is the name of its answer, and a form's row is what
 * its leads hang on.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");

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

let sequence = 0;
const uid = () => `${(sequence += 1)}_${Math.random().toString(36).slice(2, 8)}`;
const editor = () => asAdmin(app, ["forms:manage"]);
const send = (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const makeField = (key = `k_${uid()}`) =>
  prisma.formFieldDefinition.create({ data: { key, label: "Q", type: "TEXT" } });
const makeForm = (data: Record<string, unknown> = {}) =>
  prisma.form.create({ data: { slug: `f-${uid()}`, title: "A form", ...data } });

describe("POST /admin/forms/ — F-191: the trap may not carry a question's key", () => {
  it("🔴 F-191: a trap named like an assigned question is refused with 422 and nothing is stored", async () => {
    const admin = await editor();
    const field = await makeField("company");
    const res = await send("POST", "/admin/forms/", admin.cookie, {
      slug: "clash",
      title: "Clash",
      honeypotKey: "company",
      fields: [{ fieldId: field.id }],
    });
    expectFieldValidationError(res, "honeypotKey");
    expect(await prisma.form.count({ where: { slug: "clash" } })).toBe(0);
  });

  it("a trap with a name no question has is stored", async () => {
    const admin = await editor();
    const field = await makeField("company");
    const res = await send("POST", "/admin/forms/", admin.cookie, {
      slug: "fine",
      title: "Fine",
      honeypotKey: "website_url",
      fields: [{ fieldId: field.id }],
    });
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe("PATCH /admin/forms/{id} — F-191: the clash is refused whichever half arrives last", () => {
  it("🔴 F-191: setting a trap named like a question the form already has", async () => {
    const admin = await editor();
    const field = await makeField("company");
    const form = await makeForm({ fields: { create: [{ fieldId: field.id }] } });
    const res = await send("PATCH", `/admin/forms/${form.id}`, admin.cookie, {
      honeypotKey: "company",
    });
    expectFieldValidationError(res, "honeypotKey");
    expect(
      (await prisma.form.findUniqueOrThrow({ where: { id: form.id } })).honeypotKey,
    ).toBeNull();
  });

  it("🔴 F-191: adding a question named like the trap the form already has", async () => {
    const admin = await editor();
    const field = await makeField("trap");
    const form = await makeForm({ honeypotKey: "trap" });
    const res = await send("PATCH", `/admin/forms/${form.id}`, admin.cookie, {
      fields: [{ fieldId: field.id }],
    });
    expectFieldValidationError(res, "honeypotKey");
    expect(await prisma.formField.count({ where: { formId: form.id } })).toBe(0);
  });

  it("moving the trap and the question apart in one request is allowed", async () => {
    const admin = await editor();
    const field = await makeField("company");
    const form = await makeForm({ honeypotKey: "company" });
    const res = await send("PATCH", `/admin/forms/${form.id}`, admin.cookie, {
      honeypotKey: "other_trap",
      fields: [{ fieldId: field.id }],
    });
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("PATCH /admin/form-fields/{id} — F-193: a question that is in use keeps its key", () => {
  it("🔴 F-193: renaming a question that a form has is a conflict, and the key stays", async () => {
    const admin = await editor();
    const field = await makeField("full_name");
    await makeForm({ fields: { create: [{ fieldId: field.id }] } });
    const res = await send("PATCH", `/admin/form-fields/${field.id}`, admin.cookie, {
      key: "name",
    });
    expectError(res, 409, "CONFLICT");
    expect(
      (await prisma.formFieldDefinition.findUniqueOrThrow({ where: { id: field.id } })).key,
    ).toBe("full_name");
  });

  it("a question no form has can be renamed, and changing its label alone is allowed while in use", async () => {
    const admin = await editor();
    const free = await makeField("free_one");
    const res = await send("PATCH", `/admin/form-fields/${free.id}`, admin.cookie, {
      key: "free_two",
    });
    expect(res.statusCode, res.body).toBe(200);

    const used = await makeField("used_one");
    await makeForm({ fields: { create: [{ fieldId: used.id }] } });
    const same = await send("PATCH", `/admin/form-fields/${used.id}`, admin.cookie, {
      key: "used_one",
      label: "Renamed label",
    });
    expect(same.statusCode, same.body).toBe(200);
  });
});

describe("DELETE /admin/forms/{id} — F-192: a lead that lands while the form is deleted is not deleted with it", () => {
  /** Waits until some backend is blocked on a lock, so the order is made, not hoped for. */
  async function untilSomeoneWaitsOnALock(): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const rows = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      if (Number(rows[0]?.n) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the delete never reached the form's row lock");
  }

  it("🔴 F-192: a submission being written holds the form; the delete waits, then refuses with 409 and the lead stays", async () => {
    const admin = await editor();
    const form = await makeForm({ status: "PUBLISHED" });

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedLead = new Promise<void>((resolve) => (inserted = resolve));
    // The visitor's insert, open: it holds a share lock on the form row until it commits.
    const visitor = prisma.$transaction(async (tx) => {
      await tx.formSubmission.create({
        data: {
          formId: form.id,
          organizationId: form.organizationId,
          contactEmail: "lead@example.test",
          valuesJson: {},
        },
      });
      inserted();
      await held;
    });
    await insertedLead;

    const deleting = send("DELETE", `/admin/forms/${form.id}`, admin.cookie);
    await untilSomeoneWaitsOnALock();
    release();
    await visitor;
    const res = await deleting;

    expectError(res, 409, "CONFLICT");
    expect(
      await prisma.formSubmission.count({ where: { formId: form.id } }),
      "the lead that arrived while the form was being deleted",
    ).toBe(1);
    expect(await prisma.form.count({ where: { id: form.id } })).toBe(1);
  });
});
