import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { expectPersisted } from "../../../helpers/round-trip.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, auditOf, operator, organization, team, widgetIn } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * A chat widget, changed (#183 D2): each field replaces what was there, the
 * sites and teams held as at the create, switched off and on, a revoked one
 * final, and audited with what changed.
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

const patch = (id: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "PATCH", url: `${WIDGETS}/${id}`, headers, payload: payload as object });

async function world() {
  const a = await organization();
  const admin = await operator(app, a, ["helpdesk:configure"]);
  const w = await widgetIn(a.id, { allowedOrigins: ["https://old.example"] });
  return { a, admin, w };
}

describe("PATCH /admin/helpdesk/widgets/{id} — change a chat widget", () => {
  it("S1 200 · round-trip — the sites, the config and the mode replaced; GET and the row agree; audited", async () => {
    const { a, admin, w } = await world();
    await patch(w.id, admin.headers, { config: { features: { rating: true } } });
    const res = await patch(w.id, admin.headers, {
      allowedOrigins: ["https://New.example"],
      config: { texts: { en: { title: "Hello" } } },
      offlineMode: "queued_chat",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().widget).toMatchObject({
      allowedOrigins: ["https://new.example"],
      // Replaced, not merged: the earlier `features` is gone.
      config: { texts: { en: { title: "Hello" } } },
      offlineMode: "queued_chat",
      key: w.key,
    });
    await expectPersisted(
      "helpdeskWidget",
      { id: w.id },
      { allowedOrigins: ["https://new.example"], offlineMode: "queued_chat" },
    );
    const back = await app.inject({
      method: "GET",
      url: `${WIDGETS}/${w.id}`,
      headers: admin.headers,
    });
    expect(back.json().widget).toEqual(res.json().widget);
    const entries = await auditOf("helpdesk.widget.updated");
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ actorId: admin.id, targetId: w.id, organizationId: a.id });
    expect(entries[1]!.metadata).toMatchObject({
      changes: {
        allowedOrigins: { from: ["https://old.example"], to: ["https://new.example"] },
        offlineMode: { from: "ticket", to: "queued_chat" },
      },
      configChanged: true,
    });
  });

  it("S2 200 · happy — switched off, then on; the same write again is not audited again", async () => {
    const { a, admin, w } = await world();
    const t = await team(a.id);
    expect((await patch(w.id, admin.headers, { isActive: false })).json().widget.state).toBe(
      "inactive",
    );
    expect((await patch(w.id, admin.headers, { isActive: true })).json().widget.state).toBe(
      "active",
    );
    await patch(w.id, admin.headers, { departmentIds: [t.id] });
    await patch(w.id, admin.headers, { departmentIds: [t.id] });
    expect(await auditOf("helpdesk.widget.updated")).toHaveLength(3);
  });

  it("S3 409 · conflict — a revoked widget is final; nothing written", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const w = await widgetIn(a.id, { revokedAt: new Date(), isActive: false });
    const res = await patch(w.id, admin.headers, { isActive: true });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.widget_revoked");
    await expectPersisted("helpdeskWidget", { id: w.id }, { isActive: false });
  });

  it("🔒 S4 422 · validation — a lookalike site and another organisation's team; nothing written", async () => {
    const { admin, w } = await world();
    const theirs = await team((await organization()).id);
    const res = await patch(w.id, admin.headers, {
      allowedOrigins: ["https://shop.example.evil.test", "http://shop.example"],
      departmentIds: [theirs.id],
    });
    const envelope = expectFieldValidationError(res, "allowedOrigins.1");
    expect(envelope.details?.fields).toMatchObject({ "departmentIds.0": expect.any(String) });
    // The lookalike is a real https origin of its own: it is the second entry that is refused.
    expect(envelope.details?.fields?.["allowedOrigins.0"]).toBeUndefined();
    await expectPersisted(
      "helpdeskWidget",
      { id: w.id },
      { allowedOrigins: ["https://old.example"] },
    );
  });

  it("S5 400 · validation — an empty body, an unknown field, a key, a blank name", async () => {
    const { admin, w } = await world();
    expectValidationError(await patch(w.id, admin.headers, {}));
    expect((await patch(w.id, admin.headers, { key: "hw_mine" })).statusCode).toBe(400);
    expect((await patch(w.id, admin.headers, { identityMode: "cookie" })).statusCode).toBe(400);
    const blank = await patch(w.id, admin.headers, { name: "   " });
    expect(expectFieldValidationError(blank, "name").key).toBe("helpdesk.widget_config_invalid");
  });

  it("🔒 S6 404 · notfound — another organisation's widget and a missing one; theirs unchanged", async () => {
    const { admin } = await world();
    const theirs = await widgetIn((await organization()).id, { name: "Theirs" });
    for (const id of [theirs.id, "cm_missing"]) {
      const res = await patch(id, admin.headers, { name: "Mine now" });
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.widget_not_found");
    }
    await expectPersisted("helpdeskWidget", { id: theirs.id }, { name: "Theirs" });
  });

  it("S7 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "PATCH", url: `${WIDGETS}/x`, payload: { nope: 1 } });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S8 403 · forbidden — an agent who works the desk", async () => {
    const { a, w } = await world();
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectError(await patch(w.id, agent.headers, { name: "x" }), 403, "FORBIDDEN");
    expect((await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: w.id } })).name).toBe(
      "Shop chat",
    );
  });
});
