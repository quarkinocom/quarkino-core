import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.12 — the regular `authenticate` guard must re-load the account and reject a
// deactivated/GDPR-deleted user on their very next request, not whenever their
// still-valid access token happens to expire. `authenticateOptional` downgrades
// such a user to a guest.

describe("session hardening (T4.12)", () => {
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

  async function tokenFor(email: string) {
    const user = await prisma.user.create({ data: { email, firstName: "Sofia" } });
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  it("lets an ACTIVE user reach /me/profile", async () => {
    const { cookie } = await tokenFor("active@x.com");
    const res = await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a still-valid token once the account is DISABLED", async () => {
    const { user, cookie } = await tokenFor("suspended@x.com");
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });

    const res = await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a still-valid token once the account is soft-deleted (no tombstone leak)", async () => {
    const { user, cookie } = await tokenFor("erased@x.com");
    await prisma.user.update({
      where: { id: user.id },
      data: { deletedAt: new Date(), status: "DISABLED", firstName: null },
    });

    const res = await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });
    expect(res.statusCode).toBe(401);
    expect(res.body).not.toContain("deleted+");
  });

  it("rejects a token whose user no longer exists", async () => {
    const cookie = `access_token=${app.jwt.sign({ userId: "cknonexistentuser000000000" })}`;
    const res = await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });
    expect(res.statusCode).toBe(401);
  });

  it("authenticateOptional downgrades a DISABLED user to a guest (submission not linked)", async () => {
    const [fullName, email, message] = await Promise.all([
      prisma.formFieldDefinition.create({
        data: { key: "full_name", label: "Full name", type: "TEXT" },
      }),
      prisma.formFieldDefinition.create({ data: { key: "email", label: "Email", type: "EMAIL" } }),
      prisma.formFieldDefinition.create({
        data: { key: "message", label: "Message", type: "TEXTAREA" },
      }),
    ]);
    await prisma.form.create({
      data: {
        slug: "contact-us",
        title: "Contact us",
        status: "PUBLISHED",
        ackHeadline: "Thanks!",
        fields: {
          create: [
            { fieldId: fullName.id, required: true, sortOrder: 0 },
            { fieldId: email.id, required: true, sortOrder: 1 },
            { fieldId: message.id, required: true, sortOrder: 2 },
          ],
        },
      },
    });

    const { user, cookie } = await tokenFor("disabled-submitter@x.com");
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });

    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      headers: { cookie },
      payload: { values: { full_name: "Sofia", email: "sofia@example.com", message: "Hi there" } },
    });

    expect(res.statusCode).toBe(201);
    const submission = (await prisma.formSubmission.findMany())[0];
    expect(submission?.userId).toBeNull();
  });
});
