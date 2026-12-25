import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { resetRecipientCounts } = await import("../../helpers/recipient-counts.js");
const { asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { VISITOR_IDLE_DAYS } =
  await import("../../../src/services/helpdesk/chat/visitor-identity.service.js");
const { VISITOR_LIMITS } = await import("../../../src/services/helpdesk/chat/visitor-limits.js");
const { openWidgetConversation } =
  await import("../../../src/services/helpdesk/chat/widget-conversation.service.js");
const { widgetCall: resolveCall } =
  await import("../../../src/services/helpdesk/chat/widget-call.js");
const { mayReadThread, resetAudienceCachesForTests } =
  await import("../../../src/services/helpdesk/realtime/audiences.js");
const { VISITOR_PRINCIPAL_TYPE } =
  await import("../../../src/services/helpdesk/chat/visitor-principal.js");
const { honouredSession } =
  await import("../../../src/controllers/helpdesk/widget-api.controller.js");
const {
  OWN_PAGE,
  SITE,
  VISITOR,
  address,
  base,
  bearerOf,
  openChat,
  organization,
  visitorOf,
  widget,
  widgetCall,
} = await import("../../helpers/helpdesk-widget.js");

/**
 * The chat widget's security rules (#183 D3, the D2 security review), each
 * proved at the routes a page calls:
 *
 * 1. a linked visitor's token alone opens no account conversation;
 * 2. a session counts only from the instance's own origins, and the widget's
 *    sites get no credentialed CORS answer;
 * 3. the token comes from `X-Helpdesk-Visitor` only;
 * 4. linking happens on an act, never on a page load;
 * 5. a token idle for 90 days opens nothing;
 * 6. one visitor never reads another's thread;
 * 7. the per-visitor and per-address limits;
 * 8. origin is not authentication.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

/** A widget that links a signed-in visitor, on the seller's site and on one of the instance's own pages. */
async function linkingWidget() {
  const org = await organization();
  // Written straight to the table: the admin refuses a plain-http origin, and
  // the instance's own test page is one.
  const w = await widget(org.id, {
    identityMode: "instance_session",
    allowedOrigins: [SITE, OWN_PAGE],
  });
  return { org, w };
}

/**
 * A visitor linked to a signed-in person by opening a chat from one of the
 * instance's own pages, and a second conversation the same token opened
 * before any sign-in (so it names nobody... until the link stamps it).
 */
async function linkedVisitor() {
  const { org, w } = await linkingWidget();
  const v = await visitorOf(app, w);
  const person = await asUser(app);
  const opened = await openChat(app, w, {
    token: v.token,
    origin: OWN_PAGE,
    cookie: person.cookie,
  });
  return { org, w, v, person, accountConversation: opened.conversation.id };
}

describe("rule 1 — a linked visitor's token alone opens no account conversation", () => {
  it("🔒 the account's conversation is listed and read with the session, and with the token alone it is not there", async () => {
    const { w, v, person, accountConversation } = await linkedVisitor();
    const stored = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: accountConversation },
    });
    expect(stored.requesterUserId).toBe(person.id);

    const withSession = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: v.token,
      origin: OWN_PAGE,
      cookie: person.cookie,
    });
    expect(withSession.json().items.map((c: { id: string }) => c.id)).toEqual([
      accountConversation,
    ]);

    const tokenAlone = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
    expect(tokenAlone.statusCode).toBe(200);
    expect(tokenAlone.json()).toMatchObject({ items: [], total: 0 });
  });

  it("🔒 every door of the account's conversation is the one 404 on the token alone", async () => {
    const { w, v, accountConversation: id } = await linkedVisitor();
    const as = { token: v.token };
    const doors = [
      widgetCall(app, "GET", `${base(w)}/conversations/${id}`, as),
      widgetCall(app, "GET", `${base(w)}/conversations/${id}/messages`, as),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/messages`, as, {
        body: "hello",
        clientMessageId: randomUUID(),
      }),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/receipts`, as, { readSeq: 1 }),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/typing`, as, { active: true }),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, as),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/rating`, as, { up: true }),
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/transcript`, as, {
        email: "a@example.test",
      }),
    ];
    const bodies = [];
    for (const res of await Promise.all(doors)) {
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
      bodies.push(res.json().error.message);
    }
    expect(new Set(bodies).size).toBe(1);
    // Nothing was written through any of them.
    const messages = await prisma.helpdeskMessage.count({ where: { conversationId: id } });
    expect(messages).toBe(1);
  });

  it("🔒 on the token alone the page may start a new chat, as a new visitor would, and it names nobody", async () => {
    const { w, v } = await linkedVisitor();
    // The account's chat is still open, and the token alone does not see it: no 409.
    const opened = await openChat(app, w, { token: v.token });
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: opened.conversation.id },
    });
    expect(row.requesterUserId).toBeNull();
  });

  it("🔒 replaying the clientMessageId that opened the account's conversation answers none of it on the token alone", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    const clientMessageId = randomUUID();
    const opened = await openChat(
      app,
      w,
      { token: v.token, origin: OWN_PAGE, cookie: person.cookie },
      { clientMessageId, body: "my account's question" },
    );
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "my account's question",
        clientMessageId,
      },
    );
    expect(res.statusCode, "a replay must not answer the account's conversation").toBe(409);
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.message_id_taken");
    expect(res.body).not.toContain(opened.conversation.id);
    expect(res.body).not.toContain("my account's question");
  });

  it("🔒 the realtime ticket on the token alone never names the account's conversation", async () => {
    const { w, v, accountConversation } = await linkedVisitor();
    const mine = await openChat(app, w, { token: v.token });
    const res = await widgetCall(app, "POST", `${base(w)}/realtime-tickets`, { token: v.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().topics).toEqual([`helpdesk.thread:${mine.conversation.id}`]);
    expect(res.body).not.toContain(accountConversation);
  });
});

describe("rule 1 and rule 6 at the realtime layer — what a visitor principal may follow", () => {
  /** The stream's subject for a connection opened with a visitor's realtime ticket. */
  const principalOf = (id: string, type: string = VISITOR_PRINCIPAL_TYPE) => ({
    userId: null,
    sessionId: null,
    isOperator: false,
    can: () => false,
    principal: { type, id },
  });

  it("🔒 its own conversation naming nobody; never the account's after linking, another visitor's or another principal type's", async () => {
    const { w, v, accountConversation } = await linkedVisitor();
    const own = (await openChat(app, w, { token: v.token })).conversation.id;
    const other = await visitorOf(app, w);
    resetAudienceCachesForTests();
    expect(await mayReadThread(principalOf(v.visitorId), own)).toBe(true);
    expect(
      await mayReadThread(principalOf(v.visitorId), accountConversation),
      "a linked visitor's principal must not follow the account's conversation",
    ).toBe(false);
    expect(await mayReadThread(principalOf(other.visitorId), own)).toBe(false);
    expect(await mayReadThread(principalOf(v.visitorId, "someone.else"), own)).toBe(false);
  });
});

describe("rule 2 — a session counts only from the instance's own origins", () => {
  it("🔒 a session from the widget's site counts for nothing: the account's conversation stays out of reach", async () => {
    const { w, v, person, accountConversation } = await linkedVisitor();
    for (const as of [
      // A cookie a page on the seller's site managed to send (COOKIE_SAMESITE=none)...
      { token: v.token, origin: SITE, cookie: person.cookie },
      // ...and a bearer token a script there holds.
      { token: v.token, origin: SITE, bearer: bearerOf(person.cookie) },
    ]) {
      const list = await widgetCall(app, "GET", `${base(w)}/conversations`, as);
      expect(list.statusCode, list.body).toBe(200);
      expect(list.json().total).toBe(0);
      const one = await widgetCall(
        app,
        "GET",
        `${base(w)}/conversations/${accountConversation}`,
        as,
      );
      expect(expectError(one, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
    }
  });

  it("the same session from no browser page (no Origin) or an instance page counts", async () => {
    const { w, v, person, accountConversation } = await linkedVisitor();
    for (const as of [
      { token: v.token, origin: null, bearer: bearerOf(person.cookie) },
      { token: v.token, origin: OWN_PAGE, cookie: person.cookie },
    ]) {
      const one = await widgetCall(
        app,
        "GET",
        `${base(w)}/conversations/${accountConversation}`,
        as,
      );
      expect(one.statusCode, one.body).toBe(200);
    }
  });

  it("🔒 signing in on the widget's site links nothing when the visitor opens a chat there", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    const opened = await openChat(app, w, {
      token: v.token,
      origin: SITE,
      bearer: bearerOf(person.cookie),
    });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBeNull();
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: opened.conversation.id },
    });
    expect(row.requesterUserId).toBeNull();
  });

  it("🔒 the widget's site is answered with exactly its origin and no credentials; the instance's page with credentials", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const site = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
    expect(site.headers["access-control-allow-origin"]).toBe(SITE);
    expect(site.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(String(site.headers.vary)).toMatch(/origin/i);

    const own = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: v.token,
      origin: OWN_PAGE,
    });
    expect(own.headers["access-control-allow-origin"]).toBe(OWN_PAGE);
    expect(own.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("🔒 a preflight from the widget's site is allowed without credentials, and from any other site refused", async () => {
    const { w } = await linkingWidget();
    const preflight = (origin: string) =>
      app.inject({
        method: "OPTIONS",
        url: `${base(w)}/conversations`,
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": `${VISITOR}, content-type`,
        },
      });
    const allowed = await preflight(SITE);
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe(SITE);
    expect(allowed.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(String(allowed.headers["access-control-allow-headers"]).toLowerCase()).toContain(
      VISITOR,
    );

    const stranger = await preflight("https://evil.example");
    expect(stranger.headers["access-control-allow-origin"]).toBeUndefined();
    expect(stranger.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(stranger.statusCode).toBe(404);
  });

  it("🔒 a revoked widget's site is no longer answered, never with `*`", async () => {
    const { w } = await linkingWidget();
    await prisma.helpdeskWidget.update({ where: { id: w.id }, data: { revokedAt: new Date() } });
    const res = await widgetCall(app, "GET", base(w), {});
    expect(res.statusCode).toBe(404);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("a site on no widget's list keeps the instance's answer on every other route: no CORS header", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: SITE },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("rule 2 — which session the widget's routes honour (`honouredSession`)", () => {
  /** A request as `authenticateOptional` leaves it. */
  const requestOf = (over: { userId?: string; impersonatorId?: string; origin?: string }) =>
    ({
      authUserId: over.userId,
      impersonatorId: over.impersonatorId,
      headers: over.origin === undefined ? {} : { origin: over.origin },
      server: app,
    }) as unknown as Parameters<typeof honouredSession>[0];

  it("🔒 a support visit acting as the customer is never the customer here", () => {
    expect(
      honouredSession(requestOf({ userId: "u1", impersonatorId: "op1", origin: OWN_PAGE })),
      "an impersonated session must not count as the person's",
    ).toBeNull();
    expect(honouredSession(requestOf({ userId: "u1", impersonatorId: "op1" }))).toBeNull();
  });

  it("🔒 the person's own session from the widget's site is not honoured; from an instance page or no page it is", () => {
    expect(honouredSession(requestOf({ userId: "u1", origin: SITE }))).toBeNull();
    expect(honouredSession(requestOf({ userId: "u1", origin: OWN_PAGE }))).toBe("u1");
    expect(honouredSession(requestOf({ userId: "u1" }))).toBe("u1");
    expect(honouredSession(requestOf({ origin: OWN_PAGE }))).toBeNull();
  });
});

describe("rule 3 — the token comes from the header only", () => {
  it("🔒 a token in the query string is refused and opens nothing", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    await openChat(app, w, { token: v.token });
    // With no header, the query's token is never read: the caller has none, the one 401.
    const res = await widgetCall(app, "GET", `${base(w)}/conversations?token=${v.token}`, {});
    expect(
      expectError(res, 401, "UNAUTHORIZED").key,
      "a token in the query string must never be read",
    ).toBe("helpdesk.visitor_token_invalid");
    expect(res.body).not.toContain("conversation");
    // Beside a header that opens the visitor, the field is refused by the closed schema.
    const beside = await widgetCall(app, "GET", `${base(w)}/conversations?token=${v.token}`, {
      token: v.token,
    });
    expect(beside.statusCode, "a `token` field is never allowed in the query").toBe(400);
    const noHeader = await widgetCall(app, "GET", `${base(w)}/conversations`, {});
    expect(expectError(noHeader, 401, "UNAUTHORIZED").key).toBe("helpdesk.visitor_token_invalid");
  });

  it("🔒 a token in a body is refused and resumes nobody", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const resume = await widgetCall(app, "POST", `${base(w)}/visitors`, {}, { token: v.token });
    expect(resume.statusCode, "a token in the body must never resume a visitor").toBe(400);
    expect(resume.body).not.toContain(v.visitorId);
    const send = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      {},
      {
        body: "hi",
        clientMessageId: randomUUID(),
        token: v.token,
      },
    );
    // With no header the body is never read: the one 401, decided before it.
    expect(
      expectError(send, 401, "UNAUTHORIZED").key,
      "a token in the body must never open a conversation",
    ).toBe("helpdesk.visitor_token_invalid");
    expect(await prisma.helpdeskConversation.count()).toBe(0);
    // Beside a header that opens the visitor, the field is refused by the closed schema.
    const beside = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      { body: "hi", clientMessageId: randomUUID(), token: v.token },
    );
    expect(beside.statusCode, "a `token` field is never allowed in a body").toBe(400);
    expect(await prisma.helpdeskConversation.count()).toBe(0);
  });

  it("the header resumes the same visitor without answering the token again", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const res = await widgetCall(app, "POST", `${base(w)}/visitors`, { token: v.token }, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ visitorId: v.visitorId });
  });
});

describe("rule 4 — linking happens on an act, never on a page load", () => {
  it("🔒 reading the widget, starting the visitor and reading the list, signed in, link nothing", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    expect((await widgetCall(app, "GET", base(w), as)).statusCode).toBe(200);
    expect((await widgetCall(app, "POST", `${base(w)}/visitors`, as, {})).statusCode).toBe(200);
    expect((await widgetCall(app, "GET", `${base(w)}/conversations`, as)).statusCode).toBe(200);
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBeNull();
  });

  it("opening a chat signed in links the visitor and stamps its earlier conversation and what it wrote", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const before = await openChat(app, w, { token: v.token });
    await widgetCall(app, "POST", `${base(w)}/conversations/${before.conversation.id}/end`, {
      token: v.token,
    });
    const person = await asUser(app);
    await openChat(app, w, { token: v.token, origin: OWN_PAGE, cookie: person.cookie });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBe(person.id);
    const earlier = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: before.conversation.id },
    });
    expect(earlier.requesterUserId).toBe(person.id);
    const written = await prisma.helpdeskMessage.findMany({
      where: { authorVisitorId: v.visitorId, authorType: "REQUESTER" },
    });
    expect(written.every((m) => m.authorUserId === person.id)).toBe(true);
  });

  it("sending a message signed in links the visitor", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const opened = await openChat(app, w, { token: v.token });
    const person = await asUser(app);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${opened.conversation.id}/messages`,
      { token: v.token, origin: OWN_PAGE, cookie: person.cookie },
      { body: "signed in now", clientMessageId: randomUUID() },
    );
    expect(res.statusCode, res.body).toBe(201);
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBe(person.id);
  });

  it("an anonymous widget links nobody, whoever is signed in", async () => {
    const org = await organization();
    const w = await widget(org.id, { allowedOrigins: [SITE, OWN_PAGE] });
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    await openChat(app, w, { token: v.token, origin: OWN_PAGE, cookie: person.cookie });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBeNull();
  });
});

