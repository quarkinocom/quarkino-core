import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";
import { moduleOwnerOf } from "../../data/models/govern.js";
import { prisma } from "../../database/prisma.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  KERNEL_RETENTION_POLICY,
  buildRetentionPolicy,
  clampWindowDays,
  purgeableByAge,
  retainedModels,
  retentionPolicy,
  type RetentionEntry,
} from "./policy.js";

/**
 * Every scheduled purge, in one place (M37 T37.5b).
 *
 * The policy says which tables MAY be purged. This is what makes that
 * enforceable rather than documented: a job is registered here or it does not
 * exist, its window comes from the policy rather than from a literal of its
 * own, and a job naming a retained table throws at module load — before the
 * delete loop has a chance to run once.
 *
 * Boot-time refusal is the right place for a mistargeted purge. The alternative
 * is finding out on the first scheduled run, in production, after the rows are
 * gone.
 */

/**
 * The Prisma delegates a purge may act on — every one is age-purgeable in the
 * policy.
 *
 * `count` and `findMany` are here for the dry-run (M56 T56.2), which asks the
 * same delegate the same predicate the delete asks it. `select` is typed
 * `unknown` rather than `{ id: true }` because this shape is structural over
 * every delegate on the client; what guarantees the column exists is
 * `retention-policy.test.ts`, which reads `schema.prisma` and refuses a
 * registered job whose model has no single-field `id`.
 */
type PurgeableDelegate = {
  deleteMany(args: { where: unknown }): Promise<{ count: number }>;
  count(args: { where: unknown }): Promise<number>;
  findMany(args: {
    where: unknown;
    select: unknown;
    orderBy: unknown;
    take: number;
  }): Promise<{ id: string }[]>;
};

export interface PurgeJobDefinition {
  /** Stable key, used in the report and in the audit trail. */
  readonly key: string;
  /** The Prisma model this deletes from. Checked against the policy at load. */
  readonly model: string;
  /** The timestamp column the window is measured against. */
  readonly column: string;
  /** What this job is for, in one line, for the operator report. */
  readonly description: string;
  /**
   * Where an operator's configured window comes from, when there is one.
   *
   * Read through the policy's floor, never directly: a window an operator can
   * set is a window an operator can set wrongly.
   */
  readonly settingKey?: string;
  /**
   * The registered jobs whose deletes take this table's rows FIRST, by foreign
   * key (`onDelete: Cascade`), and the relation each one arrives through (#1044).
   *
   * Declared rather than read from the schema, because the generated client
   * carries no model metadata to read; `retention-registry.test.ts` reads
   * `schema.prisma` and holds this list to it in both directions. Every job
   * named here runs EARLIER in `purgeJobs()` — the boot guard refuses one that
   * does not — so by the time this job's `deleteMany` runs, the cascade has
   * already taken its share, and a dry-run that ignored it would predict rows
   * this job never finds.
   */
  readonly cascadesFrom?: readonly PurgeCascade[];
  /**
   * The delete itself, where a `deleteMany` does not finish the job (#182 C12):
   * rows whose files live in storage, under polymorphic `Attachment` rows no
   * cascade reaches. It is given the cutoff, deletes EXACTLY the rows
   * `purgeWhere(job, cutoff)` selects, with what hangs off them, and answers
   * how many it deleted. The predicate stays the registry's, so the dry-run and
   * the delete still read one definition; only the executor is the owner's.
   */
  readonly execute?: (cutoff: Date) => Promise<number>;
  /**
   * Rows past the window this job must still keep (#183 D9): a Prisma `where`
   * on the job's model, given the same cutoff. The purge takes what the column
   * selects AND NOT what this selects, through `purgeWhere`, so the dry-run and
   * the delete still read one definition. Measured against the cutoff, never
   * the clock, like the column.
   */
  readonly spare?: (cutoff: Date) => Record<string, unknown>;
}

/** One foreign key through which an earlier job's delete reaches this table. */
export interface PurgeCascade {
  /** The job whose delete reaches this table. */
  readonly job: string;
  /** The relation field on THIS job's model that points at that job's model. */
  readonly relation: string;
}

