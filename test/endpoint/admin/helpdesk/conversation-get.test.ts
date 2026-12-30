import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  conversation,
  operator,
  organization,
  rootOperator,
  team,
  thread,
  ticketOn,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");
const { openMyTicket } =
  await import("../../../../src/services/helpdesk/requester/requester-ticket.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../../src/services/organization/constants.js");
const { openGuestTicket } =
  await import("../../../../src/services/helpdesk/guest/guest-ticket.service.js");
const { asUser } = await import("../../../helpers/actors.js");
const { setFeature } = await import("../../../helpers/features.js");
const { resetWidgetCachesForTests } =
  await import("../../../../src/services/helpdesk/chat/widget-page.service.js");
const { rotateWidgetJwtSecret } =
  await import("../../../../src/services/helpdesk/chat/widget-secret.js");
const { OWN_PAGE, SITE, base, openChat, visitorOf, widget, widgetCall } =
  await import("../../../helpers/helpdesk-widget.js");

/**
 * One conversation (#182 C5a): the conversation, its ticket, its chat session
 * that has not ended, and the requester panel. A conversation the caller may
 * not see answers the same 404 body as one that does not exist.
 */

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
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

/** A site's signed token for its user at a `jwt` widget, HS256 by hand (RFC 7515), as `widget-jwt.test.ts` signs one. */
function siteToken(w: { key: string }, secret: string, claims: Record<string, unknown>) {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sub: "site-user-7",
    aud: w.key,
    iat: now,
    exp: now + 300,
    ...claims,
  })}`;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

/** A site user's arrival at a `jwt` widget, and the chat they open with `preChat`. */
async function siteUserChat(claims: Record<string, unknown>, preChat?: Record<string, string>) {
  const a = await organization();
  const w = await widget(a.id, { identityMode: "jwt" });
  const secret = (await rotateWidgetJwtSecret(a.id, w.id))!;
  const token = siteToken(w, secret, claims);
  const arrived = await widgetCall(app, "POST", `${base(w)}/visitors`, { token }, {});
  expect(arrived.statusCode, arrived.body).toBe(200);
  const opened = await openChat(app, w, { token }, preChat ? { preChat } : {});
  return { a, conversationId: opened.conversation.id, visitorId: arrived.json().visitorId };
}

/**
 * An anonymous visitor's chat at a widget that links a sign-in, opened with
 * `preChat`, and then a message sent signed in from one of the instance's own
 * pages: the act that links the visitor and stamps the chat with the account.
 */
async function linkedAfterSignIn(preChat?: Record<string, string>) {
  const a = await organization();
  const w = await widget(a.id, {
    identityMode: "instance_session",
    allowedOrigins: [SITE, OWN_PAGE],
  });
  const v = await visitorOf(app, w);
  const opened = await openChat(app, w, { token: v.token }, preChat ? { preChat } : {});
  const person = await asUser(app);
  const sent = await widgetCall(
    app,
    "POST",
    `${base(w)}/conversations/${opened.conversation.id}/messages`,
    { token: v.token, origin: OWN_PAGE, cookie: person.cookie },
    { body: "Signed in now", clientMessageId: crypto.randomUUID() },
  );
  expect(sent.statusCode, sent.body).toBe(201);
  const stamped = await prisma.helpdeskConversation.findUniqueOrThrow({
    where: { id: opened.conversation.id },
  });
  expect(stamped.requesterUserId, "the sign-in must have linked the chat").toBe(person.id);
  return { a, conversationId: opened.conversation.id, person };
}

const get = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${DESK}/${id}`, headers });

