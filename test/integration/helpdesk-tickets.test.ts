import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { eraseUserData } from "../../src/services/privacy/erasure.service.js";
import {
  applyTicketEvent,
  openTicket,
  type OpenTicketInput,
} from "../../src/services/helpdesk/ticket/ticket.service.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

await composeFirstParty();

/**
 * The helpdesk's ticket (#182 C4): its number, taken from a per-organisation
 * counter in the opener's transaction, and its status, moved by the pure
 * machine and written by `applyTicketEvent`.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

async function organization() {
  return prisma.organization.create({ data: { key: `seller-${unique()}`, name: "Seller" } });
}

async function conversation(
  organizationId: string,
  data: Partial<Prisma.HelpdeskConversationUncheckedCreateInput> = {},
) {
  return prisma.helpdeskConversation.create({
    data: { organizationId, channel: "form", requesterEmail: `g-${unique()}@example.com`, ...data },
  });
}

/** Long enough that a transaction queued behind 19 others for the pool is not timed out. */
const PATIENT = { maxWait: 60_000, timeout: 60_000 };

function open(input: Omit<OpenTicketInput, "subject"> & { subject?: string }) {
  return prisma.$transaction(
    (tx) => openTicket(tx, { subject: "My parcel never arrived", ...input }),
    PATIENT,
  );
}

/**
 * A second connection, outside the pool the transactions under test hold, that
 * watches Postgres for a session waiting on another's lock. It is the
 * rendezvous: the contenders are known to be inside the counter's statement
 * together, not merely started together.
 */
let observer: pg.Client;

beforeAll(async () => {
  observer = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await observer.connect();
});

afterAll(async () => {
  await observer.end();
});

