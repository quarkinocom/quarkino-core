import { prisma } from "../../database/prisma.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { collectTranslatable, toCollectSpecs } from "./translatable-entry.js";
import { lookupMemory } from "./translation-memory.service.js";
import { glossaryRevisionOf } from "./glossary.service.js";
import {
  createTranslationJob,
  resolveTargets,
  statusFor,
  takesDownBeyond,
  type JobStatus,
} from "./translate-job.service.js";
import { resolveProviderFor, resolveProvidersFor } from "../automation/provider-config.service.js";
import { providerIsAvailable } from "../automation/provider-health.service.js";
import { costOf } from "../automation/usage.service.js";
import { getAutomationLimits } from "../automation/settings.js";
import { assertSelectionVisible } from "../admin-bulk/selection-visibility.js";
import { whereForOrg } from "../authz/scope.js";
import type { AdminAccess } from "../authz/admin-access.js";
import type { Viewer } from "../authz/visibility.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { contentTranslationQueue } from "../../lib/queue/queues.js";
import { assertAutomationEnabled, assertCallsWithinAllowance } from "../automation/start-guard.js";
import {
  type AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";
import { amountForReader } from "../currency/format-amount.js";

/**
 * Bulk translation (M61 T61.6, #454): a listing selection into locales as ONE
 * operator act, with the cost said out loud before it is spent.
 *
 * ## The estimate comes first, and is frozen (🔴 AC 2)
 *
 * This system deliberately has no hard spend ceiling (the owner's call,
 * T45.0a); the controls are visibility ones — and sixty translations in one
 * click is the first place that policy meets a single button. So the estimate
 * is not advisory copy: the start endpoint computes it again server-side and
 * FREEZES it on the run row, exactly as the ledger freezes a real spend, so
 * "what was the operator told" stays answerable after the price changes.
 *
 * ## One act, many ordinary jobs (AC 1, AC 4)
 *
 * The run is a parent over ordinary `TranslationJob` children — one per entry,
 * through the same queue a single translate uses. Each child keeps its
 * per-field report, its retries and the all-or-none sister rule; one entry
 * failing never touches another (AC 4's "not rolled back" is per-entry
 * isolation, not a policy bolted on here). The run's status is DERIVED from
 * the children at read time with the existing `statusFor` vocabulary, so a
 * stored status cannot drift from the truth below it.
 *
 * ## A repeat spends nothing (AC 5)
 *
 * Target resolution is the single translate's own (`resolveTargets`): a sister
 * that exists is skipped unless `force`. An entry whose every target already
 * exists gets NO child job and is recorded on the run as skipped with the
 * reason — the second identical request refuses to start rather than quietly
 * re-buying.
 */

export interface BulkTranslateInput {
  entryIds: string[];
  targetLocales?: string[];
  force?: boolean;
  /**
   * What the operator was QUOTED, carried from the estimate (#967). Compared
   * against the start's own recomputation; a disagreement refuses the run.
   * Absent = the caller quoted nothing, which is recorded on the run rather
   * than assumed to agree.
   */
  quotedCostMinor?: number;
  quotedUnits?: number;
}

export interface BulkAccess {
  organizationId: string;
  viewer: Viewer;
  /** The caller's reach for `content.*.publish`, or null when they do not hold it. */
  publish: AdminAccess | null;
}

export interface BulkEstimate {
  /** How many entries the selection asked for. */
  entries: number;
  /** How many will get a job — the rest are in `skipped`, with reasons. */
  translatable: number;
  skipped: { entryId: string; reason: string }[];
  targetLocales: string[];
  /** Provider calls the run needs: one per entry per target language (F-334). */
  calls: number;
  /** Characters that would be SENT to a vendor (the memory's misses). */
  units: number;
  /** Characters the memory serves instead (T61.1) — bought by nobody. */
  memoryUnits: number;
  estimatedCostMinor: number;
  estimatedAvoidedCostMinor: number;
  currencyCode: string;
  /** False when no translation provider is configured: the figures are then 0, not free. */
  providerConfigured: boolean;
}

/**
 * What this selection would cost, without writing anything (AC 2, AC 3).
 *
 * Counts exactly what the job would send: the same field collection, the same
 * per-locale sister skip, the same memory split as `translateOneSister` — a
 * figure produced by different arithmetic than the spend it predicts would
 * drift, and a drifted estimate is worse than none. Units are SOURCE
 * characters, the same measure `recordMemoryServe` prices avoided cost in.
 */
export async function estimateBulkTranslation(
  input: BulkTranslateInput,
  access: BulkAccess,
): Promise<BulkEstimate> {
  const entryIds = [...new Set(input.entryIds)];
  const limits = await getAutomationLimits();
  if (entryIds.length > limits.bulkTranslateMaxEntries) {
    throw new BadRequestError({
      messageKey: "translation_bulk.too_many",
      params: { max: limits.bulkTranslateMaxEntries },
    });
  }
  // A selection carrying rows this actor may not see fails ATOMICALLY, before
  // anything is counted — the same pre-flight every bulk action runs (M33).
  await assertSelectionVisible("entries", entryIds, access.viewer, access.organizationId);

  const entries = await prisma.entry.findMany({
    where: { id: { in: entryIds }, ...whereForOrg("own_org", access.organizationId) },
    select: {
      id: true,
      locale: true,
      translationGroupId: true,
      contentTypeId: true,
      organizationId: true,
      data: true,
    },
  });
  if (entries.length !== entryIds.length) {
    // The visibility pre-flight above answers for scoped rows; anything still
    // missing does not exist.
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }

  const glossaryRevision = await glossaryRevisionOf(access.organizationId);
  const skipped: { entryId: string; reason: string }[] = [];
  const perLocale = new Set<string>();
  let units = 0;
  let memoryUnits = 0;
  let translatable = 0;
  let calls = 0;

  for (const entry of entries) {
    const { locales } = await resolveTargets(entry, {
      ...(input.targetLocales?.length ? { targetLocales: input.targetLocales } : {}),
      force: input.force ?? false,
    });
    if (locales.length === 0) {
      skipped.push({ entryId: entry.id, reason: "already_translated" });
      continue;
    }
    // 🔒 One page the caller may not take down does not stop the rest (#258).
    if (await takesDownBeyond(entry.translationGroupId, locales, access.publish)) {
      skipped.push({ entryId: entry.id, reason: "published_needs_publish" });
      continue;
    }
    const type = await findContentTypeById(entry.contentTypeId);
    if (!type) {
      skipped.push({ entryId: entry.id, reason: "nothing_translatable" });
      continue;
    }
    const collected = collectTranslatable(
      toCollectSpecs(resolveFields(type)),
      (entry.data ?? {}) as Record<string, unknown>,
    );
    if (collected.length === 0) {
      skipped.push({ entryId: entry.id, reason: "nothing_translatable" });
      continue;
    }
    translatable += 1;
    calls += locales.length;
    for (const locale of locales) {
      perLocale.add(locale);
      const memory = await lookupMemory({
        organizationId: entry.organizationId,
        sourceLocale: entry.locale,
        targetLocale: locale,
        contentTypeKey: type.key,
        items: collected,
        glossaryRevision,
      });
      memoryUnits += collected
        .filter((field) => memory.hits.has(field.path))
        .reduce((sum, field) => sum + field.text.length, 0);
      units += memory.misses.reduce((sum, field) => sum + field.text.length, 0);
    }
  }

  const provider = await resolveProviderFor("translation");
  return {
    entries: entryIds.length,
    translatable,
    skipped,
    targetLocales: [...perLocale].sort(),
    calls,
    units,
    memoryUnits,
    estimatedCostMinor: costOf(units, provider?.pricePerMillionMinor ?? 0),
    estimatedAvoidedCostMinor: costOf(memoryUnits, provider?.pricePerMillionMinor ?? 0),
    currencyCode: limits.usageCurrency,
    providerConfigured: provider !== null,
  };
}

/**
 * 🔴 The confirm step, made able to fail (#967).
 *
 * The estimate prices a selection at the provider's price of that moment; the
 * start recomputes it and freezes THAT. With nothing to compare against, a
 * price raised between the two was invisible to both sides — an operator shown
 * €12 could start a €54 run and neither the 202 nor the run row would say the
 * number had moved. This instance has no hard spend ceiling by design, so the
 * controls are visibility ones, and this is the largest spend one click causes.
 *
 * **Any disagreement refuses, not only an increase.** A cheaper run is not a
 * harm to the budget, but the confirm step is not a budget control — it is the
 * claim that what starts is what was agreed. A figure that dropped usually
 * means the SELECTION changed under the operator (something else translated an
 * entry first), which is exactly as surprising as a price rise and has a
 * different fix. One rule, and the refusal names both numbers so the operator
 * can see which way it went.
 *
 * **Exact equality, no tolerance.** A tolerance is a second policy with no
 * defensible value, and both figures are integer arithmetic over the same
 * inputs — there is no rounding to absorb.
 */
async function assertQuoteStillHolds(
  input: BulkTranslateInput,
  estimate: BulkEstimate,
): Promise<void> {
  const disagreements: Record<string, string> = {};
  if (input.quotedUnits !== undefined && input.quotedUnits !== estimate.units) {
    disagreements.units = `${input.quotedUnits} → ${estimate.units}`;
  }
  if (
    input.quotedCostMinor !== undefined &&
    input.quotedCostMinor !== estimate.estimatedCostMinor
  ) {
    disagreements.cost = `${input.quotedCostMinor} → ${estimate.estimatedCostMinor}`;
  }
  if (Object.keys(disagreements).length === 0) return;

  // Both figures in the params, because "the price changed" is not actionable
  // and "€12 is now €54" is. Which KEY moved says why: units alone means the
  // selection shifted, cost alone means the provider's price did.
  const { currencyCode, estimatedCostMinor } = estimate;
  const cost = await amountForReader(estimatedCostMinor, currencyCode);
  const quotedCost = await amountForReader(
    input.quotedCostMinor ?? estimatedCostMinor,
    currencyCode,
  );
  throw new ConflictError({
    messageKey: "translation_bulk.quote_expired",
    params: {
      quotedCost,
      cost,
      quotedCostMinor: String(input.quotedCostMinor ?? estimate.estimatedCostMinor),
      costMinor: String(estimate.estimatedCostMinor),
      quotedUnits: String(input.quotedUnits ?? estimate.units),
      units: String(estimate.units),
      currencyCode: estimate.currencyCode,
      moved: Object.keys(disagreements).join(", "),
    },
  });
}

/**
 * Why a start found nothing to do, by what the operator can do about it: wait for
 * the run that has them, ask somebody who may take a published page down (#258),
 * or choose others. "Already translated" is said only where it is true.
 */
function nothingStarted(skipped: readonly { reason: string }[]): AppError {
  const reasons = new Set(skipped.map((skip) => skip.reason));
  if (reasons.has("already_running")) {
    return new ConflictError({ messageKey: "translation_bulk.already_running" });
  }
  if (reasons.has("published_needs_publish")) {
    return new ForbiddenError({ messageKey: "translation_bulk.published_needs_publish" });
  }
  return new BadRequestError({ messageKey: "translation_bulk.nothing_to_do" });
}

/**
 * Start the run the operator confirmed (AC 1) — after refusing the two ways it
 * could be a mistake: nothing to do, or no provider that can answer (🔴 AC 7).
 *
 * The breaker check is BEFORE anything is written. Sixty queued jobs against
 * an open breaker are sixty refusals paid for in queue time and operator
 * confusion; one 400 that names the outage is the same fact told once.
 */
export async function startBulkTranslation(
  input: BulkTranslateInput,
  actorId: string,
  access: BulkAccess,
): Promise<{ id: string; jobs: number; estimate: BulkEstimate }> {
  // F-333: before anything else, as the single start does.
  await assertAutomationEnabled();
  const providers = await resolveProvidersFor("translation");
  if (providers.length === 0) {
    // `params` matters: the message says "configured for {purpose}", and the
    // only other caller (`invoke.ts`) passes it. Without it an operator is told
    // "configured for {purpose}" literally — #974.
    throw new BadRequestError({
      messageKey: "automation.not_configured",
      params: { purpose: "translation" },
    });
  }
  const availability = await Promise.all(providers.map((p) => providerIsAvailable(p.id)));
  if (!availability.some(Boolean)) {
    throw new BadRequestError({ messageKey: "translation_bulk.providers_unavailable" });
  }

  const estimate = await estimateBulkTranslation(input, access);
  if (estimate.translatable === 0) throw nothingStarted(estimate.skipped);
  await assertQuoteStillHolds(input, estimate);
  // F-334: one call per entry per target language; a run the operator's own
  // allowance cannot finish is refused here rather than stopping half way.
  await assertCallsWithinAllowance(actorId, estimate.calls, "entryIds");

  const run = await prisma.bulkTranslationRun.create({
    data: {
      organizationId: access.organizationId,
      requestedById: actorId,
      targetLocales: input.targetLocales ?? estimate.targetLocales,
      force: input.force ?? false,
      skipped: estimate.skipped,
      estimatedUnits: estimate.units,
      estimatedCostMinor: estimate.estimatedCostMinor,
      estimatedMemoryUnits: estimate.memoryUnits,
      estimatedAvoidedCostMinor: estimate.estimatedAvoidedCostMinor,
      currencyCode: estimate.currencyCode,
      // What the caller said the operator was shown, or null (#967). Since a
      // disagreement refuses, a non-null pair means this run was confirmed
      // against a figure and matched it; null means it was started unchecked.
      // That difference is the audit question the run row could not answer.
      quotedCostMinor: input.quotedCostMinor ?? null,
      quotedUnits: input.quotedUnits ?? null,
    },
    select: { id: true },
  });

  const skippedIds = new Set(estimate.skipped.map((s) => s.entryId));
  const raceSkipped: { entryId: string; reason: string }[] = [];
  const jobIds: string[] = [];
  for (const entryId of [...new Set(input.entryIds)]) {
    if (skippedIds.has(entryId)) continue;
    try {
      const job = await createTranslationJob(
        entryId,
        {
          ...(input.targetLocales?.length ? { targetLocales: input.targetLocales } : {}),
          force: input.force ?? false,
        },
        actorId,
        // The selection was already narrowed twice above — `assertSelectionVisible`
        // and `whereForOrg("own_org", …)` — and `own_org` here says the same thing
        // a third time rather than widening it back.
        { organizationId: access.organizationId, viewer: access.viewer, orgScope: "own_org" },
        access.publish,
        run.id,
      );
      jobIds.push(job.id);
    } catch (error) {
      // A sister made between the estimate and this line: the entry has
      // nothing left to do, which is a skip, not a failure of the run.
      // Anything else is a real fault and must not be dressed as one.
      if (error instanceof ConflictError) {
        raceSkipped.push({ entryId, reason: "already_running" });
        continue;
      }
      // Published since the estimate.
      if (error instanceof ForbiddenError) {
        raceSkipped.push({ entryId, reason: "published_needs_publish" });
        continue;
      }
      if (!(error instanceof BadRequestError)) throw error;
      raceSkipped.push({ entryId, reason: "already_translated" });
    }
  }
  if (jobIds.length === 0) {
    // Nothing was started, so there is no run (#349): a second press while the
    // first one's jobs are open was answered 202 with a run of no jobs.
    await prisma.bulkTranslationRun.deleteMany({ where: { id: run.id } });
    throw nothingStarted([...estimate.skipped, ...raceSkipped]);
  }
  if (raceSkipped.length > 0) {
    await prisma.bulkTranslationRun.update({
      where: { id: run.id },
      data: {
        skipped: [...estimate.skipped, ...raceSkipped],
      },
    });
  }

  // Rows first, queue second — the same order `requestTranslation` keeps, so a
  // crash between the two leaves jobs somebody can see.
  for (const jobId of jobIds) {
    await contentTranslationQueue.add("translate", { jobId });
  }

  // One audit line for the act. Figures, never content: the audit log has a
  // wider readership than the operators who may spend.
  await recordAudit({
    actorId,
    action: AuditAction.BulkEntriesTranslate,
    targetType: "bulk_translation_run",
    targetId: run.id,
    metadata: {
      entries: estimate.entries,
      jobs: jobIds.length,
      targetLocales: estimate.targetLocales,
      estimatedCostMinor: estimate.estimatedCostMinor,
      estimatedAvoidedCostMinor: estimate.estimatedAvoidedCostMinor,
      currencyCode: estimate.currencyCode,
    },
  });

  return { id: run.id, jobs: jobIds.length, estimate };
}

/**
 * The run's progress, derived from its children at read time (AC 1, AC 4).
 *
 * `RUNNING` while any child is still queued or running; afterwards the
 * existing `statusFor` arithmetic over FULLY completed children — a child
 * that ended `PARTIAL` leaves the run `PARTIAL`, because "some of it exists"
 * is the state an operator has to be able to see at the top.
 */
export async function readBulkTranslationRun(
  runId: string,
  access: BulkAccess,
): Promise<{
  id: string;
  status: JobStatus | "RUNNING";
  targetLocales: string[];
  force: boolean;
  skipped: { entryId: string; reason: string }[];
  estimatedUnits: number;
  estimatedCostMinor: number;
  estimatedMemoryUnits: number;
  estimatedAvoidedCostMinor: number;
  currencyCode: string;
  /** What the operator was quoted, or null when nothing was checked (#967). */
  quotedCostMinor: number | null;
  quotedUnits: number | null;
  usageUnits: number;
  counts: { total: number; completed: number; partial: number; failed: number; pending: number };
  jobs: { id: string; entryId: string; status: string }[];
  createdAt: string;
}> {
  const run = await prisma.bulkTranslationRun.findFirst({
    where: { id: runId, ...whereForOrg("own_org", access.organizationId) },
  });
  if (!run) throw new NotFoundError({ messageKey: "translation_bulk.not_found" });

  const jobs = await prisma.translationJob.findMany({
    where: { bulkRunId: run.id },
    select: { id: true, entryId: true, status: true, usageUnits: true },
    orderBy: { createdAt: "asc" },
  });
  const by = (status: string) => jobs.filter((job) => job.status === status).length;
  const pending = by("QUEUED") + by("RUNNING");
  const status: JobStatus | "RUNNING" =
    pending > 0 ? "RUNNING" : statusFor(by("COMPLETED"), jobs.length);

  return {
    id: run.id,
    status,
    targetLocales: run.targetLocales,
    force: run.force,
    skipped: (run.skipped ?? []) as { entryId: string; reason: string }[],
    estimatedUnits: run.estimatedUnits,
    estimatedCostMinor: run.estimatedCostMinor,
    estimatedMemoryUnits: run.estimatedMemoryUnits,
    estimatedAvoidedCostMinor: run.estimatedAvoidedCostMinor,
    currencyCode: run.currencyCode,
    quotedCostMinor: run.quotedCostMinor,
    quotedUnits: run.quotedUnits,
    usageUnits: jobs.reduce((sum, job) => sum + job.usageUnits, 0),
    counts: {
      total: jobs.length,
      completed: by("COMPLETED"),
      partial: by("PARTIAL"),
      failed: by("FAILED"),
      pending,
    },
    jobs: jobs.map(({ id, entryId, status: jobStatus }) => ({ id, entryId, status: jobStatus })),
    createdAt: run.createdAt.toISOString(),
  };
}
