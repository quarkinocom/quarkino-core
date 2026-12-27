import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What support SAW, through the wire (M64 T64.3, #171).
 *
 * The structural rule next door proves the SET is a classification with no
 * members. This proves the mechanism fires at all — that a read made inside a
 * visit reaches the two tables, that a read made outside one reaches neither,
 * and that the write is off the request's critical path.
 *
 * The sharpest case in the file is the last: a recording table that cannot be
 * written must not break a support session. A feature that watches operators
 * and takes the site down when its own table is slow gets turned off, and after
 * that nobody is watching anybody.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { asUser, asBareAdmin } = await import("../helpers/actors.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../src/services/auth/token.service.js");
const { flushVisitReads, witnessRead } =
  await import("../../src/services/security/support-visit-recording.js");

/** The root reads every visit; what a tenant reads is `support-visits.test.ts`. */
const EVERY_VISIT = { organizationId: "org_root", orgScope: "all_orgs" } as const;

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

const unique = () => Math.random().toString(36).slice(2, 10);

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  throw new Error(`no ${name} cookie`);
}

async function operator() {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: {
        create: [{ capability: "impersonation:manage" }, { capability: "users:manage" }],
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);
  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
  };
}

async function startVisit(op: { id: string; cookie: string }, subjectId: string) {
  const res = await app.inject({
    method: "POST",
    url: `/admin/users/${subjectId}/impersonate`,
    headers: { cookie: op.cookie },
  });
  expect(res.statusCode).toBe(200);
  const row = await prisma.auditLog.findFirstOrThrow({
    where: { action: "impersonation.start", actorId: op.id },
    orderBy: { createdAt: "desc" },
  });
  return {
    visitId: row.impersonationVisitId!,
    cookie: `access_token=${cookieValue(res, "access_token")}`,
  };
}

/**
 * The flush happens on `onResponse` and is deliberately not awaited (AC 8), so
 * a test that asserted immediately would race it. Polling is the honest way to
 * wait for something that is honestly asynchronous.
 */
async function settled<T>(read: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 60; i += 1) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the recording never arrived");
}

/* --- AC 1, AC 2: the counters -------------------------------------------- */

describe("volume counters, permanent and naming nothing (AC 1)", () => {
  it("counts what a visit touched, and how much of it was personal", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });

    const stat = await settled(() =>
      prisma.supportVisitStat.findUnique({ where: { visitId: visit.visitId } }),
    );
    expect(stat.recordsRead).toBeGreaterThan(0);
    // `/auth/me` reads the User — which is personal — so the personal counter
    // must have moved too. A counter that only ever counted the denominator
    // would look like it worked.
    expect(stat.personalRecordsRead).toBeGreaterThan(0);
    expect(stat.requestCount).toBeGreaterThan(0);
    expect(stat.models).toContain("User");
  });

  it("🔒 the permanent row names nobody", async () => {
    // The whole reason it may be kept forever. If a user id ever appears on
    // this row, the retention argument for it collapses.
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });

    const stat = await settled(() =>
      prisma.supportVisitStat.findUnique({ where: { visitId: visit.visitId } }),
    );
    const serialised = JSON.stringify(stat);
    expect(serialised).not.toContain(customer.id);
    expect(serialised).not.toContain(op.id);
    expect(serialised).not.toContain(customer.email);
  });

  it("accumulates across requests rather than replacing", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });
    const first = await settled(() =>
      prisma.supportVisitStat.findUnique({ where: { visitId: visit.visitId } }),
    );
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });
    const second = await settled(async () => {
      const row = await prisma.supportVisitStat.findUnique({
        where: { visitId: visit.visitId },
      });
      return row && row.requestCount > first.requestCount ? row : null;
    });
    expect(second.recordsRead).toBeGreaterThan(first.recordsRead);
    expect(second.lastAt.getTime()).toBeGreaterThanOrEqual(first.firstAt.getTime());
  });
});

/* --- AC 3, AC 4: the read rows ------------------------------------------- */

