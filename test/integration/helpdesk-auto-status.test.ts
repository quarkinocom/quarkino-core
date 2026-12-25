import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { resetRecipientCounts } from "../helpers/recipient-counts.js";

/**
 * The ticket's two timed moves (#182 C11, `ticketing-technical.md` §8):
 * `helpdesk.auto-close` and `helpdesk.pending-auto-solve`, against the real
 * database and the real `notify`. Each window is the ticket's organisation's,
 * the status moves only through C4's machine, a move after the candidates were
 * read wins, and a second run moves nothing.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  helpdeskQueue: { add: vi.fn() },
  HELPDESK_NOTIFY_REQUESTER_JOB: "helpdesk.notify-requester",
  HELPDESK_NOTIFY_TEAM_JOB: "helpdesk.notify-team",
  HELPDESK_NOTIFY_CHAT_JOB: "helpdesk.notify-chat",
  HELPDESK_REPUBLISH_JOB: "helpdesk.republish",
  HELPDESK_RETENTION_JOB: "helpdesk.retention",
  HELPDESK_AUTO_CLOSE_JOB: "helpdesk.auto-close",
  HELPDESK_PENDING_AUTO_SOLVE_JOB: "helpdesk.pending-auto-solve",
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/** A rendezvous after a sweep has read its candidates and before it locks one. */
const seams = vi.hoisted(() => ({ afterRead: null as null | (() => Promise<void>) }));
vi.mock("../../src/repositories/helpdesk/auto-status.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../src/repositories/helpdesk/auto-status.repository.js")
    >();
  const hooked =
    <A extends unknown[]>(read: (...args: A) => Promise<string[]>) =>
    async (...args: A) => {
      const rows = await read(...args);
      if (seams.afterRead && rows.length > 0) await seams.afterRead();
      return rows;
    };
  return {
    ...real,
    solvedBefore: hooked(real.solvedBefore),
    pendingQuietBefore: hooked(real.pendingQuietBefore),
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { setFeature } = await import("../helpers/features.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { applyTicketEvent } = await import("../../src/services/helpdesk/ticket/ticket.service.js");
const { runAutoClose, runPendingAutoSolve } =
  await import("../../src/services/helpdesk/ticket/auto-status.service.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const { issueGuestLink, resolveGuestToken } =
  await import("../../src/services/helpdesk/guest/guest-link.service.js");
const { organization } = await import("../helpers/helpdesk-desk.js");

await composeFirstParty();

const DAY = 86_400_000;
// The real clock: an append the test writes mid-run stamps it, and must land after the cutoff.
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

beforeEach(async () => {
  await resetDatabase();
  await resetRecipientCounts();
  mockQueues.notificationDeliveryQueue.add.mockReset();
  seams.afterRead = null;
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

let numbers = 0;
/** A ticket in `status`, its clocks set by hand: solved at, last changed at, last agent reply at. */
async function ticket(
  organizationId: string,
  status: "OPEN" | "PENDING" | "SOLVED",
  at: { solvedAt?: Date; updatedAt: Date; lastAgentMessageAt?: Date },
  requester: { userId?: string; email?: string } = {},
) {
  numbers += 1;
  const conversation = await prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: "portal",
      requesterEmail: requester.email ?? `r${numbers}@example.test`,
      ...(requester.userId ? { requesterUserId: requester.userId } : {}),
      ...(at.lastAgentMessageAt ? { lastAgentMessageAt: at.lastAgentMessageAt } : {}),
    },
  });
  await prisma.helpdeskTicket.create({
    data: {
      conversationId: conversation.id,
      organizationId,
      number: numbers,
      subject: "Where is my parcel",
      status,
      ...(at.solvedAt ? { solvedAt: at.solvedAt } : {}),
    },
  });
  // `@updatedAt` writes the clock itself; the test's own is set past it.
  await prisma.$executeRaw`UPDATE helpdesk_tickets SET updated_at = ${at.updatedAt} WHERE conversation_id = ${conversation.id}`;
  return conversation;
}

const statusOf = async (id: string) =>
  (await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: id } })).status;

/** The instance's answer is the spec's default; the organisation's own is `value`. */
const DEFAULTS: Record<string, number> = {
  helpdesk_auto_close_days: 4,
  helpdesk_pending_auto_solve_days: 7,
};
async function orgSetting(organizationId: string, key: string, value: number) {
  await prisma.setting.upsert({
    where: { key },
    create: { key, group: "helpdesk", label: key, type: "NUMBER", value: DEFAULTS[key]! },
    update: {},
  });
  await prisma.organizationSetting.create({ data: { organizationId, key, value } });
}

