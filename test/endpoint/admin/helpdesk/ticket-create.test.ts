import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
// The real `notify`, watched: an invitation's token leaves only by its email.
const sent = vi.hoisted(() => [] as unknown[][]);
vi.mock("../../../../src/services/notifications/notify.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../../src/services/notifications/notify.js")>();
  return {
    ...actual,
    notify: vi.fn((...args: Parameters<typeof actual.notify>) => {
      sent.push(args);
      return actual.notify(...args);
    }),
  };
});

const { buildApp } = await import("../../../../src/app.js");
const { appendMessage } = await import("../../../../src/services/helpdesk/core/message.service.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  TICKETS,
  acceptedMember,
  auditOf,
  clientId,
  operator,
  organization,
  rootOperator,
  stored,
  team,
} = await import("../../../helpers/helpdesk-desk.js");
const { makePersonOf } = await import("../../../helpers/people.js");
const { asUser } = await import("../../../helpers/actors.js");
const { inviteToOrganization } =
  await import("../../../../src/services/organization/invitation.service.js");

/** Invite `email` into `organizationId` as its operator would; the token from the email. */
async function invited(organizationId: string, email: string, invitedByUserId: string) {
  sent.length = 0;
  await inviteToOrganization({
    organizationId,
    email,
    invitedBy: { id: invitedByUserId, capabilities: new Set() },
  });
  const call = sent.find((args) => args[0] === "organization.invitation_sent");
  const url = (call?.[1] as { acceptUrl: string }).acceptUrl;
  return url.slice(url.lastIndexOf("/") + 1);
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

/**
 * A ticket opened on a requester's behalf (#182 C5b, D-011 §9.1): an account
 * or a guest address, the first message as the operator took it down.
 */

const create = (headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: TICKETS, headers, payload });

const ticket = (requester: object, over: object = {}) => ({
  requester,
  subject: "Cannot log in",
  body: "Caller says the code never arrives.",
  clientMessageId: clientId(),
  ...over,
});

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const user = await prisma.user.create({ data: { email: `u-${clientId()}@x.test` } });
  await acceptedMember(a.id, user.id);
  return { a, t, agent, user };
}

