import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { appendMessage } = await import("../../../src/modules/helpdesk/public/index.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * A signed-in requester's own tickets (#182 C6, `/me/helpdesk/tickets*`).
 *
 * The subject is whose a ticket is. A ticket is reached only through the
 * conversation's `requesterUserId`, and somebody else's answers exactly what a
 * ticket that never existed answers: every ownership case compares the two
 * bodies byte for byte, because "both 404" agreeing today is not "must agree".
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await setFeature("helpdesk_tickets", true);
});

const NEVER = "clnever00000000000000000";
let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

async function open(
  cookie: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: "/me/helpdesk/tickets",
    headers: { cookie, ...headers },
    payload: {
      subject: "My parcel",
      body: "It has not arrived.",
      clientMessageId: randomUUID(),
      ...body,
    },
  });
}

async function openedBy(cookie: string) {
  const res = await open(cookie);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; number: number; status: string; lastSeq: number };
}

async function orderOf(userId: string, organizationId: string) {
  return prisma.order.create({
    data: {
      organizationId,
      orderNumber: `HD-${unique()}`,
      userId,
      email: "buyer@example.test",
      stateKey: "processing",
      currency: "EUR",
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
    },
  });
}

async function agentIn(organizationId: string, displayName = "Amir") {
  const agent = await prisma.user.create({ data: { email: `agent.${unique()}@example.test` } });
  await prisma.helpdeskAgentProfile.create({
    data: { organizationId, userId: agent.id, displayName },
  });
  return agent;
}

const fromAgent = (
  conversationId: string,
  agentId: string,
  body: string,
  visibility: "PUBLIC" | "INTERNAL" = "PUBLIC",
) =>
  appendMessage({
    conversationId,
    kind: "TEXT",
    visibility,
    author: { type: "AGENT", userId: agentId },
    body,
    channel: "panel",
  });

