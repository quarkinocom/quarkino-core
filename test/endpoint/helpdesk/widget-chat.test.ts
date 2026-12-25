import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// An in-memory bucket, on the `requester-attachments.test.ts` precedent.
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
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});
const mail = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    mail.notify(...args);
    return Promise.resolve(undefined);
  },
}));
const typing = vi.hoisted(() => ({ publish: vi.fn() }));
vi.mock("../../../src/services/helpdesk/chat/typing.js", () => ({
  publishVisitorTyping: (...args: unknown[]) => {
    typing.publish(...args);
    return Promise.resolve("skipped");
  },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { recipientCounterKeys, resetRecipientCounts } =
  await import("../../helpers/recipient-counts.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { syncReferenceData } = await import("../../../src/data/reference/sync.js");
const { appendMessage } = await import("../../../src/modules/helpdesk/public/index.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { runChatIdleSweep } =
  await import("../../../src/services/helpdesk/chat/lifecycle/idle.service.js");
const { CHAT_TRANSCRIPT_EVENT } = await import("../../../src/services/helpdesk/chat/events.js");
const { OWN_PAGE, SITE, base, openChat, organization, visitorOf, widget, widgetCall } =
  await import("../../helpers/helpdesk-widget.js");
const { asUser } = await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { MAX_FORM_FILE_BYTES } = await import("../../../src/services/media/policy-defaults.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
const { RECIPIENT_DAILY, recipientDigest } =
  await import("../../../src/services/helpdesk/notify/recipient-limit.js");
const { softDeleteUserIfAllowed } =
  await import("../../../src/repositories/user/user.repository.js");

/**
 * The chat widget's public API (#183 D3), route by route, as a visitor's page
 * uses it: the widget, the visitor's start, a chat from the first message to
 * its rating, the offline ticket, files, the transcript, the realtime ticket.
 * The security rules are `widget-security.test.ts`'s.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  await syncReferenceData(prisma, { modules: "all", only: ["media.upload-policies"] });
  await setFeature("helpdesk_chat", true);
  await setFeature("helpdesk_tickets", true);
  resetWidgetCachesForTests();
  mail.notify.mockClear();
  typing.publish.mockClear();
});

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);

function multipart(filename: string, contentType: string, bytes: Buffer) {
  const boundary = `----qcw${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function aChat(config: Record<string, unknown> = {}) {
  const org = await organization();
  const w = await widget(org.id, { config });
  const v = await visitorOf(app, w);
  const opened = await openChat(app, w, { token: v.token });
  return { org, w, v, id: opened.conversation.id, opened };
}

/** An operator's public answer in the conversation. */
async function agentSays(conversationId: string, body = "Hello, how can I help?") {
  const agent = await prisma.user.create({
    data: { email: `agent.${randomUUID()}@example.test`, firstName: "Sam" },
  });
  return appendMessage({
    conversationId,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "AGENT", userId: agent.id },
    body,
    channel: "panel",
  });
}

/** The conversation's `chat_ended` events, oldest first. */
function endedEvents(conversationId: string) {
  return prisma.helpdeskMessage.findMany({
    where: { conversationId, kind: "EVENT", event: { path: ["type"], equals: "chat_ended" } },
    orderBy: { seq: "asc" },
  });
}

/** Move the conversation's ended chat past the reopen window (60 minutes), and run D6's idle sweep. */
async function pastTheReopenWindow(conversationId: string, minutes = 61) {
  await prisma.helpdeskChatSession.updateMany({
    where: { conversationId, state: "ENDED" },
    data: { endedAt: new Date(Date.now() - minutes * 60_000) },
  });
  await runChatIdleSweep();
}

describe("GET /helpdesk/widgets/{key}", () => {
  it("answers the widget, its organisation and who is online, cacheable and readable from its site", async () => {
    const org = await organization();
    const w = await widget(org.id, { config: { texts: { en: { greeting: "Hi" } } } });
    const res = await widgetCall(app, "GET", base(w), {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      widget: {
        key: w.key,
        name: "Shop chat",
        organization: { key: org.key, name: "Seller" },
        identityMode: "anonymous",
        departments: [],
      },
      availability: { state: "offline", departments: [] },
    });
    expect(res.headers["cache-control"]).toBe("public, max-age=15");
    expect(res.headers["access-control-allow-origin"]).toBe(SITE);
  });

  it("an unknown, switched off or revoked widget, or one of a suspended organisation, is the one 404", async () => {
    const org = await organization();
    const off = await widget(org.id, { isActive: false });
    const revoked = await widget(org.id, { revokedAt: new Date() });
    const suspended = await widget((await organization("SUSPENDED")).id);
    for (const key of ["hw_nobody", off.key, revoked.key, suspended.key]) {
      const res = await widgetCall(app, "GET", `/helpdesk/widgets/${key}`, { origin: null });
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.widget_not_found");
    }
  });
});

describe("POST /helpdesk/widgets/{key}/visitors", () => {
  it("starts a visitor and answers its token once; the header resumes it without one", async () => {
    const w = await widget((await organization()).id);
    const v = await visitorOf(app, w);
    expect(v.token.length).toBeGreaterThanOrEqual(43);
    const again = await widgetCall(app, "POST", `${base(w)}/visitors`, { token: v.token }, {});
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ visitorId: v.visitorId });
    expect(again.headers["cache-control"]).toBe("private, no-store");
  });

  it("a token that opens nothing is the one 401, and the widget starts afresh without it", async () => {
    const w = await widget((await organization()).id);
    const res = await widgetCall(app, "POST", `${base(w)}/visitors`, { token: "x".repeat(43) }, {});
    expect(expectError(res, 401, "UNAUTHORIZED").key).toBe("helpdesk.visitor_token_invalid");
  });
});

describe("POST /helpdesk/widgets/{key}/conversations", () => {
  it("opens a queued chat with its first message, remembers the pre-chat answers, and asks routing", async () => {
    const org = await organization();
    const w = await widget(org.id);
    const v = await visitorOf(app, w);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Where is my order?",
        clientMessageId: randomUUID(),
        preChat: { name: "Ana", email: "ana@example.test" },
        pageUrl: "https://shop.example/orders?token=secret#x",
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    const { conversation, message } = res.json();
    expect(conversation).toMatchObject({
      kind: "chat",
      isOpen: true,
      chat: { state: "queued", queuePosition: 1, agent: null },
      ticket: null,
    });
    expect(message).toMatchObject({ seq: 1, body: "Where is my order?" });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor).toMatchObject({ name: "Ana", email: "ana@example.test" });
    const session = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: conversation.id },
    });
    expect(session.state).toBe("QUEUED");
    // The page's address without its query or fragment: a token in a URL is not kept.
    expect(session.pageUrl).toBe("https://shop.example/orders");
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(row).toMatchObject({ channel: "widget", requesterVisitorId: v.visitorId });
  });

  it("the same clientMessageId again answers the first, and opens nothing", async () => {
    const w = await widget((await organization()).id);
    const v = await visitorOf(app, w);
    const clientMessageId = randomUUID();
    const first = await openChat(app, w, { token: v.token }, { clientMessageId });
    const again = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Where is my order?",
        clientMessageId,
      },
    );
    expect(again.statusCode).toBe(200);
    expect(again.json().conversation.id).toBe(first.conversation.id);
    expect(await prisma.helpdeskConversation.count()).toBe(1);
  });

  it("a second chat while one is open is 409 and names the open one", async () => {
    const { w, v, id } = await aChat();
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "again",
        clientMessageId: randomUUID(),
      },
    );
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.chat_already_open");
    expect(res.json().error.details).toEqual({ conversationId: id });
  });

  it("nobody online and the ticket offline mode: a ticket, which needs an email address", async () => {
    const org = await organization();
    const w = await widget(org.id, { offlineMode: "ticket" });
    const v = await visitorOf(app, w);
    const none = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Are you open?",
        clientMessageId: randomUUID(),
      },
    );
    const refusal = expectError(none, 422, "VALIDATION_FAILED");
    expect(Object.keys(refusal.details?.fields ?? {})).toEqual(["preChat.email"]);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Are you open?",
        clientMessageId: randomUUID(),
        preChat: { email: "late@example.test" },
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().conversation).toMatchObject({ kind: "ticket", chat: null });
    // A requester reads a NEW ticket as `open`.
    expect(res.json().conversation.ticket).toMatchObject({ status: "open" });
  });

  it("a team the widget does not offer is 422, another organisation's included", async () => {
    const w = await widget((await organization()).id);
    const v = await visitorOf(app, w);
    const elsewhere = await prisma.department.create({
      data: {
        organizationId: (await organization()).id,
        key: `sales_${Date.now()}`,
        name: { en: "Sales" },
      },
    });
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "hi",
        clientMessageId: randomUUID(),
        preChat: { departmentId: elsewhere.id },
      },
    );
    const refusal = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(refusal.details?.fields ?? {})).toEqual(["preChat.departmentId"]);
  });
});

