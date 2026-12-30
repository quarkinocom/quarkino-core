import { Queue, type JobsOptions } from "bullmq";
import { createRedisConnection } from "./connection.js";
import { QueueName } from "./queue-names.js";

/**
 * Shared default policy for every queue in this project: 3 attempts total,
 * exponential backoff starting at 2s (2s -> 4s -> 8s between retries).
 * A specific job can still override this at enqueue time via the options
 * argument to `queue.add()` if a particular case genuinely needs to differ.
 */
const defaultJobOptions: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2000 },
  // Completed jobs: keep at most the last 1000, or 24h, whichever is smaller.
  removeOnComplete: { age: 60 * 60 * 24, count: 1000 },
  // Failed jobs: keep for 7 days so there's time to notice and inspect them
  // before they're cleaned up.
  removeOnFail: { age: 60 * 60 * 24 * 7 },
};

/**
 * BullMQ decides what it was handed by duck-typing: anything without
 * `connect`, `disconnect` and `duplicate` is not a client, so it is treated as
 * connection *options* and merged over BullMQ's own hardcoded default —
 * `{ host: "127.0.0.1", port: 6379 }`. `REDIS_URL` is never consulted, and a
 * refused connection is only retried, never thrown, so the mistake is silent.
 *
 * That is not hypothetical (BUG-TESTING-01): three suites stood in for the
 * Redis client with an object carrying only the commands the caches in
 * `src/lib/cache/*` call, and the eight queues below quietly opened eight
 * connections to whatever answered on 6379 — on a dev box, an unrelated
 * application's Redis, outside every per-worker boundary the test harness
 * builds. This runs the same check BullMQ will, early enough to name it.
 */
function assertRedisClient(connection: ReturnType<typeof createRedisConnection>) {
  for (const method of ["connect", "disconnect", "duplicate"] as const) {
    if (typeof connection[method] !== "function") {
      throw new Error(
        `Refusing to build a BullMQ queue on a connection with no ${method}(): BullMQ would take ` +
          "it for connection options and dial its own 127.0.0.1:6379 default. A test that stands " +
          "in for the Redis client must mock src/lib/queue/queues.js too — see " +
          "test/helpers/queue-mocks.ts.",
      );
    }
  }
  return connection;
}

/**
 * Every queue defined below, by name: what a manifest's `queue` refers to (M70
 * T70.5), plus any a module from outside the core named (T70.8), built on
 * first use like the rest.
 */
const QUEUES_BY_NAME = new Map<string, Queue>();

/**
 * A queue is built on FIRST USE, not at import.
 *
 * This module sits in the import graph of `notify.ts`, which most of the
 * application reaches, so constructing eight queues at import meant that merely
 * loading the app — in a script, or in a test that never enqueues anything —
 * opened eight Redis connections. Deferring the construction means the only
 * code that touches Redis is code that actually uses a queue.
 *
 * The proxy forwards the whole `Queue` API rather than a chosen subset: a queue
 * export means the real thing to its consumers, and `notify-real-queue.test.ts`
 * reaches for `obliterate()` and `getJob()` precisely because it is testing the
 * queue itself.
 */
