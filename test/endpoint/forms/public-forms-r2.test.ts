import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { writeEntityTranslation } = await import("../../../src/services/i18n/translation-store.js");

/** Round 2 of the public forms (#15): F-431, F-623, F-624, F-448. */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  mockNotify.notify.mockResolvedValue(undefined);
});

let n = 0;
const ip = () => `10.9.${(n += 1) % 250}.${Math.floor(Math.random() * 250)}`;

async function makeForm(honeypotKey?: string) {
  const email = await prisma.formFieldDefinition.create({
    data: { key: "email", label: "Email", type: "EMAIL", helpText: "We reply here" },
  });
  const plan = await prisma.formFieldDefinition.create({
    data: {
      key: "plan",
      label: "Plan",
      type: "SELECT",
      options: [
        { value: "a", label: "Small" },
        { value: "b", label: "Large" },
      ],
    },
  });
  const form = await prisma.form.create({
    data: {
      slug: "apply",
      title: "Apply",
      status: "PUBLISHED",
      ackSubject: "Received",
      ...(honeypotKey ? { honeypotKey } : {}),
      fields: {
        create: [
          { fieldId: email.id, sortOrder: 0, required: true },
          { fieldId: plan.id, sortOrder: 1 },
        ],
      },
    },
  });
  return { form, email, plan };
}

const submit = (values: Record<string, unknown>, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/forms/apply/submissions",
    remoteAddress: ip(),
    headers,
    payload: { values },
  });

describe("GET /forms/{slug} — F-431: labels, help texts and choices are translated", () => {
  it("🔴 F-431: the descriptor in fa carries the translated label, help text and choice labels", async () => {
    const { email, plan } = await makeForm();
    await writeEntityTranslation({
      entityType: "formField",
      entityId: email.id,
      field: "label",
      locale: "fa",
      value: "ایمیل",
    });
    await writeEntityTranslation({
      entityType: "formField",
      entityId: email.id,
      field: "helpText",
      locale: "fa",
      value: "اینجا پاسخ می‌دهیم",
    });
    await writeEntityTranslation({
      entityType: "formField",
      entityId: plan.id,
      field: "options",
      locale: "fa",
      value: JSON.stringify({ a: "کوچک" }),
    });

    const fa = (await app.inject({ method: "GET", url: "/forms/apply?locale=fa" })).json();
    expect(fa.fields[0]).toMatchObject({ label: "ایمیل", helpText: "اینجا پاسخ می‌دهیم" });
    expect(fa.fields[1].options).toEqual([
      { value: "a", label: "کوچک" },
      { value: "b", label: "Large" },
    ]);
    const en = (await app.inject({ method: "GET", url: "/forms/apply?locale=en" })).json();
    expect(en.fields[0]).toMatchObject({ label: "Email", helpText: "We reply here" });
    expect(en.fields[1].options[0]).toEqual({ value: "a", label: "Small" });
  });
});

describe("POST /forms/{slug}/submissions — F-623, F-624, F-448", () => {
  it("🔴 F-623: a refusal is worded in the request's language", async () => {
    await makeForm();
    const fa = await submit({}, { "accept-language": "fa" });
    expect(fa.statusCode, fa.body).toBe(422);
    const message = fa.json().error.details.fields.email as string;
    expect(message).toMatch(/[\u0600-\u06FF]/);
    const en = await submit({});
    expect(en.json().error.details.fields.email).not.toMatch(/[\u0600-\u06FF]/);
  });

  it("🔴 F-624: the honeypot's answer has the same shape as a real one, and stores nothing", async () => {
    await makeForm("website_url");
    const real = (await submit({ email: "a@example.test" })).json();
    const trap = (await submit({ email: "a@example.test", website_url: "http://spam" })).json();
    expect(typeof real.id).toBe("string");
    expect(typeof trap.id).toBe("string");
    expect(trap.id).not.toBe(real.id);
    expect(Object.keys(trap).sort()).toEqual(Object.keys(real).sort());
    expect(await prisma.formSubmission.count()).toBe(1);
  });

  it("🔴 F-448: the submission's language is stored and the reply mail is sent in it", async () => {
    await makeForm();
    const res = await submit({ email: "a@example.test" }, { "accept-language": "fa" });
    expect(res.statusCode, res.body).toBe(201);
    const row = await prisma.formSubmission.findFirstOrThrow();
    expect(row.locale).toBe("fa");

    const { asAdminWithCapability } = await import("../../helpers/actors.js");
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    mockNotify.notify.mockClear();
    const reply = await app.inject({
      method: "POST",
      url: `/admin/submissions/${row.id}/replies`,
      headers: { cookie: operator.cookie },
      payload: { body: "Hello" },
    });
    expect(reply.statusCode, reply.body).toBeLessThan(300);
    const call = mockNotify.notify.mock.calls.find((c) => c[0] === "form.admin_reply");
    expect(call?.[2]).toMatchObject({ locale: "fa" });
  });
});