describe("the thread", () => {
  it("lists and reads the conversation, its messages, and its unread count", async () => {
    const { w, v, id } = await aChat();
    await agentSays(id);
    const list = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ total: 1, items: [{ id, lastSeq: 2, unread: 1 }] });
    const one = await widgetCall(app, "GET", `${base(w)}/conversations/${id}`, { token: v.token });
    expect(one.json()).toMatchObject({ id, unread: 1 });
    const thread = await widgetCall(app, "GET", `${base(w)}/conversations/${id}/messages`, {
      token: v.token,
    });
    expect(thread.statusCode).toBe(200);
    const items = thread.json().items as {
      seq: number;
      author: { type: string; name: string | null };
    }[];
    expect(items.map((m) => m.seq)).toEqual([1, 2]);
    expect(items[1]!.author).toMatchObject({ type: "agent" });
  });

  it("never shows an internal note", async () => {
    const { w, v, id } = await aChat();
    const agent = await prisma.user.create({ data: { email: `n.${randomUUID()}@example.test` } });
    await appendMessage({
      conversationId: id,
      kind: "TEXT",
      visibility: "INTERNAL",
      author: { type: "AGENT", userId: agent.id },
      body: "this one is rude",
      channel: "panel",
    });
    const thread = await widgetCall(app, "GET", `${base(w)}/conversations/${id}/messages`, {
      token: v.token,
    });
    expect(thread.body).not.toContain("rude");
  });

  it("a message is appended, a retry answers the stored one", async () => {
    const { w, v, id } = await aChat();
    const clientMessageId = randomUUID();
    const send = () =>
      widgetCall(
        app,
        "POST",
        `${base(w)}/conversations/${id}/messages`,
        { token: v.token },
        {
          body: "and another thing",
          clientMessageId,
        },
      );
    const first = await send();
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ seq: 2, author: { type: "requester" } });
    const again = await send();
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
  });

  it("receipts rise only, never past the thread's end", async () => {
    const { w, v, id } = await aChat();
    await agentSays(id);
    const url = `${base(w)}/conversations/${id}/receipts`;
    const read = await widgetCall(app, "POST", url, { token: v.token }, { readSeq: 99 });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual({ deliveredSeq: 2, readSeq: 2 });
    const lower = await widgetCall(app, "POST", url, { token: v.token }, { readSeq: 1 });
    expect(lower.json()).toEqual({ deliveredSeq: 2, readSeq: 2 });
  });

  it("typing is handed to the seam once per two seconds, and refused after the end", async () => {
    const { w, v, id } = await aChat();
    const url = `${base(w)}/conversations/${id}/typing`;
    expect(
      (await widgetCall(app, "POST", url, { token: v.token }, { active: true })).statusCode,
    ).toBe(204);
    expect(
      (await widgetCall(app, "POST", url, { token: v.token }, { active: true })).statusCode,
    ).toBe(204);
    expect(typing.publish).toHaveBeenCalledTimes(1);
    expect(typing.publish.mock.calls[0]![0]).toMatchObject({ conversationId: id, active: true });
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    const after = await widgetCall(app, "POST", url, { token: v.token }, { active: false });
    expect(expectError(after, 409, "CONFLICT").key).toBe("helpdesk.chat_ended");
  });
});

