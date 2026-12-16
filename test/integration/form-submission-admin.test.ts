import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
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

describe("admin submissions", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let formId: string;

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
    adminId = admin.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const field = await prisma.formFieldDefinition.create({
      data: { key: "message", label: "Message", type: "TEXTAREA" },
    });
    const form = await prisma.form.create({
      data: {
        slug: "contact-us",
        title: "Contact us",
        status: "PUBLISHED",
        fields: { create: [{ fieldId: field.id, required: true, sortOrder: 0 }] },
      },
    });
    formId = form.id;
  });

  const H = () => ({ cookie: adminCookie });

  async function makeSubmission(email: string, isRead = false) {
    return prisma.formSubmission.create({
      data: {
        formId,
        contactEmail: email,
        contactName: "Guest",
        isRead,
        valuesJson: [{ key: "message", label: "Message", type: "TEXTAREA", value: "Hi" }],
      },
    });
  }

  it("guards the surface (401 no token, 403 customer)", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/submissions" })).statusCode).toBe(401);
    const customer = await prisma.user.create({ data: { email: "c@example.com" } });
    const res = await app.inject({
      method: "GET",
      url: "/admin/submissions",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });

  // --- the list contract (#544 T544.3) --------------------------------------

  it("bounds leads by a created range, and refuses an undeclared sort", async () => {
    const old = await makeSubmission("ancient@example.com");
    await prisma.formSubmission.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-06-15T12:00:00Z") },
    });
    await makeSubmission("recent@example.com");

    const windowed = await app.inject({
      method: "GET",
      url: "/admin/submissions?createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(windowed.statusCode).toBe(200);
    expect(windowed.json().total).toBe(1);
    expect(windowed.json().submissions).toHaveLength(1);

    expect(
      (await app.inject({ method: "GET", url: "/admin/submissions?sort=data", headers: H() }))
        .statusCode,
    ).toBe(400);
  });

  it("lists submissions with pagination and filters by read state", async () => {
    await makeSubmission("a@example.com", false);
    await makeSubmission("b@example.com", true);

    const all = await app.inject({ method: "GET", url: "/admin/submissions", headers: H() });
    expect(all.json().total).toBe(2);
    expect(all.json().submissions).toHaveLength(2);

    const unread = await app.inject({
      method: "GET",
      url: "/admin/submissions?isRead=false",
      headers: H(),
    });
    expect(unread.json().total).toBe(1);
    expect(unread.json().submissions[0].contactEmail).toBe("a@example.com");
  });

  it("filters by form slug and returns an empty page for an unknown form", async () => {
    await makeSubmission("a@example.com");
    const byForm = await app.inject({
      method: "GET",
      url: "/admin/submissions?formSlug=contact-us",
      headers: H(),
    });
    expect(byForm.json().total).toBe(1);

    const unknown = await app.inject({
      method: "GET",
      url: "/admin/submissions?formSlug=does-not-exist",
      headers: H(),
    });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json().total).toBe(0);
  });

  it("gets a submission with its values, and 404s an unknown id", async () => {
    const sub = await makeSubmission("a@example.com");
    const res = await app.inject({
      method: "GET",
      url: `/admin/submissions/${sub.id}`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().submission.values[0]).toMatchObject({ key: "message", value: "Hi" });

    expect(
      (await app.inject({ method: "GET", url: "/admin/submissions/nope", headers: H() }))
        .statusCode,
    ).toBe(404);
  });

  it("flags a submission read/unread", async () => {
    const sub = await makeSubmission("a@example.com", false);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/submissions/${sub.id}`,
      headers: H(),
      payload: { isRead: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().submission.isRead).toBe(true);
    expect((await prisma.formSubmission.findUnique({ where: { id: sub.id } }))?.isRead).toBe(true);
  });

  it("defaults new submissions to NEW and moves them along the pipeline (audited)", async () => {
    const sub = await makeSubmission("lead@example.com");
    expect(
      (
        await app.inject({ method: "GET", url: `/admin/submissions/${sub.id}`, headers: H() })
      ).json().submission.status,
    ).toBe("NEW");

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/submissions/${sub.id}/status`,
      headers: H(),
      payload: { status: "IN_PROGRESS" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().submission.status).toBe("IN_PROGRESS");
    // Orthogonal to isRead — the status change never marked it read.
    expect(res.json().submission.isRead).toBe(false);

    const audits = await prisma.auditLog.findMany({
      where: { action: "submission.status_change" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.targetId).toBe(sub.id);
  });

  it("rejects an invalid status (400) and 404s an unknown id", async () => {
    const sub = await makeSubmission("lead@example.com");
    const bad = await app.inject({
      method: "PATCH",
      url: `/admin/submissions/${sub.id}/status`,
      headers: H(),
      payload: { status: "BOGUS" },
    });
    expect(bad.statusCode).toBe(400);

    const missing = await app.inject({
      method: "PATCH",
      url: "/admin/submissions/nope/status",
      headers: H(),
      payload: { status: "CLOSED" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("filters the list by status", async () => {
    const a = await makeSubmission("a@example.com");
    await makeSubmission("b@example.com");
    await prisma.formSubmission.update({ where: { id: a.id }, data: { status: "CLOSED" } });

    const closed = await app.inject({
      method: "GET",
      url: "/admin/submissions?status=CLOSED",
      headers: H(),
    });
    expect(closed.json().total).toBe(1);
    expect(closed.json().submissions[0].contactEmail).toBe("a@example.com");

    const news = await app.inject({
      method: "GET",
      url: "/admin/submissions?status=NEW",
      headers: H(),
    });
    expect(news.json().total).toBe(1);
    expect(news.json().submissions[0].contactEmail).toBe("b@example.com");
  });

  it("replies: persists the reply, emails the submitter, stamps queuedAt, marks read", async () => {
    const sub = await makeSubmission("guest@example.com", false);
    const res = await app.inject({
      method: "POST",
      url: `/admin/submissions/${sub.id}/replies`,
      headers: H(),
      payload: { body: "Thanks for your message — here are the details." },
    });

    expect(res.statusCode).toBe(201);
    const detail = res.json().submission;
    expect(detail.isRead).toBe(true);
    expect(detail.replies).toHaveLength(1);
    expect(detail.replies[0]).toMatchObject({ adminEmail: "admin@example.com" });
    expect(detail.replies[0].queuedAt).toBeTruthy();

    const reply = await prisma.formSubmissionReply.findFirst({ where: { submissionId: sub.id } });
    expect(reply?.adminUserId).toBe(adminId);
    expect(reply?.queuedAt).toBeInstanceOf(Date);

    expect(mockNotify.notify).toHaveBeenCalledWith(
      "form.admin_reply",
      expect.objectContaining({ replyBody: expect.stringContaining("Thanks") }),
      expect.objectContaining({
        user: "guest@example.com",
        dedupeKey: expect.stringContaining("form-reply"),
      }),
    );
  });

  it("supports a reply thread (multiple replies)", async () => {
    const sub = await makeSubmission("guest@example.com");
    await app.inject({
      method: "POST",
      url: `/admin/submissions/${sub.id}/replies`,
      headers: H(),
      payload: { body: "First reply." },
    });
    const second = await app.inject({
      method: "POST",
      url: `/admin/submissions/${sub.id}/replies`,
      headers: H(),
      payload: { body: "Follow-up reply." },
    });
    expect(second.json().submission.replies).toHaveLength(2);
  });
});
