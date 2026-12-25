import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  purgeJobs,
  assertPurgeJobsAllowedForTests: assertJobsAllowedIn,
  purgeCutoff,
  purgeWhere,
  retentionReport,
  runPurgeJob,
  windowDaysFor,
} = await import("../../src/services/retention/registry.js");
const { purgeableByAge, retentionPolicy } = await import("../../src/services/retention/policy.js");
const { retentionDryRun, DRY_RUN_SAMPLE_SIZE } =
  await import("../../src/services/retention/registry.js");
const { FILE_TTL_SETTING_KEY } = await import("../../src/services/export/export.service.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The retention policy is the known units' models (M76 D76.4): this file reads it with no app.
await composeFirstParty();

/** A list of jobs, held to the policy the first-party units compose. */
const assertPurgeJobsAllowedForTests = (jobs: Parameters<typeof assertJobsAllowedIn>[0]) =>
  assertJobsAllowedIn(jobs, retentionPolicy());

/**
 * The purge registry (M37 T37.5b).
 *
 * A purge job is a delete loop over production data. The guard that matters is
 * the one that runs at BOOT — finding out on the first scheduled run, after the
 * rows are gone, is not finding out.
 */

describe("M37 T37.5b — the purge registry", () => {
  beforeAll(async () => resetDatabase());
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await prisma.loginAttempt.deleteMany({});
    await prisma.auditLog.deleteMany({});
    await prisma.setting.deleteMany({ where: { key: "security_log_retention_days" } });
  });

  // ---------------------------------------------------------------------------
  // AC1 — a job on a retained table cannot exist.
  // ---------------------------------------------------------------------------

  it("refuses a job targeting a retained table, naming both (AC1)", () => {
    expect(() =>
      assertPurgeJobsAllowedForTests([
        {
          key: "bad",
          model: "Order",
          column: "createdAt",
          description: "deleting fiscal records on a timer",
        },
      ]),
    ).toThrow(/"bad".*"Order".*RETAINED/s);
  });

  it("refuses a job targeting a count-bounded model", () => {
    // `EntryVersion` is capped per entry by the domain on write. A scheduled
    // job deleting by DATE would remove rows the cap deliberately kept — an
    // entry nobody has touched for a year losing its history.
    expect(() =>
      assertPurgeJobsAllowedForTests([
        { key: "bad", model: "EntryVersion", column: "createdAt", description: "by age" },
      ]),
    ).toThrow(/bounded by COUNT/);
  });

  it("refuses a job targeting an unclassified model", () => {
    expect(() =>
      assertPurgeJobsAllowedForTests([
        { key: "bad", model: "NotAModel", column: "createdAt", description: "nothing" },
      ]),
    ).toThrow(/no retention class/);
  });

  it("refuses two jobs with the same key", () => {
    const job = {
      key: "dupe",
      model: "LoginAttempt",
      column: "createdAt",
      description: "x",
    } as const;
    expect(() => assertPurgeJobsAllowedForTests([job, job])).toThrow(/Duplicate purge job/);
  });

  it("refuses a cascade declared from a job that is not swept BEFORE it (#1044)", () => {
    // The dry-run subtracts what an EARLIER job's cascade takes. A parent swept
    // after its child would take rows the child's own job had already counted
    // and deleted, so the order is refused rather than modelled.
    const parent = {
      key: "parent",
      model: "NotificationDelivery",
      column: "createdAt",
      description: "x",
    } as const;
    const child = {
      key: "child",
      model: "NotificationAttempt",
      column: "createdAt",
      description: "x",
      cascadesFrom: [{ job: "parent", relation: "delivery" }],
    } as const;
    expect(() => assertPurgeJobsAllowedForTests([parent, child])).not.toThrow();
    expect(() => assertPurgeJobsAllowedForTests([child, parent])).toThrow(
      /"child" declares a cascade from "parent".*BEFORE/s,
    );
    expect(() =>
      assertPurgeJobsAllowedForTests([
        { ...child, cascadesFrom: [{ job: "nobody", relation: "delivery" }] },
      ]),
    ).toThrow(/cascade from "nobody"/);
    // A job naming itself is not "before" itself.
    expect(() =>
      assertPurgeJobsAllowedForTests([
        { ...child, cascadesFrom: [{ job: "child", relation: "x" }] },
      ]),
    ).toThrow(/cascade from "child"/);
    // And a chain: the dry-run follows one hop, so a grandchild is refused
    // rather than silently miscounted.
    const grandchild = {
      key: "grandchild",
      model: "NotificationReceipt",
      column: "createdAt",
      description: "x",
      cascadesFrom: [{ job: "child", relation: "attempt" }],
    } as const;
    expect(() => assertPurgeJobsAllowedForTests([parent, child, grandchild])).toThrow(
      /"grandchild" declares a cascade from "child", which is itself cascaded into/,
    );
  });

  it("declares every cascade between two registered tables, and no other (#1044)", () => {
    // Declared on the job because the generated client carries no model
    // metadata — so this is what keeps the declaration true. Both directions: a
    // cascade the schema has and the registry does not is a dry-run that counts
    // rows its job never finds; one the registry has and the schema does not
    // subtracts rows that are really there.
    const schema = readSchemaSources();
    const jobByModel = new Map(purgeJobs().map((job) => [job.model, job.key]));
    const inSchema: string[] = [];
    for (const block of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const child = jobByModel.get(block[1]!);
      if (!child) continue;
      for (const line of block[2]!.split("\n")) {
        const relation = /^\s*(\w+)\s+(\w+)\??\s+@relation\(([^)]*)\)/.exec(line);
        if (!relation || !/onDelete:\s*Cascade/.test(relation[3]!)) continue;
        const parent = jobByModel.get(relation[2]!);
        if (parent) inSchema.push(`${child} ← ${parent} via ${relation[1]}`);
      }
    }
    const declared = purgeJobs().flatMap((job) =>
      (job.cascadesFrom ?? []).map((c) => `${job.key} ← ${c.job} via ${c.relation}`),
    );

    // The corpus, so an empty parse cannot pass: six edges, today (#182 C6
    // added the guest links' cascade from their conversation, #183 D9 the
    // bans' from their visitor).
    expect(inSchema.sort()).toEqual([
      "helpdesk_bans ← helpdesk_visitors via visitor",
      "helpdesk_guest_links ← helpdesk_conversations via conversation",
      "notification_attempts ← notification_deliveries via delivery",
      "notification_digest_items ← notification_deliveries via delivery",
      "notification_digest_items ← notification_digest_windows via window",
      "notification_tracking_events ← notification_deliveries via delivery",
    ]);
    expect(declared.sort()).toEqual(inSchema.sort());
  });

  it("accepts the jobs actually registered — the guard is not vacuous", () => {
    expect(() => assertPurgeJobsAllowedForTests(purgeJobs())).not.toThrow();
    expect(purgeJobs().length).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // AC2 / AC5 — the window comes from the policy, and has a floor.
  // ---------------------------------------------------------------------------

  it("takes its window from the policy, not from a literal in the job (AC2)", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    // No setting row: the policy's default, which is 180 days.
    expect(await windowDaysFor(job)).toBe(180);
  });

  it("a job with no setting takes the policy's window, not its floor", async () => {
    // The outbox: 14 days, with a floor of one. `Number(null)` is 0, and a
    // window read as 0 was clamped up to the floor.
    const outbox = purgeJobs().find((candidate) => candidate.model === "DomainEventOutbox")!;
    expect(outbox.settingKey).toBeUndefined();
    expect(await windowDaysFor(outbox)).toBe(14);
    // And every job without a setting, whatever its floor.
    for (const job of purgeJobs().filter((candidate) => !candidate.settingKey)) {
      const entry = retentionPolicy()[job.model];
      if (entry?.class !== "purgeable" || entry.window.by !== "age") continue;
      expect(await windowDaysFor(job), job.key).toBe(entry.window.days);
    }
  });

  it("a setting that is there and unset, or empty, is the policy's window too", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    const row = await prisma.setting.create({
      data: { key: "security_log_retention_days", group: "security", label: "Log", type: "NUMBER" },
    });
    // Null in the row: unset, and not a window of zero days clamped to the floor.
    expect(await windowDaysFor(job)).toBe(180);
    await prisma.setting.update({ where: { key: row.key }, data: { value: "" } });
    expect(await windowDaysFor(job)).toBe(180);
  });

  it("honours an operator's configured window", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "Log retention",
        type: "NUMBER",
        value: 30,
      },
    });
    expect(await windowDaysFor(job)).toBe(30);
  });

  it("refuses to go below the policy's floor, whatever the operator set (AC5)", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "Log retention",
        type: "NUMBER",
        value: 0,
      },
    });
    // Clamped where the number is READ, rather than in each of the places that
    // read it.
    expect(await windowDaysFor(job)).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // AC3 / AC4 — it runs, and what it took is answerable afterwards.
  // ---------------------------------------------------------------------------

  it("deletes only what is past the window, and records how much (AC4)", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    await prisma.loginAttempt.createMany({
      data: [
        {
          email: "a@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: old,
        },
        {
          email: "b@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: old,
        },
        { email: "c@example.com", success: false, method: "password", context: "customer" },
      ],
    });

    const result = await runPurgeJob(job);

    expect(result.deleted).toBe(2);
    expect(await prisma.loginAttempt.count()).toBe(1);
    // In the audit trail, not only in a log line that rotates away: "what did
    // the sweep take last Tuesday" is a question somebody eventually asks.
    const audit = await prisma.auditLog.findFirst({ where: { action: "retention.purge" } });
    expect(audit?.targetId).toBe(job.key);
    expect(audit?.metadata).toMatchObject({ model: "LoginAttempt", deleted: 2, windowDays: 180 });
  });

  // ---------------------------------------------------------------------------
  // AC6 — a purgeable table nobody purges is reported, not hidden.
  // ---------------------------------------------------------------------------

  it("reports every age-purgeable table, with a null job where there is none (AC6)", async () => {
    const { rows } = await retentionReport();

    expect(rows.map((row) => row.model).sort()).toEqual(purgeableByAge());
    const loginAttempts = rows.find((row) => row.model === "LoginAttempt");
    expect(loginAttempts?.job).toBe("login_attempts");

    // The dashes were the point: a table that COULD expire and does not is a
    // decision nobody has made, and it should be visible as one. #735 made the
    // list EMPTY — nineteen tables had a declared window and no job, and now
    // every age-purgeable model has one. The assertion is inverted rather than
    // deleted, so this fails again the day a model is classified purgeable and
    // left unpurged.
    //
    // The report still HAS the null branch and it is still right to keep: the
    // reverse check in `retention-policy.test.ts` is what makes it unreachable,
    // and a report that lied in the gap between adding a policy entry and
    // adding a job would be worse than one that says "nobody purges this".
    const unpurged = rows.filter((row) => row.job === null).map((row) => row.model);
    expect(unpurged, "a purgeable table with no job — see #735").toEqual([]);
  });

  it("shows the last run's count on the report", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    await prisma.loginAttempt.create({
      data: {
        email: "old@example.com",
        success: false,
        method: "password",
        context: "customer",
        createdAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      },
    });
    await runPurgeJob(job);

    const row = (await retentionReport()).rows.find(
      (candidate) => candidate.model === "LoginAttempt",
    );
    expect(row?.lastRun?.deleted).toBe(1);
  });

  it("never reports a retained table", async () => {
    const models = (await retentionReport()).rows.map((row) => row.model);
    for (const retained of ["Order", "AuditLog", "ChangeRecord", "TimelineNode", "Remark"]) {
      expect(models).not.toContain(retained);
    }
  });

  // ---------------------------------------------------------------------------
  // M42 T42.2d — the transfer row errors ride the export file's clock
  // ---------------------------------------------------------------------------

  it("purges an import's row errors on the SAME setting as the file they came from", async () => {
    const job = purgeJobs().find((entry) => entry.key === "transfer_row_errors");
    expect(job).toBeDefined();
    expect(job!.model).toBe("TransferRowError");
    // `registry.ts` writes this key as a literal rather than importing
    // FILE_TTL_SETTING_KEY, because that constant lives beside the transfer
    // queue and the storage client and importing it would put both into this
    // module's evaluation path for one string. This is what stops the
    // duplication drifting.
    expect(job!.settingKey).toBe(FILE_TTL_SETTING_KEY);
  });
  // ---------------------------------------------------------------------------
  // M56 T56.1 — the predicate is a function, so there can only ever be one
  //
  // The dry-run counts what the purge deletes. That claim is only true while
  // both read the same predicate, and the only way to keep it true is for there
  // to be nowhere else to read one from.
  // ---------------------------------------------------------------------------

  it("builds each job's predicate from that job's own declared column (T56.1 AC2)", () => {
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    // Over every registered job rather than over one: a predicate hard-coded to
    // `createdAt` passes for three of the four, and `entry_visits` — whose
    // column is `visitedAt` — is the one that would quietly purge nothing.
    for (const job of purgeJobs()) {
      const past = { [job.column]: { lt: cutoff } };
      // A job that spares rows (#183 D9) ANDs its own exception onto the column.
      const expected = job.spare ? { AND: [past, { NOT: job.spare(cutoff) }] } : past;
      expect(purgeWhere(job, cutoff), job.key).toEqual(expected);
    }
    expect(purgeJobs().map((job) => job.column)).toContain("visitedAt");
  });

  it("computes the cutoff from its arguments and never from the clock (T56.1 AC3)", () => {
    const now = new Date("2026-01-31T12:00:00.000Z");
    expect(purgeCutoff(30, now).toISOString()).toBe("2026-01-01T12:00:00.000Z");
    // Pure: the same inputs answer the same thing twice. A cutoff that read the
    // clock would put the dry-run and the purge on two different instants, and
    // every row that crossed the boundary between them would look like the
    // report being wrong about the delete.
    expect(purgeCutoff(30, now).getTime()).toBe(purgeCutoff(30, now).getTime());
  });

  it("deletes strictly BEFORE the cutoff, never at it (T56.1 DoD sabotage)", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    const now = new Date();
    const cutoff = purgeCutoff(await windowDaysFor(job), now);
    await prisma.loginAttempt.createMany({
      data: [
        // Exactly at the cutoff. `lt` keeps it; `lte` would take it, and no
        // other case in this file can tell the two apart.
        {
          email: "at-the-boundary@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: cutoff,
        },
        {
          email: "one-ms-before@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: new Date(cutoff.getTime() - 1),
        },
      ],
    });

    await runPurgeJob(job, now);

    // Asserted as WHICH row survived rather than as how many. `lte` leaves one
    // row too, when the fixture has two — a count would say "expected 2 to be
    // 1" and leave a reader to work out which boundary moved.
    const survivors = await prisma.loginAttempt.findMany({ select: { email: true } });
    expect(survivors.map((row) => row.email)).toEqual(["at-the-boundary@example.com"]);
  });

  it("takes the instant it is given, so two callers can be asked about one moment", async () => {
    const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt")!;
    const windowDays = await windowDaysFor(job);
    // A `now` far in the future makes every row older than the window, so the
    // run proves the parameter is what decided rather than the wall clock.
    const future = new Date(Date.now() + (windowDays + 1) * 24 * 60 * 60 * 1000);
    await prisma.loginAttempt.create({
      data: { email: "fresh@example.com", success: false, method: "password", context: "customer" },
    });

    const result = await runPurgeJob(job, future);

    expect(result.deleted).toBe(1);
    expect(result.cutoff).toBe(purgeCutoff(windowDays, future).toISOString());
  });

  it("constructs the purge predicate in exactly one place (T56.1 AC5)", async () => {
    // A source read, deliberately. The property this task exists to create is
    // that there is nowhere else to get a predicate from — and that is a
    // property of the FILE, which no behavioural test can observe. A later
    // author re-inlining `{ [job.column]: { lt: cutoff } }` beside the
    // `deleteMany` restores exactly the risk this removed, and passes every
    // other case here.
    const source = await readFile(
      new URL("../../src/services/retention/registry.ts", import.meta.url),
      "utf8",
    );
    // A COMPARISON against the job's column — `[job.column]: { … }` — rather
    // than any mention of it. `retentionDryRun` legitimately names the column a
    // second time to order its sample by it, and a test that could not tell an
    // `orderBy` from a predicate would have to be loosened until it asserted
    // nothing.
    const comparisons = source.match(/\[job\.column\]:\s*\{/g) ?? [];
    expect(
      comparisons.length,
      "the purge predicate is built somewhere other than purgeWhere() — see M56 T56.1",
    ).toBe(1);
  });
  // ---------------------------------------------------------------------------
  // M56 T56.2 — a purge that a trigger would refuse
  //
  // Five triggers in this database fire on DELETE and are invisible both in the
  // application source and in `policy.ts`. None of the models behind them is
  // age-purgeable today — but the classification and the trigger are
  // independent facts that agree by accident, and nothing was watching.
  //
  // "Does it raise" is the WRONG predicate, and the first version of this guard
  // used it. Four of the five bodies contain `RAISE EXCEPTION` and only ONE of
  // those refuses unconditionally:
  //
  //   stock_movements       raises immediately — genuinely append-only
  //   legal_documents       raises UNLESS `app.erasure_discharge` is on
  //   legal_document_lines  the same sanctioned hatch, on the child table
  //   organizations         raises only for `OLD.is_root`
  //   entries               does not raise at all — it deletes user_relations
  //
  // A boolean guard would tell a future retention author that discharging an
  // issued legal document is impossible, when it is the sanctioned GDPR erasure
  // route. So the classification is three-valued and PINNED. The verdict is
  // still that an age-purgeable model must not sit behind any of them — a
  // `deleteMany` over a cutoff cannot set a session flag it does not know
  // about, and cannot skip the root organisation — but the failure says which
  // kind it met, so nobody reads "refused" as "impossible".
  //
  // ⚠️ And the guard does NOT set the escape flag to find out. A retention
  // guard that borrowed `app.erasure_discharge` would eventually be read as
  // evidence the flag is safe to set, and a retention job is exactly where
  // somebody would copy it from.
  // ---------------------------------------------------------------------------

  interface DeleteTrigger {
    table: string;
    trigger: string;
    body: string;
  }

  /** How a delete-firing trigger stands in a purge's way. */
  type Refusal = "unconditional" | "conditional" | "none";

  /**
   * Whether the raise can be reached with no branch in front of it.
   *
   * Read off the body rather than declared: a `RAISE EXCEPTION` that no `IF`
   * precedes cannot be escaped by any caller, and one that follows a branch can
   * be — which is the whole of the distinction. The result is pinned below, so
   * a body that gains or loses its branch fails rather than being silently
   * reclassified.
   */
  function refusalKind(body: string): Refusal {
    const upper = body.toUpperCase();
    const raise = upper.indexOf("RAISE EXCEPTION");
    if (raise < 0) return "none";
    return /\bIF\b/.test(upper.slice(0, raise)) ? "conditional" : "unconditional";
  }

  async function deleteTriggers(): Promise<DeleteTrigger[]> {
    return prisma.$queryRaw<DeleteTrigger[]>`
      SELECT c.relname AS "table", t.tgname AS "trigger", p.prosrc AS "body"
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal
        AND n.nspname = 'public'
        AND (t.tgtype & 8) > 0
      ORDER BY c.relname`;
  }

  it("classifies every delete trigger, and the classification cannot drift (T56.2)", async () => {
    const classified = (await deleteTriggers()).map((row) => [row.table, refusalKind(row.body)]);

    // The CORPUS and its classification, pinned together. A wrong bitmask, a
    // renamed column or a non-`public` schema produces an empty set, and that
    // green is indistinguishable from the green this prints when it has looked
    // at five triggers and found them unchanged.
    //
    // It is also what notices the interesting change: `legal_documents` losing
    // its erasure hatch, or `stock_movements` gaining one, moves a row here
    // long before anybody reclassifies a model.
    expect(classified).toEqual([
      ["content_type_fields", "none"],
      ["entries", "none"],
      // #183: a conversation that goes starts its visitor's retention clock. It
      // refuses nothing, so the conversations' purge is never stopped by it.
      ["helpdesk_conversations", "none"],
      ["legal_document_lines", "conditional"],
      ["legal_documents", "conditional"],
      ["organizations", "conditional"],
      ["stock_movements", "unconditional"],
      // Refolds a place's search text when its translated name is deleted; never refuses.
      ["translations", "none"],
    ]);
  });

  it("registers no age-purgeable model behind a trigger that would refuse it (T56.2)", async () => {
    const schema = readSchemaSources();
    const tableOf = new Map<string, string>();
    for (const block of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const mapped = /^\s*@@map\("([^"]+)"\)/m.exec(block[2]!)?.[1];
      if (mapped) tableOf.set(block[1]!, mapped);
    }

    const byTable = new Map(
      (await deleteTriggers())
        .map((row) => [row.table, { trigger: row.trigger, kind: refusalKind(row.body) }] as const)
        .filter(([, value]) => value.kind !== "none"),
    );

    const collisions = purgeableByAge().flatMap((model) => {
      const found = byTable.get(tableOf.get(model) ?? "");
      if (!found) return [];
      return [
        found.kind === "unconditional"
          ? `${model} → ${found.trigger} refuses EVERY delete. This classification is a bug.`
          : `${model} → ${found.trigger} refuses unless a condition is met (a session flag, or a ` +
            `property of the row). Deletion IS possible through that path — this is not an ` +
            `impossibility. But a scheduled purge deletes by cutoff and cannot take it, so ` +
            `either the job must, or the model is not age-purgeable.`,
      ];
    });

    expect(collisions, `\n  ${collisions.join("\n  ")}`).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // M56 T56.2 — the dry-run counts what the purge deletes (#231)
  //
  // AC1 is the milestone's load-bearing assertion and it is written as an
  // EQUALITY between the two numbers, per job, over one seeded fixture set and
  // one pinned instant. Two implementations of "what is purgeable" is how a
  // dry-run reassures somebody about a delete that behaves differently.
  // ---------------------------------------------------------------------------

  it("counts, per job, exactly what that job then deletes (T56.2 AC1)", async () => {
    const now = new Date();
    const past = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

    await prisma.loginAttempt.createMany({
      data: [
        {
          email: "old-1@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: past(400),
        },
        {
          email: "old-2@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: past(300),
        },
        {
          email: "old-3@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: past(200),
        },
        {
          email: "recent@example.com",
          success: false,
          method: "password",
          context: "customer",
          createdAt: past(2),
        },
      ],
    });
    await prisma.notFoundPath.createMany({
      data: [
        { path: "/gone-1", hitCount: 3, lastSeenAt: past(400) },
        { path: "/gone-2", hitCount: 1, lastSeenAt: past(120) },
        { path: "/still-followed", hitCount: 9, lastSeenAt: past(1) },
      ],
    });

    // A row sitting EXACTLY on each job's cutoff, and this is what makes the
    // equality below load-bearing rather than decorative.
    //
    // Found by sabotage: giving the dry-run its own predicate with `lte`
    // instead of `lt` left this test GREEN, because no fixture sat on the
    // boundary and the two predicates selected the same rows. The equality was
    // asserting that two implementations agree on an input that cannot tell
    // them apart — which is the whole failure mode it exists to catch.
    for (const job of purgeJobs()) {
      const cutoff = purgeCutoff(await windowDaysFor(job), now);
      if (job.model === "LoginAttempt") {
        await prisma.loginAttempt.create({
          data: {
            email: "on-the-cutoff@example.com",
            success: false,
            method: "password",
            context: "customer",
            createdAt: cutoff,
          },
        });
      }
      if (job.model === "NotFoundPath") {
        await prisma.notFoundPath.create({
          data: { path: "/on-the-cutoff", hitCount: 1, lastSeenAt: cutoff },
        });
      }
    }

    const dryRun = await retentionDryRun(now);
    const predicted = new Map(dryRun.rows.map((row) => [row.job, row.count]));

    // The same instant for both, so nothing crosses the boundary in between.
    for (const job of purgeJobs()) {
      const result = await runPurgeJob(job, now);
      expect(
        [job.key, result.deleted],
        `the dry-run and the purge disagree about "${job.key}"`,
      ).toEqual([job.key, predicted.get(job.key)]);
    }

    // And the fixtures were not all zero, or the equality above is satisfied by
    // a report that counts nothing and a purge that deletes nothing.
    expect(dryRun.totalRows).toBe(5);
  });

  it("counts, per job, what that job deletes when an earlier job's cascade reaches it (#1044)", async () => {
    /*
     * The equality above over fixtures that CAN tell the two apart. Its own
     * seed is `LoginAttempt` and `NotFoundPath`, neither of which cascades, so
     * it passed while one overdue delivery with three overdue attempts was
     * predicted as 3 for `notification_attempts` and then recorded as 0.
     *
     * Each fixture separates one wrong answer from the right one:
     *   - attempts under an overdue delivery: the cascade takes them first;
     *   - a FRESH attempt under an overdue delivery: taken by the cascade though
     *     its own window has not passed — `cascaded` is not "own ∩ parent";
     *   - an overdue attempt under a fresh delivery: its own job deletes it —
     *     the subtraction is not "every attempt with a parent in the report";
     *   - a digest item reached only through its WINDOW: two parents, either
     *     one takes it;
     *   - a tracking event past its own window under a fresh delivery.
     */
    const now = new Date();
    const job = (key: string) => purgeJobs().find((candidate) => candidate.key === key)!;
    const overdue = async (key: string) =>
      new Date(purgeCutoff(await windowDaysFor(job(key)), now).getTime() - 24 * 60 * 60 * 1000);

    const deliveryDue = await overdue("notification_deliveries");
    const attemptDue = await overdue("notification_attempts");
    const eventDue = await overdue("notification_tracking_events");
    const windowDue = await overdue("notification_digest_windows");

    const user = await prisma.user.create({ data: { email: "digest-1044@example.com" } });
    const delivery = (createdAt: Date, recipient: string) =>
      prisma.notificationDelivery.create({
        data: {
          eventKey: "retention.probe",
          channelType: "EMAIL_SMTP",
          audience: "USER",
          recipient,
          createdAt,
        },
      });
    const attempt = (deliveryId: string, attemptNumber: number, createdAt: Date) => ({
      deliveryId,
      routePosition: 0,
      attemptNumber,
      channelType: "EMAIL_SMTP",
      outcome: "FAILED",
      createdAt,
    });

    try {
      const old = await delivery(deliveryDue, "old@example.com");
      const fresh = await delivery(now, "fresh@example.com");
      const digested = await delivery(now, "digested@example.com");
      await prisma.notificationAttempt.createMany({
        data: [
          attempt(old.id, 1, attemptDue),
          attempt(old.id, 2, attemptDue),
          attempt(old.id, 3, attemptDue),
          attempt(old.id, 4, now),
          attempt(fresh.id, 1, attemptDue),
        ],
      });
      await prisma.notificationTrackingEvent.createMany({
        data: [
          { deliveryId: old.id, kind: "open", occurredAt: now },
          { deliveryId: fresh.id, kind: "open", occurredAt: eventDue },
        ],
      });
      const window = await prisma.notificationDigestWindow.create({
        data: {
          userId: user.id,
          groupKey: "g",
          channelKind: "email",
          closesAt: windowDue,
          createdAt: windowDue,
        },
      });
      await prisma.notificationDigestItem.create({
        data: { windowId: window.id, deliveryId: digested.id, eventKey: "e", payload: {} },
      });

      const models = purgeJobs().map((j) => j.model);
      const rowsIn = async () => {
        let total = 0;
        for (const model of models) {
          const name = model.charAt(0).toLowerCase() + model.slice(1);
          total += await (prisma as unknown as Record<string, { count(): Promise<number> }>)[
            name
          ]!.count();
        }
        return total;
      };

      const dryRun = await retentionDryRun(now);
      const row = (key: string) => dryRun.rows.find((r) => r.job === key)!;
      expect(
        Object.fromEntries(
          [
            "notification_deliveries",
            "notification_attempts",
            "notification_tracking_events",
            "notification_digest_windows",
            "notification_digest_items",
          ].map((key) => [key, [row(key).count, row(key).cascaded]]),
        ),
      ).toEqual({
        notification_deliveries: [1, 0],
        notification_attempts: [1, 4],
        notification_tracking_events: [1, 1],
        notification_digest_windows: [1, 0],
        notification_digest_items: [0, 1],
      });
      expect(row("notification_digest_items").cascadedBy).toEqual([
        "notification_deliveries",
        "notification_digest_windows",
      ]);
      expect(row("login_attempts").cascadedBy).toEqual([]);

      // The same instant, every job, in the sweep's order.
      const before = await rowsIn();
      for (const each of purgeJobs()) {
        const result = await runPurgeJob(each, now);
        expect(
          [each.key, result.deleted],
          `the dry-run and the purge disagree about "${each.key}"`,
        ).toEqual([each.key, row(each.key).count]);
      }
      // And the total is every row that left a registered table — own deletes
      // and cascades together, neither counted twice.
      expect(dryRun.totalRows).toBe(before - (await rowsIn()));
      // Ten of them are this fixture's (other cases in this file leave overdue
      // rows of their own, which the sweep takes too).
      const notificationRows = dryRun.rows
        .filter((r) => r.job?.startsWith("notification_"))
        .reduce((sum, r) => sum + (r.count ?? 0) + (r.cascaded ?? 0), 0);
      expect(notificationRows).toBe(10);
    } finally {
      await prisma.notificationDelivery.deleteMany({});
      await prisma.notificationDigestWindow.deleteMany({});
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });

  it("moves with the operator's window, through the same clamp the purge reads (T56.2 AC2/AC3)", async () => {
    const now = new Date();
    await prisma.loginAttempt.create({
      data: {
        email: "sixty-days@example.com",
        success: false,
        method: "password",
        context: "customer",
        createdAt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
      },
    });

    const rowFor = async () =>
      (await retentionDryRun(now)).rows.find((row) => row.model === "LoginAttempt")!;

    // The policy default is 180 days, so a 60-day-old row is not yet due.
    expect((await rowFor()).windowDays).toBe(180);
    expect((await rowFor()).count).toBe(0);

    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "Security log retention (days)",
        type: "NUMBER",
        value: 30,
      },
    });

    const tuned = await rowFor();
    expect(tuned.windowDays).toBe(30);
    expect(tuned.count).toBe(1);
    // Through the SAME clamp: a window below the policy floor is reported as
    // the clamped one, because that is the number the purge would use. A
    // dry-run reporting the raw value would over-state the deletion.
    await prisma.setting.update({
      where: { key: "security_log_retention_days" },
      data: { value: 0 },
    });
    expect((await rowFor()).windowDays).toBe(await windowDaysFor(purgeJobs()[0]!));
  });

  it("bounds the sample, reports the true total beside it, and flags the difference (AC4)", async () => {
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: DRY_RUN_SAMPLE_SIZE + 5 }, (_, i) => ({
        email: `bulk-${i}@example.com`,
        success: false,
        method: "password",
        context: "customer",
        createdAt: old,
      })),
    });

    const row = (await retentionDryRun()).rows.find((entry) => entry.model === "LoginAttempt")!;

    expect(row.count).toBe(DRY_RUN_SAMPLE_SIZE + 5);
    expect(row.sample).toHaveLength(DRY_RUN_SAMPLE_SIZE);
    // A flag rather than a comparison the reader has to make: a sample that
    // happens to be full is not the same claim as one that was cut short.
    expect(row.sampleTruncated).toBe(true);
  });

  it("carries identifiers and NOT the personal data in the rows (T56.2 AC5)", async () => {
    await prisma.loginAttempt.create({
      data: {
        email: "sentinel-address@example.com",
        success: false,
        method: "password",
        context: "customer",
        ipAddress: "203.0.113.77",
        userAgent: "SentinelAgent/9.9",
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      },
    });

    const serialised = JSON.stringify(await retentionDryRun());

    // On the BYTES, not on the select clause. The claim is that the personal
    // data did not reach the report, and a shape assertion cannot make it.
    for (const sentinel of ["203.0.113.77", "SentinelAgent/9.9", "sentinel-address@example.com"]) {
      expect(serialised, `"${sentinel}" reached the dry-run report`).not.toContain(sentinel);
    }
    const row = JSON.parse(serialised).rows.find(
      (entry: { model: string }) => entry.model === "LoginAttempt",
    );
    expect(row.sample).toHaveLength(1);
  });

  it("does not READ the personal columns, which no response can show (T56.2)", async () => {
    // Found by sabotage. Widening the `select` to the whole row left every
    // case above GREEN, because the mapping takes the id and drops the rest —
    // the response is defended twice and the byte assertion cannot tell the two
    // defences apart.
    //
    // What the `select` defends is not in any response: that the address and
    // the user agent are never read out of the database, so they cannot reach
    // process memory, a query log, or the text of an error. The only place
    // that is observable is the call itself.
    await prisma.loginAttempt.create({
      data: {
        email: "unread@example.com",
        success: false,
        method: "password",
        context: "customer",
        ipAddress: "198.51.100.9",
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      },
    });
    const spy = vi.spyOn(prisma.loginAttempt, "findMany");

    try {
      await retentionDryRun();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(
        spy.mock.calls[0]![0]!.select,
        "the dry-run read more than the identifier out of a table it is about to delete from",
      ).toEqual({ id: true });
    } finally {
      spy.mockRestore();
    }
  });

  it("names what it cannot see, so a complete-looking report is not read as complete (AC7)", async () => {
    const { notCovered } = await retentionDryRun();
    expect(notCovered.map((gap) => gap.key)).toEqual([
      "retention.gap.export_files",
      "retention.gap.count_bounded",
      "retention.gap.cascades",
    ]);
  });

  it("distinguishes a table with no job from a table with nothing due (AC8/AC9)", async () => {
    const { rows } = await retentionDryRun();

    // `WebhookEvent` was the example of a table with no job, and since #735 there
    // is none: every age-purgeable model is registered. The distinction the AC
    // asks for is still real and still coded — null count with
    // `retention.dry_run.no_job`, never zero, because zero says "the sweep would
    // take nothing" and the truth would be "no sweep looks at it" — it simply
    // has no instance left to point at. `retention-policy.test.ts` is what keeps
    // it that way; asserting it here would mean requiring some table to stay
    // unpurged.
    expect(rows.filter((row) => row.job === null)).toEqual([]);

    const claimedAndEmpty = rows.find((row) => row.model === "LoginAttempt")!;
    expect(claimedAndEmpty.job).toBe("login_attempts");
    expect(claimedAndEmpty.count).toBe(0);
    expect(claimedAndEmpty.reasonKey).toBeNull();
  });

  it("writes nothing — it is a read, and it does not claim a purge ran (AC10)", async () => {
    await prisma.loginAttempt.create({
      data: {
        email: "untouched@example.com",
        success: false,
        method: "password",
        context: "customer",
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      },
    });

    await retentionDryRun();

    expect(await prisma.loginAttempt.count()).toBe(1);
    // Over the SPECIFIC rows a purge would have written, not a global count:
    // the audit table is written by many things, and this database has a
    // trigger that writes a membership row on every user insert.
    expect(await prisma.auditLog.count({ where: { action: "retention.purge" } })).toBe(0);
  });
});