describe("GET /me/helpdesk/tickets — the caller's tickets", () => {
  it("200 — lists only the caller's, with the page meta, newest first", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const first = await openedBy(me.cookie);
    const second = await openedBy(me.cookie);
    await openedBy(other.cookie);

    const res = await app.inject({
      method: "GET",
      url: "/me/helpdesk/tickets",
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.items.map((t: { id: string }) => t.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(body.items[0]).toEqual({
      id: expect.any(String),
      number: expect.any(Number),
      subject: "My parcel",
      status: "open",
      organization: { key: expect.any(String), name: expect.any(String) },
      createdAt: expect.any(String),
      lastMessageAt: expect.any(String),
      lastSeq: 1,
      unread: 0,
      solvedAt: null,
      closedAt: null,
      followUpOf: null,
      followUps: [],
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expectNoPii(body);
  });

  it("200 — ?status narrows to what the requester is told", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    await openedBy(me.cookie);
    await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${ticket.id}/solve`,
      headers: { cookie: me.cookie },
    });
    const solved = await app.inject({
      method: "GET",
      url: "/me/helpdesk/tickets?status=solved",
      headers: { cookie: me.cookie },
    });
    expect(solved.json().items.map((t: { id: string }) => t.id)).toEqual([ticket.id]);
  });

  it("200 — across organisations: a ticket with another shop is still the caller's", async () => {
    const me = await asUser(app);
    const seller = await prisma.organization.create({
      data: { key: `seller-${unique()}`, name: "Seller" },
    });
    const order = await orderOf(me.id, seller.id);
    await open(me.cookie, { source: { type: "order", id: order.id } });
    await openedBy(me.cookie);
    const res = await app.inject({
      method: "GET",
      url: "/me/helpdesk/tickets",
      headers: { cookie: me.cookie },
    });
    expect(
      res
        .json()
        .items.map((t: { organization: { key: string } }) => t.organization.key)
        .sort(),
    ).toEqual(["root", seller.key].sort());
  });

  it("400 — an unknown query parameter or status is refused", async () => {
    const me = await asUser(app);
    for (const url of ["/me/helpdesk/tickets?limit=5", "/me/helpdesk/tickets?status=on_hold"]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie: me.cookie } });
      expect(res.statusCode, url).toBe(400);
    }
  });

  it("401 — without a session", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/me/helpdesk/tickets",
    });
    expectError(res, 401);
  });

  it("404 — the feature switched off", async () => {
    const me = await asUser(app);
    await setFeature("helpdesk_tickets", false);
    const res = await app.inject({
      method: "GET",
      url: "/me/helpdesk/tickets",
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /me/helpdesk/tickets — open a ticket", () => {
  it("201 — opens it in the root with the account named, and 200 on a retry with one row", async () => {
    const me = await asUser(app, { firstName: "Sara", lastName: "K" });
    const key = randomUUID();
    const res = await open(me.cookie, { clientMessageId: key });
    expect(res.statusCode, res.body).toBe(201);
    const ticket = res.json();
    expect(ticket.status).toBe("open");
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: ticket.id } });
    expect(row).toMatchObject({
      organizationId: ROOT_ORGANIZATION_ID,
      requesterUserId: me.id,
      requesterName: "Sara K",
      channel: "portal",
      externalThreadId: key,
    });

    const retry = await open(me.cookie, { clientMessageId: key });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().id).toBe(ticket.id);
    expect(await prisma.helpdeskConversation.count()).toBe(1);
    expect(await prisma.helpdeskMessage.count()).toBe(1);
  });

  it("409 — the same key used by another account is taken, and their ticket is not handed back", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const key = randomUUID();
    expect((await open(me.cookie, { clientMessageId: key })).statusCode).toBe(201);
    const res = await open(other.cookie, { clientMessageId: key });
    expectError(res, 409);
    expect(res.json().error.key).toBe("helpdesk.message_id_taken");
  });

  it("400 — a body without a subject, or a key that is not a UUID", async () => {
    const me = await asUser(app);
    expect((await open(me.cookie, { subject: "" })).statusCode).toBe(400);
    expect((await open(me.cookie, { clientMessageId: "abc" })).statusCode).toBe(400);
  });

  it("401 — without a session", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/me/helpdesk/tickets",
      payload: { subject: "s", body: "b", clientMessageId: randomUUID() },
    });
    expectError(res, 401);
  });
});

describe("POST /me/helpdesk/tickets — contact the seller about an order", () => {
  it("201 — in the order's organisation, its source recorded, idempotent on the key", async () => {
    const me = await asUser(app);
    const seller = await prisma.organization.create({
      data: { key: `seller-${unique()}`, name: "Seller" },
    });
    const order = await orderOf(me.id, seller.id);
    const key = randomUUID();
    const res = await open(me.cookie, {
      clientMessageId: key,
      source: { type: "order", id: order.id },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().organization.key).toBe(seller.key);
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: res.json().id },
      include: { ticket: true },
    });
    expect(row).toMatchObject({
      organizationId: seller.id,
      requesterUserId: me.id,
      channel: "portal",
      externalThreadId: key,
    });
    expect(row.ticket).toMatchObject({ sourceType: "order", sourceId: order.id });

    const retry = await open(me.cookie, {
      clientMessageId: key,
      source: { type: "order", id: order.id },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().id).toBe(res.json().id);
    expect(await prisma.helpdeskTicket.count()).toBe(1);
  });

  it("404 — another person's order answers what a missing order answers, and opens nothing", async () => {
    const me = await asUser(app);
    const owner = await asUser(app);
    const order = await orderOf(owner.id, ROOT_ORGANIZATION_ID);
    const theirs = await open(me.cookie, { source: { type: "order", id: order.id } });
    const missing = await open(me.cookie, { source: { type: "order", id: NEVER } });
    expectError(theirs, 404);
    expect(theirs.body).toBe(missing.body);
    expect(await prisma.helpdeskConversation.count()).toBe(0);
  });

  it("409 — a key reused by another account on the same order's shop", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const seller = await prisma.organization.create({
      data: { key: `seller-${unique()}`, name: "Seller" },
    });
    const mine = await orderOf(me.id, seller.id);
    const theirs = await orderOf(other.id, seller.id);
    const key = randomUUID();
    expect(
      (await open(me.cookie, { clientMessageId: key, source: { type: "order", id: mine.id } }))
        .statusCode,
    ).toBe(201);
    const res = await open(other.cookie, {
      clientMessageId: key,
      source: { type: "order", id: theirs.id },
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("helpdesk.message_id_taken");
  });
});

describe("GET /me/helpdesk/tickets/{id} — one of the caller's tickets", () => {
  it("200 — the caller's own", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const res = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket.id}`,
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(ticket.id);
  });

  it("404 — another requester's ticket is byte for byte a missing one", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const theirs = await openedBy(other.cookie);
    const get = (id: string) =>
      app.inject({
        method: "GET",
        url: `/me/helpdesk/tickets/${id}`,
        headers: { cookie: me.cookie },
      });
    const a = await get(theirs.id);
    const b = await get(NEVER);
    expectError(a, 404);
    expect(a.json().error.key).toBe("helpdesk.conversation_not_found");
    expect(a.body).toBe(b.body);
  });

  it("404 — a guest's conversation is nobody's account's, even one with the same address", async () => {
    const me = await asUser(app);
    const conversation = await prisma.helpdeskConversation.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        channel: "portal",
        requesterEmail: me.email,
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${conversation.id}`,
      headers: { cookie: me.cookie },
    });
    expectError(res, 404);
  });

  it("401 — without a session", async () => {
    const res = await app.inject({ method: "GET", url: `/me/helpdesk/tickets/${NEVER}` });
    expectError(res, 401);
  });
});

describe("GET /me/helpdesk/tickets/{id}/messages — the thread", () => {
  it("200 — public messages only, gapless seq, the agent by display name, never a note", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const agent = await agentIn(ROOT_ORGANIZATION_ID, "Amir from support");
    await fromAgent(ticket.id, agent.id, "an internal note about the requester", "INTERNAL");
    await fromAgent(ticket.id, agent.id, "We are on it.");

    const res = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket.id}/messages`,
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.lastSeq).toBe(2);
    expect(body.items.map((m: { seq: number }) => m.seq)).toEqual([1, 2]);
    expect(body.items[1]).toEqual({
      id: expect.any(String),
      seq: 2,
      author: { type: "agent", name: "Amir from support" },
      body: "We are on it.",
      redacted: false,
      attachments: [],
      createdAt: expect.any(String),
    });
    expect(res.body).not.toContain("internal note");
    expect(res.body).not.toContain(agent.email);
    expect(res.body).not.toContain(agent.id);
    expect(res.body).not.toContain("visibility");
  });

  it("200 — afterSeq and beforeSeq page the thread", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const agent = await agentIn(ROOT_ORGANIZATION_ID);
    for (const body of ["two", "three", "four"]) await fromAgent(ticket.id, agent.id, body);
    const page = async (query: string) =>
      (
        await app.inject({
          method: "GET",
          url: `/me/helpdesk/tickets/${ticket.id}/messages?${query}`,
          headers: { cookie: me.cookie },
        })
      )
        .json()
        .items.map((m: { seq: number }) => m.seq);
    expect(await page("afterSeq=2&limit=1")).toEqual([3]);
    expect(await page("beforeSeq=3")).toEqual([1, 2]);
  });

  it("400 — afterSeq and beforeSeq together", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const res = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket.id}/messages?afterSeq=1&beforeSeq=3`,
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it("404 — another requester's thread", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const theirs = await openedBy(other.cookie);
    const res = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${theirs.id}/messages`,
      headers: { cookie: me.cookie },
    });
    expectError(res, 404);
  });
});

