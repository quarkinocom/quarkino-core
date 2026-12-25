import type { TransferJob } from "../../generated/prisma/client.js";
import {
  EXPORT_QUOTA_PERIOD_DAYS_DEFAULT,
  EXPORT_QUOTA_ROWS_DEFAULT,
} from "../../config/constants.js";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { findRecentAuditEntry } from "../../repositories/audit/audit-log.repository.js";
import { findCompletedExportsSince } from "../../repositories/transfer/transfer-job.repository.js";
import type { OrgScope } from "../authz/scope.js";
import { notify } from "../notifications/notify.js";
import { organizationById } from "../settings/setting-resolution.js";
import {
  EXPORT_QUOTA_PERIOD_DAYS_KEY,
  EXPORT_QUOTA_ROWS_KEY,
  getResolvedPositiveInt,
} from "../settings/notification-settings.js";
import { actorFromUser, INSTANCE_READER } from "../actor/actor.js";

/**
 * How much one operator has taken out of the system lately (M56 T56.5, #379).
 *
 * ## A soft ceiling, and the softness is the decision
 *
 * Past the threshold this alerts ops and writes an audit entry. It does **not**
 * refuse the export, and the test that proves the export still completes is the
 * one carrying the owner's ruling: the control here is VISIBILITY, not refusal.
 * It is the same posture the metered-provider policy takes, where a hard spend
 * ceiling was considered and deliberately not built — an export refused at the
 * threshold is an operator blocked from their job at the moment they most need
 * it, and the person it would actually stop has a hundred exports of ninety-nine
 * rows available to them.
 *
 * ## Cumulative, never per-export
 *
 * The accumulation is the whole point. A per-export rule is the one an
 * extraction walks around by asking ten times, and every published account of
 * volume-based detection says so. Ten exports of 1,100 rows cross a 10,000
 * threshold; one export of 900 does not.
 *
 * ## Why the window is rolling and the ALERT bucket is not
 *
 * The measurement is a rolling window back from now — a calendar month would
 * hand everybody a clean slate on the first, which is a date an extraction can
 * simply wait for. The alert bucket is fixed-width, because "one alert per
 * operator per period" needs a boundary the second export can compute without
 * reading the first one's clock.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ExportQuotaWindow {
  operatorId: string;
  organizationId: string;
  orgScope: OrgScope;
}

export interface ExportQuotaUsage {
  /** Rows this operator's completed exports produced inside the window. */
  rows: number;
  /** The distinct exporters they ran, which is what "what did they take" means. */
  definitionKeys: string[];
  /** How many completed exports contributed. */
  jobs: number;
}

export interface ExportQuotaStatus extends ExportQuotaUsage {
  operatorId: string;
  periodDays: number;
  /** The start of the rolling window, so the number is interpretable. */
  since: string;
  threshold: number;
  exceeded: boolean;
}

/**
 * The rows one operator's finished exports produced inside the window.
 *
 * The read itself lives in `transfer-job.repository.ts`, beside the list path's
 * read and narrowed there. Two reasons, and the second is the load-bearing one:
 * a repository handed a ready-made `where` is trusting its caller to have built
 * it, and `gate.test.ts` refuses any file under `services/export/` that reaches
 * for a narrowing helper of its own. That rule is aimed at an export narrowing
 * its own ROWS, which this does not do — it reads the job ledger — but a rule
 * is worth having because it needs no judgement, so the read moved rather than
 * the rule gaining an exception.
 */
export async function exportRowsInPeriod(
  window: ExportQuotaWindow,
  since: Date,
): Promise<ExportQuotaUsage> {
  const jobs = await findCompletedExportsSince({
    orgScope: window.orgScope,
    organizationId: window.organizationId,
    requestedById: window.operatorId,
    since,
  });
  const definitionKeys = [...new Set(jobs.map((job) => job.definitionKey))].sort();
  return {
    rows: jobs.reduce((total, job) => total + (job.rowCount ?? 0), 0),
    definitionKeys,
    jobs: jobs.length,
  };
}

/** The rolling window's start, and the fixed bucket the alert is deduped in. */
export function quotaPeriod(periodDays: number, now: Date) {
  const periodMs = periodDays * DAY_MS;
  return {
    since: new Date(now.getTime() - periodMs),
    // Whole periods since the epoch. A boundary the NEXT export can compute
    // from its own clock alone — which is what "re-arms in a new period" has to
    // mean when the measurement window itself has no boundary.
    stamp: Math.floor(now.getTime() / periodMs),
  };
}

/**
 * One operator's standing against the quota, as this caller may see it.
 *
 * The threshold and the period are read as THIS organisation sees them, through
 * the overlay resolver rather than `findSetting` — a company that exports for a
 * living can raise its own number without raising everybody's (D56.2).
 */
