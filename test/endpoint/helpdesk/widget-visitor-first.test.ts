import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// The count is taken at the binding `widget-call.ts` imports, so it sees every
// call the routes make through it, and nothing inside the identity module.
const counted = vi.hoisted(() => ({ resolveVisitor: 0, widgetForPage: 0 }));
vi.mock(
  "../../../src/services/helpdesk/chat/visitor-identity.service.js",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../../../src/services/helpdesk/chat/visitor-identity.service.js")
      >();
    return {
      ...real,
      resolveVisitor: (...args: Parameters<typeof real.resolveVisitor>) => {
        counted.resolveVisitor += 1;
        return real.resolveVisitor(...args);
      },
      widgetForPage: (...args: Parameters<typeof real.widgetForPage>) => {
        counted.widgetForPage += 1;
        return real.widgetForPage(...args);
      },
    };
  },
);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { BANS, operator } = await import("../../helpers/helpdesk-desk.js");
const { base, openChat, organization, prefix64, refusalOf, visitorOf, widget, widgetCall } =
  await import("../../helpers/helpdesk-widget.js");

/**
 * The widget's visitor routes decide the visitor before the body (#183 D3,
 * D9): in an `onRequest` hook, once per request. A caller with no token, a
 * refused one and a banned visitor are the one 401 whatever body they sent,
 * never the body's validation details; a visitor the token opens still has
 * its body checked; and the handler takes the visitor the hook resolved
 * rather than resolving it again. With no token, an unknown key, a known one
 * and a page off the widget's list are one answer, so the 401 names no widget.
 *
 * "Once" is counted at `widget-call.ts`'s bindings (`widgetForPage`,
 * `resolveVisitor`), on requests that carry no session. An act with a counted
 * session still reads the token a second time inside `linkVisitorOnSignIn`,
 * the link's own check in its transaction (D2); this file does not count that.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

/**
 * Every widget operation the visitor hook guards: each takes the visitor
 * header, read from the published spec, but the start (`POST …/visitors`),
 * which mints a token for a caller with none and is not behind the hook.
 */
const VISITOR_OPERATIONS: { method: "GET" | "POST"; path: string }[] = (() => {
  const spec = JSON.parse(readFileSync("docs/endpoints/openapi.json", "utf8")) as {
    paths: Record<string, Record<string, { parameters?: { in: string; name: string }[] }>>;
  };
  const out: { method: "GET" | "POST"; path: string }[] = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    if (!path.startsWith("/helpdesk/widgets/{key}/") || path.endsWith("/visitors")) continue;
    for (const [method, op] of Object.entries(ops)) {
      const takesVisitor = (op.parameters ?? []).some(
        (p) => p.in === "header" && p.name === "x-helpdesk-visitor",
      );
      if (takesVisitor) out.push({ method: method.toUpperCase() as "GET" | "POST", path });
    }
  }
  return out;
})();

/** The 43-character shape of a token nobody was given. */
const UNKNOWN_TOKEN = "A".repeat(43);
/** A field no route's closed body schema takes. */
const INVALID_BODY = { zzNotAField: 1 };

/** The six routes with a body, each with a body its schema accepts. */
const BODY_ROUTES: { tail: string; conversation: boolean; valid: () => unknown }[] = [
  {
    tail: "/conversations",
    conversation: false,
    valid: () => ({ body: "hello", clientMessageId: randomUUID() }),
  },
  {
    tail: "/messages",
    conversation: true,
    valid: () => ({ body: "hello", clientMessageId: randomUUID() }),
  },
  { tail: "/receipts", conversation: true, valid: () => ({ readSeq: 1 }) },
  { tail: "/typing", conversation: true, valid: () => ({ active: true }) },
  { tail: "/rating", conversation: true, valid: () => ({ up: true }) },
  { tail: "/transcript", conversation: true, valid: () => ({}) },
];

const urlOf = (w: { key: string }, route: { tail: string; conversation: boolean }, id: string) =>
  route.conversation ? `${base(w)}/conversations/${id}${route.tail}` : `${base(w)}${route.tail}`;

async function world() {
  const org = await organization();
  const w = await widget(org.id);
  const ip = prefix64()(1);
  const v = await visitorOf(app, w, ip);
  const chat = await openChat(app, w, { token: v.token, ip });
  return { org, w, ip, v, chat };
}

/** What a refused caller could have written: conversations, messages, ratings and receipts. */
async function written() {
  const [conversations, messages, ratings, receipts] = await Promise.all([
    prisma.helpdeskConversation.count(),
    prisma.helpdeskMessage.count(),
    prisma.helpdeskChatSession.findMany({ select: { ratingUp: true }, orderBy: { id: "asc" } }),
    prisma.helpdeskReadState.findMany({
      select: { readerKey: true, deliveredSeq: true, readSeq: true },
      orderBy: { readerKey: "asc" },
    }),
  ]);
  return { conversations, messages, ratings, receipts };
}

