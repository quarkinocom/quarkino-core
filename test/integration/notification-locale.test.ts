import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M27 T27.11 — locale-aware notifications: recipient→locale resolution, the
 * requested→default→any template fallback, locale-at-send, ops locale,
 * mixed-locale recipients, delivery-locale persistence, and admin per-locale CRUD.
 */
const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const templateAdmin = await import("../../src/services/notifications/template-admin.service.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function seedDefaultChannel() {
  return prisma.notificationChannel.create({
    data: {
      name: "SMTP · default",
      type: "EMAIL_SMTP",
      isDefault: true,
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
}

/** Add a translated (e.g. fa) template row mirroring the synced en base. */
async function seedTemplate(
  eventKey: string,
  audience: "USER" | "ADMIN" | "BOTH",
  locale: string,
  subject: string,
  body: string,
) {
  await prisma.notificationTemplate.create({
    data: { eventKey, channelKind: "email", audience, locale, subject, body },
  });
}

const jobs = () => mockQueues.notificationDeliveryQueue.add.mock.calls.map((c) => c[1]);

describe("locale-aware notifications (M27 T27.11)", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
  });
  afterAll(async () => resetDatabase());

  it("renders an fa-preferred user's event from the fa template + records the locale (AC1, AC4)", async () => {
    await seedDefaultChannel();
    await prisma.user.create({ data: { email: "vip@example.test", locale: "fa" } });
    await seedTemplate(
      "order.confirmation",
      "USER",
      "fa",
      "سفارش شما تأیید شد",
      "<p>{{orderNumber}}</p>",
    );

    await notify(
      "order.confirmation",
      { orderNumber: "ORD-1", formattedTotal: "€100" },
      { user: "vip@example.test", dedupeKey: "o1" },
    );

    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({ to: "vip@example.test", locale: "fa" });
    expect(jobs()[0].rendered.email.subject).toBe("سفارش شما تأیید شد");
    const delivery = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.confirmation" },
    });
    expect(delivery?.locale).toBe("fa");
  });

  it("falls back to the default-locale template when the fa one is missing — never no-send (AC1)", async () => {
    await seedDefaultChannel();
    await prisma.user.create({ data: { email: "vip@example.test", locale: "fa" } });
    // No fa template — only the synced en base exists.

    await notify(
      "order.confirmation",
      { orderNumber: "DEMO-2", formattedTotal: "€1" },
      { user: "vip@example.test", dedupeKey: "o2" },
    );

    expect(jobs()).toHaveLength(1);
    // Sent in the recipient's locale (fa) but with the en fallback copy.
    expect(jobs()[0].locale).toBe("fa");
    expect(jobs()[0].rendered.email.subject).toContain("confirmed");
  });

  it("declares an fa message Persian and right-to-left (#1276)", async () => {
    await seedDefaultChannel();
    await prisma.user.create({ data: { email: "vip@example.test", locale: "fa" } });
    await seedTemplate("order.confirmation", "USER", "fa", "سفارش شما", "<p>{{orderNumber}}</p>");

    await notify(
      "order.confirmation",
      { orderNumber: "ORD-3", formattedTotal: "€1" },
      { user: "vip@example.test", dedupeKey: "o3" },
    );

    const html = jobs()[0].rendered.email.html as string;
    expect(html).toContain('<html lang="fa" dir="rtl">');
    // Many clients drop the document's attributes; the content says it again.
    expect(html).toMatch(/<div dir="rtl" lang="fa" style="[^"]*text-align:right;/);
  });

  it("declares the en fallback copy English, though its recipient reads fa (#1276)", async () => {
    await seedDefaultChannel();
    await prisma.user.create({ data: { email: "vip@example.test", locale: "fa" } });

    await notify(
      "order.confirmation",
      { orderNumber: "ORD-4", formattedTotal: "€1" },
      { user: "vip@example.test", dedupeKey: "o4" },
    );

    // The shell follows the COPY: an English fallback laid out right-to-left
    // would be the same defect the other way round.
    expect(jobs()[0].locale).toBe("fa");
    expect(jobs()[0].rendered.email.html).toContain('<html lang="en" dir="ltr">');
  });

  it("honours an explicit send-time locale before a user row exists (AC2)", async () => {
    await seedDefaultChannel();
    await seedTemplate("auth.otp_code", "USER", "fa", "کد ورود شما", "<p>{{code}}</p>");

    await notify(
      "auth.otp_code",
      { code: "123456", expiresAt: "in 5 minutes" },
      { user: "newcomer@example.test", locale: "fa", dedupeKey: "otp1" },
    );

    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({ locale: "fa" });
    expect(jobs()[0].rendered.email.subject).toBe("کد ورود شما");
  });

  it("uses the i18n_ops_locale for an ops recipient with no user record (AC3)", async () => {
    await seedDefaultChannel();
    await prisma.setting.create({
      data: {
        key: "ops_notification_emails",
        group: "notifications",
        label: "x",
        type: "TEXT",
        value: "ops@example.test",
      },
    });
    await prisma.setting.create({
      data: {
        key: "i18n_ops_locale",
        group: "notifications",
        label: "x",
        type: "TEXT",
        value: "fa",
      },
    });
    await seedTemplate(
      "form.lead_notification",
      "ADMIN",
      "fa",
      "سرنخ جدید",
      "<p>{{formTitle}}</p>",
    );

    await notify(
      "form.lead_notification",
      {
        formTitle: "Concierge",
        submitterName: "A",
        submitterEmail: "a@b.co",
        submitterPhone: "-",
        fieldsText: "x",
      },
      { dedupeKey: "lead1" },
    );

    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({ to: "ops@example.test", locale: "fa" });
    expect(jobs()[0].rendered.email.subject).toBe("سرنخ جدید");
  });

  it("renders TWO messages for two recipients in different locales (AC5, AC8)", async () => {
    await seedDefaultChannel();
    await prisma.user.create({ data: { email: "en@example.test", locale: "en" } });
    await prisma.user.create({ data: { email: "fa@example.test", locale: "fa" } });
    await seedTemplate(
      "order.confirmation",
      "USER",
      "fa",
      "سفارش شما تأیید شد",
      "<p>{{orderNumber}}</p>",
    );

    await notify(
      "order.confirmation",
      { orderNumber: "DEMO-3", formattedTotal: "€3" },
      { user: ["en@example.test", "fa@example.test"], dedupeKey: "o3" },
    );

    expect(jobs()).toHaveLength(2);
    const byTo = new Map(jobs().map((j) => [j.to, j]));
    expect(byTo.get("en@example.test")).toMatchObject({ locale: "en" });
    expect(byTo.get("en@example.test")!.rendered.email.subject).toContain("confirmed");
    expect(byTo.get("fa@example.test")).toMatchObject({ locale: "fa" });
    expect(byTo.get("fa@example.test")!.rendered.email.subject).toBe("سفارش شما تأیید شد");
    // The email's deliveries: the event also declares a text and an inbox
    // kind, which an address is not the shape of.
    expect(await prisma.notificationDelivery.count({ where: { channelKind: "email" } })).toBe(2);
  });

  it("a single-locale instance is unchanged — en send, en delivery locale (AC7 regression)", async () => {
    await seedDefaultChannel();
    await notify(
      "order.confirmation",
      { orderNumber: "DEMO-4", formattedTotal: "€4" },
      { user: "plain@example.test", dedupeKey: "o4" },
    );
    expect(jobs()[0].locale).toBe("en");
    const d = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.confirmation" },
    });
    expect(d?.locale).toBe("en");
  });

  it("admin CRUD manages a template per locale; the fa row is independent of en (AC6)", async () => {
    // A locale with no own row falls back (indicator on).
    const fallback = await templateAdmin.getTemplateForAdmin(
      "order.confirmation",
      "email",
      "USER",
      "fa",
    );
    expect(fallback.fallsBack).toBe(true);

    // Creating the fa translation makes a distinct row (4-key unique holds).
    const saved = await templateAdmin.saveTemplateForAdmin(
      "order.confirmation",
      "email",
      "USER",
      "fa",
      { subject: "سفارش", body: "<p>{{orderNumber}}</p>" },
    );
    expect(saved).toMatchObject({ locale: "fa", fallsBack: false, isCustomized: true });
    // The email's rows (the event's text and inbox kinds have their own).
    expect(
      await prisma.notificationTemplate.count({
        where: { eventKey: "order.confirmation", channelKind: "email" },
      }),
    ).toBe(2);

    // Editing en does not touch fa.
    await templateAdmin.saveTemplateForAdmin("order.confirmation", "email", "USER", "en", {
      subject: "Order confirmed!",
      body: "<p>{{orderNumber}}</p>",
    });
    const faAfter = await templateAdmin.getTemplateForAdmin(
      "order.confirmation",
      "email",
      "USER",
      "fa",
    );
    expect(faAfter.subject).toBe("سفارش");

    // Resetting the fa translation removes it → falls back again.
    const reset = await templateAdmin.resetTemplateForAdmin(
      "order.confirmation",
      "email",
      "USER",
      "fa",
    );
    expect(reset.fallsBack).toBe(true);
    expect(
      await prisma.notificationTemplate.count({
        where: { eventKey: "order.confirmation", channelKind: "email" },
      }),
    ).toBe(1);
  });

  it("rejects saving a template for a disabled locale (422)", async () => {
    await expect(
      templateAdmin.saveTemplateForAdmin("order.confirmation", "email", "USER", "it", {
        subject: "Ordine",
        body: "<p>{{orderNumber}}</p>",
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });
});