/** The kernel's own jobs. A module's are declared with its models (`src/modules/<id>/models.ts`, M72 T72.7). */
const KERNEL_PURGE_JOBS: readonly PurgeJobDefinition[] = [
  {
    key: "login_attempts",
    model: "LoginAttempt",
    column: "createdAt",
    description:
      "The security log's IP and user-agent rows, pruned so they do not accumulate forever.",
    settingKey: "security_log_retention_days",
  },
  {
    key: "idempotency_records",
    model: "IdempotencyRecord",
    column: "createdAt",
    description:
      "Answered requests kept for `Idempotency-Key` (M80 T80.8): a fingerprint of the request " +
      "and the status and body it was answered. Measured from the first attempt; a repeat " +
      "after the row is gone runs the handler again.",
    settingKey: "security_idempotency_retention_days",
  },
  {
    key: "transfer_row_errors",
    model: "TransferRowError",
    column: "createdAt",
    description:
      "The failing lines of an upload (M42 T42.2d), removed on the same clock and by the same " +
      "setting as the uploaded file they were distilled from. The JOB row survives — that a bulk " +
      "write happened is an audit fact — and what goes is the copy of the operator's data, which " +
      "would otherwise outlive the original that D42.7 already purges.",
    // The literal rather than an import of `FILE_TTL_SETTING_KEY`: that constant
    // lives in `export.service.ts`, and importing it would pull the transfer
    // queue and the storage client into the retention registry's module-eval
    // path for one string — a cycle waiting to resolve as `undefined`, which is
    // a purge job with no window and nothing to catch it. `retention-registry.test.ts`
    // asserts the two are equal instead, so the duplication cannot drift.
    settingKey: "export_file_retention_days",
  },
  {
    key: "support_visit_reads",
    model: "SupportVisitRead",
    column: "at",
    description:
      "That a support operator viewed one person's data (M64 T64.3). The record a supervision " +
      "review reads while a question about a visit is still live, and a privacy liability once " +
      "it is not — it names a subject and a record. Its expiry is what bounds the " +
      "right-to-erasure conflict to a window rather than to forever, and what SURVIVES is " +
      "`SupportVisitStat`, which names nobody. The `EntryVisit` / `EntryVisitDaily` pair, one " +
      "subject over.",
    settingKey: "support_read_retention_days",
  },
  {
    key: "upload_grants",
    model: "UploadGrant",
    column: "createdAt",
    description:
      "Attempted direct uploads (M60 T60.2) — one row per file anybody ever offered, most of " +
      "them abandoned. The OBJECT is already gone by the time this runs: the T60.5 sweep removes " +
      "it at expiry plus its own grace, and this collects the row that recorded the attempt.",
    settingKey: "upload_grant_retention_days",
  },
  // --- #735: the models the policy declared purgeable and nothing purged ----
  //
  // Every job below existed as a WINDOW and not as behaviour. The policy
  // classified each of these tables `purgeable` with a bounded, floor-clamped,
  // sometimes operator-configurable window — and `purgeJobs()` held five
  // entries, so nineteen tables carried documentation instead of a delete. Only
  // two of them had a bespoke sweep; seventeen had no deletion path anywhere
  // outside the generated client, which means they grew without bound.
  //
  // The guard could not see it because it only ever checked one direction: that
  // every registered job targets a purgeable model. `retention-policy.test.ts`
  // now checks the other, which is why this list can be trusted to stay
  // complete rather than to have been complete once.
  //
  // The column is the one the policy's own reason names wherever it names one —
  // `IpBlock` says "measured from `created_at`" and is, `AbuseCounter` is a
  // bucket keyed by `windowStart` and is measured from that. Where several
  // dates exist the CREATION date is used rather than an expiry: a row whose
  // `expiresAt` is null (never expired, or revoked instead) would otherwise be
  // immortal, which is the failure mode a retention window exists to prevent.
  {
    key: "otp_tokens",
    model: "OtpToken",
    column: "createdAt",
    description:
      "Sign-in codes with a ten-minute life. Past that the row authenticates nobody; what the " +
      "per-address throttle reads is a window of minutes, so a week is already generous. 🔒 An " +
      "unbounded table of codes against addresses is a security question, not a disk one.",
  },
  {
    key: "session_handoffs",
    model: "SessionHandoff",
    column: "createdAt",
    description:
      "Single-use codes exchanged for a session (M81 T81.11). Two minutes after it is issued a " +
      "code opens nothing; the row is a hash, and the audit log keeps the issue and the use.",
  },
  {
    key: "refresh_tokens",
    model: "RefreshToken",
    column: "createdAt",
    description:
      "Sessions. A lapsed or revoked one is a row nobody can authenticate with; the session list " +
      "a person reads shows live sessions and the security feed keeps sign-ins separately.",
  },
  {
    key: "trusted_devices",
    model: "TrustedDevice",
    column: "createdAt",
    description:
      "Expired 'remember this browser' markers. Past its date the row grants nothing and is a " +
      "stale device name beside a token nobody will present again.",
  },
  {
    key: "ip_blocks",
    model: "IpBlock",
    column: "createdAt",
    description:
      "Persistent blocks that have expired or been lifted (M47 T47.3a). Live ones are never " +
      "reached: the window is measured from creation and is far longer than the longest " +
      "automatic block, so what survives is the escalation history that makes a repeat " +
      "offender's second block longer than their first.",
  },
  {
    key: "abuse_counters",
    model: "AbuseCounter",
    column: "windowStart",
    description:
      "Hourly failure counts per hashed address (M47 T47.3b) — a counter with a clock rather " +
      "than a log. Nothing reads a bucket older than the decay window, so keeping one is pure " +
      "cost and pure exposure.",
  },
  {
    key: "webhook_deliveries",
    model: "WebhookDelivery",
    column: "createdAt",
    description:
      "What was sent to a webhook subscription and what it answered (#1246). Measured from " +
      "when the delivery was made; its retries end within three days of that.",
  },
  {
    key: "domain_event_outbox",
    model: "DomainEventOutbox",
    column: "dispatchedAt",
    description:
      "Domain events whose deliveries were enqueued (M76 T76.3). Measured from the dispatch, " +
      "never the emission: an event still waiting for the dispatcher is never old enough.",
  },
  {
    key: "notification_deliveries",
    model: "NotificationDelivery",
    column: "createdAt",
    description:
      "One attempt to reach somebody through one channel. It answers 'did this send, did it " +
      "bounce' — a short shelf life — and it accumulates at the rate the instance sends mail, " +
      "which is the fastest rate in the system. Its attempts, receipts, tracking events and " +
      "digest items cascade with it.",
  },
  {
    key: "notification_attempts",
    model: "NotificationAttempt",
    column: "createdAt",
    description:
      "One try at one delivery — which gateway, why it failed, what it cost. Registered in its " +
      "own right as well as cascading from the delivery, because a fallback traversal writes " +
      "several per delivery and the child is the row that accumulates fastest.",
    cascadesFrom: [{ job: "notification_deliveries", relation: "delivery" }],
  },
  {
    key: "notification_receipts",
    model: "NotificationReceipt",
    column: "createdAt",
    description:
      "One gateway callback about one attempt. Worth exactly as long as the attempt it explains, " +
      "and accumulating at the same rate — a provider reports on every message it takes.",
  },
  {
    key: "notification_tracking_events",
    model: "NotificationTrackingEvent",
    column: "occurredAt",
    description:
      "That somebody opened a message or followed a link in it. Behavioural data about a person, " +
      "kept only long enough to be counted.",
    cascadesFrom: [{ job: "notification_deliveries", relation: "delivery" }],
  },
  {
    key: "notification_digest_windows",
    model: "NotificationDigestWindow",
    column: "createdAt",
    description: "One batching window for a person's notifications, closed or waiting to close.",
  },
  {
    key: "notification_digest_items",
    model: "NotificationDigestItem",
    column: "occurredAt",
    description:
      "One event that was waiting inside a batching window, with the variables it would have " +
      "been rendered from.",
    cascadesFrom: [
      { job: "notification_deliveries", relation: "delivery" },
      { job: "notification_digest_windows", relation: "window" },
    ],
  },
  {
    key: "user_notifications",
    model: "UserNotification",
    column: "createdAt",
    description:
      "Somebody's in-app inbox. It accumulates per person for as long as the account exists, at " +
      "the rate the instance sends, and what a notification was ABOUT is on the record it points " +
      "at, which is retained. `purgeUserNotificationsBefore` was written for this in M41 T41.3a " +
      "and never called by anything — the job is what makes the window real.",
    settingKey: "notifications_inbox_retention_days",
  },
  {
    key: "report_schedule_runs",
    model: "ReportScheduleRun",
    column: "createdAt",
    description:
      'One firing of a schedule, kept so "why did nobody get the Monday report" is answerable ' +
      "later (M43 T43.3c AC5). A job record rather than a disclosure record: what was disclosed " +
      "is the export the run produced, audited separately on its own seven-day clock.",
  },
];

