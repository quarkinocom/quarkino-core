import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { VISITOR_STARTS_PER_MINUTE, WIDGET_VISITOR_STARTS_PER_MINUTE, visitorStillStands } =
  await import("../../../src/services/helpdesk/chat/visitor-identity.service.js");
const { limitsApi } = await import("../../../src/modules/kernel/public/limits.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { BANS, operator, rootOperator } = await import("../../helpers/helpdesk-desk.js");
const {
  base,
  headersOf,
  openChat,
  organization,
  prefix64,
  refusalOf,
  visitorOf,
  widget,
  widgetCall,
} = await import("../../helpers/helpdesk-widget.js");

/**
 * A ban at the widget's routes (#183 D9): a banned visitor, a banned address
 * and a banned /64 are refused, and answered exactly as an unrelated refusal
 * is (an unknown token's 401, a busy address's 429), so a ban is no oracle. A
 * lifted or expired ban lets them back; an open connection ends at its
 * recheck; another organisation's ban touches nobody here.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

/** The 43-character shape of a token nobody was given. */
const UNKNOWN_TOKEN = "A".repeat(43);

async function world() {
  const org = await organization();
  const w = await widget(org.id);
  const mod = await operator(app, org, ["helpdesk:moderate"]);
  return { org, w, mod };
}

async function ban(
  headers: Record<string, string>,
  body: { visitorId: string; covers?: string; expiresAt?: string },
) {
  // An address or /64 ban always ends, within 30 days: a day, unless the test says.
  const payload =
    body.covers && body.covers !== "visitor" && body.expiresAt === undefined
      ? { ...body, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
      : body;
  const res = await app.inject({ method: "POST", url: BANS, headers, payload });
  if (res.statusCode !== 201) throw new Error(`ban not made: ${res.statusCode} ${res.body}`);
  return res.json().ban as { id: string };
}

/** Every door a page knocks on with a token, as the visitor would. */
function doors(w: { key: string }, token: string, ip: string) {
  const as = { token, ip };
  return [
    () => widgetCall(app, "POST", `${base(w)}/visitors`, as, {}),
    () => widgetCall(app, "GET", `${base(w)}/conversations`, as),
    () =>
      widgetCall(app, "POST", `${base(w)}/conversations`, as, {
        body: "hello",
        clientMessageId: randomUUID(),
      }),
    () => widgetCall(app, "POST", `${base(w)}/realtime-tickets`, as),
  ];
}

/** The answer an unknown token gets at the same door: what a ban must look like. */
async function unknownTokenAnswer(w: { key: string }, ip: string) {
  return refusalOf(
    await widgetCall(app, "GET", `${base(w)}/conversations`, { token: UNKNOWN_TOKEN, ip }),
  );
}

/**
 * Every widget operation that takes the visitor header, read from the
 * published spec so that a route added later is in this list without anyone
 * remembering it. Each reaches a production caller of `resolveVisitor`
 * (`widgetCall`, or the visitor start's resume), which must pass the address.
 */
const VISITOR_OPERATIONS: { method: "GET" | "POST"; path: string }[] = (() => {
  const spec = JSON.parse(readFileSync("docs/endpoints/openapi.json", "utf8")) as {
    paths: Record<string, Record<string, { parameters?: { in: string; name: string }[] }>>;
  };
  const out: { method: "GET" | "POST"; path: string }[] = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    if (!path.startsWith("/helpdesk/widgets/{key}")) continue;
    for (const [method, op] of Object.entries(ops)) {
      const takesVisitor = (op.parameters ?? []).some(
        (p) => p.in === "header" && p.name === "x-helpdesk-visitor",
      );
      if (takesVisitor) out.push({ method: method.toUpperCase() as "GET" | "POST", path });
    }
  }
  return out;
})();

/** A body each operation's schema accepts, so the handler (and the ban) is reached. */
function requestFor(op: { method: string; path: string }): {
  headers: Record<string, string>;
  payload: unknown;
} {
  const PDF = Buffer.concat([
    Buffer.from("%PDF-1.7\n"),
    Buffer.alloc(64, 0x20),
    Buffer.from("%%EOF"),
  ]);
  if (op.path.endsWith("/attachments")) {
    const boundary = "----qcban";
    return {
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n` +
            "Content-Type: application/pdf\r\n\r\n",
        ),
        PDF,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    };
  }
  const bodies: Record<string, unknown> = {
    "/conversations": { body: "hello", clientMessageId: randomUUID() },
    "/messages": { body: "hello", clientMessageId: randomUUID() },
    "/rating": { up: true },
    "/receipts": { readSeq: 1 },
    "/transcript": {},
    "/typing": { active: true },
    "/end": {},
    "/visitors": {},
  };
  if (op.method === "GET") return { headers: {}, payload: undefined };
  const tail = Object.keys(bodies).find((t) => op.path.endsWith(t));
  return { headers: {}, payload: tail === undefined ? undefined : bodies[tail] };
}

describe("every production caller of resolveVisitor", () => {
  it("🔒 a banned visitor is the unknown token's 401 at every operation that takes the visitor header", async () => {
    expect(
      VISITOR_OPERATIONS.length,
      "the spec must list the widget's operations",
    ).toBeGreaterThanOrEqual(14);
    const { w, mod } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    const chat = await openChat(app, w, { token: v.token, ip });
    await ban(mod.headers, { visitorId: v.visitorId });

    for (const op of VISITOR_OPERATIONS) {
      const url = op.path
        .replace("{key}", w.key)
        .replace("/conversations/{id}", `/conversations/${chat.conversation.id}`)
        .replace("/attachments/{id}", "/attachments/cmz0000000000000000000000");
      const answer = async (token: string) => {
        const req = requestFor(op);
        const options: InjectOptions = {
          method: op.method,
          url,
          headers: { ...headersOf({ token }), ...req.headers },
          remoteAddress: ip,
        };
        if (req.payload !== undefined) options.payload = req.payload as InjectOptions["payload"];
        return app.inject(options);
      };
      const unknown = refusalOf(await answer(UNKNOWN_TOKEN));
      expect(unknown.status, `${op.method} ${op.path}: an unknown token must reach the 401`).toBe(
        401,
      );
      const banned = await answer(v.token);
      expect(
        refusalOf(banned),
        `${op.method} ${op.path} lets a banned visitor through, so its caller skipped the ban check: ${banned.statusCode} ${banned.body}`,
      ).toEqual(unknown);
    }
  });
});

describe("a banned visitor", () => {
  it("🔒 every door is the 401 an unknown token gets, word for word, and a lift lets it back", async () => {
    const { w, mod } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    await openChat(app, w, { token: v.token, ip });
    const made = await ban(mod.headers, { visitorId: v.visitorId });

    const expected = await unknownTokenAnswer(w, ip);
    expect(expected.status).toBe(401);
    for (const knock of doors(w, v.token, ip)) {
      const res = await knock();
      expect(
        refusalOf(res),
        `a banned visitor must be answered exactly as an unknown token: ${res.statusCode} ${res.body}`,
      ).toEqual(expected);
    }

    const lifted = await app.inject({
      method: "DELETE",
      url: `${BANS}/${made.id}`,
      headers: mod.headers,
    });
    expect(lifted.statusCode).toBe(204);
    const back = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip });
    expect(back.statusCode, "a lifted ban must let the visitor back").toBe(200);
    expect(back.json().total).toBe(1);
  });

  it("🔒 from any address: a visitor ban follows the visitor, not where it is", async () => {
    const { w, mod } = await world();
    const v = await visitorOf(app, w, prefix64()(1));
    await ban(mod.headers, { visitorId: v.visitorId });
    const elsewhere = prefix64()(9);
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: v.token,
      ip: elsewhere,
    });
    expect(refusalOf(res)).toEqual(await unknownTokenAnswer(w, elsewhere));
  });

  it("an expired ban refuses nothing", async () => {
    const { org, w } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    await prisma.helpdeskBan.create({
      data: {
        organizationId: org.id,
        visitorId: v.visitorId,
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip });
    expect(res.statusCode, "an expired ban must refuse nothing").toBe(200);
  });

  it("a ban that expires later stands until then", async () => {
    const { w, mod } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    await ban(mod.headers, {
      visitorId: v.visitorId,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip });
    expect(res.statusCode).toBe(401);
  });

  it("🔒 its open connection does not stand at the next recheck, and does again once lifted", async () => {
    const { w, mod } = await world();
    const v = await visitorOf(app, w, prefix64()(1));
    expect(await visitorStillStands(v.visitorId)).toBe(true);
    const made = await ban(mod.headers, { visitorId: v.visitorId });
    expect(
      await visitorStillStands(v.visitorId),
      "a banned visitor's connection must not stand at its recheck",
    ).toBe(false);
    await app.inject({ method: "DELETE", url: `${BANS}/${made.id}`, headers: mod.headers });
    expect(await visitorStillStands(v.visitorId)).toBe(true);
  });
});

describe("a banned address", () => {
  it("🔒 `address` refuses that one address, and not its neighbour in the same /64", async () => {
    const { w, mod } = await world();
    const net = prefix64();
    const banned = await visitorOf(app, w, net(1));
    // Another visitor, from the banned address, before the ban.
    const sameAddress = await visitorOf(app, w, net(1));
    const neighbour = await visitorOf(app, w, net(2));
    await ban(mod.headers, { visitorId: banned.visitorId, covers: "address" });

    const refused = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: sameAddress.token,
      ip: net(1),
    });
    expect(
      refusalOf(refused),
      "another visitor from the banned address must be refused as an unknown token is",
    ).toEqual(await unknownTokenAnswer(w, net(1)));

    const ok = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: neighbour.token,
      ip: net(2),
    });
    expect(ok.statusCode, "an address ban must not reach the rest of the /64").toBe(200);
    // And the neighbour starts a new visitor freely.
    const fresh = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: net(3) }, {});
    expect(fresh.statusCode).toBe(201);
  });

  it("🔒 a new visitor from a banned address is the 429 a busy address gets, word for word", async () => {
    const { w, mod } = await world();
    const net = prefix64();
    const v = await visitorOf(app, w, net(1));
    await ban(mod.headers, { visitorId: v.visitorId, covers: "address" });

    const start = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: net(1) }, {});

    // What a busy address gets: eleven starts from one fresh /64.
    const busy = prefix64();
    let limited = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: busy(1) }, {});
    for (let i = 0; i < VISITOR_STARTS_PER_MINUTE && limited.statusCode === 201; i += 1) {
      limited = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: busy(1) }, {});
    }
    expect(limited.statusCode).toBe(429);
    expect(
      refusalOf(start),
      `a banned address's start must be answered as a busy address's: ${start.body}`,
    ).toEqual(refusalOf(limited));
    const wait = Number(start.headers["retry-after"]);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    expect(await prisma.helpdeskVisitor.count({ where: { widgetId: w.id } })).toBe(
      1 + VISITOR_STARTS_PER_MINUTE,
    );
  });

  it("🔒 `bucket` refuses another address of the same /64, and not another /64", async () => {
    const { w, mod } = await world();
    const net = prefix64();
    const banned = await visitorOf(app, w, net(1));
    const neighbour = await visitorOf(app, w, net(2));
    const other = prefix64();
    const outsider = await visitorOf(app, w, other(1));
    await ban(mod.headers, { visitorId: banned.visitorId, covers: "bucket" });

    const refused = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: neighbour.token,
      ip: net(0xbeef),
    });
    expect(
      refusalOf(refused),
      "a bucket ban must refuse another address of the same /64 as an unknown token",
    ).toEqual(await unknownTokenAnswer(w, net(0xbeef)));
    const start = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: net(7) }, {});
    expect(start.statusCode, "a bucket ban must refuse a new visitor from the /64").toBe(429);
    expect(refusalOf(start).key).toBe("helpdesk.visitor_start_limited");

    const ok = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token: outsider.token,
      ip: other(1),
    });
    expect(ok.statusCode, "a bucket ban must not reach another /64").toBe(200);
  });

  it("🔒 an IPv4 address is its own bucket", async () => {
    const { w, mod } = await world();
    const v = await visitorOf(app, w, "198.51.100.7");
    await ban(mod.headers, { visitorId: v.visitorId, covers: "bucket" });
    expect(
      (await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: "198.51.100.7" }, {})).statusCode,
    ).toBe(429);
    expect(
      (await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: "198.51.100.8" }, {})).statusCode,
    ).toBe(201);
  });

  it("🔒 another organisation's ban of an address touches nobody here", async () => {
    const { w: theirs, mod } = await world();
    const net = prefix64();
    const v = await visitorOf(app, theirs, net(1));
    await ban(mod.headers, { visitorId: v.visitorId, covers: "bucket" });

    const mine = await widget((await organization()).id);
    const start = await widgetCall(app, "POST", `${base(mine)}/visitors`, { ip: net(1) }, {});
    expect(start.statusCode, "a ban is its own organisation's").toBe(201);
  });

  it("no address is stored: the ban holds the visitor's keyed digests only", async () => {
    const { w, mod } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    await ban(mod.headers, { visitorId: v.visitorId, covers: "bucket" });
    const row = await prisma.helpdeskBan.findFirstOrThrow({ where: { visitorId: v.visitorId } });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(row.bucketHash).toBe(visitor.bucketHash);
    expect(row.bucketHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(ip.split("::")[0]);
    expect(JSON.stringify(visitor)).not.toContain(ip.split("::")[0]);
  });
});

describe("the per-widget ceiling on new visitors", () => {
  it("🔒 past it a new visitor is the busy 429 from any address, and a returning one is never counted", async () => {
    const { w } = await world();
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    for (let i = 0; i < WIDGET_VISITOR_STARTS_PER_MINUTE; i += 1) {
      await limitsApi.hit(`helpdesk:visitor-start:w:${w.id}`, {
        limit: WIDGET_VISITOR_STARTS_PER_MINUTE,
        windowSeconds: 60,
      });
    }
    const fresh = await widgetCall(app, "POST", `${base(w)}/visitors`, { ip: prefix64()(1) }, {});
    expect(fresh.statusCode, "the widget's ceiling must hold a new visitor back").toBe(429);
    expect(refusalOf(fresh).key).toBe("helpdesk.visitor_start_limited");
    const resumed = await widgetCall(
      app,
      "POST",
      `${base(w)}/visitors`,
      { token: v.token, ip },
      {},
    );
    expect(resumed.statusCode).toBe(200);

    // Another widget's ceiling is its own.
    const other = await widget(w.organizationId);
    const elsewhere = await widgetCall(
      app,
      "POST",
      `${base(other)}/visitors`,
      { ip: prefix64()(1) },
      {},
    );
    expect(elsewhere.statusCode).toBe(201);
  });
});

describe("the instance's own organisation", () => {
  it("🔒 an operator of `org_root` bans a visitor of its widget, and lifts the ban", async () => {
    const w = await widget(ROOT_ORGANIZATION_ID);
    const mod = await rootOperator(app, ["helpdesk:moderate"]);
    const ip = prefix64()(1);
    const v = await visitorOf(app, w, ip);
    const made = await ban(mod.headers, { visitorId: v.visitorId, covers: "address" });
    expect(
      (await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip })).statusCode,
    ).toBe(401);
    const listed = await app.inject({ method: "GET", url: BANS, headers: mod.headers });
    expect(listed.json().bans.map((b: { id: string }) => b.id)).toEqual([made.id]);
    await app.inject({ method: "DELETE", url: `${BANS}/${made.id}`, headers: mod.headers });
    expect(
      (await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token, ip })).statusCode,
    ).toBe(200);
  });
});