describe(`rule 5 — a token idle for more than ${VISITOR_IDLE_DAYS} days opens nothing`, () => {
  it("🔒 the same single 401, and presenting it again does not bring it back", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    await prisma.helpdeskVisitor.update({
      where: { id: v.visitorId },
      data: { lastSeenAt: new Date(Date.now() - (VISITOR_IDLE_DAYS + 1) * 86_400_000) },
    });
    const unknown = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: "A".repeat(43),
    });
    for (let i = 0; i < 2; i += 1) {
      const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
      expect(res.statusCode, "a token idle past the window must open nothing").toBe(401);
      expect(expectError(res, 401, "UNAUTHORIZED").key).toBe("helpdesk.visitor_token_invalid");
      expect(res.json().error).toEqual(unknown.json().error);
    }
    const resume = await widgetCall(app, "POST", `${base(w)}/visitors`, { token: v.token }, {});
    expect(resume.statusCode).toBe(401);
  });

  it("the window is ninety days: changing it is a decision, not a refactor", () => {
    expect(VISITOR_IDLE_DAYS).toBe(90);
  });

  it("a token seen within the window still opens its visitor, and is seen again", async () => {
    const { w } = await linkingWidget();
    const v = await visitorOf(app, w);
    const old = new Date(Date.now() - (VISITOR_IDLE_DAYS - 1) * 86_400_000);
    await prisma.helpdeskVisitor.update({ where: { id: v.visitorId }, data: { lastSeenAt: old } });
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
    expect(res.statusCode).toBe(200);
    const row = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(row.lastSeenAt.getTime()).toBeGreaterThan(old.getTime());
  });
});

