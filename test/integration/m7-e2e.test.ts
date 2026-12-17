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

// T7.6 — the full M7 flows end to end: (a) a concierge lead from submission to
// ops-notification to admin triage; (b) the journal newsletter lifecycle from
// opt-in through confirm, admin visibility/export, and GDPR unsubscribe.

describe("M7 full flows (T7.6)", () => {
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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  function jobsFor(eventKey: string) {
    return mockNotify.notify.mock.calls.filter((c) => c[0] === eventKey);
  }

  it("lead: concierge submission notifies ops, then admin triages it", async () => {
    // A published concierge form pointed at a sales inbox.
    const [name, email, message] = await Promise.all([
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
        slug: "sales-enquiry",
        title: "Sales enquiry",
        status: "PUBLISHED",
        notifyEmails: ["sales@example.com"],
        fields: {
          create: [
            { fieldId: name.id, required: true, sortOrder: 0 },
            { fieldId: email.id, required: true, sortOrder: 1 },
            { fieldId: message.id, required: false, sortOrder: 2 },
          ],
        },
      },
    });

    // Guest submits the lead.
    const submit = await app.inject({
      method: "POST",
      url: "/forms/sales-enquiry/submissions",
      payload: {
        values: { full_name: "Sofia", email: "sofia@x.com", message: "A Birch, please" },
      },
    });
    expect(submit.statusCode).toBe(201);

    // Ops is notified; a guest's typed address is not mailed (F-059).
    expect(jobsFor("form.submission_ack")).toHaveLength(0);
    expect(jobsFor("form.lead_notification")).toHaveLength(1);
    expect(jobsFor("form.lead_notification")[0]?.[2]).toMatchObject({
      admin: ["sales@example.com"],
    });

    // The lead lands in the admin inbox as NEW; admin advances it.
    const list = await app.inject({
      method: "GET",
      url: "/admin/submissions?status=NEW",
      headers: H(),
    });
    expect(list.json().total).toBe(1);
    const id = list.json().submissions[0].id;

    const moved = await app.inject({
      method: "PATCH",
      url: `/admin/submissions/${id}/status`,
      headers: H(),
      payload: { status: "IN_PROGRESS" },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().submission.status).toBe("IN_PROGRESS");
    // Filtering now reflects the transition.
    expect(
      (
        await app.inject({ method: "GET", url: "/admin/submissions?status=NEW", headers: H() })
      ).json().total,
    ).toBe(0);
  });

  it("newsletter: JOURNAL opt-in → confirm → admin sees/export → unsubscribe", async () => {
    // 1) Opt in from a journal page (double opt-in).
    const sub = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "reader@x.com", source: "JOURNAL" },
    });
    expect(sub.json()).toEqual({ status: "pending" });

    const confirmJob = jobsFor("newsletter.confirm")[0]!;
    const { confirmUrl, unsubscribeUrl } = confirmJob[1] as {
      confirmUrl: string;
      unsubscribeUrl: string;
    };
    const confirmToken = confirmUrl.split("/").pop()!;
    const unsubToken = unsubscribeUrl.split("/").pop()!;

    // 2) Confirm via the emailed link.
    const confirmed = await app.inject({
      method: "GET",
      url: `/newsletter/confirm/${confirmToken}`,
    });
    expect(confirmed.statusCode).toBe(302);
    expect(confirmed.headers.location).toContain("status=subscribed");

    // 3) Admin sees the JOURNAL subscriber and can export it.
    const list = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers?source=JOURNAL&consentStatus=SUBSCRIBED",
      headers: H(),
    });
    expect(list.json().total).toBe(1);
    expect(list.json().subscribers[0].email).toBe("reader@x.com");

    const csv = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers/export?source=JOURNAL",
      headers: H(),
    });
    expect(csv.body).toContain("reader@x.com");
    expect(csv.body).not.toMatch(/token/i);

    // 4) The subscriber unsubscribes via the one-click link (GDPR).
    const gone = await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${unsubToken}` });
    expect(gone.statusCode).toBe(302);
    expect(gone.headers.location).toContain("status=unsubscribed");

    const after = await prisma.newsletterSubscriber.findUnique({
      where: { email: "reader@x.com" },
    });
    expect(after?.consentStatus).toBe("UNSUBSCRIBED");
  });
});
