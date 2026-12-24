import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The messages of an email change, as the people who get them read them (#214).
 * The whole send path runs, up to the job a worker takes; only the queue is
 * replaced.
 *
 *   AM1. 🔴 an operator who works in Persian is written to in Persian at BOTH
 *        addresses: the new one is no account's, so nothing there says so.
 *   AM2. 🔴 the deadline is a date in their language, in the instance's zone and
 *        calendar, and no message carries an ISO timestamp.
 *   AM3. 🔴 an account the installer named is greeted neutrally; a person by name.
 *   AM4. 🔴 an address support moved an account away from is written to in the
 *        account's language.
 *   AM5. an inbox row's data keeps the instant as the producer stated it, and a
 *        digest writes it out when it renders.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { requestEmailChange } = await import("../../src/services/auth/email-change.service.js");
const { changeUserEmailForAdmin } = await import("../../src/services/user/admin-user.service.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { closeDigestWindow } = await import("../../src/services/notifications/digest/close.js");
const { INSTALL_ACCOUNT_NAMES } = await import("../../src/services/user/addressee.js");
const { giveSystemRole } = await import("../helpers/actors.js");

await composeFirstParty();
afterAll(async () => prisma.$disconnect());

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

interface Job {
  to: string;
  locale: string;
  rendered: {
    email?: { subject: string; html: string; text: string };
    inbox?: { body: string; data: Record<string, unknown> };
  };
}
const jobs = () => queues.notificationDeliveryQueue.add.mock.calls.map((call) => call[1] as Job);
const mailTo = (address: string) => {
  const job = jobs().find((candidate) => candidate.to === address);
  if (!job?.rendered.email) throw new Error(`no mail to ${address}`);
  return { ...job.rendered.email, locale: job.locale };
};

async function set(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    create: { key, value, group: "commerce", label: key, type: "TEXT" },
    update: { value },
  });
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncReferenceData(prisma, {
    modules: "all",
    only: [
      "notifications.events",
      "notifications.routes",
      "notifications.templates",
      "notifications.translations",
    ],
  });
  await prisma.notificationChannel.create({
    data: {
      name: "SMTP",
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
  await set("reports_timezone", "Asia/Tehran");
  await set("instance_calendar", "persian");
});

const change = (userId: string) =>
  requestEmailChange({ userId, email: "new@example.test", baseUrl: "http://api.test" });

describe("AM1, AM2, AM3 — an operator changes their own address", () => {
  it("🔴 both messages are in Persian, with a Persian date and a neutral greeting", async () => {
    const operator = await prisma.user.create({
      data: {
        email: "old@example.test",
        role: "ADMIN",
        locale: "en",
        panelLocale: "fa",
        ...INSTALL_ACCOUNT_NAMES.owner,
      },
    });
    await change(operator.id);
    for (const address of ["old@example.test", "new@example.test"]) {
      const mail = mailTo(address);
      expect(mail.locale, address).toBe("fa");
      expect(mail.html, address).toContain('lang="fa"');
      expect(mail.text, address).toContain("سلام،");
      expect(mail.text, address).not.toContain("Instance");
      expect(mail.html + mail.text + mail.subject, address).not.toMatch(ISO);
      // The year of the instance's calendar, in the reader's digits.
      expect(mail.text, address).toMatch(/۱۴\d|۱۴[۰-۹]{2}/);
    }
    // Nothing was left unfilled.
    expect(mailTo("new@example.test").html).not.toContain("{{");
  });

  it("a customer with a name reads theirs, in English", async () => {
    await set("instance_calendar", "gregory");
    const customer = await prisma.user.create({
      data: { email: "old@example.test", locale: "en", firstName: "Ada", lastName: "Lovelace" },
    });
    const { expiresAt } = await change(customer.id);
    const mail = mailTo("new@example.test");
    expect(mail.text).toContain("Dear Ada,");
    expect(mail.text).toContain("GMT+3:30");
    expect(mail.text).toContain(
      new Intl.DateTimeFormat("en", { month: "long", timeZone: "Asia/Tehran" }).format(expiresAt),
    );
    expect(mail.html + mail.text).not.toMatch(ISO);
  });
});

describe("AM4 — support moves an account's address", () => {
  it("🔴 the address left behind is written to in the account's language", async () => {
    const actor = await prisma.user.create({ data: { email: "op@example.test", role: "ADMIN" } });
    await giveSystemRole(actor.id, "super_admin");
    const customer = await prisma.user.create({
      data: { email: "left@example.test", locale: "fa" },
    });
    await changeUserEmailForAdmin(customer.id, { email: "moved@example.test" }, "http://api.test", {
      id: actor.id,
    } as never);
    expect(mailTo("left@example.test")).toMatchObject({ locale: "fa" });
    expect(mailTo("left@example.test").text).toContain("moved@example.test");
    expect(mailTo("moved@example.test").locale).toBe("fa");
  });
});

describe("AM5 — what a program reads, and what is rendered later", () => {
  const at = "2026-12-24T12:14:48.169Z";

  it("🔴 the inbox row's words are the reader's, and its data the producer's", async () => {
    const user = await prisma.user.create({ data: { email: "in@example.test", locale: "fa" } });
    await prisma.notificationChannel.create({
      data: { name: "Inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    await notify("account.password_removed", { firstName: "", at }, { accounts: user.id });
    const inbox = jobs().find((job) => job.rendered.inbox)!.rendered.inbox!;
    expect(inbox.body).toContain("۱۴۰۵");
    expect(inbox.body).not.toMatch(ISO);
    // Whatever the provider lets through is as stated, never the reader's wording.
    expect([at, undefined]).toContain(inbox.data.at);
    expect(inbox.data).not.toHaveProperty("greeting");
  });

  it("🔴 a digest writes the instant out when its window closes", async () => {
    const user = await prisma.user.create({ data: { email: "batch@example.test", locale: "fa" } });
    const channel = await prisma.notificationChannel.findFirstOrThrow({
      where: { type: "EMAIL_SMTP" },
    });
    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: "account.password_removed",
        channelType: "EMAIL_SMTP",
        channelKind: "email",
        channelId: channel.id,
        audience: "USER",
        recipient: "batch@example.test",
        locale: "fa",
        status: "QUEUED",
        userId: user.id,
      },
    });
    const { accumulateIntoDigest } =
      await import("../../src/services/notifications/digest/accumulate.js");
    await accumulateIntoDigest({
      userId: user.id,
      groupKey: "account_security",
      channelKind: "email",
      locale: "fa",
      windowMinutes: 60,
      deliveryId: delivery.id,
      eventKey: "account.password_removed",
      payload: { firstName: "", at },
    });
    const window = await prisma.notificationDigestWindow.findFirstOrThrow();
    expect((await closeDigestWindow(window.id, new Date(Date.now() + 7_200_000))).sent).toBe(true);
    const mail = mailTo("batch@example.test");
    expect(mail.text).toContain("سلام،");
    expect(mail.text).toContain("۱۴۰۵");
    expect(mail.text).not.toMatch(ISO);
  });
});
