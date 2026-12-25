import { createServer } from "node:net";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
// A bucket that answers every call: a redaction removes its message's files.
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    send() {
      return Promise.resolve({});
    }
  }
  class Command {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    S3Client,
    PutObjectCommand: Command,
    GetObjectCommand: Command,
    DeleteObjectCommand: Command,
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asUser } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { closeSockets, openWs } = await import("../helpers/realtime.js");
const {
  DESK,
  DESK_MODULES,
  conversation,
  formTicket,
  operator,
  organization,
  rootOperator,
  team,
  ticketOn,
  clientId,
} = await import("../helpers/helpdesk-desk.js");
const { realtimeApi } = await import("../../src/modules/kernel/public/realtime.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { appendMessage } = await import("../../src/modules/helpdesk/public/index.js");
const { HELPDESK_STREAM_KINDS, HELPDESK_THREAD_STREAM } =
  await import("../../src/services/helpdesk/realtime/kinds.js");
const { resetAudienceCachesForTests } =
  await import("../../src/services/helpdesk/realtime/audiences.js");
const { agentTopic, deskTopic, queueTopic, threadTopic } =
  await import("../../src/services/helpdesk/realtime/events.js");
const { publishMessage } = await import("../../src/services/helpdesk/realtime/publisher.js");
const { publishAndMark, runHelpdeskRepublish } =
  await import("../../src/services/helpdesk/realtime/republish.js");
const { patchTicket } = await import("../../src/services/helpdesk/ticket/desk-ticket.service.js");
const { MAX_EVENT_BYTES, resetRealtimeLossesForTests } =
  await import("../../src/services/realtime/api.js");
const { setRealtimeRedisForTests } = await import("../../src/services/realtime/log.js");

/**
 * The helpdesk's stream kinds and its publisher (#182 C9, D-011 §5.3–§6.5),
 * on a listening app with a real Redis and a real database.
 *
 * What is asserted is what a client is told: the frames a socket receives,
 * the events a topic's log holds, and the refusals a subscriber is answered
 * with. The publisher is the real one, called by the real append, sweep and
 * desk writes.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  setRealtimeRedisForTests(null);
  await closeSockets();
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await setFeature("realtime", true);
  await setFeature("helpdesk_tickets", true);
  resetAudienceCachesForTests();
  resetRealtimeLossesForTests();
});
afterEach(async () => {
  setRealtimeRedisForTests(null);
  await closeSockets();
});

/** Everything a topic's log holds now, oldest first. */
async function logOf(topic: string) {
  return (await realtimeApi.read(topic)).events.map((e) => ({ name: e.name, data: e.data }));
}

/** A socket for this cookie, past the empty `rt.subscribed` a connection opens with. */
async function connect(cookie: string) {
  const ws = await openWs(app, { headers: { cookie } });
  expect(await ws.next()).toMatchObject({ type: "rt.subscribed", topics: [] });
  return ws;
}

/** Which of `topics` this cookie is let into, over a real socket. */
async function admittedTo(cookie: string, topics: readonly string[]) {
  const ws = await connect(cookie);
  ws.send({ op: "subscribe", topics });
  const subscribed = await ws.nextOf("rt.subscribed");
  const admitted = (subscribed.topics as { topic: string }[]).map((t) => t.topic);
  await ws.close();
  return admitted;
}

const fromRequester = (conversationId: string, userId: string | undefined, body: string) =>
  appendMessage({
    conversationId,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", ...(userId ? { userId } : {}) },
    body,
    channel: "portal",
    clientMessageId: clientId(),
  });
const note = (conversationId: string, userId: string, body: string) =>
  appendMessage({
    conversationId,
    kind: "TEXT",
    visibility: "INTERNAL",
    author: { type: "AGENT", userId },
    body,
    channel: "panel",
  });
const reply = (conversationId: string, userId: string, body: string) =>
  appendMessage({
    conversationId,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "AGENT", userId },
    body,
    channel: "panel",
  });

/** Organisation A with two teams, a requester's conversation in team 1, and its people. */
async function world() {
  const a = await organization();
  const b = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const agent1 = await operator(app, a, ["helpdesk:work"], [t1]);
  const agent2 = await operator(app, a, ["helpdesk:work"], [t2]);
  const requester = await asUser(app);
  const c = await conversation(a.id, { departmentId: t1.id, requesterUserId: requester.id });
  return { a, b, t1, t2, agent1, agent2, requester, c };
}

// ---------------------------------------------------------------------------
// The kinds
// ---------------------------------------------------------------------------

/** Every property name a schema declares, at any depth. */
function propertyNames(schema: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) propertyNames(item, into);
  } else if (schema !== null && typeof schema === "object") {
    const node = schema as Record<string, unknown>;
    if (node.properties && typeof node.properties === "object") {
      for (const name of Object.keys(node.properties)) into.add(name);
    }
    for (const value of Object.values(node)) propertyNames(value, into);
  }
  return into;
}

