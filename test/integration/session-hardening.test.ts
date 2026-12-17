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
    // A probe that reports what the optional guard decided, and nothing else.
    app.get("/__probe/optional", { onRequest: app.authenticateOptional }, async (request) => ({
      userId: request.authUserId ?? null,
      impersonatorId: request.impersonatorId ?? null,
    }));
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

  describe("🔴 F-015: the optional guard asks what the required one asks", () => {
    const probe = (cookie: string) =>
      app.inject({ method: "GET", url: "/__probe/optional", headers: { cookie } });

    it("a token of an ENDED session is a guest, not the person", async () => {
      const user = await prisma.user.create({ data: { email: "ended@x.com" } });
      const session = await prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: "hash-of-an-ended-session",
          expiresAt: new Date(Date.now() + 86_400_000),
          revokedAt: new Date(),
        },
      });
      const cookie = `access_token=${app.jwt.sign({ userId: user.id, sid: session.id })}`;

      const res = await probe(cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ userId: null, impersonatorId: null });
    });

    it("a token of a LIVE session is the person", async () => {
      const user = await prisma.user.create({ data: { email: "live@x.com" } });
      const session = await prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: "hash-of-a-live-session",
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      const cookie = `access_token=${app.jwt.sign({ userId: user.id, sid: session.id })}`;
      expect((await probe(cookie)).json()).toEqual({ userId: user.id, impersonatorId: null });
    });

    it("a support visit that has ended is refused, not quietly made a guest", async () => {
      const customer = await prisma.user.create({ data: { email: "visited@x.com" } });
      // An operator who no longer holds the right the visit depends on: the
      // visit is over, the token still verifies.
      const operator = await prisma.user.create({ data: { email: "op@x.com", role: "ADMIN" } });
      const cookie = `access_token=${app.jwt.sign({
        userId: customer.id,
        impersonatorId: operator.id,
      })}`;

      const res = await probe(cookie);
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).not.toBe(undefined);
    });
  });
});