describe("a caller with no visitor token", () => {
  it("🔒 is the one 401 at every route with a body, an invalid body included, with no details", async () => {
    const { w, ip, chat } = await world();
    const unknown = refusalOf(
      await widgetCall(app, "GET", `${base(w)}/conversations`, { token: UNKNOWN_TOKEN, ip }),
    );
    expect(unknown.status).toBe(401);
    const before = await written();
    for (const route of BODY_ROUTES) {
      for (const payload of [INVALID_BODY, route.valid()]) {
        const res = await widgetCall(
          app,
          "POST",
          urlOf(w, route, chat.conversation.id),
          { ip },
          payload,
        );
        expect(
          refusalOf(res),
          `POST …${route.tail} with no token and ${payload === INVALID_BODY ? "an invalid" : "a valid"} body: ${res.statusCode} ${res.body}`,
        ).toEqual(unknown);
      }
    }
    expect(await written(), "a caller with no token must write nothing").toEqual(before);
  });

  it("🔒 is the same 401 at an unknown key, a known one and a page off the list: no widget oracle", async () => {
    expect(VISITOR_OPERATIONS.length, "the spec must list the widget's operations").toBe(13);
    const { w, chat } = await world();
    for (const op of VISITOR_OPERATIONS) {
      const at = (key: string) =>
        op.path
          .replace("{key}", key)
          .replace("/conversations/{id}", `/conversations/${chat.conversation.id}`)
          .replace("/attachments/{id}", "/attachments/cmz0000000000000000000000");
      const ask = async (key: string, origin: string | null) =>
        refusalOf(
          await widgetCall(app, op.method, at(key), { origin, ip: prefix64()(1) }, undefined),
        );
      const known = await ask(w.key, null);
      expect(known.status, `${op.method} ${op.path}: no token at a known widget`).toBe(401);
      expect(known.key).toBe("helpdesk.visitor_token_invalid");
      expect(known.details, `${op.method} ${op.path} leaked details`).toBeUndefined();
      expect(
        await ask("hw_nobodyhasthiskey", null),
        `${op.method} ${op.path}: an unknown key must be answered as a known one`,
      ).toEqual(known);
      expect(
        await ask(w.key, "https://elsewhere.example"),
        `${op.method} ${op.path}: a page off the list must be answered as one on it`,
      ).toEqual(known);
    }
  });
});

describe("a banned visitor", () => {
  it("🔒 gets the same answer with an invalid body as with a valid one: the unknown token's 401", async () => {
    const { org, w, ip, v, chat } = await world();
    const mod = await operator(app, org, ["helpdesk:moderate"]);
    const made = await app.inject({
      method: "POST",
      url: BANS,
      headers: mod.headers,
      payload: { visitorId: v.visitorId },
    });
    expect(made.statusCode, made.body).toBe(201);

    const unknown = refusalOf(
      await widgetCall(app, "GET", `${base(w)}/conversations`, { token: UNKNOWN_TOKEN, ip }),
    );
    expect(unknown.status).toBe(401);
    const before = await written();
    for (const route of BODY_ROUTES) {
      const url = urlOf(w, route, chat.conversation.id);
      const valid = await widgetCall(app, "POST", url, { token: v.token, ip }, route.valid());
      const invalid = await widgetCall(app, "POST", url, { token: v.token, ip }, INVALID_BODY);
      expect(refusalOf(valid), `POST …${route.tail}, valid body`).toEqual(unknown);
      expect(
        refusalOf(invalid),
        `POST …${route.tail}: a banned visitor's invalid body must be answered as its valid one: ${invalid.statusCode} ${invalid.body}`,
      ).toEqual(refusalOf(valid));
    }
    expect(await written(), "a banned visitor must write nothing").toEqual(before);
  });
});

describe("a visitor the token opens", () => {
  it("still has its body checked: an invalid one is the 400, after the visitor", async () => {
    const { w, ip, v, chat } = await world();
    for (const route of BODY_ROUTES) {
      const res = await widgetCall(
        app,
        "POST",
        urlOf(w, route, chat.conversation.id),
        { token: v.token, ip },
        INVALID_BODY,
      );
      expect(res.statusCode, `POST …${route.tail}: ${res.body}`).toBe(400);
    }
  });

  it("is resolved once per request: one widget lookup and one token check, at every route", async () => {
    const { w, ip, v, chat } = await world();
    const id = chat.conversation.id;
    const calls: { method: "GET" | "POST"; url: string; payload?: unknown }[] = [
      { method: "GET", url: `${base(w)}/conversations` },
      { method: "GET", url: `${base(w)}/conversations/${id}` },
      { method: "GET", url: `${base(w)}/conversations/${id}/messages` },
      ...BODY_ROUTES.map((route) => ({
        method: "POST" as const,
        url: urlOf(w, route, id),
        payload: route.valid(),
      })),
      { method: "POST", url: `${base(w)}/conversations/${id}/end`, payload: {} },
      { method: "POST", url: `${base(w)}/realtime-tickets` },
    ];
    for (const call of calls) {
      counted.resolveVisitor = 0;
      counted.widgetForPage = 0;
      const res = await widgetCall(
        app,
        call.method,
        call.url,
        { token: v.token, ip },
        call.payload,
      );
      // Reached the handler, whatever it then answered: not the 401, not a 400.
      expect([401, 400], `${call.method} ${call.url}: ${res.statusCode} ${res.body}`).not.toContain(
        res.statusCode,
      );
      expect(counted.resolveVisitor, `${call.method} ${call.url}: token checks`).toBe(1);
      expect(counted.widgetForPage, `${call.method} ${call.url}: widget lookups`).toBe(1);
    }
  });
});