describe("the helpdesk's stream kinds (#182 C9, D-011 §5.3)", () => {
  it("declares the four logged kinds, composed with the module; only the requester's follows helpdesk_tickets", () => {
    expect(HELPDESK_STREAM_KINDS.map((k) => k.key)).toEqual([
      "helpdesk.thread",
      "helpdesk.desk",
      "helpdesk.agent",
      "helpdesk.queue",
    ]);
    for (const kind of HELPDESK_STREAM_KINDS) {
      expect(kind.delivery).toBeUndefined();
      expect(kind).toMatchObject({ terminal: [], audience: { type: "authorize" } });
    }
    expect(HELPDESK_STREAM_KINDS.map((k) => k.feature)).toEqual([
      "helpdesk_tickets",
      undefined,
      undefined,
      undefined,
    ]);
    expect(HELPDESK_STREAM_KINDS.map((k) => [k.retention.maxEvents, k.slowConsumer])).toEqual([
      [500, "disconnect"],
      [1000, "disconnect"],
      [500, "disconnect"],
      [1000, "drop_oldest"],
    ]);
  });

  it("🔒 §8.4 — no event of helpdesk.thread can carry what makes a message internal", () => {
    // The fields an internal message, or the desk's view of one, is told apart
    // by; and the event names a thread may carry, as the design lists them.
    const internal = ["visibility", "authorUserId", "assigneeId", "publicSeq", "event", "kind"];
    const found = propertyNames(HELPDESK_THREAD_STREAM.events);
    expect(internal.filter((name) => found.has(name))).toEqual([]);
    const threadEvents = ["message", "message_updated", "receipt", "session", "ticket"];
    expect(
      Object.keys(HELPDESK_THREAD_STREAM.events).filter((name) => !threadEvents.includes(name)),
    ).toEqual([]);
  });

  it("🔒 a note and an internal event never reach the thread; the desk is told every message, in seq", async () => {
    const { agent1, requester, c } = await world();
    await fromRequester(c.id, requester.id, "hello");
    await note(c.id, agent1.id, "internal: the customer is a reseller");
    await appendMessage({
      conversationId: c.id,
      kind: "EVENT",
      visibility: "INTERNAL",
      author: { type: "SYSTEM" },
      event: { type: "assignment", how: "assign" },
      channel: "system",
    });
    await appendMessage({
      conversationId: c.id,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event: { type: "notice" },
      channel: "system",
    });
    await reply(c.id, agent1.id, "how can I help?");

    const thread = await logOf(threadTopic(c.id));
    expect(thread.map((e) => e.name)).toEqual(["message", "message"]);
    expect(thread.map((e) => (e.data as { body: string }).body)).toEqual([
      "hello",
      "how can I help?",
    ]);
    // Its seq is the public one (the public event between them took 2).
    expect(thread.map((e) => (e.data as { seq: number }).seq)).toEqual([1, 3]);
    expect(JSON.stringify(thread)).not.toContain("internal");

    const desk = (await logOf(deskTopic(c.id))).filter((e) => e.name === "message");
    expect(desk.map((e) => (e.data as { seq: number }).seq)).toEqual([1, 2, 3, 4, 5]);
    expect(desk[1]!.data).toMatchObject({
      visibility: "INTERNAL",
      authorUserId: agent1.id,
      body: "internal: the customer is a reseller",
    });
  });
});

describe("what a desk message event says of its author (#182 T1)", () => {
  it("🔒 desk.message — a signed-in requester is named by no account; a staff author by their name", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const u = await prisma.user.create({
      data: { email: "u@x.test", firstName: "Global", lastName: "Account" },
    });
    const id = await formTicket(a.id, u.id, "Local");
    await note(id, agent.id, "noted");
    const desk = (await logOf(deskTopic(id))).filter((e) => e.name === "message");
    expect(desk).toHaveLength(2);
    expect(desk[0]!.data).toMatchObject({ authorType: "REQUESTER", author: null });
    expect(JSON.stringify(desk[0])).not.toMatch(/Global|Account/);
    expect(desk[1]!.data).toMatchObject({ authorType: "AGENT", author: { id: agent.id } });
  });
});

