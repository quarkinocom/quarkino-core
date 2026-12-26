import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

async function seedContactForm(
  opts: { honeypotKey?: string; status?: "PUBLISHED" | "DRAFT" } = {},
) {
  const [fullName, email, phone, message] = await Promise.all([
    prisma.formFieldDefinition.create({
      data: { key: "full_name", label: "Full name", type: "TEXT" },
    }),
    prisma.formFieldDefinition.create({ data: { key: "email", label: "Email", type: "EMAIL" } }),
    prisma.formFieldDefinition.create({ data: { key: "phone", label: "Phone", type: "PHONE" } }),
    prisma.formFieldDefinition.create({
      data: { key: "message", label: "Message", type: "TEXTAREA" },
    }),
  ]);
  return prisma.form.create({
    data: {
      slug: "contact-us",
      title: "Contact us",
      status: opts.status ?? "PUBLISHED",
      honeypotKey: opts.honeypotKey ?? null,
      ackHeadline: "Thanks!",
      fields: {
        create: [
          { fieldId: fullName.id, required: true, sortOrder: 0 },
          { fieldId: email.id, required: true, sortOrder: 1 },
          { fieldId: phone.id, required: false, sortOrder: 2 },
          { fieldId: message.id, required: true, sortOrder: 3 },
        ],
      },
    },
  });
}

describe("public form submission", () => {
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
    vi.clearAllMocks();
  });

  it("accepts a valid guest submission, stores a value snapshot, and mails nobody it typed (F-059)", async () => {
    await seedContactForm();
    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      payload: {
        values: { full_name: "Sofia", email: "SOFIA@example.com", message: "Hello there" },
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().id).toBeTruthy();

    const submissions = await prisma.formSubmission.findMany();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      contactName: "Sofia",
      contactEmail: "sofia@example.com",
      userId: null,
    });
    // Immutable snapshot carries key/label/type/value.
    expect(submissions[0]?.valuesJson).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "full_name", value: "Sofia" }),
        expect.objectContaining({ key: "email", value: "sofia@example.com" }),
      ]),
    );

    // An unproved address is not mailed: a guest is thanked on the page.
    expect(mockNotify.notify).not.toHaveBeenCalledWith(
      "form.submission_ack",
      expect.anything(),
      expect.anything(),
    );
  });

  it("links a logged-in submission to the user and uses the account email (anti-spoof)", async () => {
    await seedContactForm();
    const user = await prisma.user.create({
      data: {
        email: "vip@example.com",
        emailVerifiedAt: new Date(),
        firstName: "Vip",
        phone: "+393401112233",
      },
    });
    const token = app.jwt.sign({ userId: user.id });

    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      headers: { cookie: `access_token=${token}` },
      payload: {
        // A spoofed email in the payload must be ignored in favor of the account.
        values: { full_name: "Vip", email: "attacker@evil.com", message: "Hi" },
      },
    });

    expect(res.statusCode).toBe(201);
    const submission = (await prisma.formSubmission.findMany())[0];
    expect(submission?.userId).toBe(user.id);
    expect(submission?.contactEmail).toBe("vip@example.com");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "form.submission_ack",
      expect.anything(),
      expect.objectContaining({ user: "vip@example.com" }),
    );
  });

  it("returns 422 with a per-field error map on invalid input", async () => {
    await seedContactForm();
    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      payload: { values: { email: "not-an-email" } },
    });

    expect(res.statusCode).toBe(422);
    const error = res.json().error;
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.details.fields.full_name).toMatch(/required/i);
    expect(error.details.fields.email).toMatch(/valid email/i);
    expect(error.details.fields.message).toMatch(/required/i);
    expect(await prisma.formSubmission.count()).toBe(0);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("🔴 thanks in the sender's language, on the page and in the mail, the trap included (#341)", async () => {
    await seedContactForm({ honeypotKey: "company_website" });
    // The form has no words of its own.
    await prisma.form.updateMany({ data: { ackSubject: null, ackHeadline: null, ackBody: null } });
    const user = await prisma.user.create({
      data: { email: "sara@example.com", emailVerifiedAt: new Date() },
    });
    const send = (values: object, language: string) =>
      app.inject({
        method: "POST",
        url: "/forms/contact-us/submissions",
        headers: {
          cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
          "accept-language": language,
        },
        payload: { values: { full_name: "Sara", email: user.email, message: "Hi", ...values } },
      });
    const persian = /[\u0600-\u06FF]/;

    const fa = await send({}, "fa");
    expect(fa.statusCode, fa.body).toBe(201);
    expect(fa.json().message).toMatch(persian);
    const [, vars, to] = mockNotify.notify.mock.calls.find((c) => c[0] === "form.submission_ack")!;
    expect(to).toMatchObject({ locale: "fa" });
    expect(vars.heading).toMatch(persian);
    expect(vars.heading).toContain("Sara");
    expect(vars.message).toMatch(persian);

    // The trap answers as a real submission does, in either language.
    const trapped = await send({ company_website: "http://spam" }, "fa");
    expect(trapped.json().message).toBe(fa.json().message);
    expect((await send({}, "en")).json().message).toBe(
      "Thank you — your request has been received.",
    );
  });

  it("silently drops a submission that trips the honeypot", async () => {
    await seedContactForm({ honeypotKey: "company_website" });
    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      payload: {
        values: {
          full_name: "Bot",
          email: "bot@spam.com",
          message: "spam",
          company_website: "http://spam",
        },
      },
    });

    expect(res.statusCode).toBe(201);
    // F-624: the trap answers like a real submission, an id included, and stores nothing.
    expect(typeof res.json().id).toBe("string");
    expect(await prisma.formSubmission.count()).toBe(0);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("404s a draft form and an unknown slug", async () => {
    await seedContactForm({ status: "DRAFT" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/forms/contact-us/submissions",
          payload: { values: { full_name: "x", email: "x@y.com", message: "z" } },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/forms/nope/submissions",
          payload: { values: {} },
        })
      ).statusCode,
    ).toBe(404);
  });
});
