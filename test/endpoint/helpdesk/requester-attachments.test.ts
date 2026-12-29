import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// An in-memory bucket, on the `claims.test.ts` precedent: an upload must be stored somewhere.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer }>();
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, { body: command.input.Body as Buffer });
        return Promise.resolve({});
      }
      if (command.__type === "get") {
        const object = store.get(key);
        return Promise.resolve({
          Body: Readable.from(object?.body ?? Buffer.alloc(0)),
          ContentLength: object?.body.length ?? 0,
        });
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
const mail = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    mail.notify(...args);
    return Promise.resolve(undefined);
  },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { resetRecipientCounts } = await import("../../helpers/recipient-counts.js");
const { asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { syncReferenceData } = await import("../../../src/data/reference/sync.js");
const { appendMessage } = await import("../../../src/modules/helpdesk/public/index.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { revokeGuestLinks } =
  await import("../../../src/services/helpdesk/guest/guest-link.service.js");
const { HELPDESK_FILES_GROUP, HELPDESK_MESSAGE_OWNER_TYPE } =
  await import("../../../src/services/media/attachments/groups.js");

/**
 * The files of a requester's ticket (#182 C6): uploaded to one ticket, sent
 * on one reply, and opened only through a short-lived signed link minted
 * through the helpdesk's door. The requester sees their own conversation's
 * PUBLIC files and nothing else; a note's file, another requester's and one
 * that never existed are one 404.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  // The helpdesk's policy is a module's: the reference sync writes its row,
  // and the reset drops every policy but the kernel's six.
  await syncReferenceData(prisma, { modules: "all", only: ["media.upload-policies"] });
  await setFeature("helpdesk_tickets", true);
  mail.notify.mockClear();
});

const NEVER = "clnever00000000000000000";
const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);

function multipart(filename: string, contentType: string, bytes: Buffer) {
  const boundary = `----qchd${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function ticketOf(cookie: string) {
  const res = await app.inject({
    method: "POST",
    url: "/me/helpdesk/tickets",
    headers: { cookie },
    payload: { subject: "Broken", body: "See the file", clientMessageId: randomUUID() },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function upload(
  cookie: string,
  ticketId: string,
  name = "receipt.pdf",
  type = "application/pdf",
  bytes = PDF,
) {
  const part = multipart(name, type, bytes);
  return app.inject({
    method: "POST",
    url: `/me/helpdesk/tickets/${ticketId}/attachments`,
    headers: { cookie, ...part.headers },
    payload: part.payload,
  });
}

async function sendWith(cookie: string, ticketId: string, attachmentIds: string[]) {
  return app.inject({
    method: "POST",
    url: `/me/helpdesk/tickets/${ticketId}/messages`,
    headers: { cookie },
    payload: { body: "here it is", clientMessageId: randomUUID(), attachmentIds },
  });
}

const linkFor = (cookie: string, assetId: string) =>
  app.inject({
    method: "GET",
    url: `/me/helpdesk/attachments/${assetId}/link`,
    headers: { cookie },
  });

/** A file on an operator's note on this conversation: what the requester must never reach. */
async function aNoteFile(conversationId: string) {
  const agent = await prisma.user.create({ data: { email: `agent.${randomUUID()}@example.test` } });
  const { message } = await appendMessage({
    conversationId,
    kind: "TEXT",
    visibility: "INTERNAL",
    author: { type: "AGENT", userId: agent.id },
    body: "internal file",
    channel: "panel",
  });
  // Under the helpdesk's own policy, clean: the door is the only thing that refuses it.
  const policy = await prisma.uploadPolicy.findUniqueOrThrow({
    where: { key: "helpdesk_attachment" },
  });
  const asset = await prisma.asset.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      uploadPolicyId: policy.id,
      kind: "RAW",
      storageKey: `media/note-${randomUUID()}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      originalName: "internal.pdf",
      checksum: randomUUID().replace(/-/g, "").padEnd(64, "0"),
      isPrivate: true,
      scanStatus: "CLEAN",
    },
  });
  await prisma.attachment.create({
    data: {
      ownerType: HELPDESK_MESSAGE_OWNER_TYPE,
      group: HELPDESK_FILES_GROUP,
      ownerId: message.id,
      assetId: asset.id,
      sortOrder: 0,
    },
  });
  return asset.id;
}

describe("POST /me/helpdesk/tickets/{id}/attachments — upload a file", () => {
  it("201 — accepted private under the helpdesk policy, bound to this ticket", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const res = await upload(me.cookie, ticket);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({
      id: expect.any(String),
      name: "receipt.pdf",
      size: PDF.length,
      mime: "application/pdf",
      state: expect.stringMatching(/^(available|pending)$/),
    });
    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: res.json().id },
      include: { uploadPolicy: true },
    });
    expect(asset).toMatchObject({
      isPrivate: true,
      createdById: me.id,
      uploadIntent: expect.stringMatching(new RegExp(`^helpdesk_message:${ticket}:[0-9a-f-]{36}$`)),
      organizationId: ROOT_ORGANIZATION_ID,
    });
    expect(asset.uploadPolicy?.key).toBe("helpdesk_attachment");
  });

  it("415 — a type the policy does not take", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const res = await upload(
      me.cookie,
      ticket,
      "run.sh",
      "application/x-sh",
      Buffer.from("#!/bin/sh"),
    );
    expect([415, 422]).toContain(res.statusCode);
  });

  it("404 — another requester's ticket", async () => {
    const me = await asUser(app);
    const theirs = await ticketOf((await asUser(app)).cookie);
    expectError(await upload(me.cookie, theirs), 404);
  });

  it("401 — without a session", async () => {
    const part = multipart("a.pdf", "application/pdf", PDF);
    const res = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${NEVER}/attachments`,
      headers: part.headers,
      payload: part.payload,
    });
    expectError(res, 401);
  });
});