function defineQueue(name: string): Queue {
  let queue: Queue | undefined;
  const resolve = (): Queue =>
    (queue ??= new Queue(name, {
      connection: assertRedisClient(createRedisConnection()),
      defaultJobOptions,
    }));
  const proxy = new Proxy({} as Queue, {
    get(_target, property) {
      // Inspecting the export must not be able to build a queue: `console.log`,
      // an accidental `await` and the test runner's diff printer all probe
      // these, and a Queue is neither a thenable nor keyed by any symbol we use.
      if (property === "then" || typeof property === "symbol") return undefined;
      const target = resolve() as unknown as Record<string, unknown>;
      const value = target[property];
      // `Function.bind` returns `any`; naming the shape keeps the boundary typed.
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  QUEUES_BY_NAME.set(name, proxy);
  return proxy;
}

export const reservationReleaseQueue = defineQueue(QueueName.ReservationRelease);

// M10 notifications: one job per (channel, recipient); the delivery worker
// resolves the provider, decrypts the config, and sends. Same retry/backoff +
// keep-failed-7d policy so an exhausted job is retained as a dead-letter.
export const notificationDeliveryQueue = defineQueue(QueueName.NotificationDelivery);

// M81 T81.17: one job per broadcast, which pages its audience and enqueues the
// deliveries above. A queue of its own, so a long fan-out never stands in
// front of a message somebody is waiting for.
export const broadcastFanOutQueue = defineQueue(QueueName.BroadcastFanOut);

/**
 * Installs the repeatable "sweep expired holds" job. Idempotent — re-running
 * with the same scheduler id just updates the schedule, so it's safe to call on
 * every worker boot.
 */
export async function scheduleReservationRelease(everyMs: number): Promise<void> {
  await reservationReleaseQueue.upsertJobScheduler(
    "reservation-release",
    { every: everyMs },
    { name: "release" },
  );
}

// M16: the repeatable content-schedule sweep (publish/unpublish due entries) +
// the outbound revalidation webhook queue (signed POST to the frontend).
export const contentScheduleQueue = defineQueue(QueueName.ContentSchedule);

export const revalidationQueue = defineQueue(QueueName.Revalidation);

/** Install the recurring "sweep due scheduled (un)publishes" job (idempotent). */
export async function scheduleContentSweep(everyMs: number): Promise<void> {
  await contentScheduleQueue.upsertJobScheduler(
    "content-schedule",
    { every: everyMs },
    { name: "sweep" },
  );
}

// M20: the repeatable login-attempt retention sweep (GDPR).
export const securityRetentionQueue = defineQueue(QueueName.SecurityRetention);

/** Install the recurring "prune old login attempts" job (idempotent). */
export async function scheduleSecurityRetention(everyMs: number): Promise<void> {
  await securityRetentionQueue.upsertJobScheduler(
    "security-retention",
    { every: everyMs },
    { name: "prune" },
  );
}

// M29: refresh display exchange rates from the configured provider. A no-op on
// the default `manual` provider, so it costs nothing until an owner opts in.
export const exchangeRateQueue = defineQueue(QueueName.ExchangeRate);

/** Install the recurring exchange-rate refresh (idempotent). */
export async function scheduleExchangeRateRefresh(everyMs: number): Promise<void> {
  await exchangeRateQueue.upsertJobScheduler(
    "exchange-rate",
    { every: everyMs },
    { name: "refresh" },
  );
}

// M29 T29.13: fire the workflow's timed transitions (auto-cancel an unpaid
// order, and whatever else an owner schedules). A no-op while no transition
// declares `autoAfterMinutes`.
export const orderAutoTransitionQueue = defineQueue(QueueName.OrderAutoTransition);

/** Install the recurring order auto-transition sweep (idempotent). */
export async function scheduleOrderAutoTransitions(everyMs: number): Promise<void> {
  await orderAutoTransitionQueue.upsertJobScheduler(
    "order-auto-transition",
    { every: everyMs },
    { name: "sweep" },
  );
}

// M29 T29.18: the commerce ops-alert sweep — stale display rates + tax rates
// expiring without a successor. Both alerts are opt-in, so this is a no-op until
// an owner switches one on.
export const commerceOpsAlertQueue = defineQueue(QueueName.CommerceOpsAlert);

/** Install the recurring commerce ops-alert sweep (idempotent). */
export async function scheduleCommerceOpsAlerts(everyMs: number): Promise<void> {
  await commerceOpsAlertQueue.upsertJobScheduler(
    "commerce-ops-alert",
    { every: everyMs },
    { name: "sweep" },
  );
}

// M34 #150: remove grants whose end date has passed. A tidy-up, not the
// enforcement — the read paths already refuse an expired grant — so its cadence
// is measured in hours rather than seconds.
export const grantExpiryQueue = defineQueue(QueueName.GrantExpiry);

// #547: one job per data-export request. The payload is an id and nothing else
// — whatever the bundle holds must never reach a queue payload or a log line.
export const dataExportQueue = defineQueue(QueueName.DataExport);

/**
 * Rebuilding a policy's renditions (M36 T36.4b).
 *
 * Off the request path because it is a sustained CPU load over a whole library
 * — an operator who changed a thumbnail width must not be holding an HTTP
 * connection while four thousand images are re-encoded.
 */
export const mediaRegenerationQueue = defineQueue(QueueName.MediaRegeneration);

/**
 * Running a heavy report off the request path (M43 T43.1d).
 *
 * The job id is the report's HANDLE, which is a hash of its cache key — so two
 * operators asking for the same year-wide aggregate at the same moment enqueue
 * one job between them and both poll the same handle. A queue whose jobs
 * deduplicate is the difference between a slow report and a self-inflicted
 * load test.
 */
export const reportRunQueue = defineQueue(QueueName.ReportRun);

/**
 * M42 T42.1a — building an export, and later applying an import.
 *
 * One queue for both directions, which is D42.1's single job table expressed
 * in the runtime: two queues would mean two workers, two retry policies and
 * two places to remember when a transfer gains a status. The job payload
 * carries the job id and nothing else — no filters, no grants, no rows — so a
 * queued transfer sitting in Redis for the length of its retention discloses
 * nothing, and the runner re-resolves the requester's permissions when it
 * actually runs (the `report-run` precedent).
 *
 * The sweep that deletes expired export FILES rides the same queue under its
 * own job name, exactly as `data-export` does, and for the same reason: a
 * generated export is a copy of somebody's data sitting in storage, so the
 * thing that removes it is the other half of the TTL rather than optional
 * housekeeping.
 */
export const transferRunQueue = defineQueue(QueueName.TransferRun);

/** Install the recurring sweep of expired export files (idempotent). */
export async function scheduleTransferFileSweep(everyMs: number): Promise<void> {
  await transferRunQueue.upsertJobScheduler(
    "transfer-file-sweep",
    { every: everyMs },
    { name: "sweep" },
  );
}

/**
 * Invoice PDF rendering (M62a T62.5) — a legal document projected to a page,
 * off the request path. The sweep that deletes expired artefacts rides the
 * same queue under its own job name, the transfer queue's shape: a rendered
 * invoice is a customer's fiscal data sitting in storage, and the thing that
 * removes it is the other half of the retention rather than housekeeping.
 */
export const invoiceRenderQueue = defineQueue(QueueName.InvoiceRender);

/** Install the recurring sweep of expired invoice renders (idempotent). */
export async function scheduleInvoiceRenderSweep(everyMs: number): Promise<void> {
  await invoiceRenderQueue.upsertJobScheduler(
    "invoice-render-sweep",
    { every: everyMs },
    { name: "sweep" },
  );
}

/**
 * Install the recurring sweep of expired exports (idempotent).
 *
 * Same queue as the build jobs, distinguished by job name. A built export is
 * one person's entire account sitting in storage, so the thing that removes it
 * is not optional housekeeping — it is the other half of the TTL.
 */
export async function scheduleDataExportSweep(everyMs: number): Promise<void> {
  await dataExportQueue.upsertJobScheduler(
    "data-export-sweep",
    { every: everyMs },
    { name: "sweep" },
  );
}

/** Install the recurring expired-grant sweep (idempotent). */
export async function scheduleGrantExpirySweep(everyMs: number): Promise<void> {
  await grantExpiryQueue.upsertJobScheduler("grant-expiry", { every: everyMs }, { name: "sweep" });
}

/**
 * M45 T45.2c: translate an entry into its missing locales, off the request path.
 *
 * A background job because it calls an external vendor once per target locale
 * and an editor should not hold a connection open while it does. The job ROW
 * carries the outcome (`translation_jobs`), so the answer survives the queue
 * forgetting the job a day later.
 */
export const contentTranslationQueue = defineQueue(QueueName.ContentTranslation);

/**
 * M41 T41.5a: the scheduler, and the jobs it claims.
 *
 * One queue serving three job names — a repeatable `scan`, a `remind` per
 * claimed reminder occurrence, and (M43 T43.3c) a `report-schedule` per claimed
 * report firing. One queue because it is one CLOCK: splitting time-triggered
 * work across queues gives an operator several things to watch where one is the
 * truth, and gives this system two backlog bounds to keep in step.
 *
 * M43 rides this rather than installing a second scheduler, which its breakdown
 * forbids — and it reuses the mechanism without becoming a `NotificationReminder`
 * row, because a reminder passes through marketing consent, quiet hours and a
 * frequency cap and an internal report must not.
 *
 * Every job id is derived from what was CLAIMED — the occurrence, or the run —
 * so a re-enqueue collapses onto one job. That is the second half of the
 * idempotency guarantee; the first is the unique key the claim inserts against.
 */
export const notificationReminderQueue = defineQueue(QueueName.NotificationReminder);

/** Install the recurring reminder scan (idempotent). */
export async function scheduleNotificationReminders(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "notification-reminder",
    { every: everyMs },
    { name: "scan" },
  );
}

/**
 * Install commerce's claim ageing sweep (M51 T51.8a) — idempotent.
 *
 * On the reminder queue, whose worker runs it through commerce's handler (M76
 * T76.2). It was enqueued by the kernel's `scan` on every tick, which ran it
 * on an instance without commerce too, where it claimed alerts and sent none
 * (#1314). As commerce's schedule it is installed only where commerce runs,
 * and removed where it is off.
 */
export async function scheduleClaimSlaSweep(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "claim-sla",
    { every: everyMs },
    { name: "claim-sla" },
  );
}

/** Install the hourly sweep of invoices that have fallen due — idempotent. On the reminder queue, as `claim-sla` is. */
export async function scheduleInvoiceOverdueSweep(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "invoice-overdue",
    { every: everyMs },
    { name: "invoice-overdue" },
  );
}