/**
 * The scheduled purges: the kernel's, then those `owned` declare, each held to
 * the guard below. Pure, so the composition refuses a job that must not exist
 * when it composes the unit that declares it, before anything reads the list
 * (M76 D76.4).
 *
 * The kernel's run first. The only cascades between registered jobs are among
 * the kernel's own notification tables, so no module's job is reached by
 * another's delete, and the order the boot guard holds `cascadesFrom` to is
 * the kernel's order.
 */
export function buildPurgeJobs(owned: readonly OwnedModel[]): readonly PurgeJobDefinition[] {
  const jobs = Object.freeze([
    ...KERNEL_PURGE_JOBS,
    ...owned.flatMap(({ declaration }) => (declaration.purge ? [declaration.purge] : [])),
  ]);
  assertJobsAreAllowed(jobs, buildRetentionPolicy(owned));
  return jobs;
}

/**
 * Every scheduled purge: the kernel's, then each module's the composition
 * knows, enabled or not (M72 T72.7, M76 D76.4). A disabled module's expired
 * rows are still expired.
 */
export const purgeJobs = fromKnownModels(buildPurgeJobs);

/**
 * Refuse a job that must not exist, at module load.
 *
 * Two shapes of mistake, and both are silent at runtime:
 *
 *   - a job on a RETAINED table, which is a delete loop over evidence;
 *   - a job on a count-bounded model, whose cap is applied by the domain on
 *     write. `EntryVersion` is the case that matters — an entry nobody has
 *     touched for a year must not lose its history because a date passed.
 *
 * And two shapes that are silent in a different way (#1044):
 *
 *   - a cascade declared from a job that runs LATER. The dry-run subtracts what
 *     an earlier job's cascade takes; a parent swept after its child takes rows
 *     the child's own job has already counted and deleted, so the subtraction
 *     would be wrong the other way. Refusing the order keeps "earlier" true.
 *   - a cascade from a job that is ITSELF cascaded into. The dry-run follows one
 *     hop; a grandchild would be taken when its grandparent goes, and nothing
 *     would count that. No registered table is two hops deep, so the chain is
 *     refused at boot rather than modelled by code nothing exercises.
 */
