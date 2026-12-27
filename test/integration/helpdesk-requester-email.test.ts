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
  HELPDESK_NOTIFY_TEAM_JOB: "helpdesk.notify-team",
  HELPDESK_NOTIFY_CHAT_JOB: "helpdesk.notify-chat",
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/**
 * Two seams on the job's own reads and writes, off unless a test sets them: a
 * rendezvous after the answers are read (two runs both past their read before
 * either sends), and a claim that fails after the send.
 */
const seams = vi.hoisted(() => ({
  afterRead: null as null | (() => Promise<void>),
  failClaim: 0,
  failDelivery: 0,
}));
vi.mock(
  "../../src/repositories/notifications/notification.repository.js",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../../src/repositories/notifications/notification.repository.js")
      >();
    return {
      ...real,
      // A route that throws inside `notify`, which logs and swallows it.
      createDelivery: async (...args: Parameters<typeof real.createDelivery>) => {
        if (seams.failDelivery > 0) {
          seams.failDelivery -= 1;
          throw new Error("the delivery row could not be written");
        }
        return real.createDelivery(...args);
      },
    };
  },
);
vi.mock("../../src/repositories/helpdesk/notify.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../src/repositories/helpdesk/notify.repository.js")>();
  return {
    ...real,
    agentAnswersAfter: async (...args: Parameters<typeof real.agentAnswersAfter>) => {
      const rows = await real.agentAnswersAfter(...args);
      if (seams.afterRead && rows.length > 0) await seams.afterRead();
      return rows;
    },
    claimEmailedUpTo: async (...args: Parameters<typeof real.claimEmailedUpTo>) => {
      if (seams.failClaim > 0) {
        seams.failClaim -= 1;
        throw new Error("the claim's write failed");
      }
      return real.claimEmailedUpTo(...args);
    },
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resetRecipientCounts } = await import("../helpers/recipient-counts.js");
const { spendRecipient } = await import("../../src/services/helpdesk/notify/recipient-limit.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { setFeature } = await import("../helpers/features.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { runRequesterEmail } = await import("../../src/services/helpdesk/notify/requester-email.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { issueGuestLink, resolveGuestToken } =
  await import("../../src/services/helpdesk/guest/guest-link.service.js");

await composeFirstParty();

beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
  mockQueues.helpdeskQueue.add.mockClear();
  mockQueues.notificationDeliveryQueue.add.mockReset();
  seams.afterRead = null;
  seams.failClaim = 0;
  seams.failDelivery = 0;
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

/** The token in the link of the newest email the delivery job carries. */
function tokenInTheJob(): string {
  const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
    rendered: Record<string, { body?: string; html?: string }>;
  };
  const text = JSON.stringify(job.rendered);
  const match = /\/support\/t#([A-Za-z0-9_-]{40,})/.exec(text);
  expect(match, `the email carries the link: ${text.slice(0, 200)}`).not.toBeNull();
  return match![1]!;
}

const opens = async (token: string) => (await resolveGuestToken(token)).conversationId;

async function lastEmailed(id: string) {
  return (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id } }))
    .lastEmailedPublicSeq;
}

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
      where: { eventKey: "helpdesk.reply_waiting_guest" },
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
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.reply_waiting_guest" },
      }),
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
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.reply_waiting_guest" },
      }),
    ).toBe(0);
  });
  it("sends before it records: a send the queue refused is sent again by the retry", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    await write("It arrives on Monday.");
    mockQueues.notificationDeliveryQueue.add.mockRejectedValueOnce(new Error("redis is down"));

    await expect(runRequesterEmail(conversation.id)).rejects.toThrow(/not sent/);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
        .lastEmailedPublicSeq,
      "a refused send records nothing as told",
    ).toBe(0);

    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true, quoted: 2 });
    const live = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.reply_waiting_guest", status: { not: "FAILED" } },
    });
    expect(live, "the retry sent the email the refused run did not").toHaveLength(1);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
        .lastEmailedPublicSeq,
    ).toBe(2);
  });

  it("two runs at once over the same answers write one delivery", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    await write("It arrives on Monday.");
    // Neither run sends until both have read the same two answers.
    let arrived = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => (release = resolve));
    seams.afterRead = async () => {
      arrived += 1;
      if (arrived === 2) release();
      await bothRead;
    };

    const outcomes = await Promise.all([
      runRequesterEmail(conversation.id),
      runRequesterEmail(conversation.id),
    ]);
    expect(arrived).toBe(2);
    expect(outcomes.filter((outcome) => outcome.sent)).toHaveLength(1);
    expect(
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.reply_waiting_guest" },
      }),
    ).toBe(1);
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect(await opens(tokenInTheJob()), "the delivered email's link still opens it").toBe(
      conversation.id,
    );
  });

  it("a claim that fails after the send is retried without a second delivery", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    seams.failClaim = 1;

    await expect(runRequesterEmail(conversation.id)).rejects.toThrow(/claim/);
    expect(
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.reply_waiting_guest" },
      }),
    ).toBe(1);

    const delivered = tokenInTheJob();
    // The retry sends the same email again: the key makes it a duplicate.
    expect(await runRequesterEmail(conversation.id)).toMatchObject({
      sent: false,
      upToPublicSeq: 1,
    });
    expect(
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.reply_waiting_guest" },
      }),
    ).toBe(1);
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
        .lastEmailedPublicSeq,
      "the retry recorded it",
    ).toBe(1);
    expect(await opens(delivered), "a duplicate rerun leaves the delivered link live").toBe(
      conversation.id,
    );
    expect(
      await prisma.helpdeskGuestLink.count({
        where: { conversationId: conversation.id, revokedAt: null },
      }),
      "the rerun's own link went with its duplicate",
    ).toBe(1);
    expect(await runRequesterEmail(conversation.id)).toMatchObject({ reason: "nothing_new" });
  });

  it("a guest's email carries a link that opens the ticket, and ends the older one", async () => {
    const { conversation, write } = await aGuestTicket();
    await issueGuestLink(conversation.id);
    const acknowledged = tokenInTheJob();
    expect(await opens(acknowledged)).toBe(conversation.id);

    await write("It left the warehouse.");
    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true });
    const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
      rendered: Record<string, unknown>;
    };
    expect(JSON.stringify(job.rendered)).toContain("30 days");
    const replied = tokenInTheJob();
    expect(replied).not.toBe(acknowledged);
    expect(await opens(replied), "the reply email's link opens the ticket").toBe(conversation.id);
    await expect(opens(acknowledged), "the older link is refused").rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("an organisation's answers to a guest are not held to the daily count of emails a stranger can ask for", async () => {
    const { conversation, write } = await aGuestTicket();
    // The address has had its day's emails that strangers asked for (#183 D3 review).
    for (let i = 0; i < 5; i += 1) await spendRecipient(conversation.requesterEmail!);
    expect((await spendRecipient(conversation.requesterEmail!)).allowed).toBe(false);
    await write("It left the warehouse.");
    expect(
      await runRequesterEmail(conversation.id),
      "an operator's answer to a guest was held back by the strangers' daily count",
    ).toMatchObject({ sent: true });
    expect(await opens(tokenInTheJob())).toBe(conversation.id);
  });

  it("a guest's chat email links to the chat and quotes nothing (#340)", async () => {
    await setFeature("helpdesk_chat", true);
    const { conversation, write } = await aGuestTicket();
    await prisma.helpdeskTicket.delete({ where: { conversationId: conversation.id } });
    await prisma.helpdeskChatSession.create({
      data: {
        conversationId: conversation.id,
        organizationId: ROOT_ORGANIZATION_ID,
        state: "ACTIVE",
        firstSeq: 1,
      },
    });
    await write("It left the warehouse.");
    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true });
    const [row] = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.chat_reply_waiting_guest" },
    });
    expect(row).toMatchObject({ recipient: "guest@example.test", channelKind: "email" });
    const text = JSON.stringify(
      mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as object,
    );
    expect(text, "the words went to an unproved address").not.toContain("warehouse");
    expect(text, "every placeholder filled").not.toMatch(/\{\{\s*\w+\s*\}\}/);
    expect(await opens(tokenInTheJob())).toBe(conversation.id);
  });

  it("an account's email carries no link and no placeholder", async () => {
    const requester = await prisma.user.create({ data: { email: "req@example.test" } });
    const { conversation, write } = await aGuestTicket();
    await prisma.helpdeskConversation.update({
      where: { id: conversation.id },
      data: { requesterUserId: requester.id, requesterEmail: null },
    });
    await write("It left the warehouse.");
    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true });
    const rows = await prisma.notificationDelivery.findMany({
      // The push the answer sent at once is not this email.
      where: { eventKey: { startsWith: "helpdesk.reply_waiting" }, channelKind: "email" },
      select: { eventKey: true, userId: true },
    });
    expect(rows).toEqual([{ eventKey: "helpdesk.reply_waiting", userId: requester.id }]);
    const text = JSON.stringify(
      mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as object,
    );
    expect(text).not.toMatch(/\/support\/t#/);
    expect(text, "every placeholder filled").not.toMatch(/\{\{\s*\w+\s*\}\}/);
    expect(await prisma.helpdeskGuestLink.count()).toBe(0);
  });

  it("a route that fails inside notify records nothing as told, and the retry sends", async () => {
    const { conversation, write } = await aGuestTicket();
    await write("It left the warehouse.");
    seams.failDelivery = 1;

    await expect(runRequesterEmail(conversation.id)).rejects.toThrow(/not sent/);
    expect(await lastEmailed(conversation.id), "a failed route records nothing").toBe(0);
    expect(
      await prisma.helpdeskGuestLink.count({
        where: { conversationId: conversation.id, revokedAt: null },
      }),
      "the failed email's link went with it",
    ).toBe(0);

    expect(await runRequesterEmail(conversation.id)).toMatchObject({ sent: true });
    expect(await lastEmailed(conversation.id)).toBe(1);
    expect(await opens(tokenInTheJob())).toBe(conversation.id);
  });
});