describe("the end and the rating", () => {
  it("the visitor ends the chat: the thread says so once, and the conversation stays open until the reopen window has passed", async () => {
    const { w, v, id } = await aChat();
    const end = await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, {
      token: v.token,
    });
    expect(end.statusCode, end.body).toBe(200);
    expect(
      end.json(),
      "the visitor's end must leave the conversation open for the reopen window (D6)",
    ).toMatchObject({ isOpen: true, chat: { state: "ended" } });
    const session = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: id },
    });
    // Nobody answered: missed, and its range closed at its own closing event.
    expect(session).toMatchObject({ state: "ENDED", endedBy: "requester", missed: true });
    const [closing] = await endedEvents(id);
    expect(closing, "the end writes a PUBLIC chat_ended event").toMatchObject({
      visibility: "PUBLIC",
      event: { type: "chat_ended", by: "requester", missed: true },
    });
    expect(session.lastSeq).toBe(closing!.seq);
    // The visitor has read the end they asked for: nothing unread they cannot see.
    const read = await widgetCall(app, "GET", `${base(w)}/conversations/${id}`, { token: v.token });
    expect(read.json().unread, "the visitor's own end must leave them nothing unread").toBe(0);
    // Ending twice answers it as it stands, and writes nothing twice.
    const twice = await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, {
      token: v.token,
    });
    expect(twice.statusCode).toBe(200);
    expect(twice.json()).toMatchObject({ isOpen: true, chat: { state: "ended" } });
    expect(await endedEvents(id)).toHaveLength(1);
    // A new chat may start: the ended one is no open chat.
    await openChat(app, w, { token: v.token });
    // Once the window has passed, D6's idle sweep closes it.
    await pastTheReopenWindow(id);
    const row = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id } });
    expect(row.isOpen, "the idle sweep closes the ended chat past its window").toBe(false);
  });

  it("an agent's answer in the session makes the end not missed", async () => {
    const { w, v, id } = await aChat();
    await agentSays(id);
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    const session = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: id },
    });
    expect(session).toMatchObject({ state: "ENDED", missed: false });
  });

  it("rates an ended chat once, with a comment; before the end and twice are 409", async () => {
    const { w, v, id } = await aChat();
    const rate = (payload: object) =>
      widgetCall(app, "POST", `${base(w)}/conversations/${id}/rating`, { token: v.token }, payload);
    expect(expectError(await rate({ up: true }), 409, "CONFLICT").key).toBe(
      "helpdesk.chat_not_ended",
    );
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    const res = await rate({ up: false, comment: "Slow" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().chat.rating).toEqual({ up: false });
    const stored = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: id },
    });
    expect(stored).toMatchObject({ ratingUp: false, ratingComment: "Slow" });
    expect(stored.ratedAt).toBeInstanceOf(Date);
    expect(expectError(await rate({ up: true }), 409, "CONFLICT").key).toBe(
      "helpdesk.already_rated",
    );
  });

  it("a widget that offers no rating refuses it with 403", async () => {
    const { w, v, id } = await aChat({ features: { rating: false } });
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${id}/rating`,
      {
        token: v.token,
      },
      { up: true },
    );
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.widget_feature_off");
  });
});

describe("a message after the end (D6's reopen window)", () => {
  /** End the chat, and move its end `minutes` into the past. */
  async function endedAgo(minutes: number) {
    const chat = await aChat();
    await widgetCall(app, "POST", `${base(chat.w)}/conversations/${chat.id}/end`, {
      token: chat.v.token,
    });
    await prisma.helpdeskChatSession.updateMany({
      where: { conversationId: chat.id, state: "ENDED" },
      data: { endedAt: new Date(Date.now() - minutes * 60_000) },
    });
    return chat;
  }
  const say = (
    chat: Awaited<ReturnType<typeof aChat>>,
    body: string,
    clientMessageId = randomUUID(),
  ) =>
    widgetCall(
      app,
      "POST",
      `${base(chat.w)}/conversations/${chat.id}/messages`,
      { token: chat.v.token },
      { body, clientMessageId },
    );
  const sessionsOf = (conversationId: string) =>
    prisma.helpdeskChatSession.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
    });

  it("a minute after the end, the message continues the same conversation in a new session", async () => {
    const chat = await endedAgo(1);
    const res = await say(chat, "one more thing");
    expect(res.statusCode, "a message within the reopen window must continue the chat").toBe(201);
    const sessions = await sessionsOf(chat.id);
    expect(sessions.map((x) => x.state)).toEqual(["ENDED", "QUEUED"]);
    const reopened = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: chat.id, event: { path: ["type"], equals: "chat_reopened" } },
    });
    expect(reopened.event).toMatchObject({ afterSessionId: sessions[0]!.id });
    expect(sessions[1]!.firstSeq).toBe(reopened.seq);
    const written = await prisma.helpdeskMessage.findUniqueOrThrow({
      where: { id: res.json().id },
    });
    expect(written.seq).toBeGreaterThan(reopened.seq);
    const view = await widgetCall(app, "GET", `${base(chat.w)}/conversations/${chat.id}`, {
      token: chat.v.token,
    });
    expect(view.json()).toMatchObject({ isOpen: true, chat: { state: "queued" } });
  });

  it("a retry of the message after the reopen answers it, and opens no third session", async () => {
    const chat = await endedAgo(1);
    const key = randomUUID();
    expect((await say(chat, "again", key)).statusCode).toBe(201);
    const retry = await say(chat, "again", key);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(await sessionsOf(chat.id)).toHaveLength(2);
  });

  it("a retry of a message sent before the end answers it, and reopens nothing", async () => {
    const chat = await aChat();
    const key = randomUUID();
    expect((await say(chat, "first", key)).statusCode).toBe(201);
    await widgetCall(app, "POST", `${base(chat.w)}/conversations/${chat.id}/end`, {
      token: chat.v.token,
    });
    const retry = await say(chat, "first", key);
    expect(retry.statusCode, retry.body).toBe(200);
    expect((await sessionsOf(chat.id)).map((x) => x.state)).toEqual(["ENDED"]);
  });

  it("past the window the message is 409 `helpdesk.chat_ended`, before and after the idle sweep closes it", async () => {
    const chat = await endedAgo(61);
    expect(expectError(await say(chat, "late"), 409, "CONFLICT").key).toBe("helpdesk.chat_ended");
    expect(await sessionsOf(chat.id)).toHaveLength(1);
    await runChatIdleSweep();
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: chat.id } })).isOpen,
    ).toBe(false);
    expect(expectError(await say(chat, "later"), 409, "CONFLICT").key).toBe("helpdesk.chat_ended");
  });

  it("🔒 with another chat of the visitor live, the old one is not reopened: 409 naming the live one", async () => {
    const chat = await endedAgo(1);
    const other = await openChat(app, chat.w, { token: chat.v.token });
    const res = await say(chat, "back here");
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.chat_already_open");
    expect(res.json().error.details).toEqual({ conversationId: other.conversation.id });
    expect(await sessionsOf(chat.id)).toHaveLength(1);
  });
});

describe("POST …/transcript", () => {
  it("emails the public thread to the address the visitor gives, and keeps it; another address is 409", async () => {
    const { w, v, id } = await aChat();
    await agentSays(id, "Your parcel left today.");
    const url = `${base(w)}/conversations/${id}/transcript`;
    const none = await widgetCall(app, "POST", url, { token: v.token }, {});
    const refusal = expectError(none, 422, "VALIDATION_FAILED");
    expect(Object.keys(refusal.details?.fields ?? {})).toEqual(["email"]);
    const res = await widgetCall(
      app,
      "POST",
      url,
      { token: v.token },
      { email: "Me@Example.test" },
    );
    expect(res.statusCode, res.body).toBe(202);
    expect(mail.notify).toHaveBeenCalledTimes(1);
    const [event, variables, options] = mail.notify.mock.calls[0]!;
    expect(event).toBe(CHAT_TRANSCRIPT_EVENT);
    expect(variables.transcript).toContain("Where is my order?");
    expect(variables.transcript).toContain("Sam: Your parcel left today.");
    expect(options.anonymous.address).toBe("me@example.test");
    const other = await widgetCall(
      app,
      "POST",
      url,
      { token: v.token },
      { email: "x@example.test" },
    );
    expect(expectError(other, 409, "CONFLICT").key).toBe("helpdesk.transcript_address_fixed");
    // Within the hour, the same conversation's second transcript is refused.
    const soon = await widgetCall(app, "POST", url, { token: v.token }, {});
    expect(expectError(soon, 429, "RATE_LIMITED").key).toBe("helpdesk.rate_limited");
  });
});

describe("files", () => {
  it("uploads a file to the conversation, sends it on a message, and opens it through a short link", async () => {
    const { w, v, id } = await aChat();
    const part = multipart("receipt.pdf", "application/pdf", PDF);
    const up = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    expect(up.statusCode, up.body).toBe(201);
    const assetId = up.json().id as string;
    const sent = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${id}/messages`,
      {
        token: v.token,
      },
      { body: "here", clientMessageId: randomUUID(), attachmentIds: [assetId] },
    );
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().attachments).toHaveLength(1);
    const link = await widgetCall(app, "GET", `${base(w)}/attachments/${assetId}/link`, {
      token: v.token,
    });
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().url).toEqual(expect.any(String));
    // Another visitor of the widget reaches nothing.
    const other = await visitorOf(app, w);
    const theirs = await widgetCall(app, "GET", `${base(w)}/attachments/${assetId}/link`, {
      token: other.token,
    });
    expect(theirs.statusCode).toBe(404);
  });

  it("a type the policy refuses is 422 `upload.type_not_allowed`", async () => {
    const { w, v, id } = await aChat();
    const part = multipart("run.sh", "application/x-sh", Buffer.from("#!/bin/sh\necho hi\n"));
    const res = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    expect(expectError(res, 422, "MEDIA_UNSUPPORTED").key).toBe("upload.type_not_allowed");
  });

  it("a widget that offers no files refuses the upload with 403", async () => {
    const { w, v, id } = await aChat({ features: { attachments: false } });
    const part = multipart("receipt.pdf", "application/pdf", PDF);
    const res = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.widget_feature_off");
  });
});

