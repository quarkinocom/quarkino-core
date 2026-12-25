import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

// An in-memory bucket, on the requester's precedent: a redeemed link reads the bytes.
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    send(command: { __type: string }) {
      if (command.__type === "get") {
        return Promise.resolve({ Body: Readable.from(Buffer.from("%PDF-1.7")), ContentLength: 8 });
      }
      return Promise.resolve({});
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { syncReferenceData } = await import("../../../../src/data/reference/sync.js");
const { appendMessage } = await import("../../../../src/services/helpdesk/core/message.service.js");
const { deskMessage } = await import("../../../../src/services/helpdesk/realtime/events.js");
const { HELPDESK_FILES_GROUP, HELPDESK_MESSAGE_OWNER_TYPE } =
  await import("../../../../src/services/media/attachments/groups.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../../src/services/organization/constants.js");
const { DESK, DESK_MODULES, conversation, operator, organization, rootOperator, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * A conversation's files, for the desk (the desk-files lane): each message the
 * desk reads carries its files as the requester's thread does, and one opens
 * by the kernel's short-lived signed link, minted through the helpdesk's door
 * for an operator who may see the conversation. A note's file opens for the
 * desk; a file not yet scanned or found bad opens for nobody; a file of
 * another conversation, of another organisation, or none at all is one 404.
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
  // The helpdesk's policy is a module's: the reset keeps only the kernel's.
  await syncReferenceData(prisma, { modules: [...DESK_MODULES], only: ["media.upload-policies"] });
});

const NEVER = "clnever00000000000000000";
const ACTION = "authz.cross_organization_read";

const linkOf = (id: string, fileId: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${DESK}/${id}/attachments/${fileId}/link`, headers });

type ScanStatus = "CLEAN" | "PENDING" | "INFECTED" | "FAILED" | "SKIPPED";

/** A message on the conversation: the requester's reply, or an operator's note. */
async function messageOn(
  conversationId: string,
  side: { note: true; agentId: string } | { note: false },
) {
  const { message } = await appendMessage(
    side.note
      ? {
          conversationId,
          kind: "TEXT",
          visibility: "INTERNAL",
          author: { type: "AGENT", userId: side.agentId },
          body: "internal file",
          channel: "panel",
        }
      : {
          conversationId,
          kind: "TEXT",
          visibility: "PUBLIC",
          author: { type: "REQUESTER" },
          body: "see the file",
          channel: "portal",
        },
  );
  return message;
}

/** A file under the helpdesk's own policy, filed under the message: the door decides the rest. */
async function fileOn(
  organizationId: string,
  messageId: string,
  scanStatus: ScanStatus = "CLEAN",
  name = "receipt.pdf",
) {
  const policy = await prisma.uploadPolicy.findUniqueOrThrow({
    where: { key: "helpdesk_attachment" },
  });
  const asset = await prisma.asset.create({
    data: {
      organizationId,
      uploadPolicyId: policy.id,
      kind: "RAW",
      storageKey: `media/hd-${randomUUID()}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 8,
      originalName: name,
      checksum: randomUUID().replace(/-/g, "").padEnd(64, "0"),
      isPrivate: true,
      scanStatus,
    },
  });
  const sortOrder = await prisma.attachment.count({ where: { ownerId: messageId } });
  await prisma.attachment.create({
    data: {
      ownerType: HELPDESK_MESSAGE_OWNER_TYPE,
      group: HELPDESK_FILES_GROUP,
      ownerId: messageId,
      assetId: asset.id,
      sortOrder,
    },
  });
  return asset.id;
}

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  const reply = await messageOn(c.id, { note: false });
  return { a, t, agent, c, reply };
}

