import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

// An in-memory bucket: an upload must be stored somewhere, and a link reads it back.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, Buffer>();
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") store.set(key, command.input.Body as Buffer);
      if (command.__type === "get") {
        const body = store.get(key) ?? Buffer.alloc(0);
        return Promise.resolve({ Body: Readable.from(body), ContentLength: body.length });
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
  // Bytes stored already are looked at, never written again.
  class HeadObjectCommand {
    __type = "head";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand };
});

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { asUser } = await import("../../../helpers/actors.js");
const { setFeature } = await import("../../../helpers/features.js");
const { syncReferenceData } = await import("../../../../src/data/reference/sync.js");
const { runAllPurgeJobs } = await import("../../../../src/services/retention/registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../../src/services/organization/constants.js");
const {
  DESK,
  DESK_MODULES,
  auditOf,
  conversation,
  operator,
  organization,
  rootOperator,
  team,
  ticketOn,
} = await import("../../../helpers/helpdesk-desk.js");

/**
 * An operator's own files (#329, D-011 §6.3, §9.1, §9.4): uploaded to one
 * conversation, sent once, by whoever uploaded them, on a reply or a note. The
 * requester opens a reply's file and never a note's; neither side can send what
 * the other uploaded; another organisation's operator reaches none of it.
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
  await setFeature("helpdesk_tickets", true);
});

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);

function multipart(filename: string, contentType: string, bytes: Buffer) {
  const boundary = `----qchd${randomUUID()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

type Headers = Record<string, string>;

function uploadTo(
  url: string,
  headers: Headers,
  name = "guide.pdf",
  type = "application/pdf",
  bytes: Buffer = PDF,
) {
  const part = multipart(name, type, bytes);
  return app.inject({
    method: "POST",
    url,
    headers: { ...headers, ...part.headers },
    payload: part.payload,
  });
}
const upload = (id: string, headers: Headers, name?: string, type?: string, bytes?: Buffer) =>
  uploadTo(`${DESK}/${id}/attachments`, headers, name, type, bytes);

async function uploaded(id: string, headers: Headers): Promise<string> {
  const res = await upload(id, headers);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const post = (id: string, headers: Headers, attachmentIds: string[], over: object = {}) =>
  app.inject({
    method: "POST",
    url: `${DESK}/${id}/messages`,
    headers,
    payload: {
      body: "See the file",
      visibility: "PUBLIC",
      clientMessageId: randomUUID(),
      attachmentIds,
      ...over,
    },
  });

const unusable = (res: Awaited<ReturnType<typeof post>>) =>
  expect(expectFieldValidationError(res, "attachmentIds").details).toMatchObject({
    fieldKeys: { attachmentIds: "helpdesk.attachment_not_usable" },
  });

/** The desk's organisation, a ticket of a signed-in requester, and two agents of its team. */
async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const colleague = await operator(app, a, ["helpdesk:work"], [t]);
  const requester = await asUser(app);
  const c = await conversation(a.id, { departmentId: t.id, requesterUserId: requester.id });
  await ticketOn(c, "OPEN");
  return { a, t, agent, colleague, requester: { cookie: requester.cookie }, c };
}

const messagesOf = (conversationId: string) =>
  prisma.helpdeskMessage.count({ where: { conversationId, kind: "TEXT" } });