/**
 * Install the wallet's sweep of expired holds (M80 T80.3) — idempotent. On the
 * reminder queue, whose worker runs it through the wallet's handler, so the
 * wallet starts no worker of its own for a job that runs for milliseconds.
 */
export async function scheduleWalletHoldSweep(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "wallet-hold-sweep",
    { every: everyMs },
    { name: "wallet-hold-sweep" },
  );
}

/** Install the re-check of pending gateway payments (#174) — idempotent. */
export async function schedulePaymentRecheck(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "payment-recheck",
    { every: everyMs },
    { name: "payment-recheck" },
  );
}

/** Install the wallet's daily reconciliation (M80 T80.3) — idempotent. */
export async function scheduleWalletReconciliation(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "wallet-reconciliation",
    { every: everyMs },
    { name: "wallet-reconciliation" },
  );
}

/** Install the wallet's re-check of recent store top-ups for refunds (M80 T80.13) — idempotent. */
export async function scheduleWalletTopUpRefundRecheck(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "wallet-top-up-refund-recheck",
    { every: everyMs },
    { name: "wallet-top-up-refund-recheck" },
  );
}

/**
 * Install the recurring price sample (M55 T55.1b, #556) — idempotent.
 *
 * The SIXTH rider on this queue and deliberately not a seventh clock. It has
 * its own cadence rather than sharing the `scan` tick, because a repeatable job
 * carries its own schedule per NAME — the point M50 made about the close sweep —
 * so one queue can hold a minutely scan and a six-hourly sample without either
 * pretending to be the other.
 *
 * Its own job name rather than a sixth `try` inside `scan` for the same reason
 * the digest and the claim sweep have theirs: they fail for different causes and
 * a dead letter should say which.
 */
