import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The delayed requester email through the real `notify` (#182 C10): what the
 * delivery job renders, and the one delivery row it writes. The decisions are
 * proved in `helpdesk-notify.test.ts`; this proves the copy is filled in
 * (no `{{placeholder}}` left), quotes the answers and not the note, and is
 * keyed so a replay is a no-op.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  helpdeskQueue: { add: vi.fn() },
  HELPDESK_NOTIFY_REQUESTER_JOB: "helpdesk.notify-requester",
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { setFeature } = await import("../helpers/features.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { runRequesterEmail } = await import("../../src/services/helpdesk/notify/requester-email.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

await composeFirstParty();

beforeEach(async () => {
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
  mockQueues.helpdeskQueue.add.mockClear();
  await syncNotificationEvents(prisma);
  await setFeature("helpdesk_tickets", true);
  await prisma.notificationChannel.create({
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
});
afterAll(async () => resetDatabase());

async function aGuestTicket() {
  const agent = await prisma.user.create({
    data: { email: "agent@example.test", firstName: "Ali" },
  });
  const conversation = await prisma.helpdeskConversation.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      channel: "portal",
      requesterEmail: "guest@example.test",
    },
  });
  await prisma.helpdeskTicket.create({
    data: {
      conversationId: conversation.id,
      organizationId: ROOT_ORGANIZATION_ID,
      number: 7,
      subject: "Where is my parcel",
    },
  });
  const write = (body: string, visibility: "PUBLIC" | "INTERNAL" = "PUBLIC") =>
    appendMessage({
      conversationId: conversation.id,
      kind: "TEXT",
      visibility,
      author: { type: "AGENT", userId: agent.id },
      body,
      channel: "panel",
    });
  return { conversation, write };
}

describe("the requester's delayed email (#182 C10)", () => {
  it("renders one email with the answers, never the note, and keys it per newest answer", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    await write("Courier is slow today.", "INTERNAL");
    await write("It arrives on Monday.");
    expect(mockQueues.helpdeskQueue.add).toHaveBeenCalledTimes(2);

    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true, quoted: 2 });

    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.reply_waiting" },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      recipient: "guest@example.test",
      channelKind: "email",
      originType: "helpdesk_conversation",
      originId: conversation.id,
    });
    expect(deliveries[0]!.dedupeKey).toContain(`reply:${conversation.id}:2`);

    const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
      rendered: Record<string, { subject?: string; body?: string; html?: string }>;
    };
    const text = JSON.stringify(job.rendered);
    expect(text).toContain("#7");
    expect(text).toContain("Where is my parcel");
    expect(text).toContain("It left the warehouse.");
    expect(text).toContain("It arrives on Monday.");
    expect(text).not.toContain("Courier is slow");
    expect(text, "every placeholder filled").not.toMatch(/\{\{\s*\w+\s*\}\}/);

    // The same answers again: nothing new, no second delivery.
    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: false });
    expect(
      await prisma.notificationDelivery.count({ where: { eventKey: "helpdesk.reply_waiting" } }),
    ).toBe(1);
  });

  it("reaches an operator's inbox by account for an assignment, and an account's for its new ticket", async () => {
    await prisma.notificationChannel.create({
      data: { name: "Inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    const operator = await prisma.user.create({ data: { email: "op@example.test" } });
    const requester = await prisma.user.create({ data: { email: "req@example.test" } });
    const { conversation } = await aGuestTicket();
    await prisma.helpdeskConversation.update({
      where: { id: conversation.id },
      data: { requesterUserId: requester.id, requesterEmail: null },
    });
    const context = {
      ticketNumber: "7",
      subject: "Where is my parcel",
      conversationId: conversation.id,
    };
    await notify("helpdesk.assigned", context, { accounts: operator.id, onlyKinds: ["inbox"] });
    await notify("helpdesk.ticket_received", context, {
      accounts: requester.id,
      onlyKinds: ["inbox"],
    });

    const rows = await prisma.notificationDelivery.findMany({
      where: { eventKey: { in: ["helpdesk.assigned", "helpdesk.ticket_received"] } },
      orderBy: { eventKey: "asc" },
    });
    expect(rows.map((r) => [r.eventKey, r.channelKind, r.userId, r.status])).toEqual([
      ["helpdesk.assigned", "inbox", operator.id, expect.not.stringMatching(/SKIPPED|FAILED/)],
      [
        "helpdesk.ticket_received",
        "inbox",
        requester.id,
        expect.not.stringMatching(/SKIPPED|FAILED/),
      ],
    ]);
  });

  it("sends nothing while the feature is off", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    await setFeature("helpdesk_tickets", false);
    await runRequesterEmail(conversation.id);
    expect(
      await prisma.notificationDelivery.count({ where: { eventKey: "helpdesk.reply_waiting" } }),
    ).toBe(0);
  });
});
