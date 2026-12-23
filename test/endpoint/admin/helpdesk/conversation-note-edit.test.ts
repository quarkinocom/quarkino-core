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
const {
  DESK,
  DESK_MODULES,
  TICKETS,
  auditOf,
  clientId,
  conversation,
  eventsOf,
  liveChat,
  operator,
  organization,
  stored,
  team,
  thread,
  ticketOn,
  unroutedToLeads,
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
 * The author changes their own note, within ten minutes (#182 C5b, D-011
 * §4.5). A public message is never edited.
 */

const edit = (id: string, mid: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "PATCH", url: `${DESK}/${id}/messages/${mid}`, headers, payload });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  const note = (
    await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
      payload: { body: "first draft", visibility: "INTERNAL", clientMessageId: clientId() },
    })
  ).json().message as { id: string };
  return { a, t, agent, c, note };
}

/** Move a message's writing time back, as ten minutes passing would. */
const age = (id: string, minutes: number) =>
  prisma.helpdeskMessage.update({
    where: { id },
    data: { createdAt: new Date(Date.now() - minutes * 60_000) },
  });

describe("PATCH /admin/helpdesk/conversations/{id}/messages/{mid} — change one's own note", () => {
  it("S1 200 · round-trip — the body changes, editedAt is set, rev rises; read back and audited", async () => {
    const { agent, c, note } = await world();
    const res = await edit(c.id, note.id, agent.headers, { body: "final" });
    expect(res.statusCode).toBe(200);
    expect(res.json().message).toMatchObject({ id: note.id, body: "final", rev: 1 });
    expect(res.json().message.editedAt).not.toBeNull();
    const listed = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}/messages`, headers: agent.headers })
    ).json();
    expect(listed.messages.find((m: { id: string }) => m.id === note.id).body).toBe("final");
    const [entry] = await auditOf("helpdesk.message.edited");
    expect(entry).toMatchObject({ actorId: agent.id, metadata: { messageId: note.id, rev: 1 } });
  });

  it("S2 200 · round-trip — at nine minutes still the author's to change", async () => {
    const { agent, c, note } = await world();
    await age(note.id, 9);
    expect((await edit(c.id, note.id, agent.headers, { body: "late" })).statusCode).toBe(200);
  });

  it("S3 409 · conflict — past ten minutes: `helpdesk.note_not_editable`, the body kept", async () => {
    const { agent, c, note } = await world();
    await age(note.id, 11);
    const res = await edit(c.id, note.id, agent.headers, { body: "too late" });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.note_not_editable");
    expect((await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: note.id } })).body).toBe(
      "first draft",
    );
  });

  it("S4 409 · conflict — a public reply is never edited, even by its author at once", async () => {
    const { agent, c } = await world();
    const reply = (
      await app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/messages`,
        headers: agent.headers,
        payload: { body: "hello", visibility: "PUBLIC", clientMessageId: clientId() },
      })
    ).json().message as { id: string };
    const res = await edit(c.id, reply.id, agent.headers, { body: "changed" });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.note_not_editable");
  });

  it("S5 403 · ownership — a colleague's note: `helpdesk.not_message_author`", async () => {
    const { a, t, c, note } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    const res = await edit(c.id, note.id, colleague.headers, { body: "mine now" });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.not_message_author");
  });

  it("S6 404 · notfound — a message of another conversation, through one the caller may see", async () => {
    const { a, t, agent, note } = await world();
    const other = await conversation(a.id, { departmentId: t.id });
    const res = await edit(other.id, note.id, agent.headers, { body: "x" });
    expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.message_not_found");
  });

  it("S7 404 · notfound — the note's conversation once out of the caller's scope", async () => {
    const { a, agent, c, note } = await world();
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { departmentId: (await team(a.id)).id },
    });
    const res = await edit(c.id, note.id, agent.headers, { body: "x" });
    expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
  });

  it("S8 400 · validation — an empty body, an unknown field", async () => {
    const { agent, c, note } = await world();
    expectValidationError(await edit(c.id, note.id, agent.headers, { body: "" }), "body");
    expectError(await edit(c.id, note.id, agent.headers, { body: "x", rev: 4 }), 400);
  });

  it("S9 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "PATCH", url: `${DESK}/x/messages/y`, payload: { body: "x" } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
