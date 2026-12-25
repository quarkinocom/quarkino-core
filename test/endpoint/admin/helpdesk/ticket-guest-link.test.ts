import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";
import { resetRecipientCounts } from "../../../helpers/recipient-counts.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { syncNotificationEvents } =
  await import("../../../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../../../src/lib/crypto/secret-box.js");
const { setFeature } = await import("../../../helpers/features.js");
const { issueGuestLink, resolveGuestToken } =
  await import("../../../../src/services/helpdesk/guest/guest-link.service.js");
const {
  DESK_MODULES,
  TICKETS,
  auditOf,
  conversation,
  operator,
  organization,
  rootOperator,
  team,
  ticketOn,
} = await import("../../../helpers/helpdesk-desk.js");

/**
 * `POST /admin/helpdesk/tickets/{conversationId}/guest-link` (#182 C11): an
 * operator emails a guest a new link to their ticket. The scenarios are in
 * `docs/endpoints/scenarios/admin-helpdesk/post-tickets-conversationid-guest-link.md`.
 */

let app: FastifyInstance;
const deliveries = (queues.notificationDeliveryQueue as { add: ReturnType<typeof vi.fn> }).add;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await resetRecipientCounts();
  deliveries.mockReset();
  await syncNotificationEvents(prisma);
  await setFeature("helpdesk_tickets", true);
  await emailChannel();
});

function emailChannel() {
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

const reissue = (id: string, headers: Record<string, string>, payload?: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `${TICKETS}/${id}/guest-link`,
    headers,
    ...(payload === undefined ? {} : { payload }),
  });

/** The token in the newest email the delivery job carries. */
function tokenInTheEmail(): string {
  const job = deliveries.mock.calls.at(-1)![1] as { rendered: unknown };
  const text = JSON.stringify(job.rendered);
  const match = /\/support\/t#([A-Za-z0-9_-]{40,})/.exec(text);
  expect(match, text.slice(0, 200)).not.toBeNull();
  return match![1]!;
}