describe("what a desk message event says of its files", () => {
  it("desk.message — the files as the desk's REST read lists them, through the layer's own schema; an infected one never", async () => {
    const { requester, c } = await world();
    const { message } = await fromRequester(c.id, requester.id, "see the receipt");
    const asset = (scanStatus: "CLEAN" | "PENDING" | "INFECTED", name: string) =>
      prisma.asset.create({
        data: {
          organizationId: c.organizationId,
          kind: "RAW",
          storageKey: `media/rt-${clientId()}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 8,
          originalName: name,
          checksum: clientId().replace(/-/g, "").padEnd(64, "0"),
          isPrivate: true,
          scanStatus,
        },
      });
    const files = [
      await asset("CLEAN", "receipt.pdf"),
      await asset("PENDING", "photo.pdf"),
      await asset("INFECTED", "bad.pdf"),
      // A stored name has no bound: the event holds it to the schema's 255 characters.
      await asset("CLEAN", `${"n".repeat(300)}.pdf`),
    ];
    await prisma.attachment.createMany({
      data: files.map((file, sortOrder) => ({
        ownerType: "helpdesk_message",
        group: "files",
        ownerId: message.id,
        assetId: file.id,
        sortOrder,
      })),
    });
    // Said again with its files: an event the desk's schema refused would not be in the log.
    expect(await publishMessage(message)).toBe("published");
    const said = (await logOf(deskTopic(c.id))).filter((e) => e.name === "message");
    expect(
      said,
      "the desk's schema refused the message event: no `message` in its log",
    ).toHaveLength(2);
    expect((said[1]!.data as { attachments: unknown }).attachments).toEqual([
      {
        id: files[0]!.id,
        name: "receipt.pdf",
        size: 8,
        mime: "application/pdf",
        state: "available",
      },
      { id: files[1]!.id, name: "photo.pdf", size: 8, mime: "application/pdf", state: "pending" },
      {
        id: files[3]!.id,
        name: "n".repeat(255),
        size: 8,
        mime: "application/pdf",
        state: "available",
      },
    ]);
  });
});

describe("what a requester's message event says of its files", () => {
  it("thread.message — a stored name past the schema's 255 characters no longer costs the requester the event", async () => {
    const { requester, c } = await world();
    const { message } = await fromRequester(c.id, requester.id, "see the receipt");
    const file = await fileOn(c.organizationId, message.id, `${"n".repeat(300)}.pdf`);
    // Said again with its file: an event the thread's schema refused would not be in the log.
    expect(await publishMessage(message)).toBe("published");
    const said = (await logOf(threadTopic(c.id))).filter((e) => e.name === "message");
    expect(
      said,
      "the thread's schema refused the message event: no second `message` in its log",
    ).toHaveLength(2);
    expect((said[1]!.data as { attachments: unknown }).attachments).toEqual([
      { id: file.id, name: "n".repeat(255), size: 8, mime: "application/pdf", state: "available" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Audiences
// ---------------------------------------------------------------------------

describe("who may read a topic (D-011 §8.2, §8.6), over a real socket", () => {
  it("🔒 desk — the team's agent is let in; another organisation's operator, another team's agent and an @own grant on an unassigned conversation are not", async () => {
    const { a, b, t1, agent1, agent2, c } = await world();
    const elsewhere = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    const ownOnly = await operator(app, a, ["helpdesk:work@own", "helpdesk:oversee@own"], [t1]);
    const topic = deskTopic(c.id);

    expect(await admittedTo(agent1.cookie, [topic])).toEqual([topic]);
    expect(await admittedTo(agent2.cookie, [topic])).toEqual([]);
    expect(await admittedTo(elsewhere.cookie, [topic])).toEqual([]);
    expect(await admittedTo(ownOnly.cookie, [topic])).toEqual([]);

    // The @own grant reads what is assigned to them, and only that.
    const mine = await conversation(a.id, { departmentId: t1.id, assigneeId: ownOnly.id });
    expect(await admittedTo(ownOnly.cookie, [deskTopic(mine.id)])).toEqual([deskTopic(mine.id)]);
  });

  it("🔒 desk — an overseer of every organisation with no membership in this one is refused (§8.6: the socket's scope is the conversation's organisation's)", async () => {
    const { c } = await world();
    const root = await asAdmin(app, ["helpdesk:oversee@all_orgs", "helpdesk:work"]);
    expect(await admittedTo(root.cookie, [deskTopic(c.id)])).toEqual([]);
  });

  it("🔒 thread — its own signed-in requester only: not another requester, not an overseer", async () => {
    const { a, requester, c } = await world();
    const other = await asUser(app);
    const overseer = await operator(app, a, ["helpdesk:work", "helpdesk:oversee"]);
    const topic = threadTopic(c.id);

    expect(await admittedTo(requester.cookie, [topic])).toEqual([topic]);
    expect(await admittedTo(other.cookie, [topic])).toEqual([]);
    expect(await admittedTo(overseer.cookie, [topic])).toEqual([]);
  });

  it("🔒 agent — the operator's own topic while they hold helpdesk:work there; nobody else's", async () => {
    const { a, b, agent1, agent2, requester } = await world();
    const own = agentTopic(a.id, agent1.id);
    expect(await admittedTo(agent1.cookie, [own])).toEqual([own]);
    expect(await admittedTo(agent2.cookie, [own])).toEqual([]);
    // Their own id, in an organisation they do not work in, or without the grant.
    expect(await admittedTo(agent1.cookie, [agentTopic(b.id, agent1.id)])).toEqual([]);
    expect(await admittedTo(requester.cookie, [agentTopic(a.id, requester.id)])).toEqual([]);
  });

  it("🔒 agent — in the instance's own organisation (`org_root`, an id with `_`): the operator's own topic, live, and nobody else's", async () => {
    // A shop with one organisation runs its desk here; the topic id is
    // `org_root_<userId>`, so it is split at its last `_`.
    const t = await team(ROOT_ORGANIZATION_ID);
    const agent = await rootOperator(app, ["helpdesk:work"]);
    await prisma.departmentMember.create({ data: { departmentId: t.id, userId: agent.id } });
    const other = await rootOperator(app, ["helpdesk:work"]);
    const lead = await rootOperator(app, ["helpdesk:work", "helpdesk:assign"]);
    await prisma.departmentMember.create({ data: { departmentId: t.id, userId: lead.id } });
    const own = agentTopic(ROOT_ORGANIZATION_ID, agent.id);

    expect(await admittedTo(other.cookie, [own]), "another operator read this one's topic").toEqual(
      [],
    );
    const ws = await connect(agent.cookie);
    ws.send({ op: "subscribe", topics: [own] });
    expect(
      (await ws.nextOf("rt.subscribed")).topics,
      "an operator of the instance's own organisation was refused their own topic",
    ).toMatchObject([{ topic: own }]);

    const c = await conversation(ROOT_ORGANIZATION_ID, { departmentId: t.id });
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/assign`,
      headers: lead.headers,
      payload: { assigneeId: agent.id },
    });
    expect(res.statusCode).toBe(200);
    // The list line and the assignment, both on their own topic, live.
    const names: string[] = [];
    while (!names.includes("assigned")) {
      const frame = await ws.nextOf("event");
      expect(frame.topic).toBe(own);
      names.push(frame.name as string);
      if (frame.name === "assigned") {
        expect(frame.data).toEqual({ conversationId: c.id, by: lead.id });
      }
    }
    expect(names).toContain("conversation");
    await ws.close();
  });

  it("🔒 queue — a team's members and the unrouted bucket's readers; not another team, not another organisation", async () => {
    const { a, b, t1, t2, agent1, agent2 } = await world();
    const elsewhere = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    const q1 = queueTopic(a.id, t1.id);
    const q2 = queueTopic(a.id, t2.id);
    const unrouted = queueTopic(a.id, null);

    expect(await admittedTo(agent1.cookie, [q1, q2, unrouted])).toEqual([q1, unrouted]);
    expect(await admittedTo(agent2.cookie, [q1, q2])).toEqual([q2]);
    expect(await admittedTo(elsewhere.cookie, [q1, unrouted])).toEqual([]);
  });

  it("a refusal is asked again, fresh: a conversation handed to somebody a moment ago is theirs at once", async () => {
    const { a, c } = await world();
    const newcomer = await operator(app, a, ["helpdesk:work"]);
    expect(await admittedTo(newcomer.cookie, [deskTopic(c.id)])).toEqual([]);
    // Written behind the caches' back, as another process would.
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: newcomer.id },
    });
    expect(await admittedTo(newcomer.cookie, [deskTopic(c.id)])).toEqual([deskTopic(c.id)]);
  });
});