describe("POST /admin/helpdesk/tickets — open a ticket for somebody", () => {
  it("S1 201 · round-trip — for an account: a conversation, an OPEN ticket, the first message the requester's", async () => {
    const { a, t, agent, user } = await world();
    const res = await create(agent.headers, ticket({ userId: user.id }, { departmentId: t.id }));
    expect(res.statusCode).toBe(201);
    const { conversationId, ticket: made } = res.json();
    expect(made).toMatchObject({ status: "OPEN", subject: "Cannot log in", number: 1 });
    const c = await stored(conversationId);
    expect(c).toMatchObject({
      organizationId: a.id,
      requesterUserId: user.id,
      departmentId: t.id,
      createdById: agent.id,
      channel: "agent",
      isOpen: true,
    });
    const [first] = await prisma.helpdeskMessage.findMany({
      where: { conversationId, kind: "TEXT" },
    });
    expect(first).toMatchObject({
      visibility: "PUBLIC",
      body: "Caller says the code never arrives.",
    });
    const read = await app.inject({
      method: "GET",
      url: `${DESK}/${conversationId}`,
      headers: agent.headers,
    });
    expect(read.statusCode).toBe(200);
    const [entry] = await auditOf("helpdesk.ticket.created");
    expect(entry).toMatchObject({
      actorId: agent.id,
      metadata: { number: 1, requester: "account" },
    });
  });

  it("S2 201 · round-trip — for a guest address: stored as given, never matched to the account of that address", async () => {
    const { agent, user } = await world();
    const res = await create(agent.headers, ticket({ email: user.email, name: "Guest" }));
    expect(res.statusCode).toBe(201);
    const c = await stored(res.json().conversationId);
    expect(c).toMatchObject({
      requesterUserId: null,
      requesterEmail: user.email,
      requesterName: "Guest",
    });
    const [entry] = await auditOf("helpdesk.ticket.created");
    expect(entry!.metadata).toMatchObject({ requester: "guest" });
    expect(JSON.stringify(entry!.metadata)).not.toContain(user.email);
  });

  it("S3 200 · idempotent — the same clientMessageId again, in parallel too: one conversation, one ticket", async () => {
    const { agent, user } = await world();
    const body = ticket({ userId: user.id });
    const [x, y] = await Promise.all([create(agent.headers, body), create(agent.headers, body)]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 201]);
    expect(x.json().conversationId).toBe(y.json().conversationId);
    expect(await prisma.helpdeskTicket.count()).toBe(1);
    expect(await auditOf("helpdesk.ticket.created")).toHaveLength(1);
  });

  it("S4 409 · conflict — another operator's clientMessageId", async () => {
    const { a, t, agent, user } = await world();
    const body = ticket({ userId: user.id });
    await create(agent.headers, body);
    const other = await operator(app, a, ["helpdesk:work"], [t]);
    expect(expectError(await create(other.headers, body), 409, "CONFLICT").key).toBe(
      "helpdesk.message_id_taken",
    );
  });

  it("S5 201 · round-trip — numbers run per organisation", async () => {
    const { agent, user } = await world();
    await create(agent.headers, ticket({ userId: user.id }));
    const second = await create(agent.headers, ticket({ userId: user.id }));
    expect(second.json().ticket.number).toBe(2);
    const b = await organization();
    await makePersonOf(user.id, b.id);
    const there = await operator(app, b, ["helpdesk:work"]);
    expect((await create(there.headers, ticket({ userId: user.id }))).json().ticket.number).toBe(1);
  });

  it("S6 422 · validation — an unknown account, an inactive team, another organisation's team", async () => {
    const { a, agent } = await world();
    const res = await create(agent.headers, ticket({ userId: "cm_nobody" }));
    expect(expectFieldValidationError(res, "requester.userId").key).toBe(
      "helpdesk.requester_not_found",
    );
    const off = await team(a.id);
    await prisma.department.update({ where: { id: off.id }, data: { isActive: false } });
    const theirs = await team((await organization()).id);
    for (const departmentId of [off.id, theirs.id]) {
      expectFieldValidationError(
        await create(agent.headers, ticket({ email: "g@x.test" }, { departmentId })),
        "departmentId",
      );
    }
    expect(await prisma.helpdeskConversation.count()).toBe(0);
  });

  it("S7 400 · validation — no subject; a requester with both; a bad address", async () => {
    const { agent, user } = await world();
    expectValidationError(
      await create(agent.headers, ticket({ userId: user.id }, { subject: "" })),
    );
    expectValidationError(
      await create(agent.headers, ticket({ userId: user.id, email: "a@x.test" })),
    );
    expectValidationError(await create(agent.headers, ticket({ email: "not an address" })));
  });

  it("S8 403 · forbidden — oversee alone may not open one", async () => {
    const { a, user } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await create(overseer.headers, ticket({ userId: user.id })), 403, "FORBIDDEN");
  });

  it("S10 422 · ownership — a seller opens one only for a customer it knows; the same body as an unknown account", async () => {
    const [a, b] = [await organization(), await organization()];
    const seller = await operator(app, a, ["helpdesk:work"]);
    const u = await asUser(app, { firstName: "Una" });
    const refused = async (userId: string) => {
      const res = await create(seller.headers, ticket({ userId }));
      expect(res.statusCode, "a seller opened a ticket for somebody it does not know").toBe(422);
      return res.json();
    };
    const accept = (token: string) =>
      app.inject({
        method: "POST",
        url: `/me/organizations/invitations/${token}/accept`,
        headers: { cookie: u.cookie },
      });
    const unknown = await refused("cm_nobody_at_all");
    expect(unknown.error.key).toBe("helpdesk.requester_not_found");

    // A member of another seller only, by their own acceptance.
    expect((await accept(await invited(b.id, u.email, seller.id))).statusCode).toBe(200);
    expect(await refused(u.id)).toEqual(unknown);

    // Invited into A by its operator, and not accepted: the operator's act alone ties nobody.
    const intoA = await invited(a.id, u.email, seller.id);
    expect(await refused(u.id)).toEqual(unknown);

    // A conversation in A about them, in which only an operator wrote.
    const about = await prisma.helpdeskConversation.create({
      data: { organizationId: a.id, channel: "agent", requesterUserId: u.id },
    });
    await appendMessage({
      conversationId: about.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: seller.id },
      body: "We called you.",
      channel: "panel",
    });
    expect(await refused(u.id)).toEqual(unknown);
    expect(await prisma.helpdeskTicket.count()).toBe(0);

    // They accept A's invitation through the route: A knows them now.
    expect((await accept(intoA)).statusCode).toBe(200);
    expect((await create(seller.headers, ticket({ userId: u.id }))).statusCode).toBe(201);
  });

  it("S11 201 · ownership — an operator of the instance opens one for any account", async () => {
    const instance = await rootOperator(app, ["helpdesk:work"]);
    const u = await prisma.user.create({ data: { email: "lone@x.test" } });
    const res = await create(instance.headers, ticket({ userId: u.id }));
    expect(res.statusCode).toBe(201);
    expect(await stored(res.json().conversationId)).toMatchObject({ requesterUserId: u.id });
    expectFieldValidationError(
      await create(instance.headers, ticket({ userId: "cm_nobody_at_all" })),
      "requester.userId",
    );
  });

  it("S12 201 · pii — for an account, the ticket's requesterName is what the operator typed, never the account's name", async () => {
    const { a, agent } = await world();
    const u = await prisma.user.create({
      data: { email: "named@x.test", firstName: "Global", lastName: "Name" },
    });
    await acceptedMember(a.id, u.id);
    const res = await create(agent.headers, ticket({ userId: u.id }));
    expect(res.statusCode).toBe(201);
    const id = res.json().conversationId;
    expect((await stored(id)).requesterName).toBeNull();
    const panel = await app.inject({ method: "GET", url: `${DESK}/${id}`, headers: agent.headers });
    expect(panel.json().conversation.requesterName).toBeNull();
    expect(panel.json().requester).toMatchObject({ name: null, email: null });
    expect(JSON.stringify(panel.json())).not.toMatch(/Global|named@x\.test/);
  });

  it("S9 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: TICKETS, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
  });
});