const opens = async (token: string) => (await resolveGuestToken(token)).conversationId;
const liveLinks = (conversationId: string) =>
  prisma.helpdeskGuestLink.count({ where: { conversationId, revokedAt: null } });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id, requesterEmail: "guest@example.test" });
  await ticketOn(c, "OPEN", 12);
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/tickets/{conversationId}/guest-link — a guest's new link", () => {
  it("S1 201 · round-trip — the new link is emailed to the conversation's address, opens the ticket, and ends the old one", async () => {
    const { a, agent, c } = await world();
    await issueGuestLink(c.id);
    const old = tokenInTheEmail();
    expect(await opens(old)).toBe(c.id);

    const res = await reissue(c.id, agent.headers);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(Object.keys(body)).toEqual(["guestLink"]);
    expect(Object.keys(body.guestLink)).toEqual(["expiresAt"]);
    expect(new Date(body.guestLink.expiresAt).getTime()).toBeGreaterThan(Date.now());
    // The token is in the email alone.
    expect(JSON.stringify(body)).not.toMatch(/[A-Za-z0-9_-]{40,}/);

    const fresh = tokenInTheEmail();
    expect(fresh).not.toBe(old);
    expect(await opens(fresh)).toBe(c.id);
    await expect(resolveGuestToken(old)).rejects.toThrow();
    expect(await liveLinks(c.id)).toBe(1);

    const job = deliveries.mock.calls.at(-1)![1] as { address?: string; to?: string };
    expect(JSON.stringify(job)).toContain("guest@example.test");

    const [entry, ...more] = await auditOf("helpdesk.guest_link.reissued");
    expect(more).toHaveLength(0);
    expect(entry).toMatchObject({
      actorId: agent.id,
      targetType: "helpdesk_conversation",
      targetId: c.id,
      organizationId: a.id,
      metadata: { expiresAt: body.guestLink.expiresAt },
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain(fresh);
  });

  it("S2 201 · happy — a guest with no link yet gets their first", async () => {
    const { agent, c } = await world();
    expect((await reissue(c.id, agent.headers)).statusCode).toBe(201);
    expect(await opens(tokenInTheEmail())).toBe(c.id);
    expect(await liveLinks(c.id)).toBe(1);
  });

  it("S3 201 · input — a body naming another address is ignored: the email goes to the conversation's own", async () => {
    const { agent, c } = await world();
    const res = await reissue(c.id, agent.headers, { email: "attacker@example.test" });
    // The route takes no body: what one names is never read.
    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(deliveries.mock.calls.at(-1)![1])).toContain("guest@example.test");
    for (const call of deliveries.mock.calls) {
      expect(JSON.stringify(call[1])).not.toContain("attacker@example.test");
    }
  });

  it("S4 401 · unauthenticated", async () => {
    const { c } = await world();
    expectError(
      await app.inject({ method: "POST", url: `${TICKETS}/${c.id}/guest-link` }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S5 403 · forbidden — oversee alone may not send; all_orgs may not send into another organisation", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await reissue(c.id, overseer.headers), 403, "FORBIDDEN");

    // `@all_orgs` reaches past its organisation only with the root acting (#182 T1, S2).
    const wide = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id, {
      requesterEmail: "other@example.test",
    });
    await ticketOn(elsewhere, "OPEN", 1);
    const res = await reissue(elsewhere.id, wide.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
    expect(deliveries).not.toHaveBeenCalled();
    expect(await liveLinks(elsewhere.id)).toBe(0);
  });

  it("S6 404 · notfound — another team's ticket, another organisation's, and none: one answer, nothing sent", async () => {
    const { a, agent } = await world();
    const otherTeam = await conversation(a.id, {
      departmentId: (await team(a.id)).id,
      requesterEmail: "x@example.test",
    });
    await ticketOn(otherTeam, "OPEN", 2);
    const otherOrg = await conversation((await organization()).id, {
      requesterEmail: "y@example.test",
    });
    await ticketOn(otherOrg, "OPEN", 1);
    for (const id of [otherTeam.id, otherOrg.id, "cnothere000000000000000000"]) {
      const res = await reissue(id, agent.headers);
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
    }
    expect(deliveries).not.toHaveBeenCalled();
    expect(await prisma.helpdeskGuestLink.count()).toBe(0);
  });

  it("S7 422 · state — an account's ticket, and a conversation with no ticket", async () => {
    const { a, t, agent } = await world();
    const user = await prisma.user.create({ data: { email: "member@example.test" } });
    const account = await conversation(a.id, {
      departmentId: t.id,
      requesterUserId: user.id,
      requesterEmail: "member@example.test",
    });
    await ticketOn(account, "OPEN", 3);
    // A conversation with no ticket (a chat's, when one comes): nothing a link opens. One with no
    // address cannot be a guest's: the table refuses a requester with neither account nor address.
    const noTicket = await conversation(a.id, { departmentId: t.id });
    for (const c of [account, noTicket]) {
      const res = await reissue(c.id, agent.headers);
      expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe("helpdesk.not_a_guest_ticket");
    }
    expect(deliveries).not.toHaveBeenCalled();
    expect(await prisma.helpdeskGuestLink.count()).toBe(0);
  });

  it("S8 503 · dependency — no email channel: the new link is dropped, the old one still opens, not audited", async () => {
    const { agent, c } = await world();
    await issueGuestLink(c.id);
    const old = tokenInTheEmail();
    await prisma.notificationChannel.deleteMany();
    const res = await reissue(c.id, agent.headers);
    expect(expectError(res, 503, "SERVICE_UNAVAILABLE").key).toBe("helpdesk.guest_link_not_sent");
    expect(await opens(old)).toBe(c.id);
    expect(await liveLinks(c.id)).toBe(1);
    expect(await auditOf("helpdesk.guest_link.reissued")).toHaveLength(0);
  });

  it("S9 503 · flag — the requester's tickets switched off: nothing is sent, the old link stands", async () => {
    const { agent, c } = await world();
    await issueGuestLink(c.id);
    const old = tokenInTheEmail();
    deliveries.mockClear();
    await setFeature("helpdesk_tickets", false);
    const res = await reissue(c.id, agent.headers);
    expect(res.statusCode).toBe(503);
    expect(deliveries).not.toHaveBeenCalled();
    expect(await liveLinks(c.id)).toBe(1);
    await setFeature("helpdesk_tickets", true);
    expect(await opens(old)).toBe(c.id);
  });

  it("S10 429 · ratelimit — the eleventh in ten minutes from one operator", async () => {
    const { agent, c } = await world();
    for (let i = 0; i < 10; i += 1) {
      expect((await reissue(c.id, agent.headers)).statusCode).toBe(201);
    }
    expectError(await reissue(c.id, agent.headers), 429);
    expect(await liveLinks(c.id)).toBe(1);
  });
});
