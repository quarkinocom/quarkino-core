import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  findEntryById,
  findEntryInOrganization,
  findSisterInLocale,
} from "../../repositories/content/entry.repository.js";
import { whereForOrg } from "../authz/scope.js";
import { systemAccessFor } from "../authz/admin-access.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { permissionGranted } from "../authz/catalog.js";
import { permissionsOverOrganization } from "../organization/organization-grants.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { updateEntryForAdmin } from "./entry-admin.service.js";
import { createTranslation } from "./entry-translation.service.js";
import { assertEnabledLocale, getEnabledLocales } from "../i18n/locale-settings.js";
import {
  applyTranslations,
  collectTranslatable,
  toCollectSpecs,
  toTranslateItems,
  type CollectedField,
} from "./translatable-entry.js";
import { invokeProvider } from "../automation/invoke.js";
import { assertAutomationEnabled, assertCallsWithinAllowance } from "../automation/start-guard.js";
import {
  ProviderError,
  RETRYABLE_ERROR_CLASSES,
  type ProviderErrorClass,
  type TranslateBatchResult,
} from "../automation/providers/types.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";
import { getTranslationProvider } from "../automation/providers/registry.js";
import { logger } from "../../lib/logger.js";
import { notify } from "../notifications/notify.js";
import { contentTranslationQueue } from "../../lib/queue/queues.js";
import { recordMachineFields, sourceDigest } from "./machine-origin.service.js";
import { lookupMemory, recordMemoryServe } from "./translation-memory.service.js";
import { answerDigest } from "../automation/suggestion-quality.service.js";
import {
  compiledGlossaryFor,
  glossaryRevisionOf,
  hintsFor,
  protectText,
  restoreText,
  termsIn,
  verifyText,
  type CompiledGlossary,
} from "./glossary.service.js";
import { staleFieldsFor } from "./entry-coverage.service.js";

/**
 * Translating an entry into its missing locales (M45 T45.2c).
 *
 * The operation the whole milestone is for, and its shape is decided by one
 * rule: **a sister is written complete, or not at all.**
 *
 * The natural implementation is a loop that writes each field as its answer
 * arrives, and it produces exactly the outcome an editor cannot act on — half a
 * Persian page, with no way to tell which half a machine wrote. So the provider
 * is called FIRST, for the whole sister, and the write happens only once every
 * requested field has come back. Nothing has to be rolled back, because nothing
 * was written.
 *
 * ## It writes THROUGH the validated path, never around it
 *
 * `createTranslation` makes the sister and `updateEntryForAdmin` writes its
 * data, so a translated value is validated exactly as a typed one is. A job
 * that wrote `entries.data` directly would be a way to put a value into a field
 * that everything downstream trusts without it ever being checked.
 */

/** A sister's outcome, and the per-field detail behind it. */
export interface FieldResult {
  locale: string;
  path: string;
  ok: boolean;
  errorClass?: string;
}

export type JobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED";

export interface TranslateEntryInput {
  /** Absent = every enabled locale with no sister yet. */
  targetLocales?: string[];
  /** Overwrite a sister that already exists (the precedent's `$force`). */
  force?: boolean;
  /** Limit the run to these field paths (the precedent's `$only`). */
  only?: string[];
  /**
   * Re-translate only what has gone STALE (T45.2e AC3).
   *
   * Resolved into `only` when the job is created, per target locale, and it is
   * a cost control as much as a correctness one: a field nobody changed is not
   * re-sent, so it is not paid for twice. A human-authored sister yields
   * nothing, which is how AC4's "never automatically overwritten" is enforced
   * rather than promised.
   */
  staleOnly?: boolean;
}

/** How many times a transient provider failure is retried, and how long between. */
export const MAX_PROVIDER_ATTEMPTS = 3;
const BACKOFF_MS = [250, 1_000];

