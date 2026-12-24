import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../../../src/services/organization/constants.js";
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
  auditOf,
  conversation,
  eventsOf,
  formTicket,
  operator,
  organization,
  rootOperator,
  stored,
  team,
  thread,
} = await import("../../../helpers/helpdesk-desk.js");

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

/**
 * Redaction (#182 C5b, D-011 §4.5): `helpdesk:moderate` takes a message's
 * text away for good. The row and its sequence numbers stay; the act is
 * audited with its reason; nothing gives the text back.
 */

const redact = (id: string, mid: string, headers: Record<string, string>, reason = "abuse") =>
  app.inject({
    method: "POST",
    url: `${DESK}/${id}/messages/${mid}/redact`,
    headers,
    payload: { reason },
  });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const moderator = await operator(app, a, ["helpdesk:work", "helpdesk:moderate"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  await thread(c.id, 3, moderator.id);
  const last = await prisma.helpdeskMessage.findFirstOrThrow({
    where: { conversationId: c.id, seq: 3 },
  });
  return { a, t, moderator, c, last };
}

describe("POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact — take a message's text away", () => {
  it("S1 200 · round-trip — body gone, row and seqs kept, who and when recorded, the preview gone with it", async () => {
    const { moderator, c, last } = await world();
    expect((await stored(c.id)).lastPreview).toBe("public 3");
    const res = await redact(c.id, last.id, moderator.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().message).toMatchObject({
      id: last.id,
      seq: 3,
      publicSeq: last.publicSeq,
      body: null,
      rev: 1,
    });
    const row = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: last.id } });
    expect(row).toMatchObject({ body: null, redactedById: moderator.id, seq: 3 });
    expect(row.redactedAt).not.toBeNull();
    expect((await stored(c.id)).lastPreview).toBeNull();
  });

  it("S2 200 · audit — one entry with the reason and what was redacted, never its text", async () => {
    const { moderator, c, last } = await world();
    await redact(c.id, last.id, moderator.headers, "a phone number");
    const [entry] = await auditOf("helpdesk.message.redacted");
    expect(entry).toMatchObject({
      actorId: moderator.id,
      targetType: "helpdesk_conversation",
      targetId: c.id,
      metadata: { messageId: last.id, seq: 3, reason: "a phone number", authorType: "REQUESTER" },
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain("public 3");
  });

  it("S3 409 · conflict — irreversible: a second redaction is refused and keeps the first's author; the edit gives nothing back", async () => {
    const { a, t, moderator, c } = await world();
    const note = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: c.id, seq: 2 },
    });
    await redact(c.id, note.id, moderator.headers);
    const other = await operator(app, a, ["helpdesk:work", "helpdesk:moderate"], [t]);
    const again = await redact(c.id, note.id, other.headers);
    expect(expectError(again, 409, "CONFLICT").key).toBe("helpdesk.message_not_redactable");
    const edited = await app.inject({
      method: "PATCH",
      url: `${DESK}/${c.id}/messages/${note.id}`,
      headers: moderator.headers,
      payload: { body: "restored" },
    });
    expect(expectError(edited, 409, "CONFLICT").key).toBe("helpdesk.note_not_editable");
    const row = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: note.id } });
    expect(row).toMatchObject({ body: null, redactedById: moderator.id, rev: 1 });
    expect(await auditOf("helpdesk.message.redacted")).toHaveLength(1);
  });

  it("S4 409 · conflict — an event has no text to redact", async () => {
    const { moderator, c } = await world();
    await app.inject({ method: "POST", url: `${DESK}/${c.id}/claim`, headers: moderator.headers });
    const [event] = await eventsOf(c.id, "assignment");
    expect(expectError(await redact(c.id, event!.id, moderator.headers), 409, "CONFLICT").key).toBe(
      "helpdesk.message_not_redactable",
    );
  });

  it("S5 403 · forbidden — `helpdesk:work` alone may not redact", async () => {
    const { a, t, c, last } = await world();
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    expectError(await redact(c.id, last.id, agent.headers), 403, "FORBIDDEN");
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: last.id } })).body,
    ).not.toBeNull();
  });

  it("S6 404 · notfound — another team's, another organisation's; a message of another conversation", async () => {
    const { a, moderator, c, last } = await world();
    const otherTeam = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [otherTeam.id, elsewhere.id]) {
      expectError(await redact(id, last.id, moderator.headers), 404, "NOT_FOUND");
    }
    const mine = await conversation(a.id, { departmentId: c.departmentId });
    const res = await redact(mine.id, last.id, moderator.headers);
    expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.message_not_found");
  });

  it("S7 200 · audit — `oversee@all_orgs` with moderate redacts in another organisation, logged there", async () => {
    const b = await organization();
    const wide = await rootOperator(app, ["helpdesk:moderate", "helpdesk:oversee@all_orgs"]);
    const c = await conversation(b.id);
    await thread(c.id, 1, wide.id);
    const m = await prisma.helpdeskMessage.findFirstOrThrow({ where: { conversationId: c.id } });
    expect((await redact(c.id, m.id, wide.headers)).statusCode).toBe(200);
    const [entry] = await auditOf("helpdesk.message.redacted");
    expect(entry).toMatchObject({
      organizationId: b.id,
      metadata: { actingOrganizationId: ROOT_ORGANIZATION_ID },
    });
  });

  it("S10 200 · pii — a signed-in requester's redacted message answers no account name", async () => {
    const a = await organization();
    const moderator = await operator(app, a, ["helpdesk:oversee", "helpdesk:moderate"]);
    const u = await prisma.user.create({
      data: { email: "u@x.test", firstName: "Global", lastName: "Account" },
    });
    const id = await formTicket(a.id, u.id, "Local");
    const first = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: id, seq: 1 },
    });
    const res = await redact(id, first.id, moderator.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().message).toMatchObject({ authorType: "REQUESTER", author: null });
    expect(res.body).not.toMatch(/Global|Account/);
  });

  it("S8 400 · validation — no reason, an empty one", async () => {
    const { moderator, c, last } = await world();
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages/${last.id}/redact`,
      headers: moderator.headers,
      payload: {},
    });
    expectValidationError(res, "reason");
    expectValidationError(await redact(c.id, last.id, moderator.headers, ""), "reason");
  });

  it("S9 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/messages/y/redact`, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
  });
});