export async function schedulePriceSampling(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "price-sample",
    { every: everyMs },
    { name: "price-sample" },
  );
}

/** Install the telling of campaigns that started or ended (#295) — idempotent. */
export async function scheduleCampaignEdges(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "campaign-edges",
    { every: everyMs },
    { name: "campaign-edges" },
  );
}

/** Install the telling of units whose offer changed (#295) — idempotent. */
export async function scheduleUnitOffers(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "unit-offers",
    { every: everyMs },
    { name: "unit-offers" },
  );
}

/**
 * Install the recurring product rankings (#65) — idempotent. Another rider on
 * this queue, under its own name, so with its own cadence and its own dead
 * letter. A worker that does not know the name drops the job.
 */
export async function scheduleProductRankings(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "product-rankings",
    { every: everyMs },
    { name: "product-rankings" },
  );
}

/**
 * Install the recurring watchlist sweep (M55 T55.5, #556) — idempotent.
 *
 * The SEVENTH rider, on the same reasoning as the sixth: its own name, so its
 * own cadence and its own dead letter. Daily rather than six-hourly, because
 * the comparison it makes is close-to-close between DAYS — running it more
 * often would re-read the same pair of bars and tell nobody anything new, and
 * the dedupe key would silently absorb the extra runs while the queue paid for
 * them.
 */
export async function scheduleWatchlistAlerts(everyMs: number): Promise<void> {
  await notificationReminderQueue.upsertJobScheduler(
    "watchlist-alerts",
    { every: everyMs },
    { name: "watchlist-alerts" },
  );
}

/**
 * Install the recurring back-in-stock sweep (#1278, M38 T38.6a) — idempotent.
 *
 * On commerce's own stock clock, the reservation-release queue, and not on the
 * kernel's reminder queue: a kernel worker dispatching it would be one more
 * kernel import of a module, which M76 T76.2 exists to remove. The queue fits
 * besides: a released hold is one of the ways stock comes back. Its own job
 * name, so its own cadence beside the release's and its own dead letter. It is
 * how the waitlist hears of stock at all: a restock is committed by whatever
 * caused it, and the sweep reads what committed (see `waitlist.ts`).
 */
export async function scheduleWaitlistSweep(everyMs: number): Promise<void> {
  await reservationReleaseQueue.upsertJobScheduler(
    "waitlist-sweep",
    { every: everyMs },
    { name: "waitlist-sweep" },
  );
}

