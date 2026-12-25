import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, auditOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { CANNED, cannedReply } = await import("../../../helpers/helpdesk-canned.js");

/** Changing a canned reply (#182 C11): one's own, or a shared one with configure. */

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

const patch = (id: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "PATCH", url: `${CANNED}/${id}`, headers, payload });

describe("PATCH /admin/helpdesk/canned-replies/{id} — change a canned reply", () => {
  it("S1 200 · round-trip — an agent renames their own; stored; not audited", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id, { ownerUserId: agent.id, shortcut: "old" });
    const res = await patch(r.id, agent.headers, { shortcut: "new", body: { en: "Hi" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().cannedReply).toMatchObject({ shortcut: "new", body: { en: "Hi" } });
    const row = await prisma.helpdeskCannedReply.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ shortcut: "new", ownerUserId: agent.id });
    expect(await auditOf("helpdesk.canned_reply.updated")).toHaveLength(0);
  });

  it("S2 200 · happy — a configurer moves a shared reply onto a team and back; audited each time", async () => {
    const a = await organization();
    const t = await team(a.id);
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const r = await cannedReply(a.id, { shortcut: "org" });
    expect(
      (await patch(r.id, configurer.headers, { departmentId: t.id })).json().cannedReply
        .departmentId,
    ).toBe(t.id);
    expect(
      (await patch(r.id, configurer.headers, { departmentId: null })).json().cannedReply
        .departmentId,
    ).toBe(null);
    const entries = await auditOf("helpdesk.canned_reply.updated");
    expect(entries).toHaveLength(2);
    expect(entries[0]!.metadata).toMatchObject({
      changed: ["departmentId"],
      team: { from: null, to: t.id },
    });
  });

  it("S3 409 · conflict — a shortcut the caller already uses", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    await cannedReply(a.id, { ownerUserId: agent.id, shortcut: "taken" });
    const r = await cannedReply(a.id, { ownerUserId: agent.id, shortcut: "free" });
    expectError(await patch(r.id, agent.headers, { shortcut: "taken" }), 409, "CONFLICT");
  });

  it("S4 404 · notfound — another operator's own, another organisation's, a missing id; nothing changed", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:configure"]);
    const colleague = await operator(app, a, ["helpdesk:work"]);
    const theirs = await cannedReply(a.id, { ownerUserId: colleague.id, shortcut: "theirs" });
    const elsewhere = await cannedReply((await organization()).id, { shortcut: "elsewhere" });
    for (const id of [theirs.id, elsewhere.id, "cm_missing"]) {
      const res = await patch(id, agent.headers, { title: "Mine now" });
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.canned_reply_not_found");
    }
    expect(
      (await prisma.helpdeskCannedReply.findUniqueOrThrow({ where: { id: theirs.id } })).title,
    ).not.toBe("Mine now");
  });

  it("S5 403 · forbidden — an agent sees the organisation's reply and may not change it", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id, { shortcut: "org" });
    expectError(await patch(r.id, agent.headers, { title: "x" }), 403, "FORBIDDEN");
  });

  it("S6 422 · validation — a personal reply put on a team", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id, { ownerUserId: agent.id });
    expect((await patch(r.id, agent.headers, { departmentId: t.id })).statusCode).toBe(422);
  });

  it("S7 400 · validation — an empty patch, a field it does not take", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id, { ownerUserId: agent.id });
    expect((await patch(r.id, agent.headers, {})).statusCode).toBe(400);
    expect((await patch(r.id, agent.headers, { shared: true })).statusCode).toBe(400);
    expectValidationError(await patch(r.id, agent.headers, { shortcut: "A B" }), "shortcut");
  });

  it("S8 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "PATCH", url: `${CANNED}/x`, payload: { title: "x" } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
