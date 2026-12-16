import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Every date-ranged list reads a Persian day, bounded at the instance's
 * midnight (#708).
 *
 * T62.3 wired the transactions grid and left fifty-one contracts refusing
 * `dateCalendar` with a 400. #708 wired them all. This file proves it in two
 * halves, because neither alone is enough:
 *
 * 1. **The sweep.** Every operation the document says takes `dateCalendar`
 *    and needs no path parameter is called with a Persian bound, and must
 *    answer 200. That is what catches a missing piece at runtime: a contract
 *    that does not declare the calendar answers 400, and one whose resolve
 *    site forgot to build the context throws — the contract makes that a loud
 *    programmer error, never a quiet Gregorian read. A 200 does NOT prove the
 *    boundary is right: `1405-01-01` read as a Gregorian date is a valid date
 *    in the fifteenth century. The routes with a path parameter are held by
 *    the static half in `list-contract-resolved.test.ts`, which requires the
 *    context on every declaring route's chain.
 *
 * 2. **The boundary.** On surfaces chosen for how they reach the context, the
 *    same two rows either side of Tehran midnight on 1 Farvardin 1405:
 *    - a customer's own list on the shared baseline contract (`/me/orders`);
 *    - the list M54 deliberately left unwired (`/me/phones`);
 *    - an operator grid on a column that is not `createdAt` (`paidFrom`);
 *    - a context handed through a repository (`/admin/collections`);
 *    - the merged activity feed, one row from each of its two tables.
 *
 * The dates are the transactions grid's (`instance-calendar.test.ts`): 1
 * Farvardin 1405 begins at 2026-03-20T20:30Z. The row inside the day is BEFORE
 * UTC midnight, so a UTC-day reading excludes it; the row outside is 29 Esfand
 * 1404, which an off-by-one conversion would admit.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asDeveloper, asUser } = await import("../helpers/actors.js");
const { recordAudit } = await import("../../src/services/audit/audit.service.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

/** 01:00 Tehran on 21 March 2026 — 1 Farvardin 1405, still 20 March in UTC. */
const INSIDE = new Date("2026-03-20T21:30:00.000Z");
/** 22:30 Tehran on 20 March 2026 — 29 Esfand 1404, the day before. */
const OUTSIDE = new Date("2026-03-20T19:00:00.000Z");

async function inTehran(): Promise<void> {
  await prisma.setting.create({
    data: {
      key: "reports_timezone",
      group: "commerce",
      label: "reports_timezone",
      type: "SELECT",
      value: "Asia/Tehran",
    },
  });
}

const PERSIAN_DAY = (stem: string) =>
  `dateCalendar=persian&${stem}From=1405-01-01&${stem}To=1405-01-02`;

interface Parameter {
  in: string;
  name: string;
}

interface CalendarOperation {
  method: string;
  path: string;
  /** The first date range the operation declares, as its parameter stem. */
  stem: string;
  pathParams: number;
}

/** Every operation whose querystring offers `dateCalendar`, as the document states it. */
function calendarOperations(): CalendarOperation[] {
  const spec = app.swagger() as {
    paths: Record<string, Record<string, { parameters?: Parameter[] }>>;
  };
  const out: CalendarOperation[] = [];
  for (const [path, operations] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      const parameters = operation.parameters ?? [];
      if (!parameters.some((p) => p.in === "query" && p.name === "dateCalendar")) continue;
      const from = parameters.find((p) => p.in === "query" && p.name.endsWith("From"));
      out.push({
        method: method.toUpperCase(),
        path,
        stem: from ? from.name.slice(0, -"From".length) : "",
        pathParams: parameters.filter((p) => p.in === "path").length,
      });
    }
  }
  return out;
}

/**
 * A parameter a route requires before it answers at all, unrelated to the
 * calendar. Named here so the sweep does not have to be told to tolerate a 400.
 */
const REQUIRED_QUERY: Readonly<Record<string, string>> = {
  "GET /admin/saved-views/": "resource=orders",
  // Whose wallets: the operator view is one customer's, and an id nobody holds
  // is an empty page rather than a refusal.
  "GET /admin/wallets/": "userId=clnever00000000000000000",
};

/** Features that ship off and gate a swept list behind a 404. */
const FEATURES_OFF_BY_DEFAULT = ["wallet", "webhooks"];