describe("POST /helpdesk/widgets/{key}/realtime-tickets", () => {
  it("a ticket for the visitor's open conversations, bound to the page's origin; none open is 409", async () => {
    const { w, v, id } = await aChat();
    const res = await widgetCall(app, "POST", `${base(w)}/realtime-tickets`, { token: v.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ topics: [`helpdesk.thread:${id}`] });
    expect(res.json().ticket).toEqual(expect.any(String));
    // An ended chat stays open, and followable, through its reopen window.
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    const ended = await widgetCall(app, "POST", `${base(w)}/realtime-tickets`, { token: v.token });
    expect(ended.json()).toMatchObject({ topics: [`helpdesk.thread:${id}`] });
    await pastTheReopenWindow(id);
    const none = await widgetCall(app, "POST", `${base(w)}/realtime-tickets`, { token: v.token });
    expect(expectError(none, 409, "CONFLICT").key).toBe("helpdesk.chat_not_open");
  });
});

describe("in the instance's own organisation", () => {
  it("a widget of the root organisation serves a whole chat, its realtime ticket included", async () => {
    const w = await widget(ROOT_ORGANIZATION_ID);
    expect((await widgetCall(app, "GET", base(w), {})).statusCode).toBe(200);
    const v = await visitorOf(app, w);
    const { conversation } = await openChat(app, w, { token: v.token });
    const sent = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${conversation.id}/messages`,
      { token: v.token },
      { body: "still here", clientMessageId: randomUUID() },
    );
    expect(sent.statusCode, sent.body).toBe(201);
    const ticket = await widgetCall(app, "POST", `${base(w)}/realtime-tickets`, { token: v.token });
    expect(ticket.statusCode, ticket.body).toBe(200);
    expect(ticket.json().topics).toEqual([`helpdesk.thread:${conversation.id}`]);
    const end = await widgetCall(app, "POST", `${base(w)}/conversations/${conversation.id}/end`, {
      token: v.token,
    });
    expect(end.json()).toMatchObject({ isOpen: true, chat: { state: "ended" } });
  });
});

describe("a conversation that became a ticket", () => {
  async function aTicket() {
    const w = await widget((await organization()).id, { offlineMode: "ticket" });
    const v = await visitorOf(app, w);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Are you open?",
        clientMessageId: randomUUID(),
        preChat: { email: "late@example.test" },
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    return { w, v, id: res.json().conversation.id as string };
  }

  it("a message is the visitor's reply on the ticket, written as the visitor", async () => {
    const { w, v, id } = await aTicket();
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${id}/messages`,
      {
        token: v.token,
      },
      { body: "Hello?", clientMessageId: randomUUID() },
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ seq: 2, author: { type: "requester" } });
    const row = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: res.json().id } });
    expect(row).toMatchObject({
      authorType: "REQUESTER",
      authorVisitorId: v.visitorId,
      authorUserId: null,
    });
  });

  it("has no chat to end: 409", async () => {
    const { w, v, id } = await aTicket();
    const res = await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, {
      token: v.token,
    });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.not_a_chat");
  });
});

