import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { closeSockets, handshakeWs, openWs } = await import("../helpers/realtime.js");
const { issuePrincipalTicket } = await import("../../src/modules/kernel/public/realtime.js");
const { declaredPrincipalType } = await import("../../src/services/realtime/principals.js");
const { resolveVisitor, startVisitor, widgetForPage } =
  await import("../../src/services/helpdesk/chat/visitor-identity.service.js");
const { VISITOR_PRINCIPAL_TYPE, visitorPrincipal } =
  await import("../../src/services/helpdesk/chat/visitor-principal.js");

/**
 * The `helpdesk.visitor` realtime principal (#183 D2, D-011 §5.1, K3): a
 * visitor the widget minted a token connects as itself, not as a user, and
 * the helpdesk tells the layer whether it still stands.
 *
 * Every case is a real handshake against the app with the helpdesk composed,
 * the tickets and seats in Redis. The topics a visitor may then read are the
 * kinds' audiences, D3's and D7's: here the ticket names the visitor's thread,
 * which today's `thread` audience refuses every principal (C9), so what is
 * proved is admission, not reading.
 */

let app: FastifyInstance;
const SITE = "https://shop.example";
let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => {
  await closeSockets();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await setFeature("realtime", true);
});
afterEach(async () => {
  await closeSockets();
});

async function aVisitor() {
  const org = await prisma.organization.create({
    data: { key: `seller-${unique()}`, name: "Seller" },
  });
  const widget = await prisma.helpdeskWidget.create({
    data: { organizationId: org.id, key: `hw_${unique()}`, name: "Chat", allowedOrigins: [SITE] },
  });
  const page = await widgetForPage(widget.key, SITE);
  const started = await startVisitor(page, { ip: `203.0.113.${(n % 250) + 1}` });
  // The route's order (D3): the token first, and the principal only from what it opened.
  const visitor = await resolveVisitor(page, started.token, "192.0.2.10");
  return { org, widget, visitor, topic: `helpdesk.thread:${unique()}` };
}

const ticketOf = async (visitorId: string, topic: string, origin: string | null = SITE) =>
  (await issuePrincipalTicket(visitorPrincipal(visitorId), [topic], { origin })).ticket;
const errorKey = (body: string) => (JSON.parse(body) as { error: { key: string } }).error.key;

describe("the helpdesk.visitor principal (#183 D2)", () => {
  it("is declared by the helpdesk, keyed for it", () => {
    const type = declaredPrincipalType(VISITOR_PRINCIPAL_TYPE);
    expect(type).toMatchObject({ type: "helpdesk.visitor", maxConnections: 3 });
  });

  it("V1 — a visitor that stands is admitted from the page its ticket was issued to", async () => {
    const { visitor, topic } = await aVisitor();
    const answer = await handshakeWs(app, {
      ticket: await ticketOf(visitor.id, topic),
      origin: SITE,
    });
    expect(answer.status).toBe(101);
  });

  it("🔒 V2 — a revoked visitor, a switched-off widget and a suspended seller are refused at spend", async () => {
    const refused = async (
      setup: (v: Awaited<ReturnType<typeof aVisitor>>) => Promise<unknown>,
    ) => {
      const v = await aVisitor();
      const ticket = await ticketOf(v.visitor.id, v.topic);
      await setup(v);
      const answer = await handshakeWs(app, { ticket, origin: SITE });
      expect(answer.status).toBe(401);
      expect(errorKey((answer as { body: string }).body)).toBe("realtime.ticket_invalid");
    };
    await refused((v) =>
      prisma.helpdeskVisitor.update({
        where: { id: v.visitor.id },
        data: { revokedAt: new Date() },
      }),
    );
    await refused((v) =>
      prisma.helpdeskWidget.update({ where: { id: v.widget.id }, data: { isActive: false } }),
    );
    await refused((v) =>
      prisma.organization.update({ where: { id: v.org.id }, data: { status: "SUSPENDED" } }),
    );
  });

  it("🔒 V3 — a principal id no visitor has is refused, as an unknown ticket is", async () => {
    const { topic } = await aVisitor();
    const answer = await handshakeWs(app, {
      ticket: await ticketOf("cm_nobody", topic),
      origin: SITE,
    });
    expect(answer.status).toBe(401);
    expect(errorKey((answer as { body: string }).body)).toBe("realtime.ticket_invalid");
  });

  it("🔒 V4 — an open connection ends at the next recheck once the visitor is revoked", async () => {
    await prisma.setting.upsert({
      where: { key: "realtime_recheck_seconds" },
      update: { value: 1 },
      create: {
        key: "realtime_recheck_seconds",
        group: "realtime",
        label: "recheck",
        type: "NUMBER",
        value: 1,
      },
    });
    const { visitor, topic } = await aVisitor();
    const socket = await openWs(app, { ticket: await ticketOf(visitor.id, topic), origin: SITE });
    await socket.next();
    await prisma.helpdeskVisitor.update({
      where: { id: visitor.id },
      data: { revokedAt: new Date() },
    });
    expect(await socket.nextOf("rt.reauth", 5_000)).toMatchObject({ type: "rt.reauth" });
    await socket.closed(3_000);
  });

  it("🔒 V5 — a visitor holds three connections at once, and another visitor is counted apart", async () => {
    const { visitor, topic } = await aVisitor();
    const open = async (id: string) =>
      (await handshakeWs(app, { ticket: await ticketOf(id, topic), origin: SITE })).status;
    expect([await open(visitor.id), await open(visitor.id), await open(visitor.id)]).toEqual([
      101, 101, 101,
    ]);
    expect(await open(visitor.id)).toBe(429);
    const other = await aVisitor();
    expect(await open(other.visitor.id)).toBe(101);
  });

  it("🔒 V6 — the ticket is good only from the page it was issued to", async () => {
    const { visitor, topic } = await aVisitor();
    const answer = await handshakeWs(app, {
      ticket: await ticketOf(visitor.id, topic),
      origin: "https://shop.example.evil.test",
    });
    expect(answer.status).toBe(403);
  });
});