describe("GET /admin/helpdesk/conversations/{id}/messages — each message carries its files", () => {
  it("S1 200 · happy — the requester's file and a note's file, in order, with their scan state; an infected one never", async () => {
    const { a, agent, c, reply } = await world();
    const first = await fileOn(a.id, reply.id, "CLEAN", "receipt.pdf");
    const second = await fileOn(a.id, reply.id, "PENDING", "photo.pdf");
    await fileOn(a.id, reply.id, "INFECTED", "bad.pdf");
    const note = await messageOn(c.id, { note: true, agentId: agent.id });
    const noteFile = await fileOn(a.id, note.id);

    const res = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
    const [publicOne, noteOne] = res.json().messages;
    expect(publicOne.attachments).toEqual([
      { id: first, name: "receipt.pdf", size: 8, mime: "application/pdf", state: "available" },
      { id: second, name: "photo.pdf", size: 8, mime: "application/pdf", state: "pending" },
    ]);
    expect(noteOne).toMatchObject({
      visibility: "INTERNAL",
      attachments: [{ id: noteFile, state: "available" }],
    });
  });

  it("S2 200 · write-back — a note the desk edits answers its files; a new reply answers none", async () => {
    const { a, agent, c } = await world();
    const posted = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
      payload: { body: "a note", visibility: "INTERNAL", clientMessageId: randomUUID() },
    });
    expect(posted.statusCode, posted.body).toBe(201);
    expect(posted.json().message.attachments).toEqual([]);
    const noteId = posted.json().message.id as string;
    const file = await fileOn(a.id, noteId);
    const edited = await app.inject({
      method: "PATCH",
      url: `${DESK}/${c.id}/messages/${noteId}`,
      headers: agent.headers,
      payload: { body: "a note, changed" },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().message.attachments).toEqual([
      expect.objectContaining({ id: file, state: "available" }),
    ]);
  });

  it("S3 realtime — the desk's `message` event carries the files as the REST read lists them", async () => {
    const { a, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    await fileOn(a.id, reply.id, "INFECTED");
    const row = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: reply.id } });
    const said = await deskMessage(row);
    expect(said.topic).toContain(c.id);
    expect((said.data as { attachments: unknown[] }).attachments).toEqual([
      { id: file, name: "receipt.pdf", size: 8, mime: "application/pdf", state: "available" },
    ]);
  });
});

