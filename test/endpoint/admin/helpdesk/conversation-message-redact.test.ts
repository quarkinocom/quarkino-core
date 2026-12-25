import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../../../src/services/organization/constants.js";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// An in-memory bucket that remembers what it was told to delete: a redeemed
// link reads the bytes, and a redaction's file removal reaches the bucket.
const bucket = vi.hoisted(() => ({ deleted: [] as string[] }));
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      if (command.__type === "get") {
        return Promise.resolve({ Body: Readable.from(Buffer.from("%PDF-1.7")), ContentLength: 8 });
      }
      if (command.__type === "delete") bucket.deleted.push(command.input.Key as string);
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
// The guest's link arrives by email: the token is read off the notification.
const mail = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    mail.notify(...args);
    return Promise.resolve(undefined);
  },
}));

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { expectUnnamedMediaDeletion } = await import("../../../helpers/assets.js");
const { asUser } = await import("../../../helpers/actors.js");
const { setFeature } = await import("../../../helpers/features.js");
const { resetRecipientCounts } = await import("../../../helpers/recipient-counts.js");
const { syncReferenceData } = await import("../../../../src/data/reference/sync.js");
const { appendMessage } = await import("../../../../src/services/helpdesk/core/message.service.js");
const { recordVerdict } = await import("../../../../src/services/media/scan/scan.service.js");
const { resetWidgetCachesForTests } =
  await import("../../../../src/services/helpdesk/chat/widget-page.service.js");
const { HELPDESK_FILES_GROUP, HELPDESK_MESSAGE_OWNER_TYPE } =
  await import("../../../../src/services/media/attachments/groups.js");
const widgets = await import("../../../helpers/helpdesk-widget.js");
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
  await resetRecipientCounts();
  await resetDatabase();
  // The helpdesk's upload policy is a module's: the reset keeps only the kernel's.
  await syncReferenceData(prisma, { modules: [...DESK_MODULES], only: ["media.upload-policies"] });
  bucket.deleted.length = 0;
  mail.notify.mockClear();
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

// ---------------------------------------------------------------------------
// A redaction takes the message's files with it (D-011 §4.5)
// ---------------------------------------------------------------------------

type ScanStatus = "CLEAN" | "PENDING" | "INFECTED" | "FAILED" | "SKIPPED";

/** A file under the helpdesk's own policy, filed under the message: the door decides the rest. */
async function fileOn(
  organizationId: string,
  messageId: string,
  { scanStatus = "CLEAN", name = "card.pdf" }: { scanStatus?: ScanStatus; name?: string } = {},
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
  await fileAgain(asset.id, messageId);
  return asset;
}

/** The same asset filed under one more message. */
async function fileAgain(assetId: string, messageId: string) {
  const sortOrder = await prisma.attachment.count({ where: { ownerId: messageId } });
  await prisma.attachment.create({
    data: {
      ownerType: HELPDESK_MESSAGE_OWNER_TYPE,
      group: HELPDESK_FILES_GROUP,
      ownerId: messageId,
      assetId,
      sortOrder,
    },
  });
}

const fromRequester = async (conversationId: string, body = "my card, front and back") =>
  (
    await appendMessage({
      conversationId,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER" },
      body,
      channel: "portal",
    })
  ).message;