/**
 * M44: everything this milestone does off the request path.
 *
 * ONE queue serving three job names — `record-visit` per read, `merge-visits`
 * per sign-in, and the repeatable `sweep` that folds the daily series and
 * rotates the visitor salt. They are one queue because they are one feature's
 * background work and an operator watching it should have one thing to watch,
 * not three; they are separate job NAMES because they fail for different
 * reasons and a dead-letter should say which.
 *
 * The per-read job overrides the shared retry policy at enqueue: a read is
 * worth one retry, not three, because by the third attempt its deduplication
 * window may have closed and the row would land in the wrong bucket.
 */
export const contentEngagementQueue = defineQueue(QueueName.ContentEngagement);

/** Install the recurring engagement sweep (idempotent). */
export async function scheduleContentEngagementSweep(everyMs: number): Promise<void> {
  await contentEngagementQueue.upsertJobScheduler(
    "content-engagement",
    { every: everyMs },
    { name: "sweep" },
  );
}

// M48 T48.3b: the subscription lifecycle sweep — active past its end into
// grace, and grace that has run out into expired.
export const subscriptionLifecycleQueue = defineQueue(QueueName.SubscriptionLifecycle);

/**
 * Install the recurring "move subscriptions along" job (idempotent).
 *
 * Hourly rather than by the minute: a membership boundary is a DATE, and the
 * cost of being an hour late to record it is nothing — the entitlement resolver
 * already stops at the date rather than waiting for the row to move (T48.2a).
 * The sweep tidies the row and sends the notice; it is not what enforces
 * access, which is why it can afford a slow cadence.
 */
export async function scheduleSubscriptionLifecycle(everyMs: number): Promise<void> {
  await subscriptionLifecycleQueue.upsertJobScheduler(
    "subscription-lifecycle",
    { every: everyMs },
    { name: "sweep" },
  );
}

// M50 T50.5b (#278): freeze finished orders into a settled period once the
// configured window has passed.
//
// Its OWN queue rather than a second job name on `order-auto-transition`, and
// the reason is D50.17 rather than the cadence — repeatable jobs carry their
// own schedule per name, so one queue could hold both. A close is deliberately
// NOT a workflow transition: it has no effect legs, it stamps two columns, and
// D50.17 declined to fabricate a transition for it. Putting the sweep on the
// auto-transition queue would undo that separation at the infrastructure layer
// immediately after establishing it in the domain.
export const orderCloseSweepQueue = defineQueue(QueueName.OrderCloseSweep);

/** Install the recurring order-close sweep (idempotent). */
export async function scheduleOrderCloseSweep(everyMs: number): Promise<void> {
  await orderCloseSweepQueue.upsertJobScheduler(
    "order-close-sweep",
    { every: everyMs },
    { name: "sweep" },
  );
}

// --- M60 T60.5 (#204): the abandoned-upload sweep ---------------------------
//
// Its own queue rather than a job on `media-regeneration`, and not for the
// cadence: that queue rebuilds renditions for assets that EXIST, and this one
// deletes objects. Putting the only thing in the system that removes bytes on a
// queue whose other job rewrites them would mean one worker's concurrency,
// retry policy and failure alerting governing both — and the two want opposite
// answers on every one of those.
export const uploadGrantSweepQueue = defineQueue(QueueName.UploadGrantSweep);
/** The job name the orphan purge runs under on that queue. */
export const ORPHAN_PURGE_JOB = "orphan-purge";

/** Install the recurring abandoned-upload sweep (idempotent). */
export async function scheduleUploadGrantSweep(everyMs: number): Promise<void> {
  await uploadGrantSweepQueue.upsertJobScheduler(
    "upload-grant-sweep",
    { every: everyMs },
    { name: "sweep" },
  );
}

/**
 * Install the daily opt-in orphan purge (#158 G), on the same queue: it is the
 * other job that deletes media objects, and `concurrency: 1` there is what says
 * the two never run at once.
 */
export async function scheduleOrphanPurge(everyMs: number): Promise<void> {
  await uploadGrantSweepQueue.upsertJobScheduler(
    "orphan-asset-purge",
    { every: everyMs },
    { name: "orphan-purge" },
  );
}

// --- #158 C: migrations between storage locations ---------------------------
//
// Its own queue: it copies and deletes objects of every kind, runs for as long
// as a library takes to copy, and one at a time (`concurrency: 1`; the table
// refuses a second migration in flight). A job that stalls is taken again, and
// a migration taken again resumes: every row already moved names the target.
export const storageMigrationQueue = defineQueue(QueueName.StorageMigration);
/** The two steps: the migration itself, and the separate removal of the source's copies. */
export const STORAGE_MIGRATE_JOB = "migrate";
export const STORAGE_DELETE_SOURCE_JOB = "delete-source";
/** The hourly reconciliation of the write journal (#178), on the same queue: never beside a migration. */
export const STORAGE_RECONCILE_JOB = "reconcile-writes";

