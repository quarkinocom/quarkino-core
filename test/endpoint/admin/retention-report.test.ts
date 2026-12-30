import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asGuest, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { purgeJobs, runPurgeJob } = await import("../../../src/services/retention/registry.js");
const { retainedModels } = await import("../../../src/services/retention/policy.js");
const { AuditAction, AuditTargetType, recordAudit } =
  await import("../../../src/services/audit/audit.service.js");

/**
 * What is purgeable, what purges it, and what the last run took (M37 T37.5b).
 *
 * The report exists as much for the DASHES as for the counts, and almost every
 * rule it enforces is asserted one layer down in
 * `test/integration/retention-registry.test.ts` — the boot guard, the clamp,
 * the audit read, the null job. This file does not re-assert them through HTTP.
 * Two tests of one rule disagree the day the rule changes.
 *
 * What is here is what the service tests cannot see: that the route is gated,
 * that the schema serves what the service computed and nothing more, and that
 * the numbers an operator reads are the numbers the service produced.
 */

interface ReportRow {
  model: string;
  job: string | null;
  windowDays: number | null;
  lastRun: { at: string; deleted: number | null } | null;
}

describe("GET /admin/retention/ — what is purgeable, what purges it, and what the last run took", () => {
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
      url: "/admin/retention/",
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    });

  const operator = () => asAdmin(app, ["settings:manage"]);
  const rowsOf = async (cookie: string): Promise<ReportRow[]> => {
    const res = await get(cookie);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.json().rows as ReportRow[];
  };
  const rowFor = (rows: ReportRow[], model: string): ReportRow => {
    const found = rows.find((row) => row.model === model);
    expect(
      found,
      `no row for "${model}" — the report claims to name every purgeable model`,
    ).toBeTruthy();
    return found as ReportRow;
  };

  const overdueLoginAttempt = (overrides: Record<string, unknown> = {}) =>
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

  const setSetting = (key: string, value: number, group: string) =>
    prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group, label: key, type: "NUMBER", value, isPublic: false },
    });

  // ---------------------------------------------------------------------------
  // The answer, in the two states an instance is actually in.
  // ---------------------------------------------------------------------------

  it("S1 200 — a fresh instance: every purgeable table, its job, its window, and no run yet", async () => {
    const admin = await operator();
    const rows = await rowsOf(admin.cookie);

    expect(rows.length).toBeGreaterThan(5);
    // A fresh deployment has swept nothing, so every row is a dash in the last
    // column — and the JOB column is not, which is the pairing that makes the
    // report readable at all.
    expect(rows.every((row) => row.lastRun === null)).toBe(true);
    expect(rows.every((row) => typeof row.windowDays === "number")).toBe(true);

    const attempts = rowFor(rows, "LoginAttempt");
    expect([attempts.job, attempts.lastRun]).toEqual(["login_attempts", null]);
  });

  it("S2 200 — after a sweep, that job carries its instant and its count and no other does", async () => {
    await overdueLoginAttempt();
    await overdueLoginAttempt({ email: "also-long-ago@example.com" });
    const job = purgeJobs().find((entry) => entry.key === "login_attempts");
    expect(job, "the login_attempts job is no longer registered").toBeTruthy();
    const run = await runPurgeJob(job!);
    expect(run.deleted, "the fixture did not age past the window").toBe(2);

    const admin = await operator();
    const rows = await rowsOf(admin.cookie);

    const attempts = rowFor(rows, "LoginAttempt");
    expect(attempts.lastRun?.deleted).toBe(2);
    expect(Date.parse(attempts.lastRun?.at ?? "")).toBeGreaterThan(Date.now() - 60_000);
    // And exactly one row moved. A report that filled in every row from one
    // audit entry would satisfy the assertion above.
    expect(rows.filter((row) => row.lastRun !== null).map((row) => row.model)).toEqual([
      "LoginAttempt",
    ]);
  });

  // ---------------------------------------------------------------------------
  // The window is the policy's, read through the floor.
  // ---------------------------------------------------------------------------

  it("S3 200 — a window set BELOW the policy floor comes back as the floor", async () => {
    // `UserNotification` rather than `LoginAttempt`: its floor is 14 against a
    // default of 180, so a setting of 1 has exactly one right answer. A floor of
    // 1 — which is what most of the policy carries — would let almost any wrong
    // implementation return something plausible.
    await setSetting("notifications_inbox_retention_days", 1, "notifications");
    const admin = await operator();

    const rows = await rowsOf(admin.cookie);

    expect(rowFor(rows, "UserNotification").windowDays).toBe(14);
  });

  it("S4 200 — and a window set ABOVE the default is honoured, because the clamp is a floor", async () => {
    await setSetting("upload_grant_retention_days", 400, "media");
    const admin = await operator();

    const rows = await rowsOf(admin.cookie);

    // Keeping data longer is an operator's decision; keeping it shorter than
    // something else depends on is not. Only one direction is refused.
    expect(rowFor(rows, "UploadGrant").windowDays).toBe(400);
  });

  it("S10 200 — each row names the setting its window is read from, and null where none is", async () => {
    const admin = await operator();
    const rows = (await rowsOf(admin.cookie)) as (ReportRow & { settingKey: string | null })[];

    expect(rowFor(rows, "UserNotification")).toMatchObject({
      settingKey: "notifications_inbox_retention_days",
    });
    // Fixed in code: there is nothing to link to.
    expect(rowFor(rows, "OtpToken")).toMatchObject({ windowDays: 7, settingKey: null });
  });

  // ---------------------------------------------------------------------------
  // 🔴 The findings.
  // ---------------------------------------------------------------------------

  it("S5 200 🔴 — a run whose count did not survive is reported as unknown, not as nothing (#1046)", async () => {
    // The metadata a purge writes always carries `deleted`. This is what the
    // report does when a row does not: it used to read `metadata?.deleted ?? 0`,
    // turning "we do not know what this run took" into "this run took nothing"
    // — the one answer that tells an operator watching a table grow to look
    // elsewhere. The sibling dry-run keeps the analogous pair apart (AC9).
    const admin = await operator();
    const runOf = async (targetId: string, metadata: Prisma.InputJsonObject) => {
      await recordAudit({
        action: AuditAction.RetentionPurge,
        targetType: AuditTargetType.Retention,
        targetId,
        metadata,
      });
    };

    // No count at all; a count of the wrong type; a count that is not a count.
    await runOf("login_attempts", { model: "LoginAttempt", windowDays: 180 });
    await runOf("otp_tokens", { model: "OtpToken", deleted: "3" });
    await runOf("refresh_tokens", { model: "RefreshToken", deleted: -1 });
    // And the positive control: a real run that found nothing reports 0.
    const trusted = purgeJobs().find((job) => job.model === "TrustedDevice")!;
    await runPurgeJob(trusted);

    const rows = await rowsOf(admin.cookie);
    expect(rowFor(rows, "LoginAttempt").lastRun?.deleted).toBeNull();
    expect(rowFor(rows, "OtpToken").lastRun?.deleted).toBeNull();
    expect(rowFor(rows, "RefreshToken").lastRun?.deleted).toBeNull();
    expect(rowFor(rows, "TrustedDevice").lastRun?.deleted).toBe(0);
    // The run is still on record — null is the COUNT, not the run.
    expect(rowFor(rows, "LoginAttempt").lastRun?.at).toBeTruthy();
  });

  it("S9 200 🔴 — it names what it cannot see, as the dry-run beside it does (#1045)", async () => {
    const admin = await operator();
    const res = await get(admin.cookie);
    const body = res.json();

    // The dry-run named its three blind spots and this report named none, so a
    // list of every purgeable table with a count beside each read as the whole
    // delete surface. Two reports about one subject, and only one said it was
    // partial.
    expect(Object.keys(body)).toEqual(["rows", "notCovered"]);
    const gaps = body.notCovered as { key: string; title: string; detail: string }[];
    expect(gaps.map((gap) => gap.key)).toEqual([
      "retention.gap.export_files",
      "retention.gap.count_bounded",
      // Not the dry-run's cascade entry: that one says a cascade into a purged
      // table is shown as `cascaded`, and this report has no such column —
      // a run's `deleted` is what its own delete removed and nothing more.
      "retention.gap.cascaded_rows",
    ]);
    for (const gap of gaps) {
      // Resolved, not a key echoed back: a missing catalog entry resolves to
      // its own key, and that would pass a check for "a non-empty string".
      expect(gap.title).not.toBe(gap.key);
      expect(gap.detail).not.toContain("retention.gap.");
    }

    // The first two are the dry-run's own, word for word.
    const dryRun = (
      await app.inject({
        method: "GET",
        url: "/admin/retention/dry-run",
        headers: { cookie: admin.cookie },
      })
    ).json().notCovered as { key: string; detail: string }[];
    expect(gaps.slice(0, 2)).toEqual(dryRun.slice(0, 2));

    // And they are translated now, so the language is the route's to say.
    expect(res.headers["content-language"]).toBe("en");
    const persian = await get(admin.cookie, { "accept-language": "fa" });
    expect(persian.headers["content-language"]).toBe("fa");
    const persianGaps = persian.json().notCovered as { title: string }[];
    expect(persianGaps.map((gap) => gap.title)).not.toEqual(gaps.map((gap) => gap.title));
    // The rows carry nothing translated, and stay byte-identical.
    expect(persian.json().rows).toEqual(body.rows);

    // The row shape, in both directions: a field the service adds later is
    // dropped by the response schema rather than served by accident.
    expect(Object.keys(body.rows[0]).sort()).toEqual([
      "job",
      "lastRun",
      "model",
      "owner",
      "settingKey",
      "windowDays",
    ]);
  });

  // ---------------------------------------------------------------------------
  // 🔒 What must never appear, and who may ask.
  // ---------------------------------------------------------------------------

  it("S6 200 — no purgeable table is left unclaimed, and the message says what to do if one is", async () => {
    // AC1 asks that a table with no job appears with a null job. That branch is
    // unreachable: #735 registered a job for every age-purgeable model, and
    // `retention-policy.test.ts` now checks that direction, so a model added
    // without one fails the unit suite before it can reach this report.
    //
    // Asserting the null case would mean inventing a policy entry to satisfy a
    // test. The empty set is the stronger claim and this is where it is made.
    const admin = await operator();
    const rows = await rowsOf(admin.cookie);

    expect(
      rows.filter((row) => row.job === null).map((row) => row.model),
      "these purgeable models have no purge job, so their retention window is documentation " +
        "and the table grows without bound. Register a job in `retention/registry.ts` (#735).",
    ).toEqual([]);
  });

  it("S7 200 🔒 — no RETAINED table appears, because a job targeting one cannot be registered", async () => {
    const admin = await operator();
    const rows = await rowsOf(admin.cookie);

    const retained = new Set(retainedModels());
    const leaked = rows.map((row) => row.model).filter((model) => retained.has(model));
    expect(
      leaked,
      "a retained table on the purge report is a delete loop over evidence — see docs/retention.md",
    ).toEqual([]);
    // Non-vacuous: the policy classifies real tables as retained, so the filter
    // above had something to find and did not.
    expect(retained.size).toBeGreaterThan(0);
  });

  it("S8 401 then 403 — the session, then the capability, and the 401 lands first", async () => {
    const customer = await asUser(app);
    const withoutIt = await asAdminWithout(app, "settings:manage");

    expectError(await get(asGuest().cookie), 401, "UNAUTHORIZED");
    // A token that is present and meaningless is refused the same way as none
    // at all — a different answer would say whether the token parsed.
    expect((await get(undefined, { authorization: "Bearer not-a-real-token" })).statusCode).toBe(
      401,
    );
    expect((await get(customer.cookie)).statusCode).toBe(403);
    expectError(await get(withoutIt.cookie), 403, "FORBIDDEN");
  });

  it("S12 200 🔒 — the bytes carry model names and dates, never anybody's data", async () => {
    await overdueLoginAttempt({
      email: "sentinel-address@example.com",
      ipAddress: "203.0.113.77",
      userAgent: "SentinelAgent/9.9",
    });
    const job = purgeJobs().find((entry) => entry.key === "login_attempts")!;
    await runPurgeJob(job);
    const admin = await operator();

    const res = await get(admin.cookie);

    // On the response BYTES. The claim is that nothing about the deleted rows
    // reached the operator, and no assertion about the parsed object makes it.
    for (const sentinel of ["203.0.113.77", "SentinelAgent/9.9", "sentinel-address@example.com"]) {
      expect(res.body, `"${sentinel}" reached the retention report`).not.toContain(sentinel);
    }
  });

  // ---------------------------------------------------------------------------
  // It is a report about a delete, not a delete.
  // ---------------------------------------------------------------------------

  it("S10 200 — reading the report deletes nothing and claims no sweep ran", async () => {
    await overdueLoginAttempt();
    const admin = await operator();

    await get(admin.cookie);

    expect(await prisma.loginAttempt.count()).toBe(1);
    // The SPECIFIC audit rows a purge would have written, not a global count: a
    // global one is satisfied by a report that wrote something else, and breaks
    // the day an unrelated read starts auditing itself.
    expect(await prisma.auditLog.count({ where: { action: AuditAction.RetentionPurge } })).toBe(0);
  });

  it("S11 429 — past the deployment ceiling, in the standard envelope", async () => {
    // Its own app: `authenticated-read` follows `RATE_LIMIT_MAX`, and tripping
    // the default of 100 would mean a hundred calls to an endpoint that runs a
    // query per purgeable model.
    const ceiling = process.env.RATE_LIMIT_MAX;
    process.env.RATE_LIMIT_MAX = "2";
    const limited = await buildApp();
    await limited.ready();
    try {
      const admin = await asAdmin(limited, ["settings:manage"]);
      const call = () =>
        limited.inject({
          method: "GET",
          url: "/admin/retention/",
          headers: { cookie: admin.cookie },
        });

      // The first must pass, or the 429 below proves nothing about the limit —
      // it would only prove the bucket was already spent.
      expect((await call()).statusCode).toBe(200);
      await call();
      expectError(await call(), 429, "RATE_LIMITED");
    } finally {
      await limited.close();
      process.env.RATE_LIMIT_MAX = ceiling;
    }
    // It builds a whole app, as its twin in retention-dry-run does (9.7 s beside a
    // full local run), and went past the 15 s default on a loaded runner
    // (pipeline 8065). It gets 60 s, as the other cases that build one do.
  }, 60_000);
});