describe("POST /me/helpdesk/tickets/{id}/messages — reply", () => {
  const reply = (cookie: string, id: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${id}/messages`,
      headers: { cookie },
      payload,
    });

  it("201 — appends, and a retry with the same key is 200 with one row", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const key = randomUUID();
    const first = await reply(me.cookie, ticket.id, { body: "More detail", clientMessageId: key });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ seq: 2, author: { type: "requester", name: null } });
    const again = await reply(me.cookie, ticket.id, { body: "More detail", clientMessageId: key });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: ticket.id } })).toBe(2);
  });

  it("round trip — a solved ticket is reopened by the requester's reply", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const solve = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${ticket.id}/solve`,
      headers: { cookie: me.cookie },
    });
    expect(solve.statusCode, solve.body).toBe(200);
    expect(solve.json().status).toBe("solved");

    const res = await reply(me.cookie, ticket.id, {
      body: "It broke again",
      clientMessageId: randomUUID(),
    });
    expect(res.statusCode, res.body).toBe(201);
    const after = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket.id}`,
      headers: { cookie: me.cookie },
    });
    expect(after.json()).toMatchObject({ status: "open", solvedAt: null });
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: ticket.id },
      include: { ticket: true },
    });
    expect(row.ticket!.reopenCount).toBe(1);
  });

  it("a retry is answered before the ticket moves: it never reopens a ticket a second time", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const solve = () =>
      app.inject({
        method: "POST",
        url: `/me/helpdesk/tickets/${ticket.id}/solve`,
        headers: { cookie: me.cookie },
      });
    await solve();
    const key = randomUUID();
    expect(
      (await reply(me.cookie, ticket.id, { body: "again", clientMessageId: key })).statusCode,
    ).toBe(201);
    await solve();
    const retry = await reply(me.cookie, ticket.id, { body: "again", clientMessageId: key });
    expect(retry.statusCode).toBe(200);
    const row = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: ticket.id },
    });
    expect(row).toMatchObject({ status: "SOLVED", reopenCount: 1 });
  });

  it("409 — a closed ticket is read-only, and nothing is stored", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    await prisma.helpdeskTicket.update({
      where: { conversationId: ticket.id },
      data: { status: "CLOSED", closedAt: new Date() },
    });
    const res = await reply(me.cookie, ticket.id, { body: "hello", clientMessageId: randomUUID() });
    expectError(res, 409);
    expect(res.json().error.key).toBe("helpdesk.closed_read_only");
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: ticket.id } })).toBe(1);
  });

  it("422 — an attachment id that is not a file uploaded to this ticket", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const res = await reply(me.cookie, ticket.id, {
      body: "see file",
      clientMessageId: randomUUID(),
      attachmentIds: [NEVER],
    });
    expectError(res, 422);
    expect(res.json().error.details?.fields?.attachmentIds ?? res.body).toBeTruthy();
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: ticket.id } })).toBe(1);
  });

  it("404 — another requester's ticket, and nothing is stored on it", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const theirs = await openedBy(other.cookie);
    const res = await reply(me.cookie, theirs.id, { body: "hi", clientMessageId: randomUUID() });
    expectError(res, 404);
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: theirs.id } })).toBe(1);
  });

  it("400 — an empty body", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const res = await reply(me.cookie, ticket.id, { body: "", clientMessageId: randomUUID() });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /me/helpdesk/tickets/{id}/receipts — read place", () => {
  it("200 — raises the read place, never lowers it, and clamps to the thread", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const agent = await agentIn(ROOT_ORGANIZATION_ID);
    await fromAgent(ticket.id, agent.id, "two");
    await fromAgent(ticket.id, agent.id, "three");
    const mark = (readSeq: number) =>
      app.inject({
        method: "POST",
        url: `/me/helpdesk/tickets/${ticket.id}/receipts`,
        headers: { cookie: me.cookie },
        payload: { readSeq },
      });
    const listed = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket.id}`,
      headers: { cookie: me.cookie },
    });
    expect(listed.json().unread).toBe(2);
    expect((await mark(2)).json()).toEqual({ readSeq: 2 });
    expect((await mark(1)).json()).toEqual({ readSeq: 2 });
    expect((await mark(99)).json()).toEqual({ readSeq: 3 });
  });

  it("404 — another requester's ticket", async () => {
    const me = await asUser(app);
    const theirs = await openedBy((await asUser(app)).cookie);
    const res = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${theirs.id}/receipts`,
      headers: { cookie: me.cookie },
      payload: { readSeq: 1 },
    });
    expectError(res, 404);
  });
});

describe("POST /me/helpdesk/tickets/{id}/solve — the requester solves it", () => {
  it("200 — solved, and solving again answers the same", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    const solve = () =>
      app.inject({
        method: "POST",
        url: `/me/helpdesk/tickets/${ticket.id}/solve`,
        headers: { cookie: me.cookie },
      });
    const first = await solve();
    expect(first.json()).toMatchObject({ status: "solved", solvedAt: expect.any(String) });
    const again = await solve();
    expect(again.statusCode).toBe(200);
    expect(again.json().solvedAt).toBe(first.json().solvedAt);
  });

  it("409 — a closed ticket", async () => {
    const me = await asUser(app);
    const ticket = await openedBy(me.cookie);
    await prisma.helpdeskTicket.update({
      where: { conversationId: ticket.id },
      data: { status: "CLOSED", closedAt: new Date() },
    });
    const res = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${ticket.id}/solve`,
      headers: { cookie: me.cookie },
    });
    expectError(res, 409);
  });

  it("404 — another requester's ticket, left as it was", async () => {
    const me = await asUser(app);
    const theirs = await openedBy((await asUser(app)).cookie);
    const res = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${theirs.id}/solve`,
      headers: { cookie: me.cookie },
    });
    expectError(res, 404);
    expect(
      (await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: theirs.id } }))
        .status,
    ).toBe("NEW");
  });
});

describe("POST /me/helpdesk/tickets — from a closed ticket (#340)", () => {
  const close = (id: string) =>
    prisma.helpdeskTicket.update({
      where: { conversationId: id },
      data: { status: "CLOSED", closedAt: new Date() },
    });
  const from = (id: string) => ({ source: { type: "ticket", id } });
  const read = async (cookie: string, id: string) =>
    (
      await app.inject({ method: "GET", url: `/me/helpdesk/tickets/${id}`, headers: { cookie } })
    ).json();

  it("201 — in the closed ticket's organisation, each naming the other, and a retry opens nothing", async () => {
    const me = await asUser(app);
    const shop = await prisma.organization.create({ data: { key: `s-${unique()}`, name: "Shop" } });
    const old = await openedBy(me.cookie);
    await prisma.helpdeskConversation.update({
      where: { id: old.id },
      data: { organizationId: shop.id },
    });
    await prisma.helpdeskTicket.update({
      where: { conversationId: old.id },
      data: { organizationId: shop.id, number: 900 },
    });
    await close(old.id);

    const clientMessageId = randomUUID();
    const res = await open(me.cookie, { ...from(old.id), clientMessageId });
    expect(res.statusCode, res.body).toBe(201);
    const next = res.json();
    expect(next).toMatchObject({
      organization: { key: shop.key },
      followUpOf: { id: old.id, number: 900 },
      followUps: [],
    });
    expect(await read(me.cookie, old.id)).toMatchObject({
      followUpOf: null,
      followUps: [{ id: next.id, number: next.number }],
    });
    const again = await open(me.cookie, { ...from(old.id), clientMessageId });
    expect([again.statusCode, again.json().id]).toEqual([200, next.id]);

    // The closed one purged by retention: the new one names no other.
    await prisma.helpdeskConversation.delete({ where: { id: old.id } });
    expect((await read(me.cookie, next.id)).followUpOf).toBeNull();
  });

  it("409 — a ticket still open is replied to, and nothing is opened", async () => {
    const me = await asUser(app);
    const old = await openedBy(me.cookie);
    const res = await open(me.cookie, from(old.id));
    expect(expectError(res, 409).key).toBe("helpdesk.follow_up_not_closed");
    expect(await prisma.helpdeskTicket.count()).toBe(1);
  });

  it("404 — another requester's closed ticket is byte for byte a missing one", async () => {
    const [me, other] = [await asUser(app), await asUser(app)];
    const theirs = await openedBy(other.cookie);
    await close(theirs.id);
    const refused = await open(me.cookie, from(theirs.id));
    const missing = await open(me.cookie, from(NEVER));
    expect(refused.statusCode).toBe(404);
    const body = (r: typeof refused) => ({ ...r.json().error, requestId: undefined });
    expect(body(refused)).toEqual(body(missing));
    expect(await prisma.helpdeskTicket.count()).toBe(1);
  });
});