// ---------------------------------------------------------------------------
// The publisher's outcomes
// ---------------------------------------------------------------------------

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("what the publisher answers (D-011 §5.6)", () => {
  it("the layer switched off is `skipped`: the row is stamped and nothing is said", async () => {
    const { requester, c } = await world();
    await setFeature("realtime", false);
    // The layer remembers a switch for two seconds; its losses' reset forgets it.
    resetRealtimeLossesForTests();
    const { message } = await fromRequester(c.id, requester.id, "nobody is listening");
    expect(message.publishedAt).not.toBeNull();
    expect(await publishMessage(message)).toBe("skipped");

    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    expect(await logOf(deskTopic(c.id))).toEqual([]);
    expect(await logOf(threadTopic(c.id))).toEqual([]);
  });

  it("helpdesk_tickets off: the desk is still live, the requester's thread is not", async () => {
    const { agent1, requester, c } = await world();
    await ticketOn(c, "PENDING", 7);
    await setFeature("helpdesk_tickets", false);
    resetRealtimeLossesForTests();
    const { message } = await fromRequester(c.id, requester.id, "still there?");
    expect(message.publishedAt).not.toBeNull();
    await patchTicket(
      c.id,
      { status: "OPEN" },
      { userId: agent1.id, organizationId: c.organizationId },
      null,
    );

    await setFeature("helpdesk_tickets", true);
    resetRealtimeLossesForTests();
    const desk = await logOf(deskTopic(c.id));
    expect(desk.map((e) => e.name)).toEqual(["message", "message", "ticket"]);
    expect(desk[0]!.data).toMatchObject({ body: "still there?" });
    expect(await logOf(queueTopic(c.organizationId, c.departmentId))).not.toEqual([]);
    expect(await logOf(threadTopic(c.id)), "the thread was told with its feature off").toEqual([]);
  });

  it("a store that cannot be reached is `failed`: the row is left for the sweep, which publishes it once it is back", async () => {
    const { requester, c } = await world();
    const dead = new Redis({
      port: await closedPort(),
      host: "127.0.0.1",
      connectTimeout: 150,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    dead.on("error", () => {});
    setRealtimeRedisForTests(dead);
    const { message } = await fromRequester(c.id, requester.id, "while Redis is down");
    expect(message.publishedAt).toBeNull();
    setRealtimeRedisForTests(null);

    const swept = await runHelpdeskRepublish(new Date(Date.now() + 10_000));
    expect(swept).toMatchObject({ seen: 1, marked: 1, failed: 0 });
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: message.id } })).publishedAt,
    ).not.toBeNull();
    expect((await logOf(threadTopic(c.id))).map((e) => e.name)).toEqual(["message"]);
  });

  it("an event the layer refuses as invalid is a bug: logged, the row stamped, never retried", async () => {
    const { requester, c } = await world();
    // A channel name longer than the desk's schema allows: the desk refuses it.
    const { message } = await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER", userId: requester.id },
      body: "a channel nobody declared",
      channel: "x".repeat(65),
    });
    expect(message.publishedAt).not.toBeNull();
    expect(await logOf(deskTopic(c.id))).toEqual([]);
    expect(await runHelpdeskRepublish(new Date(Date.now() + 10_000))).toMatchObject({ seen: 0 });
  });

  it("a body too large for an event is cut by bytes, at a character, and says so (§5.6)", async () => {
    const { requester, c } = await world();
    // 10 000 Persian characters: 20 000 bytes, past the 16 KB an event may be.
    const body = "س".repeat(10_000);
    const { message } = await fromRequester(c.id, requester.id, body);
    expect(message.publishedAt).not.toBeNull();
    for (const topic of [threadTopic(c.id), deskTopic(c.id)]) {
      const [event] = (await logOf(topic)).filter((e) => e.name === "message");
      expect(event, `${topic}: the long message was refused by the layer, not cut`).toBeDefined();
      const data = event!.data as { body: string; truncated: boolean };
      expect(data.truncated).toBe(true);
      expect(Buffer.byteLength(data.body, "utf8")).toBeLessThanOrEqual(8 * 1024);
      expect(body.startsWith(data.body)).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(data), "utf8")).toBeLessThan(MAX_EVENT_BYTES);
    }
    // Measured as the event carries it: a newline is two bytes of JSON, so
    // 10 000 of them are cut too, and the event still fits.
    const lines = "\n".repeat(10_000);
    const { message: tall } = await fromRequester(c.id, requester.id, lines);
    expect(tall.publishedAt).not.toBeNull();
    const [cut] = (await logOf(deskTopic(c.id))).filter(
      (e) => e.name === "message" && (e.data as { id: string }).id === tall.id,
    );
    expect(cut, "10 000 newlines: refused by the layer, not cut").toBeDefined();
    expect((cut!.data as { truncated: boolean }).truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(cut!.data), "utf8")).toBeLessThan(MAX_EVENT_BYTES);
    // A short one is whole, and says it is not cut.
    const short = await fromRequester(c.id, requester.id, "short");
    await publishAndMark(short.message);
    const events = (await logOf(threadTopic(c.id))).filter((e) => e.name === "message");
    expect(events.at(-1)!.data).toMatchObject({ body: "short", truncated: false });
  });
});