function assertJobsAreAllowed(
  jobs: readonly PurgeJobDefinition[],
  policy: Readonly<Record<string, RetentionEntry>>,
): void {
  const retained = new Set(retainedModels(policy));
  const byAge = new Set(purgeableByAge(policy));
  const seen = new Map<string, PurgeJobDefinition>();
  for (const job of jobs) {
    if (seen.has(job.key)) throw new Error(`Duplicate purge job registered: "${job.key}"`);

    if (!(job.model in policy)) {
      throw new Error(
        `Purge job "${job.key}" targets "${job.model}", which has no retention class. ` +
          "Classify it in src/services/retention/policy.ts first.",
      );
    }
    if (retained.has(job.model)) {
      throw new Error(
        `Purge job "${job.key}" targets "${job.model}", which is RETAINED. ` +
          "A retained table is never deleted on a clock — see docs/retention.md. " +
          "Either the job is wrong or the classification is, and both are decisions somebody has to make.",
      );
    }
    if (!byAge.has(job.model)) {
      throw new Error(
        `Purge job "${job.key}" targets "${job.model}", which is bounded by COUNT rather than by ` +
          "age. Its cap is applied by the domain when it writes; a scheduled job deleting by date " +
          "would remove rows the cap deliberately kept.",
      );
    }
    for (const cascade of job.cascadesFrom ?? []) {
      const parent = seen.get(cascade.job);
      if (!parent) {
        throw new Error(
          `Purge job "${job.key}" declares a cascade from "${cascade.job}", which is not a job ` +
            "registered BEFORE it. A parent must be swept ahead of its children, or the dry-run's " +
            "subtraction of what the cascade takes is wrong — see #1044.",
        );
      }
      if (parent.cascadesFrom?.length) {
        throw new Error(
          `Purge job "${job.key}" declares a cascade from "${cascade.job}", which is itself ` +
            "cascaded into. The dry-run follows one hop; teach `takenByEarlierJobs` the chain " +
            "before registering it — see #1044.",
        );
      }
    }
    seen.set(job.key, job);
  }
}

// The kernel's own jobs, at import, not on the first run: a boot that fails
// loudly is cheaper than a production surface that deletes the wrong table on
// a schedule. The modules' are held to it where they are composed.
assertJobsAreAllowed(KERNEL_PURGE_JOBS, KERNEL_RETENTION_POLICY);

/** Test seam — run the guard over arbitrary jobs to prove it refuses them. */
export { assertJobsAreAllowed as assertPurgeJobsAllowedForTests };

