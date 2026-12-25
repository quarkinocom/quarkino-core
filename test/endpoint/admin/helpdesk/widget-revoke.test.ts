import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { expectPersisted } from "../../../helpers/round-trip.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, auditOf, operator, organization, widgetIn } =
  await import("../../../helpers/helpdesk-desk.js");
const { widgetForPage } =
  await import("../../../../src/services/helpdesk/chat/visitor-identity.service.js");

/**
 * A chat widget, revoked (#183 D2): switched off and stamped for good, its key
 * refused as an unknown one, the row kept with its visitors, audited once.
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
});

const revoke = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "DELETE", url: `${WIDGETS}/${id}`, headers });

describe("DELETE /admin/helpdesk/widgets/{id} — revoke a chat widget, for good", () => {
  it("S1 200 · round-trip — revoked and off; the row and its visitor stay; its key is now unknown; audited", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const w = await widgetIn(a.id);
    const visitor = await prisma.helpdeskVisitor.create({
      data: { organizationId: a.id, widgetId: w.id, tokenHash: `h-${w.id}` },
    });
    expect((await widgetForPage(w.key, undefined)).id).toBe(w.id);

    const res = await revoke(w.id, admin.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().widget).toMatchObject({ id: w.id, state: "revoked", isActive: false });
    expect(res.json().widget.revokedAt).toEqual(expect.any(String));
    await expectPersisted("helpdeskWidget", { id: w.id }, { isActive: false });
    await expectPersisted("helpdeskVisitor", { id: visitor.id }, { widgetId: w.id });
    await expect(widgetForPage(w.key, undefined)).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "helpdesk.widget_not_found",
    });
    const [entry] = await auditOf("helpdesk.widget.revoked");
    expect(entry).toMatchObject({
      actorId: admin.id,
      targetId: w.id,
      organizationId: a.id,
      metadata: { key: w.key },
    });
  });

  it("S2 200 · conflict — asked again it answers the widget as it stands, and audits once", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const w = await widgetIn(a.id);
    const first = (await revoke(w.id, admin.headers)).json().widget;
    const again = await revoke(w.id, admin.headers);
    expect(again.statusCode).toBe(200);
    expect(again.json().widget.revokedAt).toBe(first.revokedAt);
    expect(await auditOf("helpdesk.widget.revoked")).toHaveLength(1);
  });

  it("🔒 S3 404 · notfound — another organisation's widget and a missing one; theirs still answers", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const theirs = await widgetIn((await organization()).id);
    for (const id of [theirs.id, "cm_missing"]) {
      expect(expectError(await revoke(id, admin.headers), 404, "NOT_FOUND").key).toBe(
        "helpdesk.widget_not_found",
      );
    }
    await expectPersisted("helpdeskWidget", { id: theirs.id }, { revokedAt: null, isActive: true });
  });

  it("S4 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "DELETE", url: `${WIDGETS}/x` }), 401, "UNAUTHORIZED");
  });

  it("S5 403 · forbidden — an agent who works the desk; the widget still answers", async () => {
    const a = await organization();
    const w = await widgetIn(a.id);
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectError(await revoke(w.id, agent.headers), 403, "FORBIDDEN");
    await expectPersisted("helpdeskWidget", { id: w.id }, { revokedAt: null });
  });
});