// ---------------------------------------------------------------------------
// The state events, from the desk's writes
// ---------------------------------------------------------------------------

describe("what the desk's writes tell the open screens (D-011 §5.4)", () => {
  it("an assignment: the desk's conversation, the operators it left and reached, the queue it left and the one it is in", async () => {
    const { a, t1, t2, agent1, agent2, c } = await world();
    const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t1, t2]);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: agent1.id },
    });

    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/assign`,
      headers: lead.headers,
      payload: { assigneeId: agent2.id, departmentId: t2.id, note: "billing" },
    });
    expect(res.statusCode).toBe(200);

    const moved = (await logOf(deskTopic(c.id))).find((e) => e.name === "conversation");
    expect(moved, "the move said no desk.conversation").toBeDefined();
    expect(moved!.data).toEqual({
      assigneeId: agent2.id,
      departmentId: t2.id,
      isOpen: true,
      tags: [],
    });
    expect(await logOf(agentTopic(a.id, agent1.id))).toEqual([
      { name: "unassigned", data: { conversationId: c.id, by: lead.id } },
    ]);
    const reached = await logOf(agentTopic(a.id, agent2.id));
    expect(reached).toContainEqual({
      name: "assigned",
      data: { conversationId: c.id, by: lead.id },
    });
    expect(reached.at(-1)).toMatchObject({
      name: "conversation",
      data: { id: c.id, isOpen: true, ticketStatus: null },
    });
    expect(await logOf(queueTopic(a.id, t1.id))).toContainEqual({
      name: "removed",
      data: { id: c.id },
    });
    expect((await logOf(queueTopic(a.id, t2.id))).at(-1)).toMatchObject({
      name: "conversation",
      data: { id: c.id, departmentId: t2.id, assigneeId: agent2.id },
    });
  });

  it("a ticket's status: the desk is told its status, the requester the status they are shown", async () => {
    const { a, agent1, c } = await world();
    await ticketOn(c, "OPEN", 7);
    await patchTicket(
      c.id,
      { status: "PENDING" },
      { userId: agent1.id, organizationId: a.id },
      null,
    );

    expect((await logOf(deskTopic(c.id))).filter((e) => e.name === "ticket")).toEqual([
      { name: "ticket", data: { number: 7, status: "PENDING", priority: "NORMAL" } },
    ]);
    expect(await logOf(threadTopic(c.id))).toEqual([
      { name: "ticket", data: { number: 7, statusCategory: "awaiting_reply" } },
    ]);
  });

  it("🔒 the team's own work says nothing on the requester's topic: a note, a priority, a claim of a NEW ticket", async () => {
    const { a, agent1, c } = await world();
    await ticketOn(c, "OPEN", 7);
    const noted = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages`,
      headers: agent1.headers,
      payload: { body: "VIP, careful", visibility: "INTERNAL", clientMessageId: clientId() },
    });
    expect(noted.statusCode, noted.body).toBe(201);
    await patchTicket(
      c.id,
      { priority: "HIGH" },
      { userId: agent1.id, organizationId: a.id },
      null,
    );

    const fresh = await conversation(a.id, { departmentId: c.departmentId! });
    await ticketOn(fresh, "NEW", 8);
    const claimed = await app.inject({
      method: "POST",
      url: `${DESK}/${fresh.id}/claim`,
      headers: agent1.headers,
    });
    expect(claimed.statusCode, claimed.body).toBe(200);

    // The desk was told what changed: the priority, not the note; the
    // requester was told nothing.
    expect((await logOf(deskTopic(c.id))).filter((e) => e.name === "ticket")).toEqual([
      { name: "ticket", data: { number: 7, status: "OPEN", priority: "HIGH" } },
    ]);
    expect((await logOf(deskTopic(fresh.id))).filter((e) => e.name === "ticket")).toEqual([
      { name: "ticket", data: { number: 8, status: "OPEN", priority: "NORMAL" } },
    ]);
    expect(await logOf(threadTopic(c.id)), "a note or a priority reached the thread").toEqual([]);
    expect(await logOf(threadTopic(fresh.id)), "NEW to OPEN reached the thread").toEqual([]);
  });

  it("the team's public reply that hands the ticket back to the requester tells them it waits on them", async () => {
    const { agent1, c } = await world();
    await ticketOn(c, "OPEN", 7);
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages`,
      headers: agent1.headers,
      payload: {
        body: "Could you send the receipt?",
        visibility: "PUBLIC",
        setStatus: "PENDING",
        clientMessageId: clientId(),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const thread = await logOf(threadTopic(c.id));
    expect(thread.map((e) => e.name)).toEqual(["message", "ticket"]);
    expect(thread[1]!.data).toEqual({ number: 7, statusCategory: "awaiting_reply" });
  });

  it("the requester's own reply and solve: the desk and the requester's other screens are told", async () => {
    const { requester, c } = await world();
    await ticketOn(c, "PENDING", 7);
    const replied = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: { cookie: requester.cookie },
      payload: { body: "Here it is", clientMessageId: clientId() },
    });
    expect(replied.statusCode, replied.body).toBe(201);
    const solved = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/solve`,
      headers: { cookie: requester.cookie },
    });
    expect(solved.statusCode, solved.body).toBe(200);

    expect((await logOf(deskTopic(c.id))).filter((e) => e.name === "ticket")).toEqual([
      { name: "ticket", data: { number: 7, status: "OPEN", priority: "NORMAL" } },
      { name: "ticket", data: { number: 7, status: "SOLVED", priority: "NORMAL" } },
    ]);
    expect((await logOf(threadTopic(c.id))).filter((e) => e.name === "ticket")).toEqual([
      { name: "ticket", data: { number: 7, statusCategory: "open" } },
      { name: "ticket", data: { number: 7, statusCategory: "solved" } },
    ]);
  });

  it("a requester's reply that leaves their status where it was says no ticket event, on either side", async () => {
    const { requester, c } = await world();
    await ticketOn(c, "OPEN", 7);
    const replied = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/messages`,
      headers: { cookie: requester.cookie },
      payload: { body: "one more thing", clientMessageId: clientId() },
    });
    expect(replied.statusCode, replied.body).toBe(201);
    expect((await logOf(deskTopic(c.id))).map((e) => e.name)).toEqual(["message"]);
    expect((await logOf(threadTopic(c.id))).map((e) => e.name)).toEqual(["message"]);
  });

  it("the conversation's tags: the desk's conversation event", async () => {
    const { agent1, c } = await world();
    const res = await app.inject({
      method: "PATCH",
      url: `${DESK}/${c.id}`,
      headers: { ...agent1.headers, "if-match": '"0"' },
      payload: { tags: ["vip"] },
    });
    expect(res.statusCode).toBe(200);
    expect((await logOf(deskTopic(c.id))).filter((e) => e.name === "conversation")).toEqual([
      {
        name: "conversation",
        data: { assigneeId: null, departmentId: c.departmentId, isOpen: true, tags: ["vip"] },
      },
    ]);
  });

  it("a bulk tag: each conversation's desk is told its tags", async () => {
    const { a, agent1, c } = await world();
    const other = await conversation(a.id, { departmentId: c.departmentId! });
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/bulk`,
      headers: agent1.headers,
      payload: { ids: [c.id, other.id], action: "tag", params: { add: ["vip"] } },
    });
    expect(res.statusCode, res.body).toBe(200);
    for (const id of [c.id, other.id]) {
      expect((await logOf(deskTopic(id))).filter((e) => e.name === "conversation")).toEqual([
        {
          name: "conversation",
          data: { assigneeId: null, departmentId: c.departmentId, isOpen: true, tags: ["vip"] },
        },
      ]);
    }
  });
});