describe("read rows, for the declared set only (AC 3, AC 4)", () => {
  it("writes a row naming the model and the record, and nothing else", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });

    const rows = await settled(async () => {
      const found = await prisma.supportVisitRead.findMany({
        where: { visitId: visit.visitId },
      });
      return found.length > 0 ? found : null;
    });
    const user = rows.find((r) => r.model === "User");
    expect(user, "reading the account must leave a row").toBeDefined();
    expect(user!.recordId).toBe(customer.id);
    expect(user!.subjectUserId).toBe(customer.id);
    expect(user!.route).toBe("/auth/me");
    // 🔒 The columns ARE the record. There is nowhere for a payload to live.
    expect(Object.keys(user!).sort()).toEqual([
      "at",
      "id",
      "model",
      "recordId",
      "route",
      "subjectUserId",
      "visitId",
    ]);
  });

  it("🔴 a personal model read by raw SQL leaves its row too (#334)", async () => {
    // `$queryRaw` names no model, so the client's extension cannot see it: the
    // delivery seats of an order page say themselves what they read.
    await seedOrderWorkflowForTest();
    const customer = await asUser(app);
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: customer.id,
      email: "buyer@example.test",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
    });
    const method = await prisma.shippingMethod.create({
      data: { key: "courier", title: "Courier", deliveryType: "HOME_DELIVERY" },
    });
    const slot = await prisma.shippingSlot.create({
      data: { methodId: method.id, label: "A", startTime: "09:00", endTime: "12:00", capacity: 9 },
    });
    const seat = await prisma.slotBooking.create({
      data: { slotId: slot.id, orderId: order.id, slotDate: "2027-03-05" },
    });
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    const res = await app.inject({
      method: "GET",
      url: "/me/orders",
      headers: { cookie: visit.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);

    const row = await settled(() =>
      prisma.supportVisitRead.findFirst({
        where: { visitId: visit.visitId, model: "SlotBooking" },
      }),
    );
    expect(row.recordId).toBe(seat.id);
  });

  it("🔴 counts a non-personal read and writes NO row for it", async () => {
    // "Log every GET" is the drift R64.2 names, asserted against the real
    // tables rather than against the buffer.
    //
    // Driven through `flushVisitReads` rather than through a route, and the
    // reason is a discovery worth recording: an empty result records nothing —
    // `idsFrom([])` is `[]` — and in a freshly reset database almost every
    // table is empty. A route-driven version of this assertion looked like it
    // worked and read only `User`, which is personal, so it would have passed
    // no matter what the recorder did. The non-vacuity control below is what
    // caught that.
    const { personalData } = await import("../../src/services/privacy/personal-data.js");
    const isPersonal = (model: string) => personalData()[model]?.holds === "personal";
    expect(isPersonal("Order"), "the fixture's personal model must be personal").toBe(true);
    expect(isPersonal("Menu"), "the fixture's control model must NOT be personal").toBe(false);

    // Built through `witnessRead` rather than by hand, so the CLASSIFICATION is
    // in the path this test exercises. A hand-built buffer would prove only
    // that the writer stores what it is given, which is the half that was never
    // in doubt.
    const buffer = {
      visitId: "mixed",
      subjectUserId: null,
      route: "/x",
      total: 0,
      models: new Set<string>(),
      personal: [] as { model: string; recordId: string | null }[],
    };
    witnessRead(buffer, "Menu", [{ id: "m1" }, { id: "m2" }]);
    witnessRead(buffer, "Order", [{ id: "o1" }]);
    await flushVisitReads(buffer);

    const stat = await prisma.supportVisitStat.findUniqueOrThrow({ where: { visitId: "mixed" } });
    // Everything is COUNTED…
    expect(stat.recordsRead).toBe(3);
    expect([...stat.models].sort()).toEqual(["Menu", "Order"]);
    // …and only the personal is NAMED. That gap is the whole design.
    expect(stat.personalRecordsRead).toBe(1);
    const rows = await prisma.supportVisitRead.findMany({ where: { visitId: "mixed" } });
    expect(rows.map((r) => r.model)).toEqual(["Order"]);
    expect(rows.map((r) => r.model).filter((m) => !isPersonal(m))).toEqual([]);
  });
});

/* --- outside a visit, nothing is recorded -------------------------------- */

describe("🔴 nothing is recorded outside a support visit", () => {
  it("records nothing for the operator's own admin work", async () => {
    const customer = await asUser(app);
    const op = await operator();
    // A read of the customer's record from the operator's OWN session — the
    // same rows, the same tables, no visit.
    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: op.cookie },
    });
    expect(res.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await prisma.supportVisitRead.count()).toBe(0);
    expect(await prisma.supportVisitStat.count()).toBe(0);
  });

  it("records nothing for an ordinary customer reading their own account", async () => {
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${pair.accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await prisma.supportVisitRead.count()).toBe(0);
  });
});

/* --- AC 8: off the critical path ----------------------------------------- */

describe("🔴 recording never fails the read (AC 8)", () => {
  it("answers the request even when the recording cannot be written", async () => {
    // The buffer names a visit; the write is attempted and swallowed. What
    // matters is that `flushVisitReads` resolves rather than rejecting — the
    // response has already gone out by the time it runs, and a rejection here
    // becomes an unhandled rejection in a live process.
    await expect(
      flushVisitReads({
        visitId: "v",
        subjectUserId: "nope",
        route: "/x",
        total: 1,
        models: new Set(["User"]),
        // A record id long past the column's own limits, so the insert fails.
        personal: [{ model: "User", recordId: "x".repeat(100_000) }],
      }),
    ).resolves.toBeUndefined();
  });

  it("writes nothing at all when the request read nothing", async () => {
    await flushVisitReads({
      visitId: "empty",
      subjectUserId: null,
      route: "/x",
      total: 0,
      models: new Set(),
      personal: [],
    });
    expect(await prisma.supportVisitStat.findUnique({ where: { visitId: "empty" } })).toBeNull();
  });
});