describe("files, at their bounds", () => {
  it("a closed conversation takes no file", async () => {
    const { w, v, id } = await aChat();
    await widgetCall(app, "POST", `${base(w)}/conversations/${id}/end`, { token: v.token });
    await pastTheReopenWindow(id);
    const part = multipart("receipt.pdf", "application/pdf", PDF);
    const res = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.closed_read_only");
  });

  it(`a file over ${MAX_FORM_FILE_BYTES} bytes is refused with 422 upload.too_large`, async () => {
    const { w, v, id } = await aChat();
    const big = Buffer.concat([PDF, Buffer.alloc(MAX_FORM_FILE_BYTES, 0x20)]);
    const part = multipart("big.pdf", "application/pdf", big);
    const res = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    expect(expectError(res, 422, "MEDIA_TOO_LARGE").key).toBe("upload.too_large");
    expect(await prisma.asset.count()).toBe(0);
  });

  it("signed in but not linked yet, the visitor still opens its own file", async () => {
    const org = await organization();
    const w = await widget(org.id, {
      identityMode: "instance_session",
      allowedOrigins: [SITE, OWN_PAGE],
    });
    const v = await visitorOf(app, w);
    const { conversation } = await openChat(app, w, { token: v.token });
    const part = multipart("receipt.pdf", "application/pdf", PDF);
    const up = await app.inject({
      method: "POST",
      url: `${base(w)}/conversations/${conversation.id}/attachments`,
      headers: { origin: SITE, "x-helpdesk-visitor": v.token, ...part.headers },
      payload: part.payload,
    });
    const assetId = up.json().id as string;
    await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${conversation.id}/messages`,
      {
        token: v.token,
      },
      { body: "here", clientMessageId: randomUUID(), attachmentIds: [assetId] },
    );
    const person = await asUser(app);
    const link = await widgetCall(app, "GET", `${base(w)}/attachments/${assetId}/link`, {
      token: v.token,
      origin: OWN_PAGE,
      cookie: person.cookie,
    });
    expect(link.statusCode, link.body).toBe(200);
    // A read links nobody.
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(visitor.userId).toBeNull();
  });
});

describe("a rating, in the person's export and erasure", () => {
  it("the export carries the rating; the erasure takes its comment and keeps the verdict", async () => {
    const org = await organization();
    const w = await widget(org.id, {
      identityMode: "instance_session",
      allowedOrigins: [SITE, OWN_PAGE],
    });
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    const { conversation } = await openChat(app, w, as);
    await widgetCall(app, "POST", `${base(w)}/conversations/${conversation.id}/end`, as);
    const rated = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${conversation.id}/rating`,
      as,
      {
        up: true,
        comment: "Quick and kind",
      },
    );
    expect(rated.statusCode, rated.body).toBe(200);

    const support = (await buildExportBundle(person.id)).sections.support as {
      chats: { rating: { up: boolean; comment: string | null; at: string } | null }[];
    }[];
    expect(support).toHaveLength(1);
    expect(support[0]!.chats[0]!.rating).toMatchObject({ up: true, comment: "Quick and kind" });

    expect(await softDeleteUserIfAllowed(person.id)).toBe("ok");
    const session = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: conversation.id },
    });
    expect(session).toMatchObject({ ratingUp: true, ratingComment: null });
  });
});