/** A clean file filed under the message, with no upload policy: the events read the rows. */
async function fileOn(organizationId: string, messageId: string, name = "card.pdf") {
  const file = await prisma.asset.create({
    data: {
      organizationId,
      kind: "RAW",
      storageKey: `media/rt-${clientId()}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 8,
      originalName: name,
      checksum: clientId().replace(/-/g, "").padEnd(64, "0"),
      isPrivate: true,
      scanStatus: "CLEAN",
    },
  });
  await prisma.attachment.create({
    data: {
      ownerType: "helpdesk_message",
      group: "files",
      ownerId: messageId,
      assetId: file.id,
      sortOrder: 0,
    },
  });
  return file;
}

// ---------------------------------------------------------------------------
// Edits and redactions
// ---------------------------------------------------------------------------

describe("a message that changed after it was said (D-011 §4.5)", () => {
  it("🔒 a redaction with files: both topics are told the files are gone", async () => {
    const { a, t1, requester, c } = await world();
    const moderator = await operator(app, a, ["helpdesk:work", "helpdesk:moderate"], [t1]);
    const { message } = await fromRequester(c.id, requester.id, "my card, front and back");
    await fileOn(c.organizationId, message.id);
    expect(await publishMessage(message)).toBe("published");
    for (const topic of [deskTopic(c.id), threadTopic(c.id)]) {
      const said = (await logOf(topic)).filter((e) => e.name === "message").at(-1);
      expect((said!.data as { attachments: unknown[] }).attachments).toHaveLength(1);
    }

    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages/${message.id}/redact`,
      headers: moderator.headers,
      payload: { reason: "card data" },
    });
    expect(res.statusCode, res.body).toBe(200);

    for (const topic of [deskTopic(c.id), threadTopic(c.id)]) {
      const updated = (await logOf(topic)).filter((e) => e.name === "message_updated").at(-1);
      expect(updated?.data, `${topic}: the files are still said after the redaction`).toMatchObject(
        { id: message.id, body: null, redacted: true, attachments: [] },
      );
    }
  });

  it("a note's edit: `message_updated` on the desk, nothing on the thread", async () => {
    const { agent1, requester, c } = await world();
    await fromRequester(c.id, requester.id, "hello");
    const { message } = await note(c.id, agent1.id, "draft");
    const res = await app.inject({
      method: "PATCH",
      url: `${DESK}/${c.id}/messages/${message.id}`,
      headers: agent1.headers,
      payload: { body: "final" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const updated = (await logOf(deskTopic(c.id))).filter((e) => e.name === "message_updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]!.data).toMatchObject({ id: message.id, body: "final", rev: 1 });
    expect((await logOf(threadTopic(c.id))).map((e) => e.name)).toEqual(["message"]);
  });

  it("🔒 a redaction: both topics are told the redacted form, and no replay hands the text back", async () => {
    const { a, t1, requester, c } = await world();
    const moderator = await operator(app, a, ["helpdesk:work", "helpdesk:moderate"], [t1]);
    const seen = await connect(requester.cookie);
    seen.send({ op: "subscribe", topics: [threadTopic(c.id)] });
    await seen.nextOf("rt.subscribed");
    await fromRequester(c.id, requester.id, "before");
    const socketCursor = (await seen.nextOf("event")).cursor;
    await seen.close();
    const before = {
      desk: (await realtimeApi.read(deskTopic(c.id))).cursor,
      thread: (await realtimeApi.read(threadTopic(c.id))).cursor,
    };
    const secret = "my card number is in this message";
    const { message } = await fromRequester(c.id, requester.id, secret);
    await fromRequester(c.id, requester.id, "after");

    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages/${message.id}/redact`,
      headers: moderator.headers,
      payload: { reason: "card data" },
    });
    expect(res.statusCode, res.body).toBe(200);

    for (const [topic, cursor] of [
      [threadTopic(c.id), before.thread],
      [deskTopic(c.id), before.desk],
    ] as const) {
      // From the start, and from a cursor taken before the message was said.
      for (const after of [null, cursor]) {
        const read = await realtimeApi.read(topic, { after });
        expect(JSON.stringify(read.events), `${topic} replayed the text`).not.toContain(secret);
        if (after) expect(read.reset, `${topic}: the cursor still holds`).toBe(false);
      }
      const events = await logOf(topic);
      const last = events.filter((e) => e.name === "message_updated").at(-1);
      expect(last?.data, `${topic}: no message_updated`).toMatchObject({
        id: message.id,
        body: null,
        redacted: true,
      });
      // The messages around it are still there.
      expect(
        events
          .filter((e) => e.name === "message")
          .map((e) => (e.data as { body: string }).body)
          .filter((body) => body === "before" || body === "after"),
      ).toEqual(["before", "after"]);
    }

    // A socket that comes back with the old cursor is handed no text either.
    const ws = await connect(requester.cookie);
    ws.send({ op: "subscribe", topics: [threadTopic(c.id)], cursor: socketCursor });
    await ws.nextOf("rt.subscribed");
    const replayed: unknown[] = [];
    for (;;) {
      const frame = await ws.nextOf("event");
      replayed.push(frame);
      if (frame.name === "message_updated") break;
    }
    expect(JSON.stringify(replayed)).not.toContain(secret);
    await ws.close();
  });
});

// ---------------------------------------------------------------------------
// Resume and catch-up
// ---------------------------------------------------------------------------

describe("a client that reconnects with its cursor (D-011 §6.5)", () => {
  it("is handed exactly what it missed, with no gap and no repeat, then goes live", async () => {
    const { agent1, requester, c } = await world();
    const desk = deskTopic(c.id);
    const thread = threadTopic(c.id);

    // The operator on the desk, the requester on the thread.
    const operatorWs = await connect(agent1.cookie);
    operatorWs.send({ op: "subscribe", topics: [desk] });
    expect((await operatorWs.nextOf("rt.subscribed")).topics).toMatchObject([{ topic: desk }]);
    const requesterWs = await connect(requester.cookie);
    requesterWs.send({ op: "subscribe", topics: [thread] });
    expect((await requesterWs.nextOf("rt.subscribed")).topics).toMatchObject([{ topic: thread }]);

    await fromRequester(c.id, requester.id, "one");
    const deskSeen = await operatorWs.nextOf("event");
    const threadSeen = await requesterWs.nextOf("event");
    expect(deskSeen).toMatchObject({ name: "message", data: { seq: 1 } });
    expect(threadSeen).toMatchObject({ name: "message", data: { seq: 1 } });
    await operatorWs.close();
    await requesterWs.close();

    // Away: a reply, two notes, and the requester's answer.
    await reply(c.id, agent1.id, "two");
    await note(c.id, agent1.id, "three (a note)");
    await note(c.id, agent1.id, "four (a note)");
    await fromRequester(c.id, requester.id, "five");

    const back = await connect(agent1.cookie);
    back.send({ op: "subscribe", topics: [desk], cursor: deskSeen.cursor });
    await back.nextOf("rt.subscribed");
    const backThread = await connect(requester.cookie);
    backThread.send({ op: "subscribe", topics: [thread], cursor: threadSeen.cursor });
    await backThread.nextOf("rt.subscribed");

    // Then live: one more after the reconnect.
    await reply(c.id, agent1.id, "six");

    const messagesOf = async (ws: Awaited<ReturnType<typeof openWs>>, n: number) => {
      const seqs: number[] = [];
      while (seqs.length < n) {
        const frame = await ws.nextOf("event");
        if (frame.name === "message") seqs.push((frame.data as { seq: number }).seq);
      }
      return seqs;
    };
    expect(await messagesOf(back, 5)).toEqual([2, 3, 4, 5, 6]);
    expect(await messagesOf(backThread, 3)).toEqual([2, 3, 4]);

    // Nothing more: no repeat of what was replayed, no note on the thread.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const later = (ws: Awaited<ReturnType<typeof openWs>>) =>
      ws.frames.filter((f) => f.type === "event" && f.name === "message").length;
    expect(later(back)).toBe(5);
    expect(later(backThread)).toBe(3);
  });
});