/**
 * The window this job deletes beyond, in days.
 *
 * From the policy, and clamped to the policy's floor. AC5 lives here: an
 * operator may tune a window and may not tune it below the value something else
 * depends on — and refusing that has to happen where the number is READ, not in
 * each of the places that reads it.
 */
export async function windowDaysFor(job: PurgeJobDefinition): Promise<number> {
  const entry = retentionPolicy()[job.model];
  if (!entry || entry.class !== "purgeable" || entry.window.by !== "age") {
    throw new Error(`Purge job "${job.key}" has no age window in the policy.`);
  }
  const configured = job.settingKey ? await resolveSettingValue(job.settingKey) : null;
  // 🔴 No setting, or none set, is the policy's window. `Number(null)` is 0,
  // which is finite, and it once made every job without a setting purge at its
  // floor rather than its window: a fortnight's outbox kept for a day.
  const raw =
    configured === null || configured === undefined || configured === ""
      ? Number.NaN
      : typeof configured === "number"
        ? configured
        : Number(configured);
  const days = Number.isFinite(raw) ? raw : entry.window.days;
  return clampWindowDays(job.model, days);
}

/**
 * The instant a job deletes beyond, given its window.
 *
 * Pure, and it takes `now` rather than reading the clock, because the dry-run
 * (M56 T56.2) and the purge must be able to be asked about the SAME instant.
 * Two callers reading `Date.now()` a second apart disagree about every row that
 * crossed the boundary in between, and the disagreement would look like the
 * report being wrong about the delete.
 */
export function purgeCutoff(windowDays: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
}

/**
 * WHICH ROWS a purge acts on — the one definition of "purgeable" (M56 T56.1).
 *
 * This exists so there can never be a second one. `runPurgeJob` deletes what
 * this selects and `retentionDryRun` counts what this selects, so a dry-run
 * cannot reassure somebody about a delete that behaves differently — which is
 * worse than no dry-run at all, because the reassurance is what they act on.
 *
 * It is deliberately trivial. That is the point: the whole of the predicate is
 * three lines with two callers, rather than one line inlined twice in files
 * that drift.
 */
export function purgeWhere(job: PurgeJobDefinition, cutoff: Date): Record<string, unknown> {
  const past = { [job.column]: { lt: cutoff } };
  return job.spare ? { AND: [past, { NOT: job.spare(cutoff) }] } : past;
}

/** `LoginAttempt` → `loginAttempt`, the delegate on the client. */
function delegateFor(model: string): PurgeableDelegate {
  const name = model.charAt(0).toLowerCase() + model.slice(1);
  const found = (prisma as unknown as Record<string, PurgeableDelegate | undefined>)[name];
  if (!found?.deleteMany) {
    // Unreachable while the guard above passes, which checks the model against
    // the policy — and the policy's own test checks it against the schema.
    throw new Error(`No Prisma delegate for "${model}" (looked for "${name}")`);
  }
  return found;
}

export interface PurgeRunResult {
  key: string;
  model: string;
  windowDays: number;
  cutoff: string;
  deleted: number;
}

/**
 * Run one registered purge.
 *
 * The count is recorded in the audit log rather than only logged. A delete loop
 * over production data should be answerable afterwards — "what did the sweep
 * take last Tuesday" is a question somebody eventually asks, and a log line
 * that rotated away is not an answer.
 */
export async function runPurgeJob(
  job: PurgeJobDefinition,
  now: Date = new Date(),
): Promise<PurgeRunResult> {
  const windowDays = await windowDaysFor(job);
  const cutoff = purgeCutoff(windowDays, now);
  const count = job.execute
    ? await job.execute(cutoff)
    : (await delegateFor(job.model).deleteMany({ where: purgeWhere(job, cutoff) })).count;

  const result: PurgeRunResult = {
    key: job.key,
    model: job.model,
    windowDays,
    cutoff: cutoff.toISOString(),
    deleted: count,
  };
  await recordAudit({
    action: AuditAction.RetentionPurge,
    targetType: AuditTargetType.Retention,
    targetId: job.key,
    metadata: { model: job.model, windowDays, cutoff: result.cutoff, deleted: count },
  });
  return result;
}

/** Every registered job, run in order. */
export async function runAllPurgeJobs(): Promise<PurgeRunResult[]> {
  const results: PurgeRunResult[] = [];
  for (const job of purgeJobs()) results.push(await runPurgeJob(job));
  return results;
}

/**
 * How many identifiers a dry-run row carries.
 *
 * A dry-run is a disclosure surface — it names records that are about to be
 * deleted — so it reports counts and identifiers rather than rows, and it
 * reports a BOUNDED number of identifiers. Twenty is enough to recognise what a
 * sweep is about to take and not enough to be an extract of the table.
 */