/**
 * Which locales this run is FOR.
 *
 * Absent targets mean "the ones that are missing", which is the request an
 * editor actually makes. Naming a locale that already has a sister is only
 * honoured with `force` — otherwise a job would silently overwrite a person's
 * work, which is the failure that gets a feature switched off.
 *
 * 🔴 `staleOnly` inverts that test rather than being subject to it (#993).
 *
 * A sister is what `staleOnly` NEEDS, not what it must be allowed past: there
 * is nothing stale in a locale that has never been translated. Subjecting it to
 * the `force` rule made the flag inert — `{ staleOnly: true }` skipped every
 * locale that had a sister, emptied the target list, and was refused with
 * `no_targets`, whose sentence says every language already has a version. The
 * one situation the caller was reporting, described back to them as the reason
 * they could not act on it.
 *
 * And the coupling was backwards on its own terms. `force` guards against
 * overwriting a PERSON's work; `staleFields` is defined two files away as
 * "which fields a machine wrote and **no person has touched**", with the
 * human-authored counterpart carrying its own rule that nothing may act on it
 * automatically. So `staleOnly` is the one operation on this endpoint that
 * provably cannot overwrite a person's work, and it was the one demanding the
 * confirmation flag for doing so.
 */
export async function resolveTargets(
  entry: { id: string; locale: string; translationGroupId: string },
  input: TranslateEntryInput,
): Promise<{ locales: string[]; skipped: string[] }> {
  const enabled = await getEnabledLocales();
  const asked = input.targetLocales?.length
    ? input.targetLocales
    : enabled.filter((locale) => locale !== entry.locale);

  const locales: string[] = [];
  const skipped: string[] = [];
  for (const locale of asked) {
    if (locale === entry.locale) continue;
    await assertEnabledLocale(locale, "locale");
    const sister = await findSisterInLocale(entry.translationGroupId, locale);
    // Under `staleOnly` the sister is the prerequisite, so the two branches
    // swap: a locale WITHOUT one is what gets skipped, and `force` says nothing.
    if (input.staleOnly) {
      if (sister) locales.push(locale);
      else skipped.push(locale);
      continue;
    }
    if (sister && !input.force) skipped.push(locale);
    else locales.push(locale);
  }
  return { locales, skipped };
}

/**
 * 🔒 Whether rewriting these sisters would take a page off the site that the caller
 * may not unpublish (#258). A forced run sends a published sister back to a draft,
 * so it asks what unpublishing asks; the route's own right, `content.*.create`,
 * does not put the page back.
 */
export async function takesDownBeyond(
  translationGroupId: string,
  locales: readonly string[],
  publish: AdminAccess | null,
): Promise<boolean> {
  for (const locale of locales) {
    const sister = await findSisterInLocale(translationGroupId, locale);
    if (sister?.status !== "PUBLISHED") continue;
    if (!publish || !(await findEntryInOrganization(sister.id, publish))) return true;
  }
  return false;
}

/**
 * The same question when the job runs: the sister may have been published, or the
 * right taken away, since it was asked for. A run nobody asked for is the
 * instance's own. Asked before the provider is, so a refusal costs nothing.
 */
async function mayTakeDown(actorId: string | null, organizationId: string): Promise<boolean> {
  if (!actorId) return true;
  return permissionGranted(
    await permissionsOverOrganization(actorId, organizationId),
    "content.*.publish",
  );
}

/**
 * Ask for a translation: record the run, then queue it.
 *
 * The ROW is written before the queue entry, so a crash between the two leaves
 * a job somebody can see rather than silence. The reverse order would leave a
 * queued job with nothing to write its outcome to.
 */
export async function requestTranslation(
  entryId: string,
  input: TranslateEntryInput,
  actorId: string | null,
  access: AdminAccess,
  /** The caller's reach for `content.*.publish`, or null when they do not hold it. */
  publish: AdminAccess | null,
): Promise<{ id: string }> {
  const job = await createTranslationJob(entryId, input, actorId, access, publish);
  await contentTranslationQueue.add("translate", { jobId: job.id });
  return job;
}