describe("every date-ranged list answers a Persian bound (#708)", () => {
  it("answers 200 on every operation without a path parameter", async () => {
    for (const key of FEATURES_OFF_BY_DEFAULT) {
      await prisma.featureFlag.upsert({
        where: { key },
        update: { enabled: true },
        create: { key, enabled: true },
      });
    }
    await bustFeatureStatesCache();
    const developer = await asDeveloper(app);
    const customer = await asUser(app);

    const operations = calendarOperations();
    const flat = operations.filter((op) => op.pathParams === 0);
    // Measured 2026-09-22: 76 operations offer `dateCalendar`, 61 of them with
    // no path parameter. Floors about ten per cent under — a sweep that found
    // nothing would pass every assertion below.
    expect(
      operations.length,
      "the document offers the calendar on far fewer lists",
    ).toBeGreaterThan(68);
    expect(flat.length, "the swept population has collapsed").toBeGreaterThan(55);

    const failures: string[] = [];
    for (const op of flat) {
      const key = `${op.method} ${op.path}`;
      const extra = REQUIRED_QUERY[key] ? `&${REQUIRED_QUERY[key]}` : "";
      const res = await app.inject({
        method: op.method as "GET",
        url: `${op.path}?dateCalendar=persian&${op.stem}From=1405-01-01${extra}`,
        headers: { cookie: (op.path.startsWith("/admin") ? developer : customer).cookie! },
      });
      if (res.statusCode !== 200)
        failures.push(`${key} → ${res.statusCode} ${res.body.slice(0, 140)}`);
    }
    expect(
      failures,
      `lists that did not answer a Persian bound:\n  ${failures.join("\n  ")}`,
    ).toEqual([]);
    // 12.2 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("every REQUIRED_QUERY row still names a swept operation", () => {
    const swept = new Set(
      calendarOperations()
        .filter((op) => op.pathParams === 0)
        .map((op) => `${op.method} ${op.path}`),
    );
    expect(Object.keys(REQUIRED_QUERY).filter((key) => !swept.has(key))).toEqual([]);
  });
});

describe("the day begins at the instance's midnight, on every kind of surface (#708)", () => {
  it("a customer's own orders — the shared baseline contract", async () => {
    await inTehran();
    const customer = await asUser(app);
    const order = (number: string, createdAt: Date) =>
      prisma.order.create({
        data: {
          orderNumber: number,
          userId: customer.id,
          email: customer.email,
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
          createdAt,
        },
      });
    const inside = await order("CAL-IN", INSIDE);
    await order("CAL-OUT", OUTSIDE);

    const res = await app.inject({
      method: "GET",
      url: `/me/orders?${PERSIAN_DAY("created")}`,
      headers: { cookie: customer.cookie! },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().orders.map((o: { id: string }) => o.id)).toEqual([inside.id]);
    expect(res.json().total).toBe(1);
  });

  it("a customer's own phones — the list M54 left unwired", async () => {
    await inTehran();
    const customer = await asUser(app);
    const inside = await prisma.userPhone.create({
      data: { userId: customer.id, number: "+989120000001", createdAt: INSIDE },
    });
    await prisma.userPhone.create({
      data: { userId: customer.id, number: "+989120000002", createdAt: OUTSIDE },
    });

    const res = await app.inject({
      method: "GET",
      url: `/me/phones?${PERSIAN_DAY("created")}`,
      headers: { cookie: customer.cookie! },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().phones.map((p: { id: string }) => p.id)).toEqual([inside.id]);
  });

  it("an operator's orders grid, on `paidAt` rather than `createdAt`", async () => {
    await inTehran();
    const admin = await asAdmin(app);
    const order = (number: string, paidAt: Date) =>
      prisma.order.create({
        data: {
          orderNumber: number,
          email: "buyer@example.com",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
          paymentStatus: "PAID",
          paidAt,
        },
      });
    const inside = await order("PAID-IN", INSIDE);
    await order("PAID-OUT", OUTSIDE);

    const res = await app.inject({
      method: "GET",
      url: `/admin/orders?${PERSIAN_DAY("paid")}`,
      headers: { cookie: admin.cookie! },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().orders.map((o: { id: string }) => o.id)).toEqual([inside.id]);
  });

  it("collections — a context the service builds and hands through a repository", async () => {
    await inTehran();
    const admin = await asAdmin(app);
    const inside = await prisma.collection.create({
      data: { key: "nowruz", title: "Nowruz", createdAt: INSIDE },
    });
    await prisma.collection.create({
      data: { key: "esfand", title: "Esfand", createdAt: OUTSIDE },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/collections?${PERSIAN_DAY("created")}`,
      headers: { cookie: admin.cookie! },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().collections.map((c: { id: string }) => c.id)).toEqual([inside.id]);
  });

  it("the security activity feed — one row from each half of the merge, each bounded", async () => {
    await inTehran();
    const customer = await asUser(app);
    for (const createdAt of [INSIDE, OUTSIDE]) {
      await prisma.loginAttempt.create({
        data: {
          userId: customer.id,
          email: customer.email,
          success: true,
          method: "otp",
          context: "customer",
          createdAt,
        },
      });
      await recordAudit({
        actorId: customer.id,
        action: "account.2fa.enable",
        targetType: "user",
        targetId: customer.id,
      });
    }
    // The audit writer stamps `now`; move the two rows onto the boundary.
    const audits = await prisma.auditLog.findMany({
      where: { action: "account.2fa.enable" },
      orderBy: { createdAt: "asc" },
    });
    await prisma.auditLog.update({ where: { id: audits[0]!.id }, data: { createdAt: INSIDE } });
    await prisma.auditLog.update({ where: { id: audits[1]!.id }, data: { createdAt: OUTSIDE } });
    // The feed stops at the retention horizon; these dates are in its past.
    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "Retention",
        type: "NUMBER",
        value: 36500,
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/me/security/activity?${PERSIAN_DAY("created")}`,
      headers: { cookie: customer.cookie! },
    });

    expect(res.statusCode).toBe(200);
    const items = res.json().items as { type: string; at: string }[];
    expect(items.map((item) => item.type).sort()).toEqual(["account.2fa.enable", "sign_in"]);
    expect(items.every((item) => item.at === INSIDE.toISOString())).toBe(true);
  });
});