/** Install the hourly reconciliation of the write journal (idempotent). */
export async function scheduleStorageReconcile(everyMs: number): Promise<void> {
  await storageMigrationQueue.upsertJobScheduler(
    "storage-write-reconcile",
    { every: everyMs },
    { name: "reconcile-writes" },
  );
}

/** Queue one step of a migration; one job per step and migration. */
export async function enqueueStorageMigration(
  step: typeof STORAGE_MIGRATE_JOB | typeof STORAGE_DELETE_SOURCE_JOB,
  migrationId: string,
): Promise<void> {
  const jobId = `${step}-${migrationId}`;
  // A failed job is kept (removeOnFail), and BullMQ ignores an add under an id it
  // still holds: a delete step asked for again after one that failed would queue nothing.
  const previous = await storageMigrationQueue.getJob(jobId);
  if (previous && (await previous.isFailed())) await previous.remove();
  await storageMigrationQueue.add(
    step,
    { migrationId },
    {
      jobId,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    },
  );
}

// --- Division packs -------------------------------------------------------------
//
// One job at a time: a pack is applied in one transaction over the place tree,
// and two beside it would contend for the same rows.

export const divisionPackQueue = defineQueue(QueueName.DivisionPack);

export interface DivisionPackJob {
  key: string;
  action: "install" | "uninstall";
  /** Install only: take over the places a spreadsheet import made (`?adopt=true`). */
  adopt?: boolean;
}

/** Queue one pack's install (or update) or uninstall; one job per pack and action. */
export async function enqueueDivisionPackJob(job: DivisionPackJob): Promise<void> {
  const jobId = `${job.action}-${job.key}`;
  // As for a storage migration: an id BullMQ still holds for a failed job would swallow the add.
  const previous = await divisionPackQueue.getJob(jobId);
  if (previous && ((await previous.isFailed()) || (await previous.isCompleted()))) {
    await previous.remove();
  }
  await divisionPackQueue.add(job.action, job, {
    jobId,
    attempts: 2,
    backoff: { type: "exponential", delay: 30_000 },
  });
}

// --- B8: the postponed erasures ----------------------------------------------
//
// Its own queue: it deletes fiscal documents, the one thing in the system that
// may, and `concurrency: 1` on a queue of its own is what says two passes never
// run over the same requests.
export const deferredErasureQueue = defineQueue(QueueName.DeferredErasure);

/** Install the recurring deferred-erasure sweep (idempotent). */
export async function scheduleDeferredErasureSweep(everyMs: number): Promise<void> {
  await deferredErasureQueue.upsertJobScheduler(
    "deferred-erasure",
    { every: everyMs },
    { name: "sweep" },
  );
}

// --- M60 T60.6 (#208): the virus scan --------------------------------------
//
// Off the request path, because a scanner is an external process that can be
// slow or down and confirm must not wait on it. Its own queue rather than a job
// on the sweep: that one deletes objects on a timer and this one is per-asset
// and bursty, so they want different concurrency and different retry policies.
export const mediaScanQueue = defineQueue(QueueName.MediaScan);

/**
 * Queue one asset for scanning.
 *
 * The BACKPRESSURE lives on the worker's concurrency rather than here, and the
 * retry budget is the job's: a scanner that is refusing connections must not be
 * hammered by a hundred jobs at once, and an unbounded in-flight count against
 * `clamd` degrades into timeouts that look exactly like infections.
 */
export async function scheduleMediaScan(assetId: string): Promise<void> {
  // A failed job is kept (removeOnFail), and BullMQ ignores an add under an id it
  // still holds: a file whose check failed could never be checked again.
  const previous = await mediaScanQueue.getJob(`scan-${assetId}`);
  if (previous && (await previous.isFailed())) await previous.remove();
  await mediaScanQueue.add(
    "scan",
    { assetId },
    {
      // Five attempts with exponential backoff, so a scanner that is briefly
      // down does not turn a day's uploads into FAILED. After the budget the
      // verdict is FAILED and the asset stays unresolvable — never CLEAN
      // (T60.6 AC 4).
      attempts: 5,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: 500,
      // One job per asset, so a confirm retried by a client does not queue the
      // same scan twice. A dash, never a colon: BullMQ refuses a custom id with
      // `:` and the add throws (test/unit/queue-job-ids.test.ts).
      jobId: `scan-${assetId}`,
    },
  );
}