/* --- AC 2: the number is what a supervision view sorts by ---------------- */

describe("🔴 the counters are what the supervision view sorts by (AC 2)", () => {
  it("orders the whole set by volume, not the page somebody was already seeing", async () => {
    // The claim: "show me the heaviest visits" must not mean "of the twenty
    // most recent, show me the heaviest". So three visits are made, the OLDEST
    // is given the most reads, and it must come first.
    const { listSupportVisits } =
      await import("../../src/services/security/support-visit.service.js");
    const customer = await asUser(app);
    const op = await operator();
    const visits = [
      await startVisit(op, customer.id),
      await startVisit(op, customer.id),
      await startVisit(op, customer.id),
    ];
    await prisma.supportVisitStat.createMany({
      data: visits.map((v, i) => ({
        visitId: v.visitId,
        // The oldest visit is the busiest.
        recordsRead: 300 - i * 100,
        personalRecordsRead: i * 10,
        models: ["User"],
        requestCount: 1,
        firstAt: new Date(),
        lastAt: new Date(),
      })),
      skipDuplicates: true,
    });

    const newestFirst = await listSupportVisits({}, EVERY_VISIT);
    expect(newestFirst.visits[0]!.visitId).toBe(visits[2]!.visitId);

    const busiestFirst = await listSupportVisits({ sort: "-recordsRead" }, EVERY_VISIT);
    expect(busiestFirst.visits[0]!.visitId).toBe(visits[0]!.visitId);
    expect(busiestFirst.visits[0]!.volume?.recordsRead).toBe(300);

    // And the other counter orders independently — a visit that read a LOT of
    // rows and a visit that read a lot of PEOPLE are different concerns.
    const mostPeople = await listSupportVisits({ sort: "-personalRecordsRead" }, EVERY_VISIT);
    expect(mostPeople.visits[0]!.visitId).toBe(visits[2]!.visitId);
  });

  it("carries the counters on the visit, and null when nothing was recorded", async () => {
    const { supportVisit } = await import("../../src/services/security/support-visit.service.js");
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: visit.cookie } });
    await settled(() => prisma.supportVisitStat.findUnique({ where: { visitId: visit.visitId } }));

    const detail = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(detail.visit.volume).not.toBeNull();
    expect(detail.visit.volume!.recordsRead).toBeGreaterThan(0);
    expect(detail.visit.volume!.distinctModels).toBeGreaterThan(0);

    // A visit nothing was recorded for reports null rather than zero: "read
    // nothing" and "recording failed" are the same shape, and the view must not
    // pretend to tell them apart (AC 8's corollary).
    const untouched = await startVisit(op, customer.id);
    const quiet = await supportVisit(untouched.visitId, EVERY_VISIT);
    expect(quiet.visit.volume).toBeNull();
  });
});

/* --- AC 5, AC 6, AC 7: the classifications ------------------------------- */

describe("the two records are classified against each other (AC 5, AC 6, AC 7)", () => {
  it("the evidence expires and the measurement does not", async () => {
    const { retentionPolicy } = await import("../../src/services/retention/policy.js");
    const reads = retentionPolicy().SupportVisitRead;
    const stats = retentionPolicy().SupportVisitStat;
    // Narrowed with an assertion rather than a `&&` chain: the chain compiles
    // under a loose tsconfig and fails under the gate's `tsconfig.test.json`,
    // which is the one that counts.
    expect(reads, "the evidence must be declared purgeable").toBeDefined();
    if (reads?.class !== "purgeable") throw new Error("SupportVisitRead is not purgeable");
    expect(stats?.class).toBe("retained");
    // AC 5 — a settingKey and a floor, not a bare number: a window an operator
    // can set is a window an operator can set wrongly.
    expect(reads.window.by).toBe("age");
    if (reads.window.by !== "age") throw new Error("the window is not age-bounded");
    expect(reads.window.settingKey).toBe("support_read_retention_days");
    expect(reads.window.floorDays ?? 0).toBeGreaterThan(0);
  });

  it("AC 6 — a record of whose data was viewed is personal data", async () => {
    const { personalData } = await import("../../src/services/privacy/personal-data.js");
    const entry = personalData().SupportVisitRead;
    if (entry?.holds !== "personal") throw new Error("SupportVisitRead must hold personal data");
    // AC 7 — the erasure answer, in writing rather than in a conversation.
    expect(entry.erase).toBe("retain");
    expect(entry.reason ?? "").toMatch(/window|expires/i);
  });

  it("and the counters hold no personal data at all", async () => {
    const { personalData } = await import("../../src/services/privacy/personal-data.js");
    expect(personalData().SupportVisitStat?.holds).toBe("none");
  });
});