describe("GET /admin/helpdesk/conversations/{id} — a conversation, its ticket, its chat and its requester", () => {
  it("S1 200 · happy — a ticket with its fields; for the instance's operator, the requester's account behind the snapshot", async () => {
    // A shop of one organisation is the instance: its operators act at the
    // root, and see the account as before (#182 T1).
    const a = { id: ROOT_ORGANIZATION_ID };
    const t = await team(a.id);
    const agent = await rootOperator(app, ["helpdesk:work"]);
    await prisma.departmentMember.create({ data: { departmentId: t.id, userId: agent.id } });
    const requester = await prisma.user.create({
      data: { email: "sara@x.test", firstName: "Sara", lastName: "K" },
    });
    const c = await conversation(a.id, {
      departmentId: t.id,
      requesterUserId: requester.id,
      requesterName: null,
      requesterEmail: null,
    });
    await conversation(a.id, { departmentId: t.id, requesterUserId: requester.id });
    await prisma.helpdeskTicket.create({
      data: {
        conversationId: c.id,
        organizationId: a.id,
        number: 4,
        subject: "Late",
        status: "OPEN",
      },
    });
    await thread(c.id, 2, agent.id);

    const res = await get(c.id, agent.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.conversation).toMatchObject({
      id: c.id,
      lastSeq: 2,
      unread: 2,
      departmentId: t.id,
    });
    expect(body.ticket).toMatchObject({
      number: 4,
      subject: "Late",
      status: "OPEN",
      reopenCount: 0,
    });
    expect(body.session).toBeNull();
    expect(body.requester).toEqual({
      userId: requester.id,
      visitorId: null,
      name: "Sara K",
      email: "sara@x.test",
      phone: null,
      locale: requester.locale,
      identity: "account",
      previousCount: 1,
    });
  });

  it("S9 200 · pii — a marketplace: a seller's operator sees what the customer gave the seller, never their account; the instance's sees the account", async () => {
    const [a, b] = [await organization(), await organization()];
    const sellerA = await operator(app, a, ["helpdesk:oversee", "helpdesk:work"]);
    const instance = await rootOperator(app, ["helpdesk:oversee@all_orgs"]);
    const u = await prisma.user.create({
      data: {
        email: "u@x.test",
        phone: "+989120000001",
        firstName: "Una",
        lastName: "Shared",
        locale: "fa",
      },
    });
    await prisma.membership.create({ data: { userId: u.id, organizationId: b.id } });
    const { ticket } = await openMyTicket(
      { userId: u.id, locale: null },
      { subject: "Where is it?", body: "Hello", clientMessageId: crypto.randomUUID() },
      a.id,
    );

    const seen = await get(ticket.id, sellerA.headers);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().requester).toEqual({
      userId: u.id,
      visitorId: null,
      // The name the customer opened the ticket under, written on it then.
      name: "Una Shared",
      email: null,
      phone: null,
      locale: null,
      identity: "account",
      previousCount: 0,
    });
    expect(JSON.stringify(seen.json())).not.toMatch(/u@x\.test|\+989120000001/);

    // A write that answers with the conversation answers the same panel.
    const tagged = await app.inject({
      method: "PATCH",
      url: `${DESK}/${ticket.id}`,
      headers: { ...sellerA.headers, "if-match": String(seen.json().conversation.version) },
      payload: { tags: ["late"] },
    });
    expect(tagged.statusCode).toBe(200);
    expect(tagged.json().requester).toMatchObject({ email: null, phone: null, locale: null });

    const wide = (await get(ticket.id, instance.headers)).json();
    expect(wide.requester).toMatchObject({
      name: "Una Shared",
      email: "u@x.test",
      phone: "+989120000001",
      locale: "fa",
    });
  });

  it("S10 200 · pii — what the conversation itself holds, a seller's operator sees", async () => {
    const a = await organization();
    const sellerA = await operator(app, a, ["helpdesk:oversee"]);
    const u = await prisma.user.create({
      data: { email: "u2@x.test", phone: "+989120000002", firstName: "Global", locale: "fa" },
    });
    const c = await conversation(a.id, {
      requesterUserId: u.id,
      requesterName: "Local",
      requesterEmail: "given@x.test",
    });
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterPhone: "+989129999999", requesterLocale: "en" },
    });
    const body = (await get(c.id, sellerA.headers)).json();
    expect(body.requester).toMatchObject({
      userId: u.id,
      name: "Local",
      email: "given@x.test",
      phone: "+989129999999",
      locale: "en",
      // Held on the conversation beside an account, and written by nobody's
      // account: what was typed reads as typed.
      identity: "typed",
    });
    expect(JSON.stringify(body)).not.toMatch(/Global|u2@x\.test|\+989120000002/);
  });

  it("S2 200 · happy — a chat: its open session and who serves it, no ticket", async () => {
    const a = await organization();
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    const agent = await operator(app, a, ["helpdesk:work"]);
    const c = await conversation(a.id, { assigneeId: agent.id, channel: "widget" });
    await prisma.helpdeskChatSession.create({
      data: {
        organizationId: a.id,
        conversationId: c.id,
        firstSeq: 1,
        state: "ENDED",
        endedAt: new Date(),
      },
    });
    const open = await prisma.helpdeskChatSession.create({
      data: {
        organizationId: a.id,
        conversationId: c.id,
        firstSeq: 3,
        state: "ACTIVE",
        agentId: agent.id,
      },
    });
    const body = (await get(c.id, lead.headers)).json();
    expect(body.ticket).toBeNull();
    expect(body.session).toMatchObject({
      id: open.id,
      state: "ACTIVE",
      agentId: agent.id,
      agent: { id: agent.id },
      firstSeq: 3,
    });
    expect(Object.keys(body.session.agent).sort()).toEqual(["firstName", "id", "lastName"]);
    expect(body.conversation.assignee).toMatchObject({ id: agent.id });
  });

  it("S3 404 · notfound — no such conversation, and one outside the scope, answer the same body", async () => {
    const [a, b] = [await organization(), await organization()];
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const theirs = await conversation(a.id, { departmentId: other.id });
    const elsewhere = await conversation(b.id);
    const missing = await get("cm_nothing_here", agent.headers);
    expectError(missing, 404, "NOT_FOUND");
    for (const id of [theirs.id, elsewhere.id]) {
      const res = await get(id, agent.headers);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual(missing.json());
    }
  });

  it("S4 404 · ownership — `leads` hides the unrouted from an agent who leads nothing; `@own` sees only its own", async () => {
    const a = await organization();
    const t = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const own = await operator(app, a, ["helpdesk:work@own"], [t]);
    const unrouted = await conversation(a.id);
    const queued = await conversation(a.id, { departmentId: t.id });
    const assigned = await conversation(a.id, { departmentId: t.id, assigneeId: own.id });
    expect((await get(unrouted.id, agent.headers)).statusCode).toBe(404);
    expect((await get(queued.id, agent.headers)).statusCode).toBe(200);
    expect((await get(queued.id, own.headers)).statusCode).toBe(404);
    expect((await get(assigned.id, own.headers)).statusCode).toBe(200);
  });

  it("S5 200 · pii — previousCount counts only what the caller may see", async () => {
    const a = await organization();
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const requester = await prisma.user.create({ data: { email: "p@x.test" } });
    const c = await conversation(a.id, { departmentId: mine.id, requesterUserId: requester.id });
    await conversation(a.id, { departmentId: other.id, requesterUserId: requester.id });
    await conversation((await organization()).id, { requesterUserId: requester.id });
    await conversation(a.id, { departmentId: mine.id }); // somebody else's, visible
    const body = (await get(c.id, agent.headers)).json();
    expect(body.requester.previousCount).toBe(0);
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|twoFactorSecret/);
  });

  it("🔒 S11 200 · pii — `identity: account`: a signed-in requester's ticket names them by their account", async () => {
    const a = await organization();
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    const u = await prisma.user.create({
      data: { email: "acc@x.test", firstName: "Sara", lastName: "Account" },
    });
    const { ticket } = await openMyTicket(
      { userId: u.id, locale: null },
      { subject: "Late", body: "Hello", clientMessageId: crypto.randomUUID() },
      a.id,
    );
    expect((await get(ticket.id, seller.headers)).json().requester).toMatchObject({
      userId: u.id,
      name: "Sara Account",
      email: null,
      identity: "account",
    });
  });

  it("🔒 S12 200 · pii — `identity: typed`: a guest's ticket is what the guest typed", async () => {
    const a = await organization();
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    await openGuestTicket(
      {
        name: "Sara",
        email: "sara@x.test",
        subject: "My order",
        body: "Please send it to me",
        clientMessageId: crypto.randomUUID(),
        locale: null,
      },
      a.id,
    );
    const row = await prisma.helpdeskConversation.findFirstOrThrow({
      where: { organizationId: a.id },
    });
    expect((await get(row.id, seller.headers)).json().requester).toMatchObject({
      userId: null,
      name: "Sara",
      email: "sara@x.test",
      identity: "typed",
    });
  });

  it("🔒 S13 200 · pii — `identity: site`: a site's visitor is named by its site's signed token", async () => {
    const { a, conversationId } = await siteUserChat({
      name: "Sara Site",
      email: "sara@site.example",
    });
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect((await get(conversationId, seller.headers)).json().requester).toMatchObject({
      userId: null,
      name: "Sara Site",
      // The token's address is not shown: a transcript may keep a typed one on
      // the same visitor, so it is not the site's word for certain.
      email: null,
      identity: "site",
    });
  });

  it("🔒 S14 200 · pii — a site's visitor who types at the pre-chat form reads as typed, and the visitor keeps the site's word", async () => {
    const { a, conversationId, visitorId } = await siteUserChat(
      {},
      { name: "Mallory", email: "mallory@x.test" },
    );
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect((await get(conversationId, seller.headers)).json().requester).toMatchObject({
      name: "Mallory",
      email: "mallory@x.test",
      identity: "typed",
    });
    // What was typed stays on the conversation: the visitor's name is the site's only.
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } });
    expect(visitor).toMatchObject({ externalId: "site-user-7", name: null });
  });

  it("🔒 S15 200 · pii — typed at a pre-chat form, then linked by a sign-in: the account is named, the words stay typed", async () => {
    const { a, conversationId, person } = await linkedAfterSignIn({
      name: "Sara",
      email: "sara@x.test",
    });
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect((await get(conversationId, seller.headers)).json().requester).toMatchObject({
      userId: person.id,
      name: "Sara",
      email: "sara@x.test",
      identity: "typed",
    });
  });

  it("S16 200 · pii — linked by a sign-in with nothing typed: the account is all there is", async () => {
    const { a, conversationId, person } = await linkedAfterSignIn();
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect((await get(conversationId, seller.headers)).json().requester).toMatchObject({
      userId: person.id,
      name: null,
      email: null,
      identity: "account",
    });
  });

  it("🔒 S17 200 · a follow-up and its closed ticket name each other, only where the caller sees both (#340)", async () => {
    const a = await organization();
    const [mine, theirs] = [await team(a.id), await team(a.id)];
    const op = await operator(app, a, ["helpdesk:work"], [mine]);
    const old = await conversation(a.id, { departmentId: mine.id });
    const next = await conversation(a.id, { departmentId: mine.id });
    await ticketOn(old, "CLOSED", 5);
    await ticketOn(next, "NEW", 9);
    await prisma.helpdeskTicket.update({
      where: { conversationId: next.id },
      data: { sourceType: "ticket", sourceId: old.id },
    });
    const related = async (id: string) => (await get(id, op.headers)).json().related;
    expect(await related(next.id)).toEqual({
      followUpOf: { conversationId: old.id, number: 5 },
      followUps: [],
    });
    expect(await related(old.id)).toEqual({
      followUpOf: null,
      followUps: [{ conversationId: next.id, number: 9 }],
    });
    // The closed one went to a team the caller is not on: it is not named.
    await prisma.helpdeskConversation.update({
      where: { id: old.id },
      data: { departmentId: theirs.id },
    });
    expect(await related(next.id)).toEqual({ followUpOf: null, followUps: [] });
  });

  /** What the list, the conversation and its panel each call the requester. */
  async function namesOf(id: string, headers: Record<string, string>) {
    const listed = (await app.inject({ method: "GET", url: DESK, headers })).json()
      .conversations as { id: string; requesterName: string | null }[];
    const detail = (await get(id, headers)).json();
    return {
      list: listed.find((row) => row.id === id)!.requesterName,
      conversation: detail.conversation.requesterName,
      panel: detail.requester.name,
    };
  }
  const all = (name: string | null) => ({ list: name, conversation: name, panel: name });

  it("🔴 S18 200 · a site's user has one name: in the list, the conversation, the panel and a canned reply", async () => {
    const { a, conversationId } = await siteUserChat({ name: "Sara Site" });
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect(await namesOf(conversationId, seller.headers)).toEqual(all("Sara Site"));
    const { findFillContext } =
      await import("../../../../src/repositories/helpdesk/canned-reply.repository.js");
    expect(await findFillContext(a.id, conversationId, seller.id)).toMatchObject({
      requesterName: "Sara Site",
    });
    // What the conversation holds is untouched: nobody typed it.
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: conversationId },
    });
    expect(row.requesterName).toBeNull();
  });

  it("🔴 S19 200 · a name typed at the pre-chat form comes before the site's", async () => {
    const { a, conversationId } = await siteUserChat({ name: "Sara Site" }, { name: "Mallory" });
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    expect(await namesOf(conversationId, seller.headers)).toEqual(all("Mallory"));
  });

  it("🔒 S20 200 · pii — a signed-in requester with nothing typed: their account's name for the instance's operator, none for an organisation's", async () => {
    const person = await prisma.user.create({
      data: { email: "acct@x.test", firstName: "Global", lastName: "Name" },
    });
    const none = { requesterUserId: person.id, requesterName: null, requesterEmail: null };
    const root = await rootOperator(app, ["helpdesk:oversee"]);
    const shop = await conversation(ROOT_ORGANIZATION_ID, none);
    expect(await namesOf(shop.id, root.headers)).toEqual(all("Global Name"));

    const a = await organization();
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    const theirs = await conversation(a.id, none);
    expect(await namesOf(theirs.id, seller.headers)).toEqual(all(null));
    const listed = await app.inject({ method: "GET", url: DESK, headers: seller.headers });
    expect(listed.body).not.toMatch(/Global|acct@x\.test/);
  });

  it("S6 400 · validation — an id over its length", async () => {
    const op = await operator(app, await organization(), ["helpdesk:work"]);
    expectValidationError(await get("x".repeat(65), op.headers), "id");
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: `${DESK}/any` }), 401, "UNAUTHORIZED");
  });

  it("S8 403 · forbidden — neither work nor oversee, even on a conversation assigned to them", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await get(c.id, op.headers), 403, "FORBIDDEN");
  });
});