/**
 * Install the recurring pass that queues again the scans of assets still
 * `PENDING` (idempotent). It rides the scan queue under its own job name: a
 * scan whose enqueue failed (the queue was unreachable at confirm, or an
 * enqueue was refused) otherwise leaves its asset withheld for ever, because
 * nothing else ever asks for that scan again.
 *
 * The job name is spelled out, as every scheduler here spells it: the manifest
 * guard reads it from the call. It is STALE_SCAN_SWEEP_JOB, and the queue test
 * holds the two equal.
 */
export async function scheduleStaleScanSweep(everyMs: number): Promise<void> {
  await mediaScanQueue.upsertJobScheduler(
    "media-scan-requeue",
    { every: everyMs },
    { name: "requeue-stale" },
  );
}

/** The job name of the pass above, told apart from a scan by the scan worker. */
export const STALE_SCAN_SWEEP_JOB = "requeue-stale";

// --- M65 T65.5 (#503): the outbound link check ------------------------------
//
// Its own queue, and `concurrency: 1` on the worker is the point rather than a
// default: this is the only job in the system that makes outbound requests to
// addresses somebody else chose, and AC 8's "sequential with a fixed delay"
// stops meaning anything the moment two runs are in flight. A second run
// waiting behind the first is the correct behaviour for a check nobody is
// watching.
export const linkCheckQueue = defineQueue(QueueName.LinkCheck);

/** Queue one operator-triggered link check. */
export async function scheduleLinkCheck(runId: string): Promise<void> {
  await linkCheckQueue.add(
    "check",
    { runId },
    {
      // No retry budget (D65.5). A half-finished run retried from the top would
      // re-request every URL it already asked about, which is the opposite of
      // the politeness AC 8 exists for — and a run that failed is visible as
      // FAILED with its reason, which is what an operator needs.
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 100,
      // One job per run, so a double-submitted trigger is one check.
      jobId: `link-check-${runId}`,
    },
  );
}

// --- M66 T66.3 (#430): related content -------------------------------------
//
// A schedule rather than a read-time join, and the reason is the shape of the
// query: co-occurrence is quadratic in a popular entry's audience, so a read
// path that computed it would get slower exactly on the entry most readers
// reach. Its own queue because it is a whole-table replacement — one job that
// must not overlap itself — and the engagement queue it would otherwise share
// runs per-read work at a completely different cadence.
export const relatedEntriesQueue = defineQueue(QueueName.RelatedEntries);

/** Install the recurring related-content recomputation (idempotent). */
export async function scheduleRelatedEntries(everyMs: number): Promise<void> {
  await relatedEntriesQueue.upsertJobScheduler(
    "related-entries",
    { every: everyMs },
    { name: "recompute" },
  );
}

/**
 * Domain events (M76 T76.3): the outbox's dispatcher and its deliveries, one
 * queue. `dispatch` is repeatable; a `deliver` job is one event for one
 * handler, its id the outbox row and the handler, so a re-enqueue collapses
 * onto it.
 */
export const domainEventQueue = defineQueue(QueueName.DomainEvents);

/**
 * Outbound webhooks (#1246): one `send` job per delivery row, its id the row's
 * (and the re-send's count), so a second enqueue of the same send collapses.
 */
export const webhookQueue = defineQueue(QueueName.Webhooks);

/** Install the recurring sweep of webhook deliveries that are due and were not tried (idempotent). */
export async function scheduleWebhookSweep(everyMs: number): Promise<void> {
  await webhookQueue.upsertJobScheduler(
    "webhook-sweep",
    { every: everyMs },
    { name: "webhook-sweep" },
  );
}

/** Install the recurring outbox dispatch (idempotent). */
export async function scheduleDomainEventDispatch(everyMs: number): Promise<void> {
  await domainEventQueue.upsertJobScheduler(
    "domain-event-dispatch",
    { every: everyMs },
    { name: "dispatch" },
  );
}

/**
 * The helpdesk's queue (#182 C3, D-011 §10): one queue for all its jobs, run
 * by name. The first is `helpdesk.republish`.
 */
export const helpdeskQueue = defineQueue(QueueName.Helpdesk);
/** The job that publishes again what the append could not publish (D-011 §5.6). */
export const HELPDESK_REPUBLISH_JOB = "helpdesk.republish";
/**
 * The delayed email to a requester about an agent's answers (#182 C10, D-011
 * §7.3): one job per conversation at a time, its id `nr-<conversationId>`.
 */
