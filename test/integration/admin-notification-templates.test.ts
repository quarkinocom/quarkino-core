import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");

const EVENT = "order.confirmation";
const BASE = `/admin/notifications/events/${EVENT}/templates/email`;

describe("admin notification templates (M11 T11.3)", () => {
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
    // The queue mock is module-level and survives the database reset, so a
    // "nothing was queued" assertion would otherwise be reading the PREVIOUS
    // test's send. Found by T51.3b's unverified-operator case failing on a call
    // it did not make.
    vi.clearAllMocks();
    await syncNotificationEvents(prisma);
    const admin = await prisma.user.create({
      data: { email: "sa@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });
  const H = () => ({ cookie: adminCookie });

  it("gets the template with its declared variables", async () => {
    const res = await app.inject({ method: "GET", url: `${BASE}?audience=USER`, headers: H() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ eventKey: EVENT, audience: "USER", isCustomized: false });
    expect(res.json().variables).toEqual(expect.arrayContaining(["orderNumber", "formattedTotal"]));
  });

  it("saves an edit (marks customized) and the next render/notify uses it", async () => {
    const res = await app.inject({
      method: "PUT",
      url: BASE,
      headers: H(),
      payload: {
        audience: "USER",
        subject: "Bespoke {{orderNumber}}",
        body: "<p>Order {{orderNumber}} — {{formattedTotal}}</p>",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().isCustomized).toBe(true);

    // The email row the PUT edits: `order.confirmation` has an SMS and an inbox
    // row too since #293, so a read without the kind takes whichever comes first.
    const row = await prisma.notificationTemplate.findFirst({
      where: { eventKey: EVENT, audience: "USER", channelKind: "email", locale: "en" },
    });
    expect(row?.subject).toBe("Bespoke {{orderNumber}}");
    expect(row?.isCustomized).toBe(true);
  });

  it("rejects an undeclared variable (400)", async () => {
    const res = await app.inject({
      method: "PUT",
      url: BASE,
      headers: H(),
      payload: { audience: "USER", subject: "s", body: "<p>{{secretField}}</p>" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("secretField");
  });

  it("sanitizes a disallowed tag/handler on save", async () => {
    const res = await app.inject({
      method: "PUT",
      url: BASE,
      headers: H(),
      payload: {
        audience: "USER",
        subject: "s",
        body: '<p onclick="x()">Order {{orderNumber}}</p><script>evil()</script>',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().body).not.toContain("onclick");
    expect(res.json().body).not.toContain("<script>");
    expect(res.json().body).toContain("{{orderNumber}}");
  });

  it("resets a customized template back to the default", async () => {
    await app.inject({
      method: "PUT",
      url: BASE,
      headers: H(),
      payload: { audience: "USER", subject: "custom", body: "<p>{{orderNumber}}</p>" },
    });
    const reset = await app.inject({
      method: "POST",
      url: `${BASE}/reset`,
      headers: H(),
      payload: { audience: "USER" },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().isCustomized).toBe(false);
    expect(reset.json().subject).toContain("confirmed"); // the code default
  });

  it("previews from sample context without executing markup (escaping proven)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().html).toContain("<!doctype html>");
    expect(res.json().html).toContain("[orderNumber]"); // sample placeholder rendered in the body
    expect(res.json().subject).toContain("confirmed"); // default subject (no vars)
  });

  /**
   * M51 T51.3a — the three things a preview owes beyond rendering (#343).
   *
   * The feature exists because templates were being tested on customers, so the
   * failures worth catching are the ones an operator would not notice: a
   * placeholder that renders as its own marker, a preview resolved through a
   * different chain from the send, and a preview that quietly sends.
   */
  it("names a placeholder the event does not declare, rather than rendering it (#343 AC2)", async () => {
    // Written straight to the row: `assertTemplateVariables` refuses this on
    // SAVE, so the only way a stored template carries one is that the event
    // dropped the variable afterwards — which is the case nobody looks for and
    // the one this warning is for.
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: EVENT, channelKind: "email", audience: "USER" },
      data: { body: "<p>Order {{orderNumber}} for {{ghostVariable}}</p>" },
    });

    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().unresolved).toEqual(["ghostVariable"]);
    // And it is still visible in the body as its marker — the warning is an
    // addition to the rendered output, not a substitute that hides where it is.
    expect(res.json().html).toContain("{{ghostVariable}}");
  });

  it("says nothing is unresolved when nothing is (#343 AC2)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER" },
    });
    // Non-vacuous: without this the assertion above passes on an endpoint that
    // reports every declared variable as unresolved.
    expect(res.json().unresolved).toEqual([]);
  });

  it("previews an event whose template has never been saved (#343 AC7, AC1)", async () => {
    await prisma.notificationTemplate.deleteMany({ where: { eventKey: EVENT } });

    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER" },
    });

    // The admin surface's own chain 404s here, which is right for the editor
    // and wrong for a preview: what a send would use is the copy the event
    // ships with, so that is what an operator is shown (T51.3a AC7).
    expect(res.statusCode).toBe(200);
    expect(res.json().subject).toContain("confirmed");
    expect(res.json().unresolved).toEqual([]);
  });

  it("🔒 sends nothing, queues nothing and bills nothing (#343 AC3)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER", subject: "Draft {{orderNumber}}" },
    });
    expect(res.statusCode).toBe(200);

    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    // The specific rows a send would have written, not a global count: the
    // ledger this reads is `notification_attempts`, reached through the
    // delivery that names the event.
    expect(await prisma.notificationDelivery.findMany({ where: { eventKey: EVENT } })).toEqual([]);
    expect(
      await prisma.notificationAttempt.findMany({ where: { delivery: { eventKey: EVENT } } }),
    ).toEqual([]);
  });

  it("preview rejects a candidate with an undeclared variable (400)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: H(),
      payload: { audience: "USER", body: "<p>{{nope}}</p>" },
    });
    expect(res.statusCode).toBe(400);
  });

  /**
   * M51 T51.3b — the test send (#343 AC4–AC6).
   *
   * The security property is the SHAPE of the endpoint, not a check inside it:
   * there is no destination field, so the first test is that supplying one is
   * refused before a handler runs, and the second is that what actually goes
   * out went to the operator.
   */
  describe("test send", () => {
    const TEST_SEND = `${BASE}/test-send`;

    /** The acting operator, verified, so a test send has somewhere to go. */
    async function verifiedOperator() {
      const admin = await prisma.user.create({
        data: { email: "ops-tester@x.com", role: "ADMIN", emailVerifiedAt: new Date() },
      });
      await giveSystemRole(admin.id, "super_admin");
      return {
        id: admin.id,
        email: admin.email,
        cookie: `access_token=${app.jwt.sign({ userId: admin.id })}`,
      };
    }

    async function seedEmailChannel() {
      return prisma.notificationChannel.create({
        data: {
          name: "SMTP · default",
          type: "EMAIL_SMTP",
          isDefault: true,
          isActive: true,
          config: { host: "smtp.test", port: 587, fromEmail: "no-reply@example.test" },
        },
      });
    }

    it("🔒 refuses a caller-supplied destination outright (#343 AC4)", async () => {
      const op = await verifiedOperator();
      await seedEmailChannel();

      for (const forged of [
        { audience: "USER", to: "victim@elsewhere.test" },
        { audience: "USER", recipient: "victim@elsewhere.test" },
        { audience: "USER", email: "victim@elsewhere.test" },
      ]) {
        const res = await app.inject({
          method: "POST",
          url: TEST_SEND,
          headers: { cookie: op.cookie },
          payload: forged,
        });
        // 400 from the SCHEMA, before the handler. There is no field to put a
        // destination in, so this is not a check that a later refactor can
        // soften — it is the absence of one.
        expect(res.statusCode, JSON.stringify(forged)).toBe(400);
      }

      expect(await prisma.notificationDelivery.findMany({ select: { recipient: true } })).toEqual(
        [],
      );
    });

    it("🔒 sends to the operator's own verified address and marks it a test (#343 AC5)", async () => {
      const op = await verifiedOperator();
      await seedEmailChannel();

      const res = await app.inject({
        method: "POST",
        url: TEST_SEND,
        headers: { cookie: op.cookie },
        payload: { audience: "USER" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: "QUEUED", destination: op.email });
      const rows = await prisma.notificationDelivery.findMany({ where: { eventKey: EVENT } });
      expect(
        rows.map((r) => ({ recipient: r.recipient, isTest: r.isTest, userId: r.userId })),
      ).toEqual([{ recipient: op.email, isTest: true, userId: op.id }]);
      // A real send: the queue is called, so the attempt row, the provider call
      // and the charge are the ordinary ones.
      expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    });

    it("🔒 refuses when the operator's own address is unverified (#343 AC4)", async () => {
      const admin = await prisma.user.create({
        data: { email: "unverified@x.com", role: "ADMIN" },
      });
      await giveSystemRole(admin.id, "super_admin");
      await seedEmailChannel();

      const res = await app.inject({
        method: "POST",
        url: TEST_SEND,
        headers: { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` },
        payload: { audience: "USER" },
      });

      expect(res.statusCode).toBe(400);
      expect(await prisma.notificationDelivery.findMany({ where: { eventKey: EVENT } })).toEqual(
        [],
      );
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });

    it("records a test send that did not go out, rather than dropping it (#343 AC5)", async () => {
      const op = await verifiedOperator();
      // No channel seeded at all: nothing accepts the destination.

      const res = await app.inject({
        method: "POST",
        url: TEST_SEND,
        headers: { cookie: op.cookie },
        payload: { audience: "USER" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: "SKIPPED" });
      const rows = await prisma.notificationDelivery.findMany({ where: { eventKey: EVENT } });
      expect(rows.map((r) => ({ status: r.status, isTest: r.isTest }))).toEqual([
        { status: "SKIPPED", isTest: true },
      ]);
    });

    it("🔒 is refused at the route gate without the capability (#343 AC8)", async () => {
      const editor = await prisma.user.create({
        data: { email: "ed2@x.com", role: "ADMIN", emailVerifiedAt: new Date() },
      });
      await giveSystemRole(editor.id, "editor");

      const res = await app.inject({
        method: "POST",
        url: TEST_SEND,
        headers: { cookie: `access_token=${app.jwt.sign({ userId: editor.id })}` },
        payload: { audience: "USER" },
      });

      expect(res.statusCode).toBe(403);
      expect(await prisma.notificationDelivery.findMany()).toEqual([]);
    });
  });

  it("guards: 401 without a token, 403 for a non-notifications admin", async () => {
    expect((await app.inject({ method: "GET", url: `${BASE}?audience=USER` })).statusCode).toBe(
      401,
    );
    const editor = await prisma.user.create({
      data: { email: "ed@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const res = await app.inject({
      method: "GET",
      url: `${BASE}?audience=USER`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: editor.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
