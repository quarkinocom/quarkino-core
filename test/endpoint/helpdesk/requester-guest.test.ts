import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The guest's email is the only place the token goes: read it there. */
const mail = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    mail.notify(...args);
    return Promise.resolve(undefined);
  },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { resetRecipientCounts } = await import("../../helpers/recipient-counts.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { appendMessage } = await import("../../../src/modules/helpdesk/public/index.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { issueGuestLink, revokeGuestLinks, revokeGuestLinksForAddress } =
  await import("../../../src/services/helpdesk/guest/guest-link.service.js");
const { GUEST_TICKETS_SETTING } =
  await import("../../../src/services/helpdesk/guest/guest-ticket.service.js");

/**
 * A guest's ticket (#182 C6): `POST /helpdesk/tickets` and everything under
 * `/helpdesk/guest`. A guest reaches only the conversation their link names; a
 * link that is unknown, revoked or expired is one 401, with one body.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  await setFeature("helpdesk_tickets", true);
  mail.notify.mockClear();
});

const GUEST = "x-helpdesk-guest";
let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

/**
 * One opening, from its own address: the route is rate-limited per IP, and a
 * suite sharing one address would be testing the limiter.
 */
let address = 0;
function openAsGuest(payload: Record<string, unknown> = {}, remoteAddress?: string) {
  address += 1;
  return app.inject({
    method: "POST",
    url: "/helpdesk/tickets",
    remoteAddress: remoteAddress ?? `10.8.${Math.floor(address / 250)}.${address % 250}`,
    payload: {
      name: "Sara",
      email: `sara.${unique()}@example.test`,
      subject: "Where is my parcel",
      body: "It has not arrived.",
      ...payload,
    },
  });
}

/** The token the last email carried, from its link's fragment. */
function lastToken(): string {
  const ctx = mail.notify.mock.calls.at(-1)![1] as { ticketUrl: string };
  const url = new URL(ctx.ticketUrl);
  expect(url.search).toBe("");
  return url.hash.slice(1);
}

async function aGuestTicket(email = `sara.${unique()}@example.test`) {
  const res = await openAsGuest({ email });
  expect(res.statusCode, res.body).toBe(202);
  const token = lastToken();
  const link = await prisma.helpdeskGuestLink.findUniqueOrThrow({
    where: { tokenHash: hashOpaqueToken(token) },
  });
  return { token, conversationId: link.conversationId, email, linkId: link.id };
}

const asGuestWith = (token: string | undefined) => (token ? { [GUEST]: token } : {});

describe("POST /helpdesk/tickets — a guest opens a ticket", () => {
  it("202 — opens a guest's ticket, stores the link hashed, emails the link in its fragment", async () => {
    const email = `sara.${unique()}@example.test`;
    const res = await openAsGuest({ email });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ accepted: true });

    const conversation = await prisma.helpdeskConversation.findFirstOrThrow({
      include: { ticket: true, guestLinks: true },
    });
    expect(conversation).toMatchObject({
      organizationId: ROOT_ORGANIZATION_ID,
      requesterUserId: null,
      requesterEmail: email,
      channel: "portal",
    });
    expect(conversation.ticket?.status).toBe("NEW");
    expect(conversation.guestLinks).toHaveLength(1);

    const [event, ctx, options] = mail.notify.mock.calls[0]!;
    expect(event).toBe("helpdesk.ticket_received");
    expect(options).toMatchObject({ anonymous: { address: email } });
    const token = lastToken();
    expect(token.length).toBeGreaterThan(40);
    // Hashed at rest: the stored row never holds the token.
    expect(conversation.guestLinks[0]!.tokenHash).toBe(hashOpaqueToken(token));
    expect(JSON.stringify(conversation.guestLinks)).not.toContain(token);
    expect((ctx as { ticketUrl: string }).ticketUrl).toContain("/support/t#");
  });

  it("🔒 202 — the email carries the number and the link, not the subject, the body or the name the guest typed (#183 D3 review)", async () => {
    const res = await openAsGuest({
      name: "Dear winner",
      subject: "Claim your prize",
      body: "Visit evil.example",
    });
    expect(res.statusCode, res.body).toBe(202);
    const [, ctx] = mail.notify.mock.calls[0]!;
    const carried = JSON.stringify(ctx);
    expect(carried, "the acknowledgement must carry nothing the guest typed").not.toContain(
      "Claim your prize",
    );
    expect(carried).not.toContain("Dear winner");
    expect(carried).not.toContain("evil.example");
  });

  it("🔒 202 — past five helpdesk emails a day to one address the ticket still opens, with no email and no link (#183 D3 review)", async () => {
    const email = `busy.${unique()}@example.test`;
    for (let i = 0; i < 6; i += 1) {
      const res = await openAsGuest({ email });
      expect(res.statusCode, res.body).toBe(202);
    }
    expect(await prisma.helpdeskTicket.count(), "every request still opens its ticket").toBe(6);
    expect(
      mail.notify.mock.calls.filter(([event]) => event === "helpdesk.ticket_received"),
      "one address must not receive more than five acknowledgements a day",
    ).toHaveLength(5);
    expect(await prisma.helpdeskGuestLink.count()).toBe(5);
  });

  it("202 — the same answer whether or not the address has an account, and no account is linked", async () => {
    const account = await prisma.user.create({ data: { email: `known.${unique()}@example.test` } });
    const known = await openAsGuest({ email: account.email });
    const stranger = await openAsGuest();
    expect(known.statusCode).toBe(202);
    expect(known.body).toBe(stranger.body);
    expect(
      await prisma.helpdeskConversation.count({ where: { requesterUserId: account.id } }),
    ).toBe(0);
  });

  it("202 — a retry with the same key opens and sends nothing more", async () => {
    const key = randomUUID();
    const email = `sara.${unique()}@example.test`;
    await openAsGuest({ email, clientMessageId: key });
    const again = await openAsGuest({ email, clientMessageId: key });
    expect(again.statusCode).toBe(202);
    expect(await prisma.helpdeskConversation.count()).toBe(1);
    expect(mail.notify).toHaveBeenCalledTimes(1);
  });

  it("400 — an address that is not one, or a missing subject", async () => {
    expect((await openAsGuest({ email: "not-an-address" })).statusCode).toBe(400);
    expect((await openAsGuest({ subject: undefined })).statusCode).toBe(400);
    expect(mail.notify).not.toHaveBeenCalled();
  });

  it("403 — an organisation that switched guest tickets off", async () => {
    await prisma.setting.upsert({
      where: { key: GUEST_TICKETS_SETTING },
      create: {
        key: GUEST_TICKETS_SETTING,
        group: "helpdesk",
        label: "Guest tickets",
        type: "BOOLEAN",
        value: false,
      },
      update: { value: false },
    });
    const res = await openAsGuest();
    expectError(res, 403);
    expect(res.json().error.key).toBe("helpdesk.guest_tickets_off");
    expect(await prisma.helpdeskConversation.count()).toBe(0);
  });

  it("404 — the feature switched off", async () => {
    await setFeature("helpdesk_tickets", false);
    expect((await openAsGuest()).statusCode).toBe(404);
  });

  it("429 — the sixth opening from one address in ten minutes", async () => {
    const from = `10.7.${address % 250}.1`;
    for (let i = 0; i < 5; i += 1) expect((await openAsGuest({}, from)).statusCode).toBe(202);
    expectError(await openAsGuest({}, from), 429);
    expect(await prisma.helpdeskConversation.count()).toBe(5);
  });
});