describe("rule 6 — one visitor never reads another's thread", () => {
  it("🔒 two visitors of one widget: B's token opens nothing of A's, at every door", async () => {
    const org = await organization();
    const w = await widget(org.id);
    const a = await visitorOf(app, w);
    const b = await visitorOf(app, w);
    const id = (await openChat(app, w, { token: a.token })).conversation.id;
    const as = { token: b.token };
    for (const res of [
      await widgetCall(app, "GET", `${base(w)}/conversations/${id}`, as),
      await widgetCall(app, "GET", `${base(w)}/conversations/${id}/messages`, as),
      await widgetCall(app, "POST", `${base(w)}/conversations/${id}/messages`, as, {
        body: "x",
        clientMessageId: randomUUID(),
      }),
      await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, as),
    ]) {
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
    }
    expect((await widgetCall(app, "GET", `${base(w)}/conversations`, as)).json().total).toBe(0);
  });

  it("🔒 visitor B replaying A's clientMessageId answers none of A's conversation", async () => {
    const w = await widget((await organization()).id);
    const a = await visitorOf(app, w);
    const b = await visitorOf(app, w);
    const clientMessageId = randomUUID();
    const opened = await openChat(
      app,
      w,
      { token: a.token },
      { clientMessageId, body: "A's secret" },
    );
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: b.token },
      {
        body: "anything",
        clientMessageId,
      },
    );
    expect(res.statusCode, "a replay must not answer another visitor's conversation").toBe(409);
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.message_id_taken");
    expect(res.body).not.toContain(opened.conversation.id);
    expect(res.body).not.toContain("A's secret");
  });

  it("🔒 a visitor of widget X presenting its token at widget Y of the same organisation is the one 401", async () => {
    const org = await organization();
    const x = await widget(org.id);
    const y = await widget(org.id);
    const v = await visitorOf(app, x);
    const id = (await openChat(app, x, { token: v.token })).conversation.id;
    for (const res of [
      await widgetCall(app, "GET", `${base(y)}/conversations`, { token: v.token }),
      await widgetCall(app, "GET", `${base(y)}/conversations/${id}`, { token: v.token }),
    ]) {
      expect(expectError(res, 401, "UNAUTHORIZED").key).toBe("helpdesk.visitor_token_invalid");
    }
  });

  it("🔒 another organisation's widget: the same token is the one 401 there too", async () => {
    const x = await widget((await organization()).id);
    const y = await widget((await organization()).id);
    const v = await visitorOf(app, x);
    const res = await widgetCall(app, "GET", `${base(y)}/conversations`, { token: v.token });
    expect(res.statusCode).toBe(401);
  });

  it("🔒 one visitor opening two chats at once: one opens, the other is told the first is open", async () => {
    const org = await organization();
    const w = await widget(org.id);
    const v = await visitorOf(app, w);
    const call = await resolveCall({
      key: w.key,
      origin: SITE,
      token: v.token,
      ip: address(),
      sessionUserId: null,
    });
    // Both are past every read before either holds the visitor's row.
    let arrived = 0;
    let release!: () => void;
    const together = new Promise<void>((resolve) => (release = resolve));
    const beforeLock = async () => {
      arrived += 1;
      if (arrived === 2) release();
      await together;
    };
    const results = await Promise.allSettled(
      [0, 1].map(() =>
        openWidgetConversation(
          call,
          { body: "hello", clientMessageId: randomUUID() },
          { beforeLock },
        ),
      ),
    );
    const opened = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(opened).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason.messageKey).toBe(
      "helpdesk.chat_already_open",
    );
    expect(await prisma.helpdeskChatSession.count({ where: { organizationId: org.id } })).toBe(1);
  });
});