describe("a file sent on a reply", () => {
  it("is listed on the message, and is spent: a second reply cannot send it again", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const file = (await upload(me.cookie, ticket)).json().id as string;
    const sent = await sendWith(me.cookie, ticket, [file]);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().attachments).toEqual([
      expect.objectContaining({ id: file, name: "receipt.pdf" }),
    ]);
    const again = await sendWith(me.cookie, ticket, [file]);
    expectError(again, 422);
  });

  it("the same file, sent once, is uploaded and sent again: a row of its own each time", async () => {
    const { cookie } = await asUser(app);
    const ticket = await ticketOf(cookie);
    const first = (await upload(cookie, ticket)).json().id as string;
    expect((await sendWith(cookie, ticket, [first])).statusCode).toBe(201);
    const second = (await upload(cookie, ticket, "again.pdf")).json();
    expect(second.id).not.toBe(first);
    expect(second.name).toBe("again.pdf");
    const sent = await sendWith(cookie, ticket, [second.id]);
    expect(sent.statusCode, sent.body).toBe(201);
    // One stored object: it is named by its bytes.
    const rows = await prisma.asset.findMany({ where: { id: { in: [first, second.id] } } });
    expect(new Set(rows.map((row) => row.storageKey)).size).toBe(1);
  });

  it("422 — a file uploaded to another of the caller's tickets", async () => {
    const me = await asUser(app);
    const one = await ticketOf(me.cookie);
    const two = await ticketOf(me.cookie);
    const file = (await upload(me.cookie, one)).json().id as string;
    const res = await sendWith(me.cookie, two, [file]);
    expectError(res, 422);
    expect(res.json().error.details).toBeDefined();
  });

  it("422 — another person's file, even on a ticket they share an organisation with", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const mine = await ticketOf(me.cookie);
    const theirs = await ticketOf(other.cookie);
    const file = (await upload(other.cookie, theirs)).json().id as string;
    expectError(await sendWith(me.cookie, mine, [file]), 422);
  });

  it("an infected file is never listed", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const file = (await upload(me.cookie, ticket)).json().id as string;
    await sendWith(me.cookie, ticket, [file]);
    await prisma.asset.update({ where: { id: file }, data: { scanStatus: "INFECTED" } });
    const thread = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticket}/messages`,
      headers: { cookie: me.cookie },
    });
    expect(thread.body).not.toContain(file);
  });
});

describe("GET /me/helpdesk/attachments/{id}/link — open a file", () => {
  it("200 — a signed link to the caller's own public file, which opens without a session", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const file = (await upload(me.cookie, ticket)).json().id as string;
    await sendWith(me.cookie, ticket, [file]);
    await prisma.asset.update({ where: { id: file }, data: { scanStatus: "CLEAN" } });

    const res = await linkFor(me.cookie, file);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      url: expect.any(String),
      expiresAt: expect.any(String),
      expiresInSeconds: expect.any(Number),
      variant: expect.any(String),
    });
    const opened = await app.inject({ method: "GET", url: res.json().url });
    expect(opened.statusCode, opened.body).toBe(200);
  });

  it("404 — an uploaded file not yet sent on any message", async () => {
    const me = await asUser(app);
    const ticket = await ticketOf(me.cookie);
    const file = (await upload(me.cookie, ticket)).json().id as string;
    expectError(await linkFor(me.cookie, file), 404);
  });

  it("404 — another requester's file, a note's file and a missing one answer alike", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const mine = await ticketOf(me.cookie);
    const theirs = await ticketOf(other.cookie);
    const theirFile = (await upload(other.cookie, theirs)).json().id as string;
    await sendWith(other.cookie, theirs, [theirFile]);
    const noteFile = await aNoteFile(mine);

    const answers = await Promise.all([
      linkFor(me.cookie, theirFile),
      linkFor(me.cookie, noteFile),
      linkFor(me.cookie, NEVER),
    ]);
    for (const res of answers) expectError(res, 404);
    expect(new Set(answers.map((res) => res.body)).size).toBe(1);
  });

  it("401 — without a session", async () => {
    expectError(
      await app.inject({ method: "GET", url: `/me/helpdesk/attachments/${NEVER}/link` }),
      401,
    );
  });
});

describe("GET /helpdesk/guest/attachments/{id}/link — a guest opens a file", () => {
  async function guestWithFile() {
    await app.inject({
      method: "POST",
      url: "/helpdesk/tickets",
      remoteAddress: "10.6.0.1",
      payload: { name: "G", email: `g.${randomUUID()}@example.test`, subject: "s", body: "b" },
    });
    const ctx = mail.notify.mock.calls.at(-1)![1] as { ticketUrl: string };
    const token = new URL(ctx.ticketUrl).hash.slice(1);
    const conversation = await prisma.helpdeskConversation.findFirstOrThrow({
      where: { requesterUserId: null },
      orderBy: { createdAt: "desc" },
    });
    const agent = await prisma.user.create({ data: { email: `a.${randomUUID()}@example.test` } });
    const { message } = await appendMessage({
      conversationId: conversation.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agent.id },
      body: "the instructions",
      channel: "panel",
    });
    const asset = await prisma.asset.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        kind: "RAW",
        storageKey: `media/guide-${randomUUID()}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "guide.pdf",
        checksum: randomUUID().replace(/-/g, "").padEnd(64, "0"),
        isPrivate: true,
        scanStatus: "CLEAN",
      },
    });
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { key: "helpdesk_attachment" },
    });
    await prisma.asset.update({ where: { id: asset.id }, data: { uploadPolicyId: policy.id } });
    await prisma.attachment.create({
      data: {
        ownerType: HELPDESK_MESSAGE_OWNER_TYPE,
        group: HELPDESK_FILES_GROUP,
        ownerId: message.id,
        assetId: asset.id,
        sortOrder: 0,
      },
    });
    return { token, conversationId: conversation.id, assetId: asset.id };
  }
  const guestLink = (token: string | undefined, assetId: string) =>
    app.inject({
      method: "GET",
      url: `/helpdesk/guest/attachments/${assetId}/link`,
      headers: token ? { "x-helpdesk-guest": token } : {},
    });

  it("200 — the file on the guest's own thread; revoking the link closes the file link too", async () => {
    const guest = await guestWithFile();
    const res = await guestLink(guest.token, guest.assetId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await app.inject({ method: "GET", url: res.json().url })).statusCode).toBe(200);

    await revokeGuestLinks(ROOT_ORGANIZATION_ID, guest.conversationId);
    expect((await app.inject({ method: "GET", url: res.json().url })).statusCode).toBe(404);
    expectError(await guestLink(guest.token, guest.assetId), 401);
  });

  it("404 — a file of another guest's thread", async () => {
    const mine = await guestWithFile();
    const theirs = await guestWithFile();
    const res = await guestLink(mine.token, theirs.assetId);
    expectError(res, 404);
    expect(res.body).toBe((await guestLink(mine.token, NEVER)).body);
  });

  it("401 — without a live link", async () => {
    expectError(await guestLink(undefined, NEVER), 401);
  });
});