describe("GET /helpdesk/guest/tickets/current — the guest's ticket", () => {
  const current = (token?: string) =>
    app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current",
      headers: asGuestWith(token),
    });

  it("200 — the ticket the link names, with no address in it", async () => {
    const guest = await aGuestTicket();
    const res = await current(guest.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: guest.conversationId, status: "open", lastSeq: 1 });
    expect(res.body).not.toContain(guest.email);
    expectNoPii(res.json());
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("401 — no token, an unknown one, a revoked one and an expired one: one body", async () => {
    const revoked = await aGuestTicket();
    await revokeGuestLinks(ROOT_ORGANIZATION_ID, revoked.conversationId);
    const expired = await aGuestTicket();
    await prisma.helpdeskGuestLink.update({
      where: { id: expired.linkId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const answers = await Promise.all([
      current(undefined),
      current("not-a-token"),
      current(revoked.token),
      current(expired.token),
    ]);
    for (const res of answers) {
      expectError(res, 401);
      expect(res.json().error.key).toBe("helpdesk.guest_link_invalid");
    }
    expect(new Set(answers.map((res) => res.body)).size).toBe(1);
  });

  it("401 — a token in the query string is not read", async () => {
    const guest = await aGuestTicket();
    const res = await app.inject({
      method: "GET",
      url: `/helpdesk/guest/tickets/current?token=${guest.token}`,
    });
    expect([400, 401]).toContain(res.statusCode);
  });

  it("401 — a newer link revokes the older one", async () => {
    const guest = await aGuestTicket();
    await issueGuestLink(guest.conversationId);
    const fresh = lastToken();
    expectError(await current(guest.token), 401);
    expect((await current(fresh)).statusCode).toBe(200);
  });

  it("401 — erasing the address revokes its links (C12's call)", async () => {
    const guest = await aGuestTicket();
    expect(await revokeGuestLinksForAddress(guest.email.toUpperCase())).toBe(1);
    expectError(await current(guest.token), 401);
  });

  it("401 — a conversation that is now an account's is no longer the guest's", async () => {
    const guest = await aGuestTicket();
    const account = await prisma.user.create({ data: { email: `later.${unique()}@example.test` } });
    await prisma.helpdeskConversation.update({
      where: { id: guest.conversationId },
      data: { requesterUserId: account.id },
    });
    expectError(await current(guest.token), 401);
  });
});

describe("GET /helpdesk/guest/tickets/current/messages — the guest's thread", () => {
  it("200 — public messages of their conversation only, never a note, never another's", async () => {
    const mine = await aGuestTicket();
    const theirs = await aGuestTicket();
    const agent = await prisma.user.create({ data: { email: `agent.${unique()}@example.test` } });
    await appendMessage({
      conversationId: mine.conversationId,
      kind: "TEXT",
      visibility: "INTERNAL",
      author: { type: "AGENT", userId: agent.id },
      body: "a note about this guest",
      channel: "panel",
    });
    await appendMessage({
      conversationId: theirs.conversationId,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agent.id },
      body: "a reply to somebody else",
      channel: "panel",
    });
    const res = await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current/messages",
      headers: asGuestWith(mine.token),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(1);
    expect(res.body).not.toContain("a note about");
    expect(res.body).not.toContain("somebody else");
  });

  it("401 — without a live link", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current/messages",
    });
    expectError(res, 401);
  });
});