const deskLink = (id: string, fileId: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${DESK}/${id}/attachments/${fileId}/link`, headers });
const open = (url: string) => app.inject({ method: "GET", url });

/** A link that opened before the redaction answers as one that was never valid. */
async function expectClosed(url: string) {
  const after = await open(url);
  expect(after.statusCode, "a link minted before the redaction still opens the file").toBe(404);
  expect(after.json().error.key).toBe("media.private_link_invalid");
}

/** A new link to a redacted message's file is the 404 of a file that does not exist. */
function expectNoFile(res: { statusCode: number; json: () => { error: { key: string } } }) {
  expect(res.statusCode, "a new link to a redacted message's file was minted").toBe(404);
  expect(res.json().error.key).toBe("media.media_not_found");
}

/** The instance's own moderator, who reaches every organisation's conversation. */
const wideModerator = () => rootOperator(app, ["helpdesk:moderate", "helpdesk:oversee@all_orgs"]);

describe("POST …/messages/{mid}/redact — the message's files go with its text", () => {
  it("S11 200 · round-trip — the desk: the file leaves the list, the link it held closes, a new one is refused; the asset and its bytes go", async () => {
    const { a, t, moderator, c } = await world();
    const message = await fromRequester(c.id);
    const file = await fileOn(a.id, message.id);
    const minted = await deskLink(c.id, file.id, moderator.headers);
    expect(minted.statusCode, minted.body).toBe(200);
    expect((await open(minted.json().url)).statusCode).toBe(200);

    const res = await redact(c.id, message.id, moderator.headers, "a card photo");
    expect(res.statusCode, res.body).toBe(200);
    expect(
      res.json().message,
      "the redaction answers the message with its files on it",
    ).toMatchObject({
      body: null,
      redactedAt: expect.any(String),
      attachments: [],
    });

    const listed = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: moderator.headers,
    });
    const row = (listed.json().messages as { id: string; attachments: unknown[] }[]).find(
      (m) => m.id === message.id,
    );
    expect(row?.attachments, "the desk still lists the redacted message's file").toEqual([]);
    await expectClosed(minted.json().url);
    expectNoFile(await deskLink(c.id, file.id, moderator.headers));
    // Another operator of the team, who never minted a link, is refused too.
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    expect((await deskLink(c.id, file.id, colleague.headers)).statusCode).toBe(404);

    expect(await prisma.attachment.count({ where: { ownerId: message.id } })).toBe(0);
    expect(
      await prisma.asset.findUnique({ where: { id: file.id } }),
      "the unshared asset outlived the redaction",
    ).toBeNull();
    expect(bucket.deleted, "the unshared file's bytes were not deleted").toContain(file.storageKey);
  });

  it("S12 200 · ownership — the requester (/me): the file leaves their thread and their link closes", async () => {
    await setFeature("helpdesk_tickets", true);
    const me = await asUser(app);
    const opened = await app.inject({
      method: "POST",
      url: "/me/helpdesk/tickets",
      headers: { cookie: me.cookie },
      payload: { subject: "My card", body: "front and back", clientMessageId: randomUUID() },
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const ticketId = opened.json().id as string;
    const first = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: ticketId, seq: 1 },
    });
    const file = await fileOn(ROOT_ORGANIZATION_ID, first.id);
    const minted = await app.inject({
      method: "GET",
      url: `/me/helpdesk/attachments/${file.id}/link`,
      headers: { cookie: me.cookie },
    });
    expect(minted.statusCode, minted.body).toBe(200);
    expect((await open(minted.json().url)).statusCode).toBe(200);

    const wide = await wideModerator();
    expect((await redact(ticketId, first.id, wide.headers)).statusCode).toBe(200);

    const thread = await app.inject({
      method: "GET",
      url: `/me/helpdesk/tickets/${ticketId}/messages`,
      headers: { cookie: me.cookie },
    });
    expect(
      thread.json().items[0],
      "the requester's thread still lists the redacted message's file",
    ).toMatchObject({ id: first.id, body: null, attachments: [] });
    await expectClosed(minted.json().url);
    const again = await app.inject({
      method: "GET",
      url: `/me/helpdesk/attachments/${file.id}/link`,
      headers: { cookie: me.cookie },
    });
    expectNoFile(again);
  });

  it("S13 200 · ownership — a guest's link: the file leaves the thread and its link closes", async () => {
    await setFeature("helpdesk_tickets", true);
    await app.inject({
      method: "POST",
      url: "/helpdesk/tickets",
      remoteAddress: "10.6.0.1",
      payload: { name: "G", email: `g.${randomUUID()}@example.test`, subject: "s", body: "b" },
    });
    const ctx = mail.notify.mock.calls.at(-1)![1] as { ticketUrl: string };
    const guest = { "x-helpdesk-guest": new URL(ctx.ticketUrl).hash.slice(1) };
    const c = await prisma.helpdeskConversation.findFirstOrThrow({
      where: { requesterUserId: null },
    });
    const first = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: c.id, seq: 1 },
    });
    const file = await fileOn(ROOT_ORGANIZATION_ID, first.id);
    const minted = await app.inject({
      method: "GET",
      url: `/helpdesk/guest/attachments/${file.id}/link`,
      headers: guest,
    });
    expect(minted.statusCode, minted.body).toBe(200);
    expect((await open(minted.json().url)).statusCode).toBe(200);

    const wide = await wideModerator();
    expect((await redact(c.id, first.id, wide.headers)).statusCode).toBe(200);

    const thread = await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current/messages",
      headers: guest,
    });
    expect(
      thread.json().items[0],
      "the requester's thread still lists the redacted message's file",
    ).toMatchObject({ id: first.id, body: null, attachments: [] });
    await expectClosed(minted.json().url);
    const again = await app.inject({
      method: "GET",
      url: `/helpdesk/guest/attachments/${file.id}/link`,
      headers: guest,
    });
    expectNoFile(again);
  });

  it("S14 200 · ownership — a widget visitor: the file leaves their chat and their link closes", async () => {
    await setFeature("helpdesk_chat", true);
    resetWidgetCachesForTests();
    const org = await widgets.organization();
    const w = await widgets.widget(org.id);
    const v = await widgets.visitorOf(app, w);
    const chat = await widgets.openChat(app, w, { token: v.token });
    const messageId = chat.message.id;
    const file = await fileOn(org.id, messageId);
    const linkPath = `${widgets.base(w)}/attachments/${file.id}/link`;
    const minted = await widgets.widgetCall(app, "GET", linkPath, { token: v.token });
    expect(minted.statusCode, minted.body).toBe(200);
    expect((await open(minted.json().url)).statusCode).toBe(200);

    const wide = await wideModerator();
    expect((await redact(chat.conversation.id, messageId, wide.headers)).statusCode).toBe(200);

    const thread = await widgets.widgetCall(
      app,
      "GET",
      `${widgets.base(w)}/conversations/${chat.conversation.id}/messages`,
      { token: v.token },
    );
    expect(thread.statusCode, thread.body).toBe(200);
    const row = (thread.json().items as { id: string }[]).find((m) => m.id === messageId);
    expect(row, "the visitor's chat still lists the redacted message's file").toMatchObject({
      body: null,
      attachments: [],
    });
    await expectClosed(minted.json().url);
    expectNoFile(await widgets.widgetCall(app, "GET", linkPath, { token: v.token }));
  });

  it("S15 200 · round-trip — a file still waiting for its scan goes too, and a verdict that arrives later brings nothing back", async () => {
    const { a, moderator, c } = await world();
    const message = await fromRequester(c.id);
    const file = await fileOn(a.id, message.id, { scanStatus: "PENDING" });
    expect((await redact(c.id, message.id, moderator.headers)).statusCode).toBe(200);
    expect(
      await prisma.attachment.count({ where: { assetId: file.id } }),
      "the file waiting for its scan is still filed under the redacted message",
    ).toBe(0);

    // The scan that was queued before the redaction finishes now.
    await recordVerdict(file.id, { status: "CLEAN" });
    expect(await prisma.asset.findUnique({ where: { id: file.id } })).toBeNull();
    expect(await prisma.attachment.count({ where: { assetId: file.id } })).toBe(0);
    const listed = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: moderator.headers,
    });
    const row = (listed.json().messages as { id: string; attachments: unknown[] }[]).find(
      (m) => m.id === message.id,
    );
    expect(row?.attachments).toEqual([]);
    expect((await deskLink(c.id, file.id, moderator.headers)).statusCode).toBe(404);
  });

  it("S16 200 · ownership — an asset another conversation's message holds too: kept, and still that message's; refused on the redacted one's", async () => {
    const { a, t, moderator, c } = await world();
    const message = await fromRequester(c.id);
    const file = await fileOn(a.id, message.id);
    const other = await conversation(a.id, { departmentId: t.id });
    const otherMessage = await fromRequester(other.id, "the same file again");
    await fileAgain(file.id, otherMessage.id);
    const mintedHere = await deskLink(c.id, file.id, moderator.headers);
    const mintedThere = await deskLink(other.id, file.id, moderator.headers);
    expect(mintedHere.statusCode, mintedHere.body).toBe(200);
    expect(mintedThere.statusCode, mintedThere.body).toBe(200);

    expect((await redact(c.id, message.id, moderator.headers)).statusCode).toBe(200);

    expect(
      await prisma.asset.findUnique({ where: { id: file.id } }),
      "a shared asset was deleted with one of its messages",
    ).not.toBeNull();
    expect(bucket.deleted, "a shared asset's bytes were deleted").not.toContain(file.storageKey);
    expect(
      await prisma.attachment.count({ where: { assetId: file.id } }),
      "the redacted message still holds the shared asset",
    ).toBe(1);
    // The redacted message's conversation no longer reaches it…
    await expectClosed(mintedHere.json().url);
    expect((await deskLink(c.id, file.id, moderator.headers)).statusCode).toBe(404);
    // …and the other message still lists and opens it.
    expect((await open(mintedThere.json().url)).statusCode).toBe(200);
    expect((await deskLink(other.id, file.id, moderator.headers)).statusCode).toBe(200);
    const listed = await app.inject({
      method: "GET",
      url: `${DESK}/${other.id}/messages`,
      headers: moderator.headers,
    });
    expect(listed.json().messages[0].attachments).toEqual([
      expect.objectContaining({ id: file.id, state: "available" }),
    ]);
  });

  it("S17 200 · audit — the entry counts the files taken off the message, an unlisted one included, and names none; nor does each file's media.deleted", async () => {
    const { a, moderator, c } = await world();
    const message = await fromRequester(c.id);
    const front = await fileOn(a.id, message.id, { name: "passport-front.pdf" });
    const back = await fileOn(a.id, message.id, {
      scanStatus: "INFECTED",
      name: "passport-back.pdf",
    });
    expect(
      (await redact(c.id, message.id, moderator.headers, "an identity document")).statusCode,
    ).toBe(200);
    const [entry] = await auditOf("helpdesk.message.redacted");
    expect(entry?.metadata, "the audit entry does not count the files that went").toMatchObject({
      messageId: message.id,
      files: 2,
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain("passport");
    // The media layer's entry for each removed asset: the cause, type and
    // size, never the name; the redaction is not finished while the log
    // still says "passport-front.pdf".
    for (const file of [front, back]) {
      await expectUnnamedMediaDeletion(file.id, "redaction", {
        mimeType: "application/pdf",
        sizeBytes: 8,
      });
    }
    const entries = await prisma.auditLog.findMany({
      where: { targetId: { in: [front.id, back.id] } },
    });
    expect(JSON.stringify(entries), "an audit entry still names a redacted file").not.toContain(
      "passport",
    );
  });

  it("S18 200 · happy — a message with files and no text is redacted too", async () => {
    const { a, moderator, c } = await world();
    const message = await fromRequester(c.id);
    // No route sends a file without text today; the row is made so here.
    await prisma.helpdeskMessage.update({ where: { id: message.id }, data: { body: null } });
    const file = await fileOn(a.id, message.id);
    const res = await redact(c.id, message.id, moderator.headers);
    expect(res.statusCode, `a message with files and no text was refused: ${res.body}`).toBe(200);
    expect(
      res.json().message,
      "the file-only message was redacted and kept its files",
    ).toMatchObject({ redactedAt: expect.any(String), attachments: [] });
    expect(await prisma.attachment.count({ where: { assetId: file.id } })).toBe(0);
    const [entry] = await auditOf("helpdesk.message.redacted");
    expect(entry?.metadata).toMatchObject({ files: 1 });
  });
});