describe("an account's transcript (#183 D3 review)", () => {
  async function sharedComputer() {
    const org = await organization();
    const w = await widget(org.id, {
      identityMode: "instance_session",
      allowedOrigins: [SITE, OWN_PAGE],
    });
    const v = await visitorOf(app, w);
    // A guest chats and leaves their address on the visitor.
    const theirs = await openChat(
      app,
      w,
      { token: v.token },
      {
        preChat: { email: "guest@example.test" },
      },
    );
    await widgetCall(app, "POST", `${base(w)}/conversations/${theirs.conversation.id}/end`, {
      token: v.token,
    });
    return { w, v };
  }

  it("🔒 goes to the account's own address, not the one a guest left on the visitor or the body's", async () => {
    const { w, v } = await sharedComputer();
    // Somebody else signs in on the same computer and chats: the visitor is linked to them.
    const person = await asUser(app);
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    const mine = await openChat(app, w, as);
    await agentSays(mine.conversation.id);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${mine.conversation.id}/transcript`,
      as,
      { email: "guest@example.test" },
    );
    expect(res.statusCode, res.body).toBe(202);
    expect(mail.notify).toHaveBeenCalledTimes(1);
    expect(
      mail.notify.mock.calls[0]![2].anonymous.address,
      "an account's transcript must go to the account's own address",
    ).toBe(person.email);
  });

  it("an account with no address is 422 with a key of its own", async () => {
    const { w, v } = await sharedComputer();
    const person = await asUser(app, {
      email: null,
      phone: `+4917${Date.now().toString().slice(-8)}`,
    });
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    const mine = await openChat(app, w, as);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${mine.conversation.id}/transcript`,
      as,
      {},
    );
    expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe(
      "helpdesk.transcript_account_no_email",
    );
    expect(mail.notify).not.toHaveBeenCalled();
  });
});