export const DRY_RUN_SAMPLE_SIZE = 20;

/** One purgeable model, as the dry-run sees it. */
export interface RetentionDryRunRow {
  model: string;
  /** The unit that owns the table: `kernel` or a module's id, composed or not (M72 T72.7). */
  owner: string;
  /** The registered job, or null when nothing purges this table yet. */
  job: string | null;
  windowDays: number | null;
  /** The instant the predicate compares against, or null with no job. */
  cutoff: string | null;
  /**
   * How many rows THIS job would delete, or null when no job claims the model.
   *
   * What its `deleteMany` will find when the sweep reaches it — so rows an
   * earlier job's cascade takes first are not in it; they are `cascaded`. This
   * is the number the audit trail records against the job (#1044).
   */
  count: number | null;
  /**
   * Rows of this table an EARLIER job's delete takes by cascade before this job
   * runs — whether or not they are past this table's own window. Null when no
   * job claims the model; zero when nothing cascades into it.
   */
  cascaded: number | null;
  /** The jobs whose cascades `cascaded` counts, by key. */
  cascadedBy: string[];
  /** Identifiers of the oldest rows it would take. Never their contents. */
  sample: string[];
  /** True when there are more rows than the sample shows — `count` is the truth. */
  sampleTruncated: boolean;
  /** Why there is no count, when there is none. A message-catalog key. */
  reasonKey: string | null;
}

/** A deletion path a retention report cannot see, and why. Both are message-catalog keys. */
export interface RetentionGap {
  key: string;
  /** What it deletes, for an operator skimming the list. A message-catalog key. */
  scopeKey: string;
}

export interface RetentionDryRunResult {
  /** The instant every row's cutoff was computed from. */
  runAt: string;
  /**
   * Every row the sweep would remove from a registered table: each job's own
   * `count` plus what reaches its table by `cascaded`. Null rows contribute
   * nothing and are not zero.
   */
  totalRows: number;
  rows: RetentionDryRunRow[];
  /** What this report does NOT cover — see below. */
  notCovered: RetentionGap[];
}

/**
 * The deletion paths a dry-run over `purgeJobs()` cannot see (M56 T56.2 AC7).
 *
 * A report that listed only what it CAN count would read as "this is everything
 * that gets deleted", which is false, and an operator would act on it. Naming
 * the gaps costs three lines and is the difference between a report that is
 * partial and one that is silently partial.
 *
 * The first is not a hypothetical: `services/export/retention.ts` deletes
 * storage OBJECTS on its own clock and deliberately keeps its rows, and its own
 * header records that `retentionReport()` cannot see it. Widening the registry
 * to model an artifact purge is the right change when there are two of these;
 * until then this is where the gap is visible.
 */
const NOT_COVERED: readonly RetentionGap[] = [
  { key: "retention.gap.export_files", scopeKey: "retention.gap.export_files.scope" },
  { key: "retention.gap.count_bounded", scopeKey: "retention.gap.count_bounded.scope" },
  { key: "retention.gap.cascades", scopeKey: "retention.gap.cascades.scope" },
];

/**
 * The same statement for the report of what the sweeps DID (#1045).
 *
 * The first two gaps are the dry-run's, word for word: the export-file sweep
 * and the count-bounded tables are invisible to both. The third is not, because
 * the two count different things. The dry-run reports what a cascade WILL take,
 * as `cascaded`; the report's last-run count is the audit row's `deleted`,
 * which is what that job's own `deleteMany` removed and nothing its cascade
 * took — so here every cascade is outside the count, including one into a
 * table with a purge of its own.
 */
const REPORT_NOT_COVERED: readonly RetentionGap[] = [
  NOT_COVERED[0]!,
  NOT_COVERED[1]!,
  { key: "retention.gap.cascaded_rows", scopeKey: "retention.gap.cascaded_rows.scope" },
];