/** Record the run before it starts, so a crash leaves a row rather than silence. */
export async function createTranslationJob(
  entryId: string,
  input: TranslateEntryInput,
  actorId: string | null,
  /**
   * The caller's reach over the SOURCE entry (#991). Required, because a
   * translation run does not only read: `runTranslationJob` resolves the
   * glossary and the sister entries from the source's own organisation, so a
   * job queued against another tenant's entry writes sister rows into THEIR
   * organisation, against THEIR glossary, and spends the provider quota
   * counting THEIR characters.
   */
  access: AdminAccess,
  /** The caller's reach for `content.*.publish`, or null when they do not hold it. */
  publish: AdminAccess | null,
  /** The bulk run this job belongs to (M61 T61.6), if any. */
  bulkRunId?: string,
): Promise<{ id: string }> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  // F-333: the kill switch is asked here, at the start, so the operator is
  // refused at once instead of being told 202 and finding a FAILED job.
  await assertAutomationEnabled();

  const { locales } = await resolveTargets(entry, input);

  // `staleOnly` resolves to a field list HERE rather than at run time, so the
  // job record says exactly what it was asked to do — an operator reading it
  // afterwards sees the fields, not a flag they have to re-derive.
  let onlyFields = input.only ?? [];
  let targets = locales;
  if (input.staleOnly) {
    // 🔴 Three situations, three answers (#993). They used to be two messages
    // over three cases, and the one an operator hit most often got the sentence
    // belonging to a different case entirely.
    if (locales.length === 0) {
      throw new BadRequestError({ messageKey: "translation_job.nothing_translated_yet" });
    }
    const stale = new Set<string>();
    const withStale: string[] = [];
    for (const locale of locales) {
      const fields = await staleFieldsFor(entryId, locale, access);
      if (fields.length === 0) continue;
      withStale.push(locale);
      for (const path of fields) stale.add(path);
    }
    if (stale.size === 0) {
      throw new BadRequestError({ messageKey: "translation_job.nothing_stale" });
    }
    // Only the locales that actually have something stale. The union of stale
    // paths used to be applied to EVERY resolved locale, so one sister's stale
    // field was re-translated in a sister that had nothing wrong with it.
    targets = withStale;
    onlyFields = [...stale].sort();
  } else if (locales.length === 0) {
    throw new BadRequestError({ messageKey: "translation_job.no_targets" });
  }

  if (await takesDownBeyond(entry.translationGroupId, targets, publish)) {
    throw new ForbiddenError({ messageKey: "translation_job.published_needs_publish" });
  }

  // F-334: one call per target language. A bulk run was checked as a whole
  // before its first job, so its children are not asked again one by one.
  if (!bulkRunId) await assertCallsWithinAllowance(actorId, targets.length, "targetLocales");

  // 🔴 F-189. Two starts of one selection (a double click, two operators, a bulk
  // run over an entry that is already queued) each created a job and each bought
  // the translation. The check and the insert share one lock per entry, so the
  // second start meets the first one's row and is refused.
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`translation_job:${entryId}`}))`;
    const active = await tx.translationJob.findFirst({
      where: {
        entryId,
        status: { in: ["QUEUED", "RUNNING"] },
        targetLocales: { hasSome: targets },
      },
      select: { id: true, targetLocales: true },
    });
    if (active) {
      throw new ConflictError({
        messageKey: "translation_job.already_active",
        params: { locales: active.targetLocales.filter((l) => targets.includes(l)).join(", ") },
      });
    }
    return tx.translationJob.create({
      data: {
        entryId,
        sourceLocale: entry.locale,
        targetLocales: targets,
        // F-225: `staleOnly` rewrites what a machine wrote and no person touched,
        // in sisters that already exist, so it carries the permission to
        // overwrite itself; without it the run met its own sister and refused.
        force: (input.force ?? false) || input.staleOnly === true,
        onlyFields,
        requestedById: actorId,
        ...(bulkRunId ? { bulkRunId } : {}),
      },
      select: { id: true },
    });
  });
}

/**
 * Call the provider, retrying only what is worth retrying.
 *
 * `transient` and `rate_limited` are retried with backoff; everything else is
 * terminal, because retrying an `unauthorised` is a way to spend a rate limit
 * discovering the same thing three times.
 */
async function translateBatch(
  items: ReturnType<typeof toTranslateItems>,
  args: {
    sourceLocale: string;
    targetLocale: string;
    actorId: string | null;
    entryId: string;
    guidance?: string;
    /** The organisation's compiled glossary (T61.2), or null when it is empty. */
    glossary?: CompiledGlossary | null;
  },
): Promise<{ result: TranslateBatchResult; providerKey: string; usageId: string | null }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_PROVIDER_ATTEMPTS; attempt += 1) {
    try {
      const invoked = await invokeProvider(
        {
          purpose: "translation",
          actorId: args.actorId,
          actorKind: args.actorId ? "ADMIN" : "SYSTEM",
          targetType: "entry",
          targetId: args.entryId,
        },
        // Glossary application happens INSIDE the per-provider callback, not
        // before the invocation: failover can hand the batch to a different
        // adapter mid-flight, and whether terms travel as vendor hints or as
        // placeholder tokens is that adapter's property (T61.2 AC 1-2).
        async (provider) => {
          // The translation half of the seam, in the shape `assist.service.ts`
          // already uses for generation (#1002). `resolveProvidersFor` now
          // narrows by purpose, so a row reaching here is registered for
          // translation — the re-lookup is what makes the TYPE say so, and the
          // refusal is what happens if the registry is ever unwired beneath a
          // running job rather than a cast pretending it cannot be.
          const adapter = getTranslationProvider(provider.providerKey);
          if (!adapter) {
            throw new BadRequestError({ messageKey: "automation.provider_cannot_translate" });
          }
          const glossary = args.glossary ?? null;
          const useHints = adapter.supportsGlossary === true;
          const appliedByKey = new Map<string, Map<string, string>>();
          let sendItems = items;
          if (glossary?.pattern) {
            sendItems = items.map((item) => {
              if (useHints) {
                const applied = termsIn(item.text, glossary, args.targetLocale);
                if (applied.size > 0) appliedByKey.set(item.key, applied);
                return item;
              }
              const protectedText = protectText(item.text, glossary, args.targetLocale);
              if (protectedText.applied.size > 0) {
                appliedByKey.set(item.key, protectedText.applied);
              }
              return { ...item, text: protectedText.text };
            });
          }
          const merged = new Map<string, string>();
          for (const applied of appliedByKey.values()) {
            for (const [term, expected] of applied) merged.set(term, expected);
          }

          const result = await adapter.translate(
            {
              sourceLocale: args.sourceLocale,
              targetLocale: args.targetLocale,
              items: sendItems,
              ...(args.guidance ? { guidance: args.guidance } : {}),
              ...(useHints && merged.size > 0 ? { glossary: hintsFor(merged) } : {}),
            },
            provider.context,
          );

          // The way BACK is verified on both paths (AC 1): a vendor that
          // ignored its own glossary feature, or dropped a token, produces a
          // per-field failure — recorded and surfaced, never silently
          // accepted as correct (AC 3).
          const checked: TranslateBatchResult = {
            usage: result.usage,
            items: result.items.map((item) => {
              const applied = appliedByKey.get(item.key);
              if (!applied || typeof item.text !== "string") return item;
              if (useHints) {
                return verifyText(item.text, applied).length > 0
                  ? { key: item.key, text: null, errorClass: "glossary_violation" }
                  : item;
              }
              const restored = restoreText(item.text, glossary!, args.targetLocale, applied);
              return restored.violations.length > 0
                ? { key: item.key, text: null, errorClass: "glossary_violation" }
                : { key: item.key, text: restored.text };
            }),
          };
          return {
            value: checked,
            usage: result.usage,
            // A digest per FINAL text (T61.7 → T61.4 AC 6): what lets a later
            // review verdict prove how much of this call's output survived,
            // without any answer text on the ledger row.
            answerDigests: checked.items
              .map((item) => item.text)
              .filter((text): text is string => typeof text === "string")
              .map(answerDigest),
          };
        },
      );
      return {
        result: invoked.value,
        providerKey: invoked.provider.providerKey,
        usageId: invoked.usageId,
      };
    } catch (error) {
      lastError = error;
      const errorClass: ProviderErrorClass =
        error instanceof ProviderError ? error.errorClass : "provider_error";
      if (!RETRYABLE_ERROR_CLASSES.has(errorClass) || attempt === MAX_PROVIDER_ATTEMPTS - 1) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS[attempt] ?? 1_000));
    }
  }
  throw lastError;
}

/**
 * The job's status, from how many sisters were written.
 *
 * A pure function, and exported, because `PARTIAL` is a state in its own right
 * rather than a flavour of completed: some sisters exist and some do not, and
 * an operator has to be able to tell which happened. The instance only KNOWS
 * two locales today, so the multi-locale arithmetic is asserted here rather
 * than through a fixture that cannot exist.
 */
export function statusFor(written: number, asked: number): JobStatus {
  if (asked === 0) return "FAILED";
  if (written === asked) return "COMPLETED";
  return written === 0 ? "FAILED" : "PARTIAL";
}

export interface JobOutcome {
  status: JobStatus;
  results: FieldResult[];
  written: string[];
  usageUnits: number;
}

/**
 * Run one job to completion.
 *
 * Idempotent in the sense AC7 asks for: a second run against an unchanged
 * source produces the same sisters and duplicates nothing — `force` false skips
 * a sister that exists, and `force` true rewrites the same one rather than
 * making a second.
 */
export async function runTranslationJob(jobId: string): Promise<JobOutcome> {
  const job = await prisma.translationJob.findUnique({ where: { id: jobId } });
  if (!job) throw new NotFoundError({ messageKey: "translation_job.not_found" });

  // The run is CLAIMED, not announced (#1082). Two runners handed one job both
  // passed the existence check and both translated it — twice the provider
  // spend, and two sets of writes racing each other into the same entry.
  const claimed = await prisma.translationJob.updateMany({
    where: { id: jobId, status: "QUEUED" },
    data: { status: "RUNNING", startedAt: new Date() },
  });
  if (claimed.count === 0) {
    // Somebody else has it, or it has already run. Not an error: a duplicate
    // delivery of one queue message is ordinary, and the answer is to do
    // nothing rather than to fail a job that is fine. Reported as the job's own
    // current status, so a caller is told what is true rather than what this
    // call would have done.
    const current = await prisma.translationJob.findUniqueOrThrow({ where: { id: jobId } });
    return { status: current.status as JobStatus, results: [], written: [], usageUnits: 0 };
  }

  const results: FieldResult[] = [];
  const written: string[] = [];
  let usageUnits = 0;
  // 🔴 F-188. Everything after the claim runs under one guard: a throw (a
  // translated value the validated write refuses, a database error) used to leave
  // the row RUNNING for ever, after the vendor had been paid and with nobody told.
  try {
    return await runClaimedJob(job, results, written, (units) => {
      usageUnits += units;
      return usageUnits;
    });
  } catch (error) {
    logger.error({ err: error, jobId }, "translation job crashed");
    const all: FieldResult[] = [
      ...results,
      { locale: "*", path: "*", ok: false, errorClass: "job_error" },
    ];
    const ended = await prisma.translationJob.updateMany({
      where: { id: jobId, status: "RUNNING" },
      data: {
        status: "FAILED",
        results: all as unknown as Prisma.InputJsonValue,
        usageUnits,
        finishedAt: new Date(),
      },
    });
    if (ended.count > 0) {
      const row = await prisma.translationJob.findUnique({
        where: { id: jobId },
        select: { entry: { select: { title: true } } },
      });
      await announce(row?.entry.title ?? "", job.targetLocales, "FAILED", all, written.length);
    }
    throw error;
  }
}

async function runClaimedJob(
  job: {
    id: string;
    entryId: string;
    targetLocales: string[];
    onlyFields: string[];
    requestedById: string | null;
    force: boolean;
  },
  results: FieldResult[],
  written: string[],
  addUnits: (units: number) => number,
): Promise<JobOutcome> {
  const jobId = job.id;
  const entry = await findEntryById(job.entryId, { viewer: SYSTEM_VIEWER });
  const type = entry ? await findContentTypeById(entry.contentTypeId) : null;
  if (!entry || !type) {
    await finish(jobId, "FAILED", [], 0);
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }

  const specs = toCollectSpecs(resolveFields(type));
  const only = new Set(job.onlyFields);
  const collected = collectTranslatable(
    specs,
    (entry.data ?? {}) as Record<string, unknown>,
  ).filter(
    (field) => only.size === 0 || only.has(field.path) || only.has(field.path.split(/[#[]/)[0]!),
  );

  // The source's current revision, read ONCE before the run. Reading it per
  // locale would record different revisions for sisters made from one state of
  // the source, and staleness would then differ between them for no reason.
  const sourceRevision = await currentRevisionOf(entry.id);

  // The glossary too (T61.2): one compilation and one revision for the whole
  // run, so every sister of this job is translated under the same vocabulary.
  const [glossary, glossaryRevision] = await Promise.all([
    compiledGlossaryFor(entry.organizationId),
    glossaryRevisionOf(entry.organizationId),
  ]);

  for (const locale of job.targetLocales) {
    const outcome = await translateOneSister({
      entry,
      locale,
      collected,
      specs,
      actorId: job.requestedById,
      force: job.force,
      sourceRevision,
      providerKey: "unknown",
      organizationId: entry.organizationId,
      contentTypeKey: type.key,
      glossary,
      glossaryRevision,
    });
    results.push(...outcome.results);
    addUnits(outcome.usageUnits);
    if (outcome.written) written.push(locale);
  }

  const usageUnits = addUnits(0);
  const status = statusFor(written.length, job.targetLocales.length);
  await finish(jobId, status, results, usageUnits);
  await announce(entry.title, job.targetLocales, status, results, written.length);
  return { status, results, written, usageUnits };
}

async function finish(
  jobId: string,
  status: JobStatus,
  results: FieldResult[],
  usageUnits: number,
): Promise<void> {
  await prisma.translationJob.update({
    where: { id: jobId },
    data: {
      status,
      results: results as unknown as Prisma.InputJsonValue,
      usageUnits,
      finishedAt: new Date(),
    },
  });
}

/**
 * One sister, all of it or none of it.
 *
 * The provider is called before anything is written, and a single terminal
 * per-field failure abandons the whole sister. That is the deliberate part: a
 * sister that exists and is half machine-written is worse than one that does
 * not exist, because only the second is obviously incomplete.
 */
async function translateOneSister(args: {
  entry: {
    id: string;
    locale: string;
    translationGroupId: string;
    data: unknown;
    /** The organisation the job was authorised against (#1025). */
    organizationId: string;
  };
  locale: string;
  collected: CollectedField[];
  specs: ReturnType<typeof toCollectSpecs>;
  actorId: string | null;
  force: boolean;
  /** The source's version number when the run started — what staleness compares against. */
  sourceRevision: number;
  /** Filled in by the call that succeeded, so the marker records who wrote it. */
  providerKey: string;
  /** The entry's organisation — the memory is scoped by it (T61.1 AC 7). */
  organizationId: string;
  /** The content type's key — half of the memory's context discriminator. */
  contentTypeKey: string;
  /** The organisation's glossary, compiled once per run (T61.2). */
  glossary: CompiledGlossary;
  /** Its revision — the memory serves no unit approved under an older one (T61.2 AC 5). */
  glossaryRevision: number;
}): Promise<{ written: boolean; results: FieldResult[]; usageUnits: number }> {
  const { entry, locale } = args;
  const results: FieldResult[] = [];

  const existing = await findSisterInLocale(entry.translationGroupId, locale);
  if (existing && !args.force) {
    return {
      written: false,
      results: [{ locale, path: "*", ok: false, errorClass: "sister_exists" }],
      usageUnits: 0,
    };
  }
  if (
    existing?.status === "PUBLISHED" &&
    !(await mayTakeDown(args.actorId, entry.organizationId))
  ) {
    return {
      written: false,
      results: [{ locale, path: "*", ok: false, errorClass: "published_needs_publish" }],
      usageUnits: 0,
    };
  }
  if (args.collected.length === 0) {
    return {
      written: false,
      results: [{ locale, path: "*", ok: false, errorClass: "nothing_translatable" }],
      usageUnits: 0,
    };
  }

  // The memory first (M61 T61.1 AC 1): what an editor has already approved is
  // served, and only the misses are bought. With no misses at all, no vendor
  // hears about this sister.
  const memory = await lookupMemory({
    organizationId: args.organizationId,
    sourceLocale: entry.locale,
    targetLocale: locale,
    contentTypeKey: args.contentTypeKey,
    items: args.collected,
    glossaryRevision: args.glossaryRevision,
  });

  let batch: TranslateBatchResult = {
    items: [],
    usage: { units: 0, unitKind: "characters" },
  };
  // The ledger row that paid for this sister's bought half (T61.7): stamped on
  // the bought fields' origin rows, so a review verdict can find its way back.
  let usageId: string | null = null;
  try {
    if (memory.misses.length > 0) {
      const bought = await translateBatch(toTranslateItems(memory.misses), {
        sourceLocale: entry.locale,
        targetLocale: locale,
        actorId: args.actorId,
        entryId: entry.id,
        glossary: args.glossary,
      });
      batch = bought.result;
      args.providerKey = bought.providerKey;
      usageId = bought.usageId;
    }
  } catch (error) {
    const errorClass = error instanceof ProviderError ? error.errorClass : "provider_error";
    // The WHOLE sister fails, and every field says why. A per-field reason that
    // read "the batch failed" for one field and nothing for the rest would be a
    // report an operator cannot act on.
    return {
      written: false,
      results: args.collected.map((field) => ({
        locale,
        path: field.path,
        ok: false,
        errorClass,
      })),
      usageUnits: 0,
    };
  }

  const answers = new Map<string, string>();
  let failed = false;
  // The served fields are answers exactly as a provider's are — and if the
  // bought half fails below, they go down with the sister (all of it or none).
  for (const [path, text] of memory.hits) {
    answers.set(path, text);
    results.push({ locale, path, ok: true });
  }
  for (const item of batch.items) {
    if (typeof item.text === "string" && item.text.length > 0) {
      answers.set(item.key, item.text);
      results.push({ locale, path: item.key, ok: true });
    } else {
      failed = true;
      results.push({
        locale,
        path: item.key,
        ok: false,
        errorClass: item.errorClass ?? "no_answer",
      });
    }
  }
  // A field the provider never mentioned is a failure, not an absence: a sister
  // written without it would be silently short. Only the misses were sent, so
  // only the misses can be missing.
  for (const field of memory.misses) {
    if (!batch.items.some((item) => item.key === field.path)) {
      failed = true;
      results.push({ locale, path: field.path, ok: false, errorClass: "no_answer" });
    }
  }
  if (failed) {
    return { written: false, results, usageUnits: batch.usage.units };
  }

  // Only now does anything get written, and it goes through the ordinary
  // validated paths — `createTranslation` for the sister, `updateEntryForAdmin`
  // for its data.
  const sisterId =
    existing?.id ??
    (
      await createTranslation(
        entry.id,
        { locale, mode: "clone" },
        args.actorId ?? "system",
        // The job was authorised against this entry when it was CREATED, and
        // the sister belongs to the same organisation by construction.
        systemAccessFor(entry.organizationId),
      )
    ).id;
  const sister = await findEntryById(sisterId, { viewer: SYSTEM_VIEWER });
  const translated = applyTranslations(
    args.specs,
    (sister?.data ?? {}) as Record<string, unknown>,
    answers,
  );
  // The worker acts for the SOURCE entry's organisation, and as the instance:
  // a sister of a restricted entry must still be written, because the
  // restriction hides the row from people rather than from the system (#867).
  await updateEntryForAdmin(
    sisterId,
    { data: translated },
    args.actorId,
    systemAccessFor(entry.organizationId),
    // 🔴 F-187. A forced run rewrites a sister that may be LIVE, and machine text
    // must not be on a published page unreviewed and unlisted: the review queue
    // is "a draft with a machine field", so the page goes back to a draft, where a
    // person reads it beside its source and publishes it. In the write itself
    // (#258), so the text is on no live row in between.
    { offline: true },
  );

  // The marker, PER FIELD (D45.3), with the SOURCE REVISION it was made from —
  // which is the field that makes staleness detectable at all (T45.2e). Marked
  // per WRITER: bought fields carry the provider, served fields carry
  // "memory". Machine output either way (D45.1) — a serve is an approved
  // TRANSLATION, not an approval of this sister, so it still needs a person to
  // publish it.
  const sourceTexts = new Map(args.collected.map((field) => [field.path, field.text]));
  const marks = [...answers.keys()].map((fieldPath) => ({
    fieldPath,
    sourceLocale: entry.locale,
    sourceRevision: args.sourceRevision,
    // The digest of what this field was made FROM, so staleness is per field
    // rather than per entry — see the column's own note.
    sourceHash: sourceDigest(sourceTexts.get(fieldPath) ?? ""),
  }));
  await recordMachineFields(
    sisterId,
    marks
      .filter((mark) => !memory.hits.has(mark.fieldPath))
      // The bought fields carry the row that paid for them (T61.7); served
      // fields do not — a serve's approval already happened.
      .map((mark) => ({ ...mark, ...(usageId ? { usageId } : {}) })),
    args.providerKey,
  );
  await recordMachineFields(
    sisterId,
    marks.filter((mark) => memory.hits.has(mark.fieldPath)),
    "memory",
  );

  // The serve is a ledger row (D61.2), written only now — a serve that never
  // reached a sister saved nobody anything.
  if (memory.hits.size > 0) {
    await recordMemoryServe({
      actorId: args.actorId,
      actorKind: args.actorId ? "ADMIN" : "SYSTEM",
      entryId: entry.id,
      organizationId: args.organizationId,
      unitsServed: args.collected
        .filter((field) => memory.hits.has(field.path))
        .reduce((sum, field) => sum + field.text.length, 0),
    });
  }

  return { written: true, results, usageUnits: batch.usage.units };
}

/** The editor-facing notifications from the sweep table. Best-effort. */
async function announce(
  entryTitle: string,
  locales: string[],
  status: JobStatus,
  results: FieldResult[],
  writtenCount: number,
): Promise<void> {
  try {
    if (status === "COMPLETED") {
      await notify("automation.translation_completed", {
        entryTitle,
        locales: locales.join(", "),
        fieldsTranslated: String(results.filter((r) => r.ok).length),
      });
      return;
    }
    const failures = results
      .filter((r) => !r.ok)
      .slice(0, 20)
      .map((r) => `${r.locale} · ${r.path}: ${r.errorClass ?? "failed"}`)
      .join("; ");
    await notify("automation.translation_failed", {
      entryTitle,
      locales: locales.join(", "),
      failures: failures || `${writtenCount} of ${locales.length} written`,
    });
  } catch (err) {
    logger.error({ err }, "translation job notification failed");
  }
}

/**
 * One job's record, as an operator reads it.
 *
 * Narrowed on BOTH the entry in the caller's path and the caller's organisation
 * (#991). The path's entry id used to be ignored entirely, so any job id was
 * served through any entry's path and the response named the entry it really
 * belonged to — a caller did not even have to know whose job they were reading.
 *
 * `TranslationJob` is declared `scoped("Entry")`, so the organisation narrowing
 * goes through the relation rather than through a column this table does not
 * have.
 */
export async function readTranslationJob(
  jobId: string,
  scope: { entryId: string; access: AdminAccess },
): Promise<{
  id: string;
  entryId: string;
  sourceLocale: string;
  targetLocales: string[];
  status: string;
  force: boolean;
  onlyFields: string[];
  results: FieldResult[];
  usageUnits: number;
  createdAt: string;
  finishedAt: string | null;
}> {
  const job = await prisma.translationJob.findFirst({
    where: {
      id: jobId,
      entryId: scope.entryId,
      entry: whereForOrg(scope.access.orgScope, scope.access.organizationId),
    },
  });
  if (!job) throw new NotFoundError({ messageKey: "translation_job.not_found" });
  return {
    id: job.id,
    entryId: job.entryId,
    sourceLocale: job.sourceLocale,
    targetLocales: job.targetLocales,
    status: job.status,
    force: job.force,
    onlyFields: job.onlyFields,
    results: (job.results ?? []) as unknown as FieldResult[],
    usageUnits: job.usageUnits,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
  };
}

/**
 * The entry's current revision — its highest version number, or 0.
 *
 * `EntryVersion.versionNumber` increments on every save, which is exactly the
 * clock staleness needs: a source edited after a sister was made has a higher
 * number, and nothing else has to be compared.
 */
export async function currentRevisionOf(entryId: string): Promise<number> {
  const top = await prisma.entryVersion.aggregate({
    where: { entryId },
    _max: { versionNumber: true },
  });
  return top._max.versionNumber ?? 0;
}

/** A run that has been RUNNING this long is dead: a job is minutes of vendor calls. */
export const TRANSLATION_JOB_RUNNING_TIMEOUT_MS = 60 * 60 * 1000;
/** A job still QUEUED this long never reached the queue (a crash between the row and the add). */
export const TRANSLATION_JOB_QUEUED_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/**
 * Fail the jobs that can no longer finish (F-188), so they stop blocking a new
 * start for the same locale and the operator is told. Returns how many.
 */
export async function sweepStaleTranslationJobs(now = new Date()): Promise<number> {
  const stale = await prisma.translationJob.findMany({
    where: {
      OR: [
        {
          status: "RUNNING",
          startedAt: { lt: new Date(now.getTime() - TRANSLATION_JOB_RUNNING_TIMEOUT_MS) },
        },
        {
          status: "QUEUED",
          createdAt: { lt: new Date(now.getTime() - TRANSLATION_JOB_QUEUED_TIMEOUT_MS) },
        },
      ],
    },
    select: { id: true, status: true, entry: { select: { title: true } }, targetLocales: true },
  });
  let failed = 0;
  for (const row of stale) {
    const res = await prisma.translationJob.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status: "FAILED",
        results: [{ locale: "*", path: "*", ok: false, errorClass: "job_stalled" }],
        finishedAt: now,
      },
    });
    if (res.count === 0) continue;
    failed += 1;
    await announce(
      row.entry.title,
      row.targetLocales,
      "FAILED",
      [{ locale: "*", path: "*", ok: false, errorClass: "job_stalled" }],
      0,
    );
  }
  return failed;
}