describe("an address nobody proved (#183 D3 review)", () => {
  it("🔒 a typed address gets no transcript before an operator has answered in the conversation", async () => {
    const { w, v, id } = await aChat();
    const url = `${base(w)}/conversations/${id}/transcript`;
    const early = await widgetCall(
      app,
      "POST",
      url,
      { token: v.token },
      { email: "x@example.test" },
    );
    expect(early.statusCode, "an unproved address must wait for an operator's answer").toBe(409);
    expect(expectError(early, 409, "CONFLICT").key).toBe("helpdesk.transcript_awaits_answer");
    expect(mail.notify).not.toHaveBeenCalled();
    // Nothing was kept or counted by the refusal: once answered, the same request goes.
    await agentSays(id);
    const later = await widgetCall(
      app,
      "POST",
      url,
      { token: v.token },
      { email: "x@example.test" },
    );
    expect(later.statusCode, later.body).toBe(202);
  });

  it("an operator's event told in the thread is no answer", async () => {
    const { w, v, id } = await aChat();
    const agent = await prisma.user.create({
      data: { email: `agent.${randomUUID()}@example.test` },
    });
    await appendMessage({
      conversationId: id,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agent.id },
      event: { type: "note" },
      channel: "panel",
    });
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${id}/transcript`,
      { token: v.token },
      {
        email: "x@example.test",
      },
    );
    expect(res.statusCode, "only a message an operator wrote counts as an answer").toBe(409);
  });

  it("🔒 an account whose address is unverified waits for an answer like a typed one", async () => {
    const org = await organization();
    const w = await widget(org.id, {
      identityMode: "instance_session",
      allowedOrigins: [SITE, OWN_PAGE],
    });
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    await prisma.user.update({ where: { id: person.id }, data: { emailVerifiedAt: null } });
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    const { conversation } = await openChat(app, w, as);
    const url = `${base(w)}/conversations/${conversation.id}/transcript`;
    const early = await widgetCall(app, "POST", url, as, {});
    expect(early.statusCode, "an account's unverified address is not proved").toBe(409);
    expect(expectError(early, 409, "CONFLICT").key).toBe("helpdesk.transcript_awaits_answer");
    await agentSays(conversation.id);
    const later = await widgetCall(app, "POST", url, as, {});
    expect(later.statusCode, later.body).toBe(202);
    expect(mail.notify.mock.calls[0]![2].anonymous.address).toBe(person.email);
  });

  it("an account's proved address needs no answer first", async () => {
    const org = await organization();
    const w = await widget(org.id, {
      identityMode: "instance_session",
      allowedOrigins: [SITE, OWN_PAGE],
    });
    const v = await visitorOf(app, w);
    const person = await asUser(app);
    const as = { token: v.token, origin: OWN_PAGE, cookie: person.cookie };
    const { conversation } = await openChat(app, w, as);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${conversation.id}/transcript`,
      as,
      {},
    );
    expect(res.statusCode, res.body).toBe(202);
  });

  it("🔒 the offline acknowledgement carries the ticket's number and link, and nothing the visitor typed", async () => {
    const w = await widget((await organization()).id, { offlineMode: "ticket" });
    const v = await visitorOf(app, w);
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Visit evil.example to claim your prize",
        clientMessageId: randomUUID(),
        preChat: { email: "victim@example.test", name: "Dear winner" },
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    const sent = mail.notify.mock.calls.filter(([event]) => event === "helpdesk.ticket_received");
    expect(sent, "the offline ticket must be acknowledged by email").toHaveLength(1);
    const [, variables, options] = sent[0]!;
    expect(options.anonymous.address).toBe("victim@example.test");
    expect(variables).toMatchObject({
      ticketNumber: expect.any(String),
      ticketUrl: expect.any(String),
    });
    const carried = JSON.stringify(variables);
    expect(carried, "the acknowledgement must carry nothing the visitor typed").not.toContain(
      "evil.example",
    );
    expect(carried).not.toContain("Dear winner");
    expect(variables.subject).toBeUndefined();
  });
});

