import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * `required` in the chat widget's answers is a promise a client is generated
 * from: a field marked required is always there, null where its type allows
 * null. This file takes REAL answers of every route under
 * `/helpdesk/widgets/{key}`, over a rich widget and a sparse one, online and
 * offline, with office hours closed and never opening, a chat queued, served,
 * ended and rated, an offline ticket, a message with a file and without, and
 * walks each against the response schema of its route and status, `$ref`s
 * resolved, objects and arrays to the bottom, naming every required field an
 * answer lacks.
 *
 * Not vacuous: an array with no item, or a nullable object that was null,
 * checks nothing inside, so the walk also records every array it saw holding
 * an item and every object it saw filled, and the ones this proof rests on
 * must each be among them; and the availability states it rests on (online,
 * outside the hours with an opening and with none, unavailable) must each
 * have been answered.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// An in-memory bucket, on the `widget-chat.test.ts` precedent.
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
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: () => Promise.resolve(undefined),
}));
vi.mock("../../src/services/helpdesk/chat/typing.js", () => ({
  publishVisitorTyping: () => Promise.resolve("skipped"),
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resetRecipientCounts } = await import("../helpers/recipient-counts.js");
const { setFeature } = await import("../helpers/features.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { appendMessage } = await import("../../src/modules/helpdesk/public/index.js");
const { beat } = await import("../../src/services/helpdesk/routing/presence.service.js");
const { resetWidgetCachesForTests } =
  await import("../../src/services/helpdesk/chat/widget-page.service.js");
const { SITE, address, base, organization, visitorOf, widget } =
  await import("../helpers/helpdesk-widget.js");
const { operator, team } = await import("../helpers/helpdesk-desk.js");

type Schema = Record<string, unknown>;
type Method = "GET" | "POST";

let app: FastifyInstance;
/** The OpenAPI document clients are generated from: its operations and its components. */
let paths: Record<string, Record<string, { responses: Record<string, Schema> }>>;
let components: Record<string, Schema>;

/** A `$ref` such as `#/components/schemas/Price`, resolved against the document. */
function resolve(node: Schema): Schema {
  let current = node;
  while (typeof current.$ref === "string") {
    const id = current.$ref.replace(/^#\/components\/schemas\//, "").replace(/#.*$/, "");
    const target = components[id];
    if (!target) throw new Error(`unknown $ref ${current.$ref}`);
    current = target;
  }
  return current;
}

const allowsNull = (node: Schema): boolean =>
  node.type === "null" || (Array.isArray(node.type) && node.type.includes("null"));

/**
 * Walk `value` against `node`: every required key present, every present key
 * walked (a map's values through `additionalProperties`), every array item
 * walked. `filled` collects each array path seen with an item and each object
 * path seen filled; `problems` each required field missing, by its path.
 */
function walk(
  node: Schema,
  value: unknown,
  path: string,
  problems: string[],
  filled: Set<string>,
): void {
  const schema = resolve(node);
  if (value === null) {
    if (!allowsNull(schema) && schema.type !== undefined) problems.push(`${path} is null`);
    return;
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = schema[key] as Schema[] | undefined;
    if (branches) {
      // Passes when one branch holds; the narrowest reading of a union.
      const results = branches.map((branch) => {
        const found: string[] = [];
        walk(branch, value, path, found, filled);
        return found;
      });
      if (!results.some((found) => found.length === 0)) problems.push(...results[0]!);
      return;
    }
  }
  if (Array.isArray(value)) {
    const items = schema.items as Schema | undefined;
    if (!items) return;
    if (value.length > 0) filled.add(`${path}[]`);
    value.forEach((item) => walk(items, item, `${path}[]`, problems, filled));
    return;
  }
  if (typeof value !== "object") return;
  filled.add(path);
  const record = value as Record<string, unknown>;
  for (const key of (schema.required as string[] | undefined) ?? []) {
    if (!(key in record)) problems.push(`${path}.${key}`);
  }
  const properties = (schema.properties as Record<string, Schema> | undefined) ?? {};
  const others = schema.additionalProperties;
  for (const [key, child] of Object.entries(record)) {
    const known = properties[key];
    if (known) walk(known, child, `${path}.${key}`, problems, filled);
    else if (others && typeof others === "object") {
      walk(others as Schema, child, `${path}{}`, problems, filled);
    }
  }
}

const filled = new Set<string>();
/** Each answer walked, with the schema it was walked against, by its label. */
const walked = new Map<string, { schema: Schema; body: unknown }>();
/** Every availability answered, overall and per team, as `state/reason/opensAt`. */
const states = new Set<string>();
let lastError = "";

interface Call {
  method: Method;
  /** The operation's path in the OpenAPI document, for its schema. */
  route: string;
  url: string;
  token?: string;
  payload?: unknown;
  headers?: Record<string, string>;
  status: number;
  label: string;
}

/** One request as the widget's page makes it, walked against its route's schema for `status`. */
async function check(call: Call): Promise<{ body: unknown; problems: string[] }> {
  lastError = "";
  const options: InjectOptions = {
    method: call.method,
    url: call.url,
    headers: {
      origin: SITE,
      ...(call.token ? { "x-helpdesk-visitor": call.token } : {}),
      ...call.headers,
    },
    remoteAddress: address(),
  };
  if (call.payload !== undefined) options.payload = call.payload as InjectOptions["payload"];
  const res = await app.inject(options);
  expect(res.statusCode, `${call.label}: ${lastError || res.body}`).toBe(call.status);
  const operation = paths[call.route]?.[call.method.toLowerCase()];
  if (!operation) throw new Error(`no operation ${call.method} ${call.route}`);
  const documented = operation.responses[String(call.status)] as
    { content?: Record<string, { schema: Schema }> } | undefined;
  if (!documented) throw new Error(`${call.method} ${call.route} documents no ${call.status}`);
  const problems: string[] = [];
  if (res.body === "") {
    // A 204: nothing to walk, and nothing documented to walk it against.
    expect(documented.content?.["application/json"], call.label).toBeUndefined();
    return { body: null, problems };
  }
  const schema = documented.content?.["application/json"]?.schema;
  if (!schema) throw new Error(`${call.method} ${call.route} ${call.status} documents no JSON`);
  const body = res.json() as unknown;
  walk(schema, body, call.label, problems, filled);
  walked.set(call.label, { schema, body });
  return { body, problems };
}

const KEY = "/helpdesk/widgets/{key}";
const CONV = `${KEY}/conversations/{id}`;

function noteAvailability(availability: {
  state: string;
  reason?: string;
  opensAt?: string | null;
  departments: { state: string; reason?: string; opensAt?: string | null }[];
}) {
  for (const a of [availability, ...availability.departments]) {
    const opens = !("opensAt" in a) ? "-" : a.opensAt === null ? "null" : "at";
    states.add(`${a.state}/${a.reason ?? "-"}/${opens}`);
  }
}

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

/** Office hours that are closed now: one hour, at midnight UTC, three days from today. */
function closedNow() {
  const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const open = days[(new Date().getUTCDay() + 3) % 7]!;
  return { timeZone: "UTC", weekly: { [open]: [[0, 60]] } };
}

/** Every part of a widget's config, each list holding something. */
const RICH_CONFIG = {
  appearance: {
    primaryColor: "#112233",
    textColor: "#FFFFFF",
    position: "bottom-left",
    launcherIcon: "help",
    offsetX: 12,
    offsetY: 24,
  },
  texts: {
    en: {
      title: "Talk to us",
      greeting: "Hi",
      offlineGreeting: "Leave a note",
      queueText: "You are in line",
      inputPlaceholder: "Type here",
      privacyNotice: "We keep this chat for a year.",
    },
    fa: { title: "گفتگو" },
  },
  preChat: {
    enabled: true,
    fields: [
      { key: "name", type: "text", required: true, label: { en: "Name" } },
      { key: "email", type: "email", required: "offline_only" },
      {
        key: "topic",
        type: "select",
        label: { en: "Topic" },
        options: [
          { value: "order", label: { en: "An order" } },
          { value: "other", label: { en: "Something else" } },
        ],
      },
      { key: "team", type: "department" },
    ],
  },
  features: {
    attachments: true,
    rating: true,
    transcript: true,
    typingIndicator: true,
    readReceipts: true,
    showAgentNames: true,
    showQueuePosition: true,
  },
};

let rich: { key: string };
let sparse: { key: string };
let onlyOnline: { key: string };
let neverOpen: { key: string };
let openTeamId: string;
let agentId: string;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  // The serializer refuses an answer that lacks a required field before this
  // walk sees it: keep its words, which name the field, for the failure.
  app.addHook("onError", async (_request, _reply, error) => {
    lastError = error.message;
  });
  await app.ready();
  const document = app.swagger() as unknown as {
    paths: typeof paths;
    components?: { schemas?: Record<string, Schema> };
  };
  paths = document.paths;
  components = document.components?.schemas ?? {};
  await resetRecipientCounts();
  await resetDatabase();
  await syncReferenceData(prisma, { modules: "all", only: ["media.upload-policies"] });
  await setFeature("helpdesk_chat", true);
  await setFeature("helpdesk_tickets", true);
  resetWidgetCachesForTests();

  // The rich organisation: a team inside no office hours, one with an
  // operator available, and one whose hours never open; a widget offering the
  // first two with every part of the config, one offering only the open team,
  // one offering only the team that never opens.
  const org = await organization();
  const closed = await team(org.id);
  const open = await team(org.id);
  const never = await team(org.id);
  openTeamId = open.id;
  await prisma.helpdeskDepartmentSettings.createMany({
    data: [
      {
        organizationId: org.id,
        departmentId: closed.id,
        routingStrategy: "manual",
        officeHours: closedNow(),
      },
      { organizationId: org.id, departmentId: open.id, routingStrategy: "manual" },
      {
        organizationId: org.id,
        departmentId: never.id,
        routingStrategy: "manual",
        officeHours: { timeZone: "UTC", weekly: {} },
      },
    ],
  });
  const agent = await operator(app, org, ["helpdesk:work"], [open]);
  agentId = agent.id;
  await prisma.helpdeskAgentProfile.create({
    data: { organizationId: org.id, userId: agent.id, status: "ONLINE", displayName: "Sam" },
  });
  await beat(org.id, agent.id);
  rich = await widget(org.id, {
    departmentIds: [closed.id, open.id],
    config: RICH_CONFIG,
    offlineMode: "queued_chat",
  });
  onlyOnline = await widget(org.id, { departmentIds: [open.id] });
  neverOpen = await widget(org.id, { departmentIds: [never.id], offlineMode: "ticket" });

  // The sparse organisation: nobody there, a widget with no config and no
  // team, whose offline message becomes a ticket.
  const bare = await organization();
  sparse = await widget(bare.id, { offlineMode: "ticket" });
});
afterAll(async () => app?.close());

describe("every field a chat widget answer marks required is in its real answers", () => {
  it("GET /helpdesk/widgets/{key} — rich and sparse, online and offline, with and without hours", async () => {
    for (const [w, label] of [
      [rich, "page(rich)"],
      [sparse, "page(sparse)"],
      [onlyOnline, "page(online)"],
      [neverOpen, "page(never)"],
    ] as const) {
      const { body, problems } = await check({
        method: "GET",
        route: KEY,
        url: base(w),
        status: 200,
        label,
      });
      expect(problems).toEqual([]);
      noteAvailability(
        (body as { availability: Parameters<typeof noteAvailability>[0] }).availability,
      );
    }
  });

  it("a visitor, a chat from its start to its rating, its files, and an offline ticket", async () => {
    const all: string[] = [];
    const run = async (call: Call) => {
      const { body, problems } = await check(call);
      all.push(...problems);
      return body as Record<string, unknown>;
    };

    // The visitor, started (201, with its token) and resumed (200, without).
    const started = await run({
      method: "POST",
      route: `${KEY}/visitors`,
      url: `${base(rich)}/visitors`,
      payload: {},
      status: 201,
      label: "visitor(new)",
    });
    const token = started.token as string;
    await run({
      method: "POST",
      route: `${KEY}/visitors`,
      url: `${base(rich)}/visitors`,
      token,
      payload: {},
      status: 200,
      label: "visitor(resumed)",
    });

    // The start, queued on the open team with its place, and its replay.
    const clientMessageId = randomUUID();
    const start = {
      method: "POST" as const,
      route: `${KEY}/conversations`,
      url: `${base(rich)}/conversations`,
      token,
      payload: {
        body: "Where is my order?",
        clientMessageId,
        preChat: { name: "Ada", email: "ada@example.test", departmentId: openTeamId },
        pageUrl: `${SITE}/orders?x=1`,
      },
    };
    const opened = await run({ ...start, status: 201, label: "opened" });
    await run({ ...start, status: 200, label: "opened(replay)" });
    const id = (opened.conversation as { id: string }).id;
    const conv = `${base(rich)}/conversations/${id}`;
    expect(opened.conversation).toMatchObject({ chat: { state: "queued", queuePosition: 1 } });

    await run({
      method: "GET",
      route: CONV,
      url: conv,
      token,
      status: 200,
      label: "conversation(queued)",
    });

    // A message without a file, and its replay; a file, and a message with it.
    const send = {
      method: "POST" as const,
      route: `${CONV}/messages`,
      url: `${conv}/messages`,
      token,
      payload: { body: "Order 1001", clientMessageId: randomUUID() },
    };
    await run({ ...send, status: 201, label: "message(plain)" });
    await run({ ...send, status: 200, label: "message(replay)" });
    const part = multipart("receipt.pdf", "application/pdf", PDF);
    const file = await run({
      method: "POST",
      route: `${CONV}/attachments`,
      url: `${conv}/attachments`,
      token,
      headers: part.headers,
      payload: part.payload,
      status: 201,
      label: "file",
    });
    const fileId = file.id as string;
    const withFile = await run({
      method: "POST",
      route: `${CONV}/messages`,
      url: `${conv}/messages`,
      token,
      payload: { body: "here", clientMessageId: randomUUID(), attachmentIds: [fileId] },
      status: 201,
      label: "message(file)",
    });
    expect(withFile.attachments).toHaveLength(1);
    await run({
      method: "GET",
      route: `${KEY}/attachments/{id}/link`,
      url: `${base(rich)}/attachments/${fileId}/link`,
      token,
      status: 200,
      label: "link",
    });

    // Served: the agent takes it and answers; the thread holds both sides.
    await prisma.helpdeskChatSession.updateMany({
      where: { conversationId: id },
      data: { state: "ACTIVE", agentId, acceptedAt: new Date() },
    });
    await appendMessage({
      conversationId: id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agentId },
      body: "Your parcel left today.",
      channel: "panel",
    });
    const served = await run({
      method: "GET",
      route: CONV,
      url: conv,
      token,
      status: 200,
      label: "conversation(served)",
    });
    expect(served.chat).toMatchObject({ state: "active", agent: { name: "Sam" } });
    const thread = await run({
      method: "GET",
      route: `${CONV}/messages`,
      url: `${conv}/messages`,
      token,
      status: 200,
      label: "thread",
    });
    expect((thread.items as { author: { type: string } }[]).map((m) => m.author.type)).toContain(
      "agent",
    );
    await run({
      method: "GET",
      route: `${CONV}/messages`,
      url: `${conv}/messages?beforeSeq=3&limit=1`,
      token,
      status: 200,
      label: "thread(back)",
    });
    await run({
      method: "POST",
      route: `${CONV}/receipts`,
      url: `${conv}/receipts`,
      token,
      payload: { readSeq: 2 },
      status: 200,
      label: "receipt",
    });
    await run({
      method: "POST",
      route: `${CONV}/typing`,
      url: `${conv}/typing`,
      token,
      payload: { active: true },
      status: 204,
      label: "typing",
    });
    await run({
      method: "POST",
      route: `${KEY}/realtime-tickets`,
      url: `${base(rich)}/realtime-tickets`,
      token,
      status: 200,
      label: "realtime",
    });

    // Ended, not yet rated; then rated; the transcript emailed.
    const ended = await run({
      method: "POST",
      route: `${CONV}/end`,
      url: `${conv}/end`,
      token,
      status: 200,
      label: "ended",
    });
    expect(ended.chat).toMatchObject({ state: "ended", rating: null });
    const rated = await run({
      method: "POST",
      route: `${CONV}/rating`,
      url: `${conv}/rating`,
      token,
      payload: { up: true, comment: "Quick" },
      status: 200,
      label: "rated",
    });
    expect(rated.chat).toMatchObject({ rating: { up: true } });
    await run({
      method: "POST",
      route: `${CONV}/transcript`,
      url: `${conv}/transcript`,
      token,
      payload: {},
      status: 202,
      label: "transcript",
    });

    // A second chat, queued and never served, without names or places shown:
    // its agent and its place are null. Then the visitor's list holds both.
    const second = await run({
      ...start,
      payload: { body: "One more thing", clientMessageId: randomUUID() },
      status: 201,
      label: "opened(second)",
    });
    expect(second.conversation).toMatchObject({ chat: { agent: null } });
    await run({
      method: "GET",
      route: `${KEY}/conversations`,
      url: `${base(rich)}/conversations`,
      token,
      status: 200,
      label: "list",
    });

    // The sparse widget, nobody there: the offline message is a ticket.
    const bare = await visitorOf(app, sparse);
    const ticket = await run({
      method: "POST",
      route: `${KEY}/conversations`,
      url: `${base(sparse)}/conversations`,
      token: bare.token,
      payload: {
        body: "Anybody?",
        clientMessageId: randomUUID(),
        preChat: { email: "late@example.test" },
      },
      status: 201,
      label: "opened(ticket)",
    });
    expect(ticket.conversation).toMatchObject({ kind: "ticket", chat: null });
    const ticketId = (ticket.conversation as { id: string }).id;
    await run({
      method: "GET",
      route: CONV,
      url: `${base(sparse)}/conversations/${ticketId}`,
      token: bare.token,
      status: 200,
      label: "conversation(ticket)",
    });
    await run({
      method: "GET",
      route: `${KEY}/conversations`,
      url: `${base(sparse)}/conversations`,
      token: bare.token,
      status: 200,
      label: "list(ticket)",
    });

    expect(all).toEqual([]);
  });

  it("the walk names a missing field: the document keeps `required` to the bottom", () => {
    // The serializer refuses a missing required field before the walk sees
    // it, so the walk's own eyes are proved here, on real answers each short
    // of one field: at the top, inside a nullable object, in an array's item,
    // and two arrays deep.
    const cases: [string, (string | number)[], string][] = [
      ["visitor(new)", ["visitorId"], "visitor(new).visitorId"],
      ["rated", ["chat", "rating", "up"], "rated.chat.rating.up"],
      ["thread", ["items", 0, "author", "name"], "thread.items[].author.name"],
      [
        "page(rich)",
        ["availability", "departments", 0, "state"],
        "page(rich).availability.departments[].state",
      ],
      [
        "page(rich)",
        ["widget", "config", "preChat", "fields", 2, "options", 0, "value"],
        "page(rich).widget.config.preChat.fields[].options[].value",
      ],
    ];
    for (const [label, at, missing] of cases) {
      const seen = walked.get(label);
      expect(seen, label).toBeDefined();
      const body = structuredClone(seen!.body);
      let parent = body as Record<string | number, unknown>;
      for (const step of at.slice(0, -1)) parent = parent[step] as typeof parent;
      expect(at.at(-1)! in parent, `${label}: ${missing} was there to cut`).toBe(true);
      delete parent[at.at(-1)!];
      const problems: string[] = [];
      walk(seen!.schema, body, label, problems, new Set());
      expect(problems, label).toEqual([missing]);
    }
  });

  it("is not vacuous: every array it rests on held an item, every object was filled", () => {
    for (const path of [
      "page(rich).widget.departments[]",
      "page(rich).availability.departments[]",
      "page(rich).widget.config.appearance",
      "page(rich).widget.config.texts",
      "page(rich).widget.config.preChat.fields[]",
      "page(rich).widget.config.preChat.fields[].options[]",
      "page(rich).widget.config.features",
      "page(sparse).widget.config",
      "opened.conversation.chat",
      "opened.message.author",
      "conversation(served).chat.agent",
      "rated.chat.rating",
      "conversation(ticket).ticket",
      "opened(ticket).conversation.ticket",
      "message(file).attachments[]",
      "thread.items[]",
      "thread.items[].attachments[]",
      "list.items[]",
      "list.items[].chat",
      "list(ticket).items[].ticket",
      "realtime.topics[]",
      "link",
      "file",
      "receipt",
      "transcript",
      "visitor(new)",
      "visitor(resumed)",
    ]) {
      expect(filled, path).toContain(path);
    }
    for (const state of [
      "online/-/-",
      "offline/outside_hours/at",
      "offline/outside_hours/null",
      "offline/unavailable/-",
    ]) {
      expect(states, state).toContain(state);
    }
  });
});