describe("POST /helpdesk/guest/tickets/current/messages — the guest replies", () => {
  const reply = (token: string | undefined, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/helpdesk/guest/tickets/current/messages",
      headers: asGuestWith(token),
      payload,
    });

  it("201 — appends to their conversation, and a retry is 200 with one row", async () => {
    const guest = await aGuestTicket();
    const key = randomUUID();
    const first = await reply(guest.token, { body: "More", clientMessageId: key });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ seq: 2, author: { type: "requester" } });
    const again = await reply(guest.token, { body: "More", clientMessageId: key });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
    expect(
      await prisma.helpdeskMessage.count({ where: { conversationId: guest.conversationId } }),
    ).toBe(2);
  });

  it("400 — a guest's reply carries no attachments", async () => {
    const guest = await aGuestTicket();
    const res = await reply(guest.token, {
      body: "file",
      clientMessageId: randomUUID(),
      attachmentIds: ["x"],
    });
    expect(res.statusCode).toBe(400);
  });

  it("409 — a closed ticket is read-only", async () => {
    const guest = await aGuestTicket();
    await prisma.helpdeskTicket.update({
      where: { conversationId: guest.conversationId },
      data: { status: "CLOSED", closedAt: new Date() },
    });
    const res = await reply(guest.token, { body: "hi", clientMessageId: randomUUID() });
    expectError(res, 409);
  });

  it("401 — a revoked link writes nothing", async () => {
    const guest = await aGuestTicket();
    await revokeGuestLinks(ROOT_ORGANIZATION_ID, guest.conversationId);
    const res = await reply(guest.token, { body: "hi", clientMessageId: randomUUID() });
    expectError(res, 401);
    expect(
      await prisma.helpdeskMessage.count({ where: { conversationId: guest.conversationId } }),
    ).toBe(1);
  });
});