export async function exportQuotaStatus(
  window: ExportQuotaWindow,
  now: Date = new Date(),
): Promise<ExportQuotaStatus> {
  const organization = organizationById(window.organizationId);
  const [threshold, periodDays] = await Promise.all([
    getResolvedPositiveInt(EXPORT_QUOTA_ROWS_KEY, EXPORT_QUOTA_ROWS_DEFAULT, organization),
    getResolvedPositiveInt(
      EXPORT_QUOTA_PERIOD_DAYS_KEY,
      EXPORT_QUOTA_PERIOD_DAYS_DEFAULT,
      organization,
    ),
  ]);
  const { since } = quotaPeriod(periodDays, now);
  const usage = await exportRowsInPeriod(window, since);
  return {
    ...usage,
    operatorId: window.operatorId,
    periodDays,
    since: since.toISOString(),
    threshold,
    exceeded: usage.rows > threshold,
  };
}

/**
 * Has ops already been told about this operator in this period?
 *
 * The audit log IS the dedupe record. A separate table would be a second place
 * to look for the same fact, and the entry has to be written anyway — so asking
 * whether it exists costs one indexed read and leaves nothing to fall out of
 * step with the thing it is deduplicating.
 */
async function alreadyAlerted(
  window: ExportQuotaWindow,
  stamp: number,
  since: Date,
): Promise<boolean> {
  const existing = await findRecentAuditEntry({
    orgScope: window.orgScope,
    organizationId: window.organizationId,
    actorId: window.operatorId,
    action: AuditAction.ExportQuotaExceeded,
    since,
  });
  if (!existing) return false;
  const metadata = existing.metadata as { periodStamp?: number } | null;
  return metadata?.periodStamp === stamp;
}

/**
 * Called when an export reaches `READY`. Tells ops, once, if the operator has
 * crossed their quota — and never, under any circumstance, stops the export.
 *
 * 🔒 The payload carries identities, counts and exporter KEYS. Never a filter
 * value, never a column, never a row: an alert about a disclosure must not be a
 * second one.
 */
export async function recordExportAgainstQuota(
  job: Pick<TransferJob, "requestedById" | "organizationId">,
  now: Date = new Date(),
): Promise<ExportQuotaStatus | null> {
  const window: ExportQuotaWindow = {
    operatorId: job.requestedById,
    organizationId: job.organizationId,
    // The job's own organisation, always. This is not a caller reading a
    // report; it is the instance measuring what left one company's data.
    orgScope: "own_org",
  };
  const status = await exportQuotaStatus(window, now);
  if (!status.exceeded) return status;

  const { since, stamp } = quotaPeriod(status.periodDays, now);
  if (await alreadyAlerted(window, stamp, since)) return status;

  const operator = await prisma.user.findUnique({
    where: { id: window.operatorId },
    // `deletedAt` because `actorFromUser` renders an erased account as a
    // tombstone rather than as their name — an alert is not a way to read a
    // name the erasure took out of every other surface.
    select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
  });

  await recordAudit({
    actorId: window.operatorId,
    action: AuditAction.ExportQuotaExceeded,
    targetType: AuditTargetType.Transfer,
    targetId: window.operatorId,
    organizationId: window.organizationId,
    metadata: {
      rows: status.rows,
      threshold: status.threshold,
      periodDays: status.periodDays,
      periodStamp: stamp,
      jobs: status.jobs,
      definitionKeys: status.definitionKeys,
    },
  });

  await notify(
    "ops.export_quota.exceeded",
    {
      operator: operator ? actorFromUser(operator, INSTANCE_READER).displayName : window.operatorId,
      operatorId: window.operatorId,
      rows: String(status.rows),
      threshold: String(status.threshold),
      periodDays: String(status.periodDays),
      jobs: String(status.jobs),
      // The exporter KEYS, which is what makes the alert readable with no
      // dashboard: "eleven thousand rows" and "eleven thousand rows of
      // customers" are different messages.
      exported: status.definitionKeys.join(", "),
    },
    {
      dedupeKey: `export-quota:${window.operatorId}:${stamp}`,
      organization: organizationById(window.organizationId),
    },
  );
  return status;
}

/**
 * The same, made unable to fail the export that triggered it.
 *
 * Deliberately its own function rather than a `try` inside the caller: the
 * quota check runs INSIDE `buildAndStoreTransferFile`'s try/catch, which turns
 * any throw into a FAILED job with the file already written. A soft ceiling
 * that can fail an export is a hard ceiling with extra steps, and it would
 * arrive not as a decision but as an unrelated notification outage.
 */
export async function recordExportAgainstQuotaSafely(
  job: Pick<TransferJob, "requestedById" | "organizationId">,
  now: Date = new Date(),
): Promise<void> {
  try {
    await recordExportAgainstQuota(job, now);
  } catch (err) {
    logger.error({ err, operatorId: job.requestedById }, "export quota check failed");
  }
}