describe("POST /admin/helpdesk/conversations/{id}/attachments — a file for one's own reply or note", () => {
  it("S1 201 · round-trip — private, the conversation's organisation's, bound to it and to the operator; sent on a reply, the requester opens it", async () => {
    const { a, agent, requester, c } = await world();
    const res = await upload(c.id, agent.headers);
    expect(res.statusCode, res.body).toBe(201);
    const file = res.json();
    expect(file).toEqual({
      id: expect.any(String),
      name: "guide.pdf",
      size: PDF.length,
      mime: "application/pdf",
      state: expect.stringMatching(/^(available|pending)$/),
    });
    expect(await prisma.asset.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({
      organizationId: a.id,
      isPrivate: true,
      createdById: agent.id,
      uploadIntent: expect.stringMatching(new RegExp(`^helpdesk_message:${c.id}:[0-9a-f-]{36}$`)),
      uploadIntentUsedAt: null,
    });
    // Not sent yet: nobody opens it, the desk included.
    const deskLink = () =>
      app.inject({ url: `${DESK}/${c.id}/attachments/${file.id}/link`, headers: agent.headers });
    const theirLink = () =>
      app.inject({ url: `/me/helpdesk/attachments/${file.id}/link`, headers: requester });
    expectError(await deskLink(), 404, "NOT_FOUND");

    const sent = await post(c.id, agent.headers, [file.id]);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().message.attachments).toEqual([
      expect.objectContaining({ id: file.id, name: "guide.pdf" }),
    ]);
    const [entry] = await auditOf("helpdesk.message.posted");
    expect(entry!.metadata).toMatchObject({ files: 1 });
    expect(JSON.stringify(entry!.metadata)).not.toContain("guide.pdf");

    await prisma.asset.update({ where: { id: file.id }, data: { scanStatus: "CLEAN" } });
    const thread = await app.inject({
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: requester,
    });
    expect(thread.json().items.at(-1).attachments).toEqual([
      expect.objectContaining({ id: file.id, state: "available" }),
    ]);
    const link = await theirLink();
    expect(link.statusCode, link.body).toBe(200);
    expect((await app.inject({ url: link.json().url })).rawPayload.equals(PDF)).toBe(true);
    expect((await deskLink()).statusCode).toBe(200);
  });

  it("S2 201 · pii — on a note: the desk opens it, the requester neither sees nor opens it", async () => {
    const { agent, requester, c } = await world();
    const id = await uploaded(c.id, agent.headers);
    const note = await post(c.id, agent.headers, [id], { visibility: "INTERNAL" });
    expect(note.json().message.attachments).toHaveLength(1);
    await prisma.asset.update({ where: { id }, data: { scanStatus: "CLEAN" } });
    expect(
      (
        await app.inject({
          url: `${DESK}/${c.id}/attachments/${id}/link`,
          headers: agent.headers,
        })
      ).statusCode,
    ).toBe(200);
    expectError(
      await app.inject({ url: `/me/helpdesk/attachments/${id}/link`, headers: requester }),
      404,
      "NOT_FOUND",
    );
    const thread = await app.inject({
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: requester,
    });
    expect(thread.body).not.toContain(id);
  });

  it("S3 200 · idempotent — a retry of the message links its files once, one after the other and at the same moment", async () => {
    const { agent, requester, c } = await world();
    const [first, second, other] = [
      await uploaded(c.id, agent.headers),
      await uploaded(c.id, agent.headers),
      await uploaded(c.id, agent.headers),
    ];
    const clientMessageId = randomUUID();
    const sent = await post(c.id, agent.headers, [second, first], { clientMessageId });
    expect(sent.statusCode, sent.body).toBe(201);
    const ids = (res: typeof sent) =>
      res.json().message.attachments.map((f: { id: string }) => f.id);
    expect(ids(sent)).toEqual([second, first]);
    const again = await post(c.id, agent.headers, [second, first], { clientMessageId });
    expect(again.statusCode, again.body).toBe(200);
    expect(ids(again)).toEqual([second, first]);
    // A retry that names other files answers what was stored, and spends nothing.
    const changed = await post(c.id, agent.headers, [other], { clientMessageId });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(ids(changed)).toEqual([second, first]);
    expect(
      (await prisma.asset.findUniqueOrThrow({ where: { id: other } })).uploadIntentUsedAt,
    ).toBeNull();

    // The requester wrote since: the retry is behind them, and is still a retry.
    const wrote = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: requester,
      payload: { body: "thanks", clientMessageId: randomUUID() },
    });
    expect(wrote.statusCode, wrote.body).toBe(201);
    const late = await post(c.id, agent.headers, [second, first], {
      clientMessageId,
      basedOnSeq: 0,
    });
    expect(late.statusCode, late.body).toBe(200);
    expect(ids(late)).toEqual([second, first]);

    // Both requests are held at the conversation's row, then let go together.
    const raced = randomUUID();
    let both!: Promise<Awaited<ReturnType<typeof post>>[]>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "helpdesk_conversations" WHERE "id" = ${c.id} FOR UPDATE`;
        both = Promise.all([
          post(c.id, agent.headers, [other], { clientMessageId: raced }),
          post(c.id, agent.headers, [other], { clientMessageId: raced }),
        ]);
        await vi.waitFor(
          async () => {
            const [row] = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(row!.n).toBeGreaterThanOrEqual(2);
          },
          { timeout: 5_000, interval: 25 },
        );
      },
      { timeout: 10_000 },
    );
    const answers = await both;
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    for (const answer of answers) expect(ids(answer)).toEqual([other]);
    expect(await prisma.attachment.count({ where: { assetId: other } })).toBe(1);
  });

  it("S4 422 · ownership — a colleague's file, another conversation's, one sent already, an infected one: one refusal, nothing written", async () => {
    const { a, t, agent, colleague, c } = await world();
    const theirs = await uploaded(c.id, colleague.headers);
    const elsewhere = await uploaded(
      (await conversation(a.id, { departmentId: t.id })).id,
      agent.headers,
    );
    const sent = await uploaded(c.id, agent.headers);
    expect((await post(c.id, agent.headers, [sent])).statusCode).toBe(201);
    const infected = await uploaded(c.id, agent.headers);
    await prisma.asset.update({ where: { id: infected }, data: { scanStatus: "INFECTED" } });
    const before = await messagesOf(c.id);
    for (const id of [theirs, elsewhere, sent, infected, "clnever00000000000000000"]) {
      unusable(await post(c.id, agent.headers, [id]));
    }
    // One bad file refuses the message, and the good one is still there to send.
    const good = await uploaded(c.id, agent.headers);
    unusable(await post(c.id, agent.headers, [good, infected]));
    expect(await messagesOf(c.id)).toBe(before);
    expect((await post(c.id, agent.headers, [good])).statusCode).toBe(201);
  });

  it("S5 422 · ownership — neither side sends what the other uploaded: the requester's, a visitor's, the operator's", async () => {
    const { agent, requester, c } = await world();
    const mine = await uploaded(c.id, agent.headers);
    const byRequester = await uploadTo(`/me/helpdesk/tickets/${c.id}/attachments`, requester);
    expect(byRequester.statusCode, byRequester.body).toBe(201);
    unusable(await post(c.id, agent.headers, [byRequester.json().id]));
    // A visitor with no account uploads as nobody.
    const byVisitor = await uploaded(c.id, agent.headers);
    await prisma.asset.update({ where: { id: byVisitor }, data: { createdById: null } });
    unusable(await post(c.id, agent.headers, [byVisitor]));

    const taken = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: requester,
      payload: { body: "mine now", clientMessageId: randomUUID(), attachmentIds: [mine] },
    });
    unusable(taken);
    expect(await prisma.attachment.count()).toBe(0);
  });

  it("S13 201 · ownership — the same guide from two operators, twice from one, and from the requester: each a file of its own", async () => {
    const { agent, colleague, requester, c } = await world();
    const noted = (await upload(c.id, agent.headers, "internal-name.pdf")).json();
    await post(c.id, agent.headers, [noted.id], { visibility: "INTERNAL" });
    const seen = new Set<string>([noted.id]);
    for (const who of [colleague, agent]) {
      const id = await uploaded(c.id, who.headers);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect((await post(c.id, who.headers, [id])).statusCode).toBe(201);
    }
    // The requester has the same bytes: they learn nothing of the note's file.
    const theirs = await uploadTo(`/me/helpdesk/tickets/${c.id}/attachments`, requester, "x.pdf");
    expect(theirs.json()).toMatchObject({ name: "x.pdf" });
    expect(seen.has(theirs.json().id)).toBe(false);
    const sent = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: requester,
      payload: {
        body: "here",
        clientMessageId: randomUUID(),
        attachmentIds: [theirs.json().id],
      },
    });
    expect(sent.statusCode, sent.body).toBe(201);
  });

  it("S14 201 · round-trip — a file uploaded before the upgrade, bound to the conversation alone, is still its uploader's to send", async () => {
    const { a, agent, c } = await world();
    const old = await uploaded(c.id, agent.headers);
    const other = await uploaded(
      (await conversation(a.id, { departmentId: c.departmentId })).id,
      agent.headers,
    );
    await prisma.asset.update({
      where: { id: old },
      data: { uploadIntent: `helpdesk_message:${c.id}` },
    });
    // An id that only begins like this conversation's is another's.
    await prisma.asset.update({
      where: { id: other },
      data: { uploadIntent: `helpdesk_message:${c.id}x` },
    });
    unusable(await post(c.id, agent.headers, [other]));
    expect((await post(c.id, agent.headers, [old])).statusCode).toBe(201);
  });

  it("S6 404 · notfound — another organisation's, another team's, a missing one: nothing stored; a file of one never goes on the other's", async () => {
    const { a, agent, c } = await world();
    const b = await organization();
    const bt = await team(b.id);
    const theirAgent = await operator(app, b, ["helpdesk:work"], [bt]);
    const theirs = await conversation(b.id, { departmentId: bt.id });
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    for (const id of [theirs.id, hidden.id, "cm_missing"]) {
      const res = await upload(id, agent.headers);
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
    }
    expectError(await upload(c.id, theirAgent.headers), 404, "NOT_FOUND");
    expect(await prisma.asset.count()).toBe(0);

    const inB = await uploaded(theirs.id, theirAgent.headers);
    unusable(await post(c.id, agent.headers, [inB]));
    const inA = await uploaded(c.id, agent.headers);
    unusable(await post(theirs.id, theirAgent.headers, [inA]));
    for (const [conversationId, id, who] of [
      [c.id, inB, agent],
      [theirs.id, inA, theirAgent],
    ] as const) {
      expectError(
        await app.inject({
          url: `${DESK}/${conversationId}/attachments/${id}/link`,
          headers: who.headers,
        }),
        404,
        "NOT_FOUND",
      );
    }
  });

  it("S7 201 · audit — an overseer of every organisation uploads into another's: that organisation's file, an intervention in its log", async () => {
    const b = await organization();
    const c = await conversation(b.id);
    const wide = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const id = await uploaded(c.id, wide.headers);
    expect(await prisma.asset.findUniqueOrThrow({ where: { id } })).toMatchObject({
      organizationId: b.id,
      createdById: wide.id,
    });
    const entries = await auditOf("helpdesk.conversation.intervened");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorId: wide.id,
      targetId: c.id,
      organizationId: b.id,
      metadata: { actingOrganizationId: ROOT_ORGANIZATION_ID, what: "attachment" },
    });
    const sent = await post(c.id, wide.headers, [id], { visibility: "INTERNAL" });
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().message.attachments).toHaveLength(1);
  });

  it("S8 no entry — an upload in the operator's own organisation is not an intervention", async () => {
    const { agent, c } = await world();
    await uploaded(c.id, agent.headers);
    expect(await auditOf("helpdesk.conversation.intervened")).toHaveLength(0);
  });

  it("S9 403 · forbidden — oversee alone reads and may not upload", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await upload(c.id, overseer.headers), 403, "FORBIDDEN");
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S10 422, 400 · validation — a type the policy refuses, a file over 10 MB; no file; six files on a message", async () => {
    const { agent, c } = await world();
    const script = await upload(
      c.id,
      agent.headers,
      "run.sh",
      "application/x-sh",
      Buffer.from("#!/bin/sh\n"),
    );
    expect(expectError(script, 422, "MEDIA_UNSUPPORTED").key).toBe("upload.type_not_allowed");
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
    const heavy = await upload(c.id, agent.headers, "big.pdf", "application/pdf", big);
    expectError(heavy, 422, "MEDIA_TOO_LARGE");
    expect(await prisma.asset.count()).toBe(0);
    const empty = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/attachments`,
      headers: { ...agent.headers, "content-type": "multipart/form-data; boundary=x" },
      payload: "--x--\r\n",
    });
    expect(empty.statusCode, empty.body).toBe(400);
    expectValidationError(
      await post(
        c.id,
        agent.headers,
        Array.from({ length: 6 }, (_, i) => `cm_${i}`),
      ),
      "attachmentIds",
    );
    expect(await messagesOf(c.id)).toBe(0);
  });

  it("S11 401 · unauth — no session", async () => {
    expectError(await upload("x", {}), 401, "UNAUTHORIZED");
  });

  it("S12 · retention — one never sent goes with the conversation's purge, as a requester's does", async () => {
    const { agent, c } = await world();
    const unsent = await uploaded(c.id, agent.headers);
    const id = await uploaded(c.id, agent.headers);
    expect((await post(c.id, agent.headers, [id])).statusCode).toBe(201);
    const longAgo = new Date(Date.now() - 800 * 86_400_000);
    await prisma.helpdeskTicket.update({
      where: { conversationId: c.id },
      data: { status: "CLOSED", closedAt: longAgo },
    });
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { isOpen: false, closedAt: longAgo },
    });
    await runAllPurgeJobs();
    expect(await prisma.helpdeskConversation.count({ where: { id: c.id } })).toBe(0);
    expect(await prisma.asset.count({ where: { id: { in: [unsent, id] } } })).toBe(0);
  });
});