describe("POST /helpdesk/guest/tickets/current/receipts — the guest's read place", () => {
  it("200 — raises it", async () => {
    const guest = await aGuestTicket();
    const res = await app.inject({
      method: "POST",
      url: "/helpdesk/guest/tickets/current/receipts",
      headers: asGuestWith(guest.token),
      payload: { readSeq: 1 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ readSeq: 1 });
  });

  it("401 — without a live link", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/helpdesk/guest/tickets/current/receipts",
      payload: { readSeq: 1 },
    });
    expectError(res, 401);
  });
});

describe("the guest link's last use", () => {
  it("is recorded when the link is used", async () => {
    const guest = await aGuestTicket();
    await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current",
      headers: asGuestWith(guest.token),
    });
    const link = await prisma.helpdeskGuestLink.findUniqueOrThrow({ where: { id: guest.linkId } });
    expect(link.lastUsedAt).not.toBeNull();
  });
});

describe("POST /helpdesk/tickets — from the closed ticket the guest's link opens (#340)", () => {
  const close = (conversationId: string) =>
    prisma.helpdeskTicket.update({
      where: { conversationId },
      data: { status: "CLOSED", closedAt: new Date() },
    });
  const follow = (token: string | undefined, id: string) => {
    address += 1;
    return app.inject({
      method: "POST",
      url: "/helpdesk/tickets",
      remoteAddress: `10.9.0.${address % 250}`,
      headers: asGuestWith(token),
      payload: {
        name: "Somebody else",
        email: "stranger@example.test",
        subject: "Still broken",
        body: "It broke again.",
        source: { type: "ticket", id },
      },
    });
  };

  it("202 — linked, at the address the link was sent to and not the one typed", async () => {
    const guest = await aGuestTicket();
    await close(guest.conversationId);
    const res = await follow(guest.token, guest.conversationId);
    expect(res.statusCode, res.body).toBe(202);
    const next = await prisma.helpdeskTicket.findFirstOrThrow({
      where: { sourceType: "ticket", sourceId: guest.conversationId },
      include: { conversation: true },
    });
    expect(next.conversation).toMatchObject({ requesterEmail: guest.email, requesterName: "Sara" });
    const view = await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current",
      headers: asGuestWith(guest.token),
    });
    expect(view.json()).toMatchObject({
      kind: "ticket",
      followUps: [{ id: next.conversationId, number: next.number }],
    });
  });

  it("401 without the link, 404 for another ticket's id, 409 while it is open; nothing opens", async () => {
    const guest = await aGuestTicket();
    const other = await aGuestTicket();
    await close(other.conversationId);
    expectError(await follow(undefined, other.conversationId), 401);
    expectError(await follow(guest.token, other.conversationId), 404);
    const open = await follow(guest.token, guest.conversationId);
    expect(expectError(open, 409).key).toBe("helpdesk.follow_up_not_closed");
    expect(await prisma.helpdeskTicket.count()).toBe(2);
  });
});