/**
 * What every registered purge WOULD delete, right now (M56 T56.2, #231).
 *
 * ## One predicate, two callers
 *
 * Every count here comes from {@link purgeWhere} — the same function
 * {@link runPurgeJob} passes to `deleteMany` — through the same delegate, over
 * the same window read through the same clamp. There is deliberately no second
 * definition of "purgeable" for this to be computed from, because a dry-run
 * that reassures somebody about a delete which behaves differently is worse
 * than no dry-run at all: the reassurance is the thing they act on.
 *
 * `now` is a parameter for the same reason. The dry-run and the purge must be
 * askable about ONE instant, or every row that crossed the boundary between two
 * `Date.now()` calls looks like the report having been wrong.
 *
 * ## It predicts the SWEEP, in order
 *
 * `runAllPurgeJobs` runs the jobs in registry order, and a parent's delete
 * takes its children by foreign key before their own jobs run. So a child's
 * count is its own predicate MINUS what an earlier job's cascade takes, and the
 * rows the cascade takes are reported beside it as `cascaded` (#1044). It used
 * to count the child by its own predicate alone: one overdue delivery with
 * three overdue attempts predicted 3 for `notification_attempts`, and the sweep
 * then recorded 0 against it — the number an operator compares against the
 * audit trail, wrong on the tables that accumulate fastest.
 *
 * ## It is a disclosure surface
 *
 * It names records that are about to be deleted, so it reports counts and
 * identifiers and never the personal data inside the rows — `LoginAttempt`
 * alone holds an address and a user agent.
 *
 * Two separate things make that true, and the distinction was found by breaking
 * them one at a time. Widening the `select` alone changes nothing an operator
 * can see, because the mapping below takes the id and drops the rest: the
 * RESPONSE is defended twice. What the `select` defends is narrower and is not
 * visible in any response — that the address and the user agent are never READ
 * out of the database at all, so they cannot reach process memory, a query log
 * or the text of an error. `retention-registry.test.ts` asserts both: the
 * serialised bytes for the first, and the arguments the delegate was called
 * with for the second, because nothing about the output can see it.
 */
export async function retentionDryRun(now: Date = new Date()): Promise<RetentionDryRunResult> {
  const jobsByModel = new Map(purgeJobs().map((job) => [job.model, job]));
  const rows: RetentionDryRunRow[] = [];
  let totalRows = 0;

  // Every job's cutoff at the one instant, up front: a row's cascade filter
  // names its PARENT's cutoff, which is another job's window.
  const cutoffs = new Map<string, Date>();
  for (const job of purgeJobs()) cutoffs.set(job.key, purgeCutoff(await windowDaysFor(job), now));

  for (const model of purgeableByAge()) {
    const job = jobsByModel.get(model);
    if (!job) {
      // A purgeable table nobody purges. Reported as a decision nobody has
      // made, exactly as the dash in `retentionReport()` is — and NOT as zero,
      // which would say the sweep would take nothing from it.
      rows.push({
        model,
        owner: ownerOf(model),
        job: null,
        windowDays: null,
        cutoff: null,
        count: null,
        cascaded: null,
        cascadedBy: [],
        sample: [],
        sampleTruncated: false,
        reasonKey: "retention.dry_run.no_job",
      });
      continue;
    }

    const windowDays = await windowDaysFor(job);
    const cutoff = purgeCutoff(windowDays, now);
    const own = purgeWhere(job, cutoff);
    // What an earlier job's cascade takes is gone by the time this job's delete
    // runs, so it is neither this job's count nor its sample (#1044).
    const taken = takenByEarlierJobs(job, cutoffs);
    const where = taken ? { AND: [own, { NOT: taken }] } : own;
    const delegate = delegateFor(job.model);

    const count = await delegate.count({ where });
    const cascaded = taken ? await delegate.count({ where: taken }) : 0;
    const sample = await delegate.findMany({
      where,
      // The id, and nothing else. Widening this would put the contents of rows
      // that are about to be deleted onto an operator report.
      select: { id: true },
      // Oldest first: a bounded sample of the most overdue rows is what somebody
      // checking a sweep wants to see.
      orderBy: { [job.column]: "asc" },
      take: DRY_RUN_SAMPLE_SIZE,
    });

    totalRows += count + cascaded;
    rows.push({
      model,
      owner: ownerOf(model),
      job: job.key,
      windowDays,
      cutoff: cutoff.toISOString(),
      count,
      cascaded,
      cascadedBy: (job.cascadesFrom ?? []).map((cascade) => cascade.job),
      sample: sample.map((row) => row.id),
      // A flag rather than a comparison the reader has to make, on the
      // `rowErrorsTruncated` precedent: a sample that happens to be full is not
      // the same claim as one that was cut short.
      sampleTruncated: count > sample.length,
      reasonKey: null,
    });
  }

  return { runAt: now.toISOString(), totalRows, rows, notCovered: [...NOT_COVERED] };
}

/**
 * The unit that owns a purgeable table. Every model the policy classifies is a
 * module's declaration or the kernel's own, so nothing else is possible.
 */