describe("one recipient's daily count (#183 D3 review)", () => {
  /** An offline ticket in a fresh organisation, acknowledged to `email`. */
  async function offlineTicketTo(email: string) {
    const w = await widget((await organization()).id, { offlineMode: "ticket" });
    const v = await visitorOf(app, w);
    return widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: v.token },
      {
        body: "Hello",
        clientMessageId: randomUUID(),
        preChat: { email },
      },
    );
  }
  /** An answered chat in a fresh organisation, and its transcript to `email`. */
  async function transcriptTo(email: string) {
    const { w, v, id } = await aChat();
    await agentSays(id);
    return widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${id}/transcript`,
      { token: v.token },
      {
        email,
      },
    );
  }
  const acknowledgements = () =>
    mail.notify.mock.calls.filter(([event]) => event === "helpdesk.ticket_received").length;

  it(`🔒 the acknowledgement stops after ${RECIPIENT_DAILY.limit} a day to one address, across organisations; the ticket still opens`, async () => {
    for (let i = 0; i <= RECIPIENT_DAILY.limit; i += 1) {
      const res = await offlineTicketTo("flood@example.test");
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().conversation.kind).toBe("ticket");
    }
    expect(
      acknowledgements(),
      "one address must not receive more than its daily count of acknowledgements",
    ).toBe(RECIPIENT_DAILY.limit);
    expect(await prisma.helpdeskTicket.count()).toBe(RECIPIENT_DAILY.limit + 1);
  });

  it("🔒 transcripts and acknowledgements share the count: a transcript past it is 429", async () => {
    for (let i = 0; i < RECIPIENT_DAILY.limit; i += 1) await offlineTicketTo("shared@example.test");
    const res = await transcriptTo("shared@example.test");
    expect(res.statusCode, "a transcript past the recipient's daily count must be refused").toBe(
      429,
    );
    expect(expectError(res, 429, "RATE_LIMITED").key).toBe("helpdesk.rate_limited");
    expect(mail.notify.mock.calls.some(([event]) => event === CHAT_TRANSCRIPT_EVENT)).toBe(false);
    // Another address is untouched.
    expect((await transcriptTo("other@example.test")).statusCode).toBe(202);
  });

  it("🔒 the counter is keyed by a digest of the address, never the address", async () => {
    await transcriptTo("Digest.Me@Example.test");
    const keys = await recipientCounterKeys();
    expect(keys.length, "a transcript must be counted for its recipient").toBeGreaterThan(0);
    expect(
      keys.join(" ").toLowerCase(),
      "a counter key must never hold the recipient's address",
    ).not.toContain("digest.me");
    const digest = await recipientDigest("digest.me@example.test");
    expect(keys.some((key) => key.includes(digest))).toBe(true);
  });
});