export const HELPDESK_NOTIFY_REQUESTER_JOB = "helpdesk.notify-requester";
/** An unowned ticket's team told of a requester's message, off the request (#182 C10). */
export const HELPDESK_NOTIFY_TEAM_JOB = "helpdesk.notify-team";
/**
 * A chat notice decided when it is sent, not when it is asked for (#183 D8):
 * a visitor's messages to the agent, an agent's answers to the requester, a
 * waiting chat to its team. Delayed, one per conversation and side at a time.
 */
export const HELPDESK_NOTIFY_CHAT_JOB = "helpdesk.notify-chat";

/** Install the recurring republish sweep (idempotent). */
export async function scheduleHelpdeskRepublish(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-republish",
    { every: everyMs },
    { name: "helpdesk.republish" },
  );
}

/** #182 C8: every routing department passed over, the net under each trigger. */
export async function scheduleHelpdeskRouteSweep(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-route",
    { every: everyMs },
    { name: "helpdesk.route", data: {}, opts: { removeOnComplete: true, removeOnFail: 100 } },
  );
}

/** #182 C8: what somebody who may no longer work a conversation still owns, given back. */
export async function scheduleHelpdeskDepartedSweep(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-unassign-departed",
    { every: everyMs },
    { name: "helpdesk.unassign-departed", data: {} },
  );
}

/** The nightly retention of conversations (#182 C12): the closed purge and the guest backstop. */
export const HELPDESK_RETENTION_JOB = "helpdesk.retention";

/** Install the nightly retention run (idempotent). */
export async function scheduleHelpdeskRetention(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-retention",
    { every: everyMs },
    { name: "helpdesk.retention" },
  );
}

/** #182 C11: a ticket solved long enough ago, closed for good. */
export const HELPDESK_AUTO_CLOSE_JOB = "helpdesk.auto-close";

/** Install the hourly auto-close sweep (idempotent). */
export async function scheduleHelpdeskAutoClose(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-auto-close",
    { every: everyMs },
    { name: "helpdesk.auto-close" },
  );
}

/** #182 C11: a pending ticket whose requester has not answered for long enough, solved. */
export const HELPDESK_PENDING_AUTO_SOLVE_JOB = "helpdesk.pending-auto-solve";

/** Install the hourly pending auto-solve sweep (idempotent). */
export async function scheduleHelpdeskPendingAutoSolve(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-pending-auto-solve",
    { every: everyMs },
    { name: "helpdesk.pending-auto-solve" },
  );
}

/** #183 D5: a waiting chat nobody is left to take, turned into a ticket. */
export const HELPDESK_CHAT_OFFLINE_JOB = "helpdesk.chat-offline";

/** Install the offline sweep of waiting chats (idempotent). */
export async function scheduleHelpdeskChatOffline(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-chat-offline",
    { every: everyMs },
    {
      name: "helpdesk.chat-offline",
      data: {},
      opts: { removeOnComplete: true, removeOnFail: 100 },
    },
  );
}

/** The chat's idle sweep (#183 D6): the warning, the idle end, and the close past the reopen window. */
export const HELPDESK_CHAT_IDLE_JOB = "helpdesk.chat-idle";

/** Install the chat's idle sweep (idempotent). */
export async function scheduleHelpdeskChatIdle(everyMs: number): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    "helpdesk-chat-idle",
    { every: everyMs },
    { name: "helpdesk.chat-idle", data: {}, opts: { removeOnComplete: true, removeOnFail: 100 } },
  );
}

/**
 * Remove one job scheduler (M70 T70.5). A scheduler is state in Redis, not in
 * the process that installed it: one installed while a module was enabled keeps
 * enqueuing after the module is switched off, onto a queue no worker consumes
 * any more, until something removes it. The worker calls this on every start
 * for each schedule of each disabled module, with the key and queue its
 * manifest declares. Removing one that is not there is not an error.
 *
 * One function for every scheduler rather than an `unschedule…` per
 * `schedule…`: the manifest already names both halves of the scheduler's
 * identity, and `module-manifests.test.ts` holds each manifest schedule to the
 * key and queue its `install` really writes.
 */
export async function unscheduleJob(queue: string, key: string): Promise<boolean> {
  return queueNamed(queue).removeJobScheduler(key);
}

/** A queue by the name a manifest gives it. A module's own is not defined above; it gets one the same way, once. */
export function queueNamed(name: string): Queue {
  return QUEUES_BY_NAME.get(name) ?? defineQueue(name);
}
