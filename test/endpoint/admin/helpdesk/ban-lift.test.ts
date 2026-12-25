import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { setFeature } = await import("../../../helpers/features.js");
const { BANS, DESK_MODULES, auditOf, operator } = await import("../../../helpers/helpdesk-desk.js");
const { base, organization, prefix64, visitorOf, widget, widgetCall } =
  await import("../../../helpers/helpdesk-widget.js");
const { resetWidgetCachesForTests } =
  await import("../../../../src/services/helpdesk/chat/widget-page.service.js");

/**
 * Lift a visitor's ban (#183 D9): it refuses nothing from the next request,
 * the audit log keeps the record, and another organisation's operator can
 * neither see nor lift it.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

async function bannedWorld() {
  const org = await organization();
  const w = await widget(org.id);
  const mod = await operator(app, org, ["helpdesk:moderate"]);
  const ip = prefix64()(1);
  const v = await visitorOf(app, w, ip);
  const made = await app.inject({
    method: "POST",
    url: BANS,
    headers: mod.headers,
    payload: {
      visitorId: v.visitorId,
      covers: "address",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  });
  return { org, w, mod, ip, v, ban: made.json().ban as { id: string } };
}

const lift = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "DELETE", url: `${BANS}/${id}`, headers });

describe("DELETE /admin/helpdesk/bans/{id} — lift a visitor's ban", () => {
  it("🔒 S1 204 · round-trip — gone, audited, and the visitor answered again", async () => {
    const { org, w, mod, ip, v, ban } = await bannedWorld();
    const call = () => widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip });
    expect((await call()).statusCode).toBe(401);
    const res = await lift(ban.id, mod.headers);
    expect(res.statusCode).toBe(204);
    expect(await prisma.helpdeskBan.count()).toBe(0);
    const [entry] = await auditOf("helpdesk.visitor.unbanned");
    expect(entry).toMatchObject({
      actorId: mod.id,
      targetId: v.visitorId,
      organizationId: org.id,
      metadata: { banId: ban.id, covers: "address" },
    });
    expect((await call()).statusCode).toBe(200);
  });

  it("🔒 S2 404 · notfound — another organisation's operator cannot lift it, and it keeps refusing", async () => {
    const { w, ip, v, ban } = await bannedWorld();
    const other = await organization();
    const theirs = await operator(app, other, ["helpdesk:moderate"]);
    expect(expectError(await lift(ban.id, theirs.headers), 404, "NOT_FOUND").key).toBe(
      "helpdesk.ban_not_found",
    );
    expect(await prisma.helpdeskBan.count()).toBe(1);
    const call = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip });
    expect(call.statusCode, "a ban another organisation failed to lift must still refuse").toBe(
      401,
    );
    expect(await auditOf("helpdesk.visitor.unbanned")).toHaveLength(0);
  });

  it("S3 404 · notfound — a missing ban, and one already lifted", async () => {
    const { mod, ban } = await bannedWorld();
    expect((await lift(ban.id, mod.headers)).statusCode).toBe(204);
    for (const id of [ban.id, "cm_missing"]) {
      expect(expectError(await lift(id, mod.headers), 404, "NOT_FOUND").key).toBe(
        "helpdesk.ban_not_found",
      );
    }
    expect(await auditOf("helpdesk.visitor.unbanned")).toHaveLength(1);
  });

  it("S4 401 · unauth — no session", async () => {
    expectError(await lift("x", {}), 401, "UNAUTHORIZED");
  });

  it("S5 403 · forbidden — an agent who works the desk", async () => {
    const { org, ban } = await bannedWorld();
    const agent = await operator(app, org, ["helpdesk:work"]);
    expectError(await lift(ban.id, agent.headers), 403, "FORBIDDEN");
    expect(await prisma.helpdeskBan.count()).toBe(1);
  });
});
