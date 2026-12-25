import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * A guest's link, through the real `notify` (#182 C6). The endpoint suites
 * mock `notify` to read the token; this one does not, so what it proves is
 * where the token goes: into the email the delivery job renders, and nowhere
 * that is stored. The stored link holds the token's hash only, and the
 * delivery row holds the address, the event and the origin, never the link.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resetRecipientCounts } = await import("../helpers/recipient-counts.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { setFeature } = await import("../helpers/features.js");
const { issueGuestLink, mintPendingGuestLink, resolveGuestToken, settleGuestLink } =
  await import("../../src/services/helpdesk/guest/guest-link.service.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

await composeFirstParty();

beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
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

async function aGuestConversation(email = "guest@example.test") {
  const conversation = await prisma.helpdeskConversation.create({
    data: { organizationId: ROOT_ORGANIZATION_ID, channel: "portal", requesterEmail: email },
  });
  await prisma.helpdeskTicket.create({
    data: {
      conversationId: conversation.id,
      organizationId: ROOT_ORGANIZATION_ID,
      number: 7,
      subject: "Where is my parcel",
    },
  });
  return conversation;
}

/** The token, from the link in the email the delivery job carries. */
function tokenInTheJob(): string {
  const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
    rendered: Record<string, { body?: string; html?: string }>;
  };
  const text = JSON.stringify(job.rendered);
  const match = /\/support\/t#([A-Za-z0-9_-]{40,})/.exec(text);
  expect(match, `the email carries the link: ${text.slice(0, 200)}`).not.toBeNull();
  return match![1]!;
}

describe("issueGuestLink (#182 C6)", () => {
  it("emails the link to the conversation's address, and stores no token anywhere", async () => {
    const conversation = await aGuestConversation();
    const issued = await issueGuestLink(conversation.id);
    expect(issued).not.toBeNull();

    const delivery = await prisma.notificationDelivery.findFirstOrThrow({
      where: { eventKey: "helpdesk.ticket_received" },
    });
    expect(delivery).toMatchObject({
      recipient: "guest@example.test",
      originType: "helpdesk_conversation",
      originId: conversation.id,
    });
    const token = tokenInTheJob();

    const link = await prisma.helpdeskGuestLink.findUniqueOrThrow({
      where: { id: issued!.linkId },
    });
    expect(link.tokenHash).toBe(hashOpaqueToken(token));
    expect(JSON.stringify(link)).not.toContain(token);
    expect(JSON.stringify(delivery)).not.toContain(token);
    expect(delivery.trackedLinks.join(" ")).not.toContain(token);

    expect(await resolveGuestToken(token)).toMatchObject({ conversationId: conversation.id });
  });

  it("🔒 the email carries the ticket's number and the link, and nothing the guest typed (#183 D3 review)", async () => {
    const conversation = await aGuestConversation();
    await issueGuestLink(conversation.id);
    const job = mockQueues.notificationDeliveryQueue.add.mock.calls.at(-1)![1] as {
      rendered: Record<string, unknown>;
    };
    const text = JSON.stringify(job.rendered);
    expect(text).toContain("#7");
    expect(text, "the acknowledgement must not carry the subject the guest typed").not.toContain(
      "Where is my parcel",
    );
  });

  it("🔒 one address gets at most five acknowledgements a day; past that nothing is minted or sent (#183 D3 review)", async () => {
    const issued = [];
    for (let i = 0; i < 6; i += 1) {
      const conversation = await prisma.helpdeskConversation.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          channel: "portal",
          requesterEmail: "busy@example.test",
        },
      });
      await prisma.helpdeskTicket.create({
        data: {
          conversationId: conversation.id,
          organizationId: ROOT_ORGANIZATION_ID,
          number: 100 + i,
          subject: "x",
        },
      });
      issued.push(await issueGuestLink(conversation.id));
    }
    expect(issued.slice(0, 5).every((link) => link !== null)).toBe(true);
    expect(
      issued[5],
      "a sixth acknowledgement to one address in a day must not be sent",
    ).toBeNull();
    expect(
      await prisma.notificationDelivery.count({ where: { eventKey: "helpdesk.ticket_received" } }),
    ).toBe(5);
  });

  it("issues nothing for an account's conversation, which has no guest to email", async () => {
    const user = await prisma.user.create({ data: { email: "account@example.test" } });
    const conversation = await aGuestConversation();
    await prisma.helpdeskConversation.update({
      where: { id: conversation.id },
      data: { requesterUserId: user.id },
    });
    expect(await issueGuestLink(conversation.id)).toBeNull();
    expect(await prisma.helpdeskGuestLink.count()).toBe(0);
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("the link lasts the instance's `helpdesk_guest_link_days`", async () => {
    const conversation = await aGuestConversation();
    const now = new Date("2027-01-01T00:00:00Z");
    const issued = await issueGuestLink(conversation.id, now);
    expect(issued!.expiresAt.toISOString()).toBe("2027-01-31T00:00:00.000Z");
  });

  it("sends the link by email only: the event's inbox kind is an account's (#182 C10)", async () => {
    await prisma.notificationChannel.create({
      data: { name: "Inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    const conversation = await aGuestConversation();
    await issueGuestLink(conversation.id);

    const rows = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.ticket_received" },
      select: { channelKind: true, status: true },
    });
    expect(rows.map((row) => row.channelKind)).toEqual(["email"]);
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
  });
});

describe("settleGuestLink: two sends that overlap (#182 C11's finding)", () => {
  /** Two pending links, `first` minted a second before `second`. */
  async function twoInFlight() {
    const conversation = await aGuestConversation();
    const first = (await mintPendingGuestLink(conversation.id))!;
    const second = (await mintPendingGuestLink(conversation.id))!;
    await prisma.helpdeskGuestLink.update({
      where: { id: first.linkId },
      data: { createdAt: new Date(Date.now() - 1000) },
    });
    return { conversation, first, second };
  }
  const live = (conversationId: string) =>
    prisma.helpdeskGuestLink
      .findMany({ where: { conversationId, revokedAt: null }, select: { id: true } })
      .then((rows) => rows.map((row) => row.id));

  it("the newer delivered link stands when the older send settles last", async () => {
    const { conversation, first, second } = await twoInFlight();
    await settleGuestLink(second, true);
    await settleGuestLink(first, true);
    expect(
      await live(conversation.id),
      "the older send's settle revoked the newer link: the guest holds no live link",
    ).toEqual([second.linkId]);
  });

  it("the newer delivered link stands when it settles last", async () => {
    const { conversation, first, second } = await twoInFlight();
    await settleGuestLink(first, true);
    await settleGuestLink(second, true);
    expect(await live(conversation.id)).toEqual([second.linkId]);
  });

  it("a newer send that was not delivered leaves the older delivered link standing", async () => {
    const { conversation, first, second } = await twoInFlight();
    await settleGuestLink(first, true);
    await settleGuestLink(second, false);
    expect(await live(conversation.id)).toEqual([first.linkId]);
  });
});