describe("rule 7 — the limits", () => {
  it(`🔒 a visitor's message past ${VISITOR_LIMITS.message.visitor} in a minute is 429`, async () => {
    const w = await widget((await organization()).id);
    const v = await visitorOf(app, w);
    const id = (await openChat(app, w, { token: v.token })).conversation.id;
    const send = () =>
      widgetCall(
        app,
        "POST",
        `${base(w)}/conversations/${id}/messages`,
        { token: v.token },
        {
          body: "again",
          clientMessageId: randomUUID(),
        },
      );
    for (let i = 0; i < VISITOR_LIMITS.message.visitor; i += 1) {
      expect((await send()).statusCode).toBe(201);
    }
    const over = await send();
    expect(expectError(over, 429, "RATE_LIMITED").key).toBe("helpdesk.rate_limited");
    expect(over.headers["retry-after"]).toBeDefined();
  });

  it(`🔒 one address gets at most ${VISITOR_LIMITS.conversation.address} conversations an hour, however many visitors it mints`, async () => {
    const w = await widget((await organization()).id);
    const ip = address();
    let last = null;
    for (let i = 0; i <= VISITOR_LIMITS.conversation.address; i += 1) {
      // A fresh visitor each time (from other addresses: D2's start limit is not this test's).
      const v = await visitorOf(app, w);
      last = await widgetCall(
        app,
        "POST",
        `${base(w)}/conversations`,
        { token: v.token, ip },
        {
          body: "hello",
          clientMessageId: randomUUID(),
        },
      );
      if (i < VISITOR_LIMITS.conversation.address) expect(last.statusCode, last.body).toBe(201);
    }
    expect(expectError(last!, 429, "RATE_LIMITED").key).toBe("helpdesk.rate_limited");
  });

  it(`🔒 a visitor's conversation past ${VISITOR_LIMITS.conversation.visitor} in an hour is 429`, async () => {
    const w = await widget((await organization()).id);
    const v = await visitorOf(app, w);
    let last = null;
    for (let i = 0; i <= VISITOR_LIMITS.conversation.visitor; i += 1) {
      last = await widgetCall(
        app,
        "POST",
        `${base(w)}/conversations`,
        { token: v.token },
        {
          body: "hello",
          clientMessageId: randomUUID(),
        },
      );
      if (i < VISITOR_LIMITS.conversation.visitor) {
        expect(last.statusCode, last.body).toBe(201);
        await widgetCall(
          app,
          "POST",
          `${base(w)}/conversations/${last.json().conversation.id}/end`,
          {
            token: v.token,
          },
        );
      }
    }
    expect(expectError(last!, 429, "RATE_LIMITED").key).toBe("helpdesk.rate_limited");
  });
});

