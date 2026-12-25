import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, auditOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { CANNED, cannedReply } = await import("../../../helpers/helpdesk-canned.js");

/**
 * Writing a canned reply (#182 C11): one's own with `helpdesk:work`, the
 * organisation's with `helpdesk:configure`, audited only when shared.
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

const post = (headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: CANNED, headers, payload });
const reply = (over: object = {}) => ({
  shortcut: "refund",
  title: "Refund on its way",
  body: { en: "Hi {{requester.name}}, your refund is on its way.", fa: "سلام" },
  ...over,
});

describe("POST /admin/helpdesk/canned-replies — write a canned reply", () => {
  it("S1 201 · round-trip — an agent's own reply, read back in their list; not audited", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const res = await post(agent.headers, reply());
    expect(res.statusCode).toBe(201);
    const made = res.json().cannedReply;
    expect(made).toMatchObject({
      shared: false,
      departmentId: null,
      editable: true,
      shortcut: "refund",
    });
    const row = await prisma.helpdeskCannedReply.findUniqueOrThrow({ where: { id: made.id } });
    expect(row).toMatchObject({
      organizationId: a.id,
      ownerUserId: agent.id,
      createdById: agent.id,
    });
    const back = await app.inject({ method: "GET", url: CANNED, headers: agent.headers });
    expect(back.json().cannedReplies).toEqual([made]);
    expect(await auditOf("helpdesk.canned_reply.created")).toHaveLength(0);
  });

  it("S2 201 · happy — a configurer's shared reply for a team; audited", async () => {
    const a = await organization();
    const t = await team(a.id);
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const res = await post(configurer.headers, reply({ shared: true, departmentId: t.id }));
    expect(res.statusCode).toBe(201);
    expect(res.json().cannedReply).toMatchObject({ shared: true, departmentId: t.id });
    const [entry] = await auditOf("helpdesk.canned_reply.created");
    expect(entry).toMatchObject({
      actorId: configurer.id,
      organizationId: a.id,
      targetId: res.json().cannedReply.id,
      metadata: { shortcut: "refund", departmentId: t.id },
    });
  });

  it("S3 409 · conflict — the caller's shortcut twice, a shared shortcut twice; another operator may reuse it", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:configure"]);
    const colleague = await operator(app, a, ["helpdesk:work"]);
    await post(agent.headers, reply());
    expectError(await post(agent.headers, reply()), 409, "CONFLICT");
    expect((await post(colleague.headers, reply())).statusCode).toBe(201);
    expect((await post(agent.headers, reply({ shared: true }))).statusCode).toBe(201);
    const twice = await post(agent.headers, reply({ shared: true }));
    expect(expectError(twice, 409, "CONFLICT").key).toBe("helpdesk.canned_shortcut_taken");
    expect(await prisma.helpdeskCannedReply.count()).toBe(3);
  });

  it("S4 422 · validation — another organisation's team, a personal reply on a team; nothing written", async () => {
    const a = await organization();
    const theirs = await team((await organization()).id);
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:configure"]);
    const env = expectFieldValidationError(
      await post(agent.headers, reply({ shared: true, departmentId: theirs.id })),
      "departmentId",
    );
    expect(env.key).toBe("helpdesk.department_inactive");
    const own = await team(a.id);
    expect(
      expectFieldValidationError(
        await post(agent.headers, reply({ departmentId: own.id })),
        "departmentId",
      ).key,
    ).toBe("helpdesk.canned_team_needs_shared");
    expect(await prisma.helpdeskCannedReply.count()).toBe(0);
  });

  it("S5 400 · validation — a shortcut out of pattern, an empty body, a locale key out of shape", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectValidationError(await post(agent.headers, reply({ shortcut: "Refund Now" })), "shortcut");
    expect((await post(agent.headers, reply({ body: {} }))).statusCode).toBe(400);
    expect((await post(agent.headers, reply({ body: { English: "x" } }))).statusCode).toBe(400);
    expect((await post(agent.headers, reply({ title: "" }))).statusCode).toBe(400);
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: CANNED, payload: reply() }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S7 403 · forbidden — a shared reply without configure; a personal one without work", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectError(await post(agent.headers, reply({ shared: true })), 403, "FORBIDDEN");
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    expectError(await post(configurer.headers, reply()), 403, "FORBIDDEN");
    expect(await prisma.helpdeskCannedReply.count()).toBe(0);
  });

  it("S8 leakage — a shortcut another organisation uses is free here", async () => {
    const a = await organization();
    const b = await organization();
    await cannedReply(b.id, { shortcut: "refund" });
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    expect((await post(configurer.headers, reply({ shared: true }))).statusCode).toBe(201);
  });
});