describe("GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link — open a file", () => {
  it("S1 200 · happy — a signed link to the requester's file, which opens without a session", async () => {
    const { a, agent, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    const res = await linkOf(c.id, file, agent.headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      url: expect.stringMatching(/^\/media\/private\//),
      expiresAt: expect.any(String),
      expiresInSeconds: expect.any(Number),
      variant: "original",
    });
    const opened = await app.inject({ method: "GET", url: res.json().url });
    expect(opened.statusCode, opened.body).toBe(200);
  });

  it("S2 200 · notes — a note's file opens for the desk (never for the requester: their door filters it)", async () => {
    const { a, agent, c } = await world();
    const note = await messageOn(c.id, { note: true, agentId: agent.id });
    const file = await fileOn(a.id, note.id);
    const res = await linkOf(c.id, file, agent.headers);
    expect(res.statusCode, res.body).toBe(200);
    expect((await app.inject({ method: "GET", url: res.json().url })).statusCode).toBe(200);
  });

  it("S3 404 · scan — a file not yet scanned, found infected, or whose scan failed opens for nobody", async () => {
    const { a, agent, c, reply } = await world();
    for (const status of ["PENDING", "INFECTED", "FAILED"] as const) {
      const file = await fileOn(a.id, reply.id, status);
      expectError(await linkOf(c.id, file, agent.headers), 404, "NOT_FOUND");
      expect((await linkOf(c.id, file, agent.headers)).json().error.key).toBe(
        "media.media_not_found",
      );
    }
  });

  it("S4 404 · notfound — a file of another conversation, and one that does not exist, answer alike", async () => {
    const { a, t, agent, c } = await world();
    const sibling = await conversation(a.id, { departmentId: t.id });
    const siblingFile = await fileOn(a.id, (await messageOn(sibling.id, { note: false })).id);
    const missing = await linkOf(c.id, NEVER, agent.headers);
    expectError(missing, 404, "NOT_FOUND");
    expect(missing.json().error.key).toBe("media.media_not_found");
    const wrong = await linkOf(c.id, siblingFile, agent.headers);
    expect(wrong.statusCode).toBe(404);
    expect(wrong.json()).toEqual(missing.json());
    // The same file opens on its own conversation.
    expect((await linkOf(sibling.id, siblingFile, agent.headers)).statusCode).toBe(200);
  });

  it("S5 404 · ownership — another organisation's conversation is the conversation's 404, and its file opens on none of ours", async () => {
    const { agent, c } = await world();
    const b = await organization();
    const theirs = await conversation(b.id);
    const theirFile = await fileOn(b.id, (await messageOn(theirs.id, { note: false })).id);
    const onTheirs = await linkOf(theirs.id, theirFile, agent.headers);
    expectError(onTheirs, 404, "NOT_FOUND");
    expect(onTheirs.json().error.key).toBe("helpdesk.conversation_not_found");
    expect((await linkOf(c.id, theirFile, agent.headers)).json().error.key).toBe(
      "media.media_not_found",
    );
  });

  it("S6 404 · ownership — another team's conversation in the same organisation is the conversation's 404", async () => {
    const { a, agent } = await world();
    const elsewhere = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const file = await fileOn(a.id, (await messageOn(elsewhere.id, { note: false })).id);
    const res = await linkOf(elsewhere.id, file, agent.headers);
    expect(res.statusCode).toBe(404);
    expect(res.json().error.key).toBe("helpdesk.conversation_not_found");
  });

  it("S7 404 · withdrawn — a link minted before the operator left the team no longer opens", async () => {
    const { a, t, agent, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    const res = await linkOf(c.id, file, agent.headers);
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: res.json().url })).statusCode).toBe(200);
    await prisma.departmentMember.deleteMany({ where: { departmentId: t.id, userId: agent.id } });
    const after = await app.inject({ method: "GET", url: res.json().url });
    expect(after.statusCode).toBe(404);
    expect(after.json().error.key).toBe("media.private_link_invalid");
  });

  it("S8 403 · forbidden — an operator of the organisation without a helpdesk read permission", async () => {
    const { a, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    expectError(await linkOf(c.id, file, configurer.headers), 403, "FORBIDDEN");
  });

  it("S9 401 · unauth — without a session, and with a garbage cookie", async () => {
    const { a, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    expectError(await linkOf(c.id, file, {}), 401);
    expectError(await linkOf(c.id, file, { cookie: "token=garbage" }), 401);
  });

  it("S10 400 · validation — an attachment id past 64 characters", async () => {
    const { agent, c } = await world();
    expectValidationError(await linkOf(c.id, "x".repeat(65), agent.headers), "attachmentId");
  });

  it("S11 200 · audit — another organisation's file, read by an overseer of every organisation, writes one entry", async () => {
    const b = await organization();
    const wide = await rootOperator(app, ["helpdesk:oversee@all_orgs"]);
    const theirs = await conversation(b.id);
    const file = await fileOn(b.id, (await messageOn(theirs.id, { note: false })).id);
    const res = await linkOf(theirs.id, file, wide.headers);
    expect(res.statusCode, res.body).toBe(200);
    expect((await app.inject({ method: "GET", url: res.json().url })).statusCode).toBe(200);
    const rows = await prisma.auditLog.findMany({ where: { action: ACTION } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: wide.id,
      targetType: "helpdesk_conversation",
      targetId: theirs.id,
      metadata: {
        permission: "helpdesk_conversations.view",
        actingOrganizationId: ROOT_ORGANIZATION_ID,
        organizationId: b.id,
        read: "attachment",
      },
    });
  });

  it("S12 200 · audit — a file of the acting organisation's own conversation writes no entry", async () => {
    const { a, agent, c, reply } = await world();
    const file = await fileOn(a.id, reply.id);
    expect((await linkOf(c.id, file, agent.headers)).statusCode).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: ACTION } })).toBe(0);
  });
});