const statusEvents = () =>
  prisma.domainEventOutbox.findMany({
    where: { eventKey: "helpdesk.ticket.statusChanged" },
    orderBy: { id: "asc" },
  });

describe("helpdesk.auto-close — a solved ticket closed after its organisation's window", () => {
  it("closes what was solved more than 4 days ago (the default), closes its conversation, and nothing else", async () => {
    const a = await organization();
    const due = await ticket(a.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    const early = await ticket(a.id, "SOLVED", { solvedAt: ago(3), updatedAt: ago(3) });
    const pending = await ticket(a.id, "PENDING", { updatedAt: ago(30) });
    const run = await runAutoClose(NOW);
    expect(run).toEqual({ moved: [due.id], skipped: 0 });
    expect(await statusOf(due.id)).toBe("CLOSED");
    expect(await statusOf(early.id)).toBe("SOLVED");
    expect(await statusOf(pending.id)).toBe("PENDING");
    const closed = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: due.id } });
    expect(closed.isOpen).toBe(false);
    // No message on a closed thread; the move is stated to webhooks.
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: due.id } })).toBe(0);
    const [event] = await statusEvents();
    expect(event!.payload).toEqual({
      conversationId: due.id,
      organizationId: a.id,
      number: expect.any(Number),
      from: "SOLVED",
      to: "CLOSED",
    });
  });

  it("reads each organisation's own window", async () => {
    const a = await organization();
    const b = await organization();
    await orgSetting(b.id, "helpdesk_auto_close_days", 10);
    const inA = await ticket(a.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    const inB = await ticket(b.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    const oldInB = await ticket(b.id, "SOLVED", { solvedAt: ago(11), updatedAt: ago(11) });
    expect((await runAutoClose(NOW)).moved.sort()).toEqual([inA.id, oldInB.id].sort());
    expect(await statusOf(inB.id)).toBe("SOLVED");
  });

  it("a requester's answer after the candidates were read wins: reopened, not closed", async () => {
    const a = await organization();
    const due = await ticket(a.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    seams.afterRead = async () => {
      seams.afterRead = null;
      await appendMessage({
        conversationId: due.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author: { type: "REQUESTER" },
        body: "It still has not come",
        channel: "portal",
      });
      await prisma.$transaction((tx) =>
        applyTicketEvent(tx, due.id, { type: "requester_replied" }),
      );
    };
    expect(await runAutoClose(NOW)).toEqual({ moved: [], skipped: 1 });
    expect(await statusOf(due.id)).toBe("OPEN");
  });

  it("a ticket solved again after the candidates were read keeps its new window", async () => {
    const a = await organization();
    const due = await ticket(a.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    seams.afterRead = async () => {
      seams.afterRead = null;
      // Reopened by an answer and solved again just now: still SOLVED, its clock restarted.
      await prisma.helpdeskTicket.update({
        where: { conversationId: due.id },
        data: { solvedAt: new Date() },
      });
    };
    expect(await runAutoClose(NOW)).toEqual({ moved: [], skipped: 1 });
    expect(await statusOf(due.id)).toBe("SOLVED");
  });

  it("a second run moves nothing", async () => {
    const a = await organization();
    await ticket(a.id, "SOLVED", { solvedAt: ago(5), updatedAt: ago(5) });
    await runAutoClose(NOW);
    expect(await runAutoClose(NOW)).toEqual({ moved: [], skipped: 0 });
    expect(await statusEvents()).toHaveLength(1);
  });
});

describe("helpdesk.pending-auto-solve — a quiet pending ticket solved, and its requester told", () => {
  it("solves what waited more than 7 days (the default), writes the system event, emails the account", async () => {
    const a = await organization();
    const requester = await prisma.user.create({ data: { email: "sara@example.test" } });
    const quiet = await ticket(
      a.id,
      "PENDING",
      { updatedAt: ago(8), lastAgentMessageAt: ago(9) },
      { userId: requester.id, email: "sara@example.test" },
    );
    const run = await runPendingAutoSolve(NOW);
    expect(run).toEqual({ moved: [quiet.id], skipped: 0 });
    const solved = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: quiet.id },
    });
    expect(solved).toMatchObject({ status: "SOLVED", solvedAt: NOW });
    // SOLVED stays open (C4): an answer reopens it.
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: quiet.id } })).isOpen,
    ).toBe(true);
    const [event] = await prisma.helpdeskMessage.findMany({ where: { conversationId: quiet.id } });
    expect(event).toMatchObject({
      kind: "EVENT",
      visibility: "INTERNAL",
      authorType: "SYSTEM",
      event: { type: "ticket_status", from: "PENDING", to: "SOLVED", reason: "auto_solve" },
    });
    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.ticket_auto_solved" },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ userId: requester.id });
    // Again: nothing moves, nothing is sent.
    expect(await runPendingAutoSolve(NOW)).toEqual({ moved: [], skipped: 0 });
    expect(await prisma.notificationDelivery.count()).toBe(1);
  });

  it("waits from the later of the last agent reply and the move to PENDING", async () => {
    const a = await organization();
    // Set PENDING two days ago with no reply for weeks: not yet.
    const justSet = await ticket(a.id, "PENDING", {
      updatedAt: ago(2),
      lastAgentMessageAt: ago(30),
    });
    // An agent answered two days ago on a ticket pending for weeks: not yet.
    const justAnswered = await ticket(a.id, "PENDING", {
      updatedAt: ago(30),
      lastAgentMessageAt: ago(2),
    });
    // Never answered, pending for 8 days: due.
    const due = await ticket(a.id, "PENDING", { updatedAt: ago(8) });
    expect((await runPendingAutoSolve(NOW)).moved).toEqual([due.id]);
    expect(await statusOf(justSet.id)).toBe("PENDING");
    expect(await statusOf(justAnswered.id)).toBe("PENDING");
  });

  it("an organisation's 0 switches it off there, and only there", async () => {
    const a = await organization();
    const b = await organization();
    await orgSetting(b.id, "helpdesk_pending_auto_solve_days", 0);
    const inA = await ticket(a.id, "PENDING", { updatedAt: ago(30) });
    const inB = await ticket(b.id, "PENDING", { updatedAt: ago(300) });
    expect((await runPendingAutoSolve(NOW)).moved).toEqual([inA.id]);
    expect(await statusOf(inB.id)).toBe("PENDING");
  });

  it("an agent's reply after the candidates were read wins", async () => {
    const a = await organization();
    const agent = await prisma.user.create({ data: { email: "agent@example.test" } });
    const quiet = await ticket(a.id, "PENDING", { updatedAt: ago(8) });
    seams.afterRead = async () => {
      seams.afterRead = null;
      await appendMessage({
        conversationId: quiet.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author: { type: "AGENT", userId: agent.id },
        body: "Any news?",
        channel: "panel",
      });
    };
    expect(await runPendingAutoSolve(NOW)).toEqual({ moved: [], skipped: 1 });
    expect(await statusOf(quiet.id)).toBe("PENDING");
  });

  it("a guest is emailed a new link, which opens the ticket and ends the older one", async () => {
    const a = await organization();
    const quiet = await ticket(
      a.id,
      "PENDING",
      { updatedAt: ago(8) },
      { email: "guest@example.test" },
    );
    await issueGuestLink(quiet.id, ago(9));
    const first = mockQueues.notificationDeliveryQueue.add.mock.calls.length;
    await runPendingAutoSolve(NOW);
    const calls = mockQueues.notificationDeliveryQueue.add.mock.calls;
    expect(calls.length).toBe(first + 1);
    const job = calls.at(-1)![1] as { rendered: unknown };
    const text = JSON.stringify(job.rendered);
    expect(text).not.toContain("{{");
    const token = /\/support\/t#([A-Za-z0-9_-]{40,})/.exec(text)![1]!;
    expect((await resolveGuestToken(token, NOW)).conversationId).toBe(quiet.id);
    const live = await prisma.helpdeskGuestLink.count({
      where: { conversationId: quiet.id, revokedAt: null },
    });
    expect(live).toBe(1);
    expect(
      await prisma.notificationDelivery.count({
        where: { eventKey: "helpdesk.ticket_auto_solved_guest" },
      }),
    ).toBe(1);
  });
});

describe("the helpdesk worker runs both by name (the F-196 lesson)", () => {
  it("dispatches helpdesk.auto-close and helpdesk.pending-auto-solve", async () => {
    await expect(
      processHelpdeskJob({ name: "helpdesk.auto-close", data: {} } as never),
    ).resolves.toBeUndefined();
    await expect(
      processHelpdeskJob({ name: "helpdesk.pending-auto-solve", data: {} } as never),
    ).resolves.toBeUndefined();
  });
});