async function waitForABlockedSession(): Promise<void> {
  for (let attempt = 0; attempt < 2_000; attempt += 1) {
    const { rows } = await observer.query<{ blocked: number }>(
      `SELECT count(*)::int AS blocked FROM pg_stat_activity
        WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    if ((rows[0]?.blocked ?? 0) > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("no session ever blocked: the openers did not meet at the counter");
}

beforeEach(async () => {
  await resetDatabase();
});

describe("a ticket's number", () => {
  it("20 openers at once in one organisation take 1..20, with no gap and no repeat", async () => {
    const org = await organization();
    const threads = await Promise.all(Array.from({ length: 20 }, () => conversation(org.id)));

    // The first opener takes its number and holds the counter's row, open.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const hasTaken = new Promise<void>((resolve) => (taken = resolve));
    const first = prisma.$transaction(async (tx) => {
      const ticket = await openTicket(tx, {
        conversationId: threads[0]!.id,
        organizationId: org.id,
        subject: "First",
      });
      taken();
      await held;
      return ticket;
    }, PATIENT);
    await hasTaken;

    // The other 19 start while it holds; at least one is seen waiting on it.
    const rest = threads
      .slice(1)
      .map((thread) => open({ conversationId: thread.id, organizationId: org.id }));
    await waitForABlockedSession();
    release();

    const tickets = await Promise.all([first, ...rest]);
    expect(tickets.map((ticket) => ticket.number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    const counter = await prisma.helpdeskCounter.findUniqueOrThrow({
      where: { organizationId: org.id },
    });
    expect(counter.nextNumber).toBe(21);
  });

  it("two organisations number independently", async () => {
    const a = await organization();
    const b = await organization();
    const a1 = await open({ conversationId: (await conversation(a.id)).id, organizationId: a.id });
    const b1 = await open({ conversationId: (await conversation(b.id)).id, organizationId: b.id });
    const a2 = await open({ conversationId: (await conversation(a.id)).id, organizationId: a.id });
    expect([a1.number, a2.number, b1.number]).toEqual([1, 2, 1]);
  });

  it("a rolled-back opening burns no number", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await expect(
      prisma.$transaction(async (tx) => {
        const ticket = await openTicket(tx, {
          conversationId: thread.id,
          organizationId: org.id,
          subject: "Rolled back",
        });
        expect(ticket.number).toBe(1);
        throw new Error("the rest of the opening failed");
      }),
    ).rejects.toThrow("the rest of the opening failed");
    expect(await prisma.helpdeskTicket.count()).toBe(0);

    const ticket = await open({ conversationId: thread.id, organizationId: org.id });
    expect(ticket.number).toBe(1);
  });

  it("a second ticket on one conversation is refused, and gives its number back", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await open({ conversationId: thread.id, organizationId: org.id });
    await expect(open({ conversationId: thread.id, organizationId: org.id })).rejects.toThrow(
      /Unique constraint|unique/i,
    );
    const next = await open({
      conversationId: (await conversation(org.id)).id,
      organizationId: org.id,
    });
    expect(next.number).toBe(2);
  });

  it("is refused for a conversation of another organisation", async () => {
    const mine = await organization();
    const theirs = await organization();
    const thread = await conversation(theirs.id);
    await expect(open({ conversationId: thread.id, organizationId: mine.id })).rejects.toThrow(
      /is not in organisation/,
    );
    expect(await prisma.helpdeskCounter.count()).toBe(0);
  });

  it("the database refuses a number that is not positive", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await expect(
      prisma.helpdeskTicket.create({
        data: { conversationId: thread.id, organizationId: org.id, number: 0, subject: "Zero" },
      }),
    ).rejects.toThrow(/helpdesk_tickets_number_positive/);
  });
});

describe("applyTicketEvent", () => {
  const at = (iso: string) => new Date(iso);
  const apply = (
    conversationId: string,
    event: Parameters<typeof applyTicketEvent>[2],
    now: Date,
  ) => prisma.$transaction((tx) => applyTicketEvent(tx, conversationId, event, now));

  it("writes the status and its times as each transition says", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    const opened = await open({
      conversationId: thread.id,
      organizationId: org.id,
      priority: "HIGH",
    });
    expect(opened).toMatchObject({ status: "NEW", priority: "HIGH", reopenCount: 0 });

    const acted = await apply(thread.id, { type: "agent_acted" }, at("2027-01-01T10:00:00Z"));
    expect(acted).toMatchObject({ kind: "change", ticket: { status: "OPEN", solvedAt: null } });
    expect(acted!.ticket.firstResponseAt).toBeNull();

    const replied = await apply(
      thread.id,
      { type: "agent_replied", setStatus: "SOLVED" },
      at("2027-01-01T11:00:00Z"),
    );
    expect(replied!.ticket).toMatchObject({
      status: "SOLVED",
      solvedAt: at("2027-01-01T11:00:00Z"),
      firstResponseAt: at("2027-01-01T11:00:00Z"),
    });

    const reopened = await apply(
      thread.id,
      { type: "requester_replied" },
      at("2027-01-02T09:00:00Z"),
    );
    expect(reopened!.ticket).toMatchObject({ status: "OPEN", solvedAt: null, reopenCount: 1 });

    await apply(
      thread.id,
      { type: "agent_replied", setStatus: "SOLVED" },
      at("2027-01-02T10:00:00Z"),
    );
    const closed = await apply(thread.id, { type: "auto_close" }, at("2027-01-09T10:00:00Z"));
    expect(closed!.ticket).toMatchObject({
      status: "CLOSED",
      // When it was solved, kept; when it closed, written.
      solvedAt: at("2027-01-02T10:00:00Z"),
      closedAt: at("2027-01-09T10:00:00Z"),
      // The first response is the first, not the latest.
      firstResponseAt: at("2027-01-01T11:00:00Z"),
      reopenCount: 1,
    });
    // A closed ticket closes its conversation: it takes no more messages, and
    // its retention clock starts when it closed. A solved one stayed open.
    const conv = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: thread.id },
      select: { isOpen: true, closedAt: true },
    });
    expect(conv).toEqual({ isOpen: false, closedAt: at("2027-01-09T10:00:00Z") });
  });

  it("leaves the conversation open while the ticket is only solved", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await open({ conversationId: thread.id, organizationId: org.id });
    await apply(
      thread.id,
      { type: "agent_replied", setStatus: "SOLVED" },
      at("2027-01-01T11:00:00Z"),
    );
    const conv = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: thread.id },
      select: { isOpen: true, closedAt: true },
    });
    expect(conv).toEqual({ isOpen: true, closedAt: null });
  });

  it("writes nothing for an event the machine refuses, or one that changes nothing", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await open({ conversationId: thread.id, organizationId: org.id });
    await apply(thread.id, { type: "set", to: "PENDING" }, at("2027-01-01T10:00:00Z"));
    const before = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: thread.id },
    });

    const refused = await apply(thread.id, { type: "auto_close" }, at("2027-01-05T10:00:00Z"));
    expect(refused).toMatchObject({ kind: "refused", ticket: { status: "PENDING" } });
    const same = await apply(thread.id, { type: "agent_acted" }, at("2027-01-05T10:00:00Z"));
    expect(same).toMatchObject({ kind: "same", ticket: { status: "PENDING" } });

    const after = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: thread.id },
    });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it("is null for a conversation without a ticket", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    expect(await apply(thread.id, { type: "agent_acted" }, new Date())).toBeNull();
  });
});

describe("the data lifecycle", () => {
  it("an organisation's delete takes its tickets and its counter", async () => {
    const org = await organization();
    await open({ conversationId: (await conversation(org.id)).id, organizationId: org.id });
    await prisma.organization.delete({ where: { id: org.id } });
    expect(await prisma.helpdeskTicket.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.helpdeskCounter.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("a conversation's delete takes its ticket, and leaves the counter where it was", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await open({ conversationId: thread.id, organizationId: org.id });
    await prisma.helpdeskConversation.delete({ where: { id: thread.id } });
    expect(await prisma.helpdeskTicket.count()).toBe(0);
    // A number once given is never given again.
    const next = await open({
      conversationId: (await conversation(org.id)).id,
      organizationId: org.id,
    });
    expect(next.number).toBe(2);
  });

  it("is the requester's: its subject is in their copy, and an erasure blanks it and keeps the case", async () => {
    const org = await organization();
    const sara = await prisma.user.create({ data: { email: `sara.${unique()}@example.com` } });
    const thread = await conversation(org.id, { requesterUserId: sara.id, requesterName: "Sara" });
    const ticket = await open({
      conversationId: thread.id,
      organizationId: org.id,
      subject: "Ticket subject witness",
    });

    // Her copy carries the ticket inside its conversation, in `support`.
    const bundle = await buildExportBundle(sara.id);
    expect(bundle.sections.support).toEqual([
      expect.objectContaining({
        ticket: { number: ticket.number, subject: "Ticket subject witness", status: "NEW" },
      }),
    ]);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: sara.email }),
    );
    const after = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: thread.id },
    });
    // Her words go; the organisation's record of the case stays, closed:
    // nobody is left to answer (#182 C12).
    expect(after).toEqual({
      ...ticket,
      subject: "",
      status: "CLOSED",
      closedAt: expect.any(Date),
      updatedAt: after.updatedAt,
    });
    const detached = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: thread.id },
    });
    expect(detached.requesterUserId).toBeNull();
  });
});