describe("rule 8 — origin is not authentication", () => {
  it("an absent Origin passes the widget's origin check: the widget and the visitor's start answer", async () => {
    const w = await widget((await organization()).id);
    expect((await widgetCall(app, "GET", base(w), { origin: null })).statusCode).toBe(200);
    const res = await widgetCall(app, "POST", `${base(w)}/visitors`, { origin: null }, {});
    expect(res.statusCode).toBe(201);
  });

  it("🔒 an allowed Origin with no token opens nothing; an unknown one is 403", async () => {
    const w = await widget((await organization()).id);
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { origin: SITE });
    expect(expectError(res, 401, "UNAUTHORIZED").key).toBe("helpdesk.visitor_token_invalid");
    const other = await widgetCall(app, "GET", base(w), { origin: "https://evil.example" });
    expect(expectError(other, 403, "FORBIDDEN").key).toBe("helpdesk.origin_not_allowed");
  });

  it("🔒 an instance Origin with no session opens no account conversation", async () => {
    const { w, v, accountConversation } = await linkedVisitor();
    const res = await widgetCall(app, "GET", `${base(w)}/conversations/${accountConversation}`, {
      token: v.token,
      origin: OWN_PAGE,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("the feature", () => {
  it("off, every widget route answers as an unknown route", async () => {
    const w = await widget((await organization()).id);
    await setFeature("helpdesk_chat", false);
    const res = await widgetCall(app, "GET", base(w), {});
    expect(res.statusCode).toBe(404);
    expect((await widgetCall(app, "POST", `${base(w)}/visitors`, {}, {})).statusCode).toBe(404);
  });
});
