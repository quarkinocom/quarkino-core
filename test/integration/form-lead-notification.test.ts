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

// T7.1 — a new submission (lead) notifies ops, in addition to the submitter ack.

describe("lead notifications (T7.1)", () => {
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

  async function seedForm(opts: { notifyEmails?: string[]; honeypotKey?: string } = {}) {
    const [fullName, email, message] = await Promise.all([
      prisma.formFieldDefinition.create({
        data: { key: "full_name", label: "Full name", type: "TEXT" },
      }),
      prisma.formFieldDefinition.create({ data: { key: "email", label: "Email", type: "EMAIL" } }),
      prisma.formFieldDefinition.create({
        data: { key: "message", label: "Message", type: "TEXTAREA" },
      }),
    ]);
    return prisma.form.create({
      data: {
        slug: "sales-enquiry",
        title: "Sales enquiry",
        status: "PUBLISHED",
        honeypotKey: opts.honeypotKey ?? null,
        notifyEmails: opts.notifyEmails ?? [],
        fields: {
          create: [
            { fieldId: fullName.id, required: true, sortOrder: 0 },
            { fieldId: email.id, required: true, sortOrder: 1 },
            { fieldId: message.id, required: false, sortOrder: 2 },
          ],
        },
      },
    });
  }

  const submit = (values: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/forms/sales-enquiry/submissions",
      payload: { values },
    });

  function notificationCalls() {
    return mockNotify.notify.mock.calls.filter((c) => c[0] === "form.lead_notification");
  }

  it("notifies the form's own recipients, and mails no unproved submitter (F-059)", async () => {
    await seedForm({ notifyEmails: ["sales@example.com", "ops@example.com"] });
    const res = await submit({
      full_name: "Sofia",
      email: "sofia@x.com",
      message: "A Kite, please",
    });
    expect(res.statusCode).toBe(201);

    const notes = notificationCalls();
    expect(notes).toHaveLength(1);
    expect(notes[0]?.[1]).toMatchObject({
      formTitle: "Sales enquiry",
      submitterEmail: "sofia@x.com",
      submitterName: "Sofia",
    });
    expect(notes[0]?.[2]).toMatchObject({ admin: ["sales@example.com", "ops@example.com"] });
    // A guest's typed address is not mailed (F-059).
    expect(mockNotify.notify.mock.calls.some((c) => c[0] === "form.submission_ack")).toBe(false);
  });

  it("falls back to the global lead_notification_emails setting when the form has none", async () => {
    await seedForm(); // no per-form recipients
    await prisma.setting.create({
      data: {
        key: "lead_notification_emails",
        group: "notifications",
        label: "Lead recipients",
        type: "TEXT",
        value: "ops@example.com, not-an-email, DUP@example.com, dup@example.com",
      },
    });

    const res = await submit({ full_name: "Nadia", email: "nadia@x.com" });
    expect(res.statusCode).toBe(201);
    const notes = notificationCalls();
    expect(notes).toHaveLength(1);
    // Invalid dropped, duplicates collapsed, lower-cased.
    expect(notes[0]?.[2]).toMatchObject({ admin: ["ops@example.com", "dup@example.com"] });
  });

  it("sends no notification when neither the form nor the setting configures recipients", async () => {
    await seedForm();
    const res = await submit({ full_name: "Ava", email: "ava@x.com" });
    expect(res.statusCode).toBe(201);
    expect(notificationCalls()).toHaveLength(0);
  });

  it("sends no notification for a honeypot-tripped submission", async () => {
    await seedForm({ notifyEmails: ["ops@example.com"], honeypotKey: "company" });
    const res = await submit({ full_name: "Bot", email: "bot@x.com", company: "gotcha" });
    expect(res.statusCode).toBe(201); // silently accepted
    expect(notificationCalls()).toHaveLength(0);
    expect(await prisma.formSubmission.count()).toBe(0); // nothing stored
  });

  it("sends no notification for an invalid (422) submission", async () => {
    await seedForm({ notifyEmails: ["ops@example.com"] });
    const res = await submit({ email: "missing-name@x.com" }); // full_name required
    expect(res.statusCode).toBe(422);
    expect(notificationCalls()).toHaveLength(0);
  });
});