function ownerOf(model: string): string {
  return moduleOwnerOf(model) ?? "kernel";
}

/** A registered job by its key. The boot guard has already refused a dangling one. */
function jobByKey(key: string): PurgeJobDefinition {
  const found = purgeJobs().find((job) => job.key === key);
  if (!found) throw new Error(`No purge job registered as "${key}"`);
  return found;
}

/**
 * The rows of `job`'s table that an EARLIER job's delete takes by cascade — as
 * a filter, or null when nothing cascades into it (#1044).
 *
 * One hop, deliberately: a row goes when a parent's own predicate selects the
 * parent. A parent that is itself cascaded into would make this a chain, and
 * the boot guard refuses that rather than leave a recursion no registered job
 * exercises. Built from {@link purgeWhere}, so the predicate keeps exactly one
 * definition.
 */
function takenByEarlierJobs(
  job: PurgeJobDefinition,
  cutoffs: ReadonlyMap<string, Date>,
): Record<string, unknown> | null {
  const through = (job.cascadesFrom ?? []).map((cascade) => {
    const cutoff = cutoffs.get(cascade.job);
    if (!cutoff) throw new Error(`No cutoff computed for purge job "${cascade.job}"`);
    return { [cascade.relation]: { is: purgeWhere(jobByKey(cascade.job), cutoff) } };
  });
  return through.length > 0 ? { OR: through } : null;
}

export interface RetentionReportResult {
  rows: RetentionReportRow[];
  /** What this report does NOT cover — {@link REPORT_NOT_COVERED}. */
  notCovered: RetentionGap[];
}

export interface RetentionReportRow {
  model: string;
  /** The unit that owns the table, as in the dry-run (M72 T72.7). */
  owner: string;
  windowDays: number | null;
  /** The setting an operator tunes `windowDays` with; null where it is fixed in code, or no job runs. */
  settingKey: string | null;
  /** The registered job, or null when nothing purges this table yet. */
  job: string | null;
  /**
   * What the last run of that job deleted, and when.
   *
   * `deleted` is null when the run is on record and its count is not — "the
   * sweep ran and took nothing" and "the sweep ran and we cannot say what it
   * took" are different answers, and only the first means it is healthy
   * (#1046). The dry-run's `count` keeps the same pair apart, for the same
   * reason.
   */
  lastRun: { at: string; deleted: number | null } | null;
}

/**
 * The count a purge's audit row recorded, or null when it recorded none.
 *
 * `runPurgeJob` always writes an integer, so null is not reachable through it
 * today; it is reachable through anything else that writes the action, a
 * migration that reshapes the metadata, or a column that comes back null — and
 * in each of those the old `?? 0` was silent, because 0 is a perfectly
 * plausible number for a purge.
 */
function recordedCount(metadata: unknown): number | null {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return null;
  const deleted = (metadata as { deleted?: unknown }).deleted;
  return typeof deleted === "number" && Number.isInteger(deleted) && deleted >= 0 ? deleted : null;
}

/**
 * What is purgeable, what actually purges it, and what the last run did.
 *
 * AC6 is the reason this exists: a purgeable table with NO job is reported as
 * unpurged rather than left to grow quietly. A dash in that column is a
 * decision nobody has made yet, and it should be visible as one.
 *
 * It names what it cannot see, as the dry-run beside it does (#1045). The two
 * sit next to each other and answer one question — is this instance deleting
 * what it said it would — and a list of every purgeable table with a count
 * beside each reads as the whole delete surface unless it says it is not.
 */
export async function retentionReport(): Promise<RetentionReportResult> {
  const jobsByModel = new Map(purgeJobs().map((job) => [job.model, job]));
  const rows: RetentionReportRow[] = [];

  for (const model of purgeableByAge()) {
    const job = jobsByModel.get(model);
    const lastAudit = job
      ? await prisma.auditLog.findFirst({
          where: { action: AuditAction.RetentionPurge, targetId: job.key },
          orderBy: { createdAt: "desc" },
        })
      : null;
    rows.push({
      model,
      owner: ownerOf(model),
      windowDays: job ? await windowDaysFor(job) : null,
      settingKey: job?.settingKey ?? null,
      job: job?.key ?? null,
      lastRun: lastAudit
        ? { at: lastAudit.createdAt.toISOString(), deleted: recordedCount(lastAudit.metadata) }
        : null,
    });
  }
  return { rows, notCovered: [...REPORT_NOT_COVERED] };
}
