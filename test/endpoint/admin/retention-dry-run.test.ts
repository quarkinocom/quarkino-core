import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { purgeJobs, purgeCutoff, runAllPurgeJobs, windowDaysFor } =
  await import("../../../src/services/retention/registry.js");

/**
 * What a purge would take, before it runs (M56 T56.2, #231).
 *
 * The endpoint exists because a scheduled delete loop ran over production data
 * with no way to ask what it would take. So the cases that matter are not the
 * shape of the response — they are that the numbers come from the same
 * predicate the delete uses, that the report says what it cannot see, and that
 * naming records about to be deleted does not become a way to read them.
 */

describe("GET /admin/retention/dry-run — what the next sweep would take", () => {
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

  const get = (cookie?: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: "GET",
      url: "/admin/retention/dry-run",
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    });

  const seedOverdueLoginAttempt = (overrides: Record<string, unknown> = {}) =>
    prisma.loginAttempt.create({
      data: {
        email: "long-ago@example.com",
        success: false,
        method: "password",
        context: "customer",
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
        ...overrides,
      },
    });

  // ---------------------------------------------------------------------------
  // 🔒 The gate. It names records that are about to be deleted, so it is gated
  // exactly as the retention report beside it is.
  // ---------------------------------------------------------------------------

  it("S1 401 — refuses a guest", async () => {
    const response = await get();
    expect(response.statusCode).toBe(401);
  });

  it("S2 403 — refuses a signed-in customer", async () => {
    const user = await asUser(app);
    const response = await get(user.cookie);
    expect(response.statusCode).toBe(403);
  });

  it("S3 403 — refuses an operator who does not hold settings:manage", async () => {
    const operator = await asAdminWithout(app, "settings:manage");
    const response = await get(operator.cookie);
    expectError(response, 403);
  });

  // ---------------------------------------------------------------------------
  // The answer.
  // ---------------------------------------------------------------------------

  it("S4 200 — reports the count and a bounded sample of identifiers for each registered job", async () => {
    const row = await seedOverdueLoginAttempt();
    const admin = await asAdmin(app, ["settings:manage"]);

    const response = await get(admin.cookie);

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(typeof body.runAt).toBe("string");
    expect(body.totalRows).toBe(1);
    const loginAttempts = body.rows.find(
      (entry: { model: string }) => entry.model === "LoginAttempt",
    );
    expect(loginAttempts.job).toBe("login_attempts");
    // The unit that owns the table, composed or not (M72 T72.7).
    expect(loginAttempts.owner).toBe("kernel");
    expect(loginAttempts.count).toBe(1);
    expect(loginAttempts.sample).toEqual([row.id]);
    expect(loginAttempts.sampleTruncated).toBe(false);
    expect(loginAttempts.cutoff).toBeTruthy();
  });

  it("S6 200 🔒 — carries identifiers and never the data inside the rows", async () => {
    await seedOverdueLoginAttempt({
      email: "sentinel-address@example.com",
      ipAddress: "203.0.113.77",
      userAgent: "SentinelAgent/9.9",
    });
    const admin = await asAdmin(app, ["settings:manage"]);

    const response = await get(admin.cookie);

    // On the response BYTES. The claim is that the personal data did not reach
    // the operator, and no assertion about the shape of the object can make it.
    for (const sentinel of ["203.0.113.77", "SentinelAgent/9.9", "sentinel-address@example.com"]) {
      expect(response.body, `"${sentinel}" reached the dry-run response`).not.toContain(sentinel);
    }
  });

  it("S7 200 — names every deletion path it cannot see, so a full-looking report is not read as full", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const body = (await get(admin.cookie)).json();

    expect(body.notCovered.map((gap: { key: string }) => gap.key)).toEqual([
      "retention.gap.export_files",
      "retention.gap.count_bounded",
      "retention.gap.cascades",
    ]);
    // Resolved prose, not a bare key — an operator reads this, and a key is not
    // an explanation.
    for (const gap of body.notCovered) {
      expect(gap.title).not.toBe(gap.key);
      expect(gap.detail.length).toBeGreaterThan(gap.title.length);
    }
  });

  it("S5 200 — reports nothing due as zero, and no table as unclaimed at all", async () => {
    // This used to assert the OTHER half of the distinction too, using
    // `WebhookEvent` as its stand-in for a purgeable table nobody purges. #735
    // registered a job for it — and for sixteen others — so that half no longer
    // has an example, and asserting the absence is now the stronger claim: the
    // dry-run's `job: null` branch is a fail-safe for a purgeable model somebody
    // adds without a job, not a state this instance is in.
    //
    // The distinction it guards is unchanged and still the point. A null count
    // means nothing purges this table; a zero count means a sweep ran the
    // predicate and found nothing due. Collapsing them would let an operator
    // read "0" as "handled, nothing to do" about a table that grows for ever.
    const admin = await asAdmin(app, ["settings:manage"]);

    const body = (await get(admin.cookie)).json();

    const unclaimed = body.rows.filter((row: { job: string | null }) => row.job === null);
    expect(
      unclaimed.map((row: { model: string }) => row.model),
      "these purgeable models have no purge job, so their retention window is documentation " +
        "and the table grows without bound. Register a job in `retention/registry.ts` (#735).",
    ).toEqual([]);

    const claimed = body.rows.find((row: { model: string }) => row.model === "LoginAttempt");
    expect([claimed.job, claimed.count, claimed.reason]).toEqual(["login_attempts", 0, null]);
    // Zero, and typed as a number — `toEqual` above would accept null for zero
    // in neither direction, but the distinction is the subject here, so it is
    // asserted rather than implied.
    expect(claimed.count).not.toBeNull();
  });

  it("S8 200 🌍 — answers in the negotiated locale rather than the instance default", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const english = (await get(admin.cookie)).json();
    const persian = await get(admin.cookie, { "accept-language": "fa" });

    expect(persian.headers["content-language"]).toBe("fa");
    const body = persian.json();
    // On the bytes: the plumbing being right is not the same as the operator
    // seeing a different sentence, and only one of those is the feature.
    expect(body.notCovered[0].title).not.toBe(english.notCovered[0].title);
    expect(persian.body).toContain("پاک‌سازی");
  });

  it("S9 200 — deletes nothing, because it is a report about a delete", async () => {
    await seedOverdueLoginAttempt();
    const admin = await asAdmin(app, ["settings:manage"]);

    await get(admin.cookie);

    expect(await prisma.loginAttempt.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "retention.purge" } })).toBe(0);
  });
  // ---------------------------------------------------------------------------
  // What only the ENDPOINT can see. The registry's own suite asserts the
  // predicate, the clamp and the sample bound better than HTTP can, because it
  // can pass its own `now` and read a delegate's arguments. These three cannot
  // be reached from there.
  // ---------------------------------------------------------------------------

  it("S10 200 — one instant for the whole report, not one clock read per row", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const body = (await get(admin.cookie)).json();

    // `retentionDryRun` takes `now` as a parameter precisely so the dry-run and
    // the purge can be asked about one moment — but the route calls it bare, so
    // nothing outside can pass an instant in. The only evidence that one instant
    // was used is the arithmetic: a clock read per row would leave every row
    // plausible on its own and only the subtraction would disagree.
    const runAt = Date.parse(body.runAt);
    const claimed = body.rows.filter((row: { job: string | null }) => row.job !== null);
    expect(claimed.length).toBeGreaterThan(5);
    for (const row of claimed) {
      expect(
        Date.parse(row.cutoff),
        `"${row.job}" computed its cutoff from a different instant than runAt`,
      ).toBe(runAt - row.windowDays * 24 * 60 * 60 * 1000);
    }
  });

  it("S11 200 — no row carries a reason, because the branch that sets one is unreachable", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await get(admin.cookie);
    const body = res.json();

    // `reasonKey` is set on exactly one branch — a purgeable model with no
    // registered job — and #735 registered a job for every one of them. So the
    // route's `resolveMessage(row.reasonKey, locale)` never runs, and asserting
    // that it resolves correctly would be asserting about a branch that cannot
    // fire. Sabotage confirms it: serving `row.reasonKey` raw leaves this file
    // green.
    //
    // What IS assertable is that the two facts are one fact. The day a model
    // arrives without a job, both halves change together, and the message below
    // is what a reader needs at that moment.
    const reasoned = body.rows.filter((row: { reason: string | null }) => row.reason !== null);
    const unclaimed = body.rows.filter((row: { job: string | null }) => row.job === null);
    expect(
      reasoned.map((row: { model: string }) => row.model),
      "a row now carries a reason, so the route's resolveMessage call is live — give S11 the " +
        "assertion it was written for and check the catalog key is not served raw",
    ).toEqual(unclaimed.map((row: { model: string }) => row.model));

    // And the key shape the schema does serve, deliberately, beside its prose —
    // so the claim above is about the reason keys and not about dots.
    expect(body.notCovered[0].key).toContain("retention.gap.");
    for (const row of body.rows) expect(row).not.toHaveProperty("reasonKey");
  });

  it("S12 429 — past the deployment ceiling, in the standard envelope", async () => {
    const ceiling = process.env.RATE_LIMIT_MAX;
    process.env.RATE_LIMIT_MAX = "2";
    const limited = await buildApp();
    await limited.ready();
    try {
      const admin = await asAdmin(limited, ["settings:manage"]);
      const call = () =>
        limited.inject({
          method: "GET",
          url: "/admin/retention/dry-run",
          headers: { cookie: admin.cookie },
        });

      // The first must pass, or the 429 says only that the bucket was already
      // spent by something else.
      expect((await call()).statusCode).toBe(200);
      await call();
      expectError(await call(), 429, "RATE_LIMITED");
    } finally {
      await limited.close();
      process.env.RATE_LIMIT_MAX = ceiling;
    }
    // It builds a whole app: 9.7 s beside a full local run, and past the 15 s
    // default on a loaded runner (pipeline 8065). It gets 60 s, as the other
    // cases that build one do.
  }, 60_000);

  it("S13 200 🔴 — a cascading child is predicted as what its own job will find (#1044)", async () => {
    // AC6: a job's predicted count equals what running that job then deletes.
    // For the tables that cascade from `NotificationDelivery` it did not —
    // `notification_deliveries` is swept ahead of them and its `deleteMany`
    // takes their rows first, so the dry-run predicted 3 for
    // `notification_attempts` and the audit trail then recorded 0.
    //
    // Now the child's count is what its job will find, and the rows the
    // parent's cascade takes are reported beside it as `cascaded`, naming the
    // job that takes them.
    const attemptJob = purgeJobs().find((job) => job.key === "notification_attempts");
    expect(attemptJob, "the notification_attempts job is no longer registered").toBeTruthy();
    const wayBack = new Date(
      purgeCutoff(await windowDaysFor(attemptJob!)).getTime() - 30 * 24 * 60 * 60 * 1000,
    );

    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: "retention.probe",
        channelType: "EMAIL_SMTP",
        audience: "USER",
        recipient: "probe@example.com",
        createdAt: wayBack,
      },
    });
    await prisma.notificationAttempt.createMany({
      data: [1, 2, 3].map((attemptNumber) => ({
        deliveryId: delivery.id,
        routePosition: 0,
        attemptNumber,
        channelType: "EMAIL_SMTP",
        outcome: "FAILED",
        createdAt: wayBack,
      })),
    });

    const admin = await asAdmin(app, ["settings:manage"]);
    const body = (await get(admin.cookie)).json();
    const byJob = new Map<string, { count: number; cascaded: number; cascadedBy: string[] }>(
      body.rows
        .filter((row: { job: string | null }) => row.job !== null)
        .map((row: { job: string }) => [row.job, row]),
    );

    // What the operator is told, through HTTP.
    expect(byJob.get("notification_deliveries")).toMatchObject({ count: 1, cascaded: 0 });
    expect(byJob.get("notification_attempts")).toMatchObject({
      count: 0,
      cascaded: 3,
      cascadedBy: ["notification_deliveries"],
    });
    // Every row that will go, once: the delivery and its three attempts.
    expect(body.totalRows).toBe(4);

    // And what the sweep then records against each job — the same numbers.
    const deleted = Object.fromEntries((await runAllPurgeJobs()).map((r) => [r.key, r.deleted]));
    for (const [job, row] of byJob) {
      expect([job, deleted[job]], `the report and the audit trail disagree`).toEqual([
        job,
        row.count,
      ]);
    }
    expect(await prisma.notificationAttempt.count()).toBe(0);
  });
});
