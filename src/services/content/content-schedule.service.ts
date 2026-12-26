import { sweepStaleTranslationJobs } from "./translate-job.service.js";
import {
  findDuePublish,
  findDueUnpublish,
  publishEntry,
  unpublishEntry,
} from "../../repositories/content/entry.repository.js";
import { requestSitemapRegeneration, sitemapBuiltAt } from "../seo/sitemap/shards.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { assertReferencesPublishable } from "./reference.service.js";
import { snapshotEntry } from "./entry-version.service.js";
import { earlyAccessOpenedBetween } from "./content-read.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { alertIfMissingDefaultLocale } from "./content-i18n-alert.service.js";
import { createHash } from "node:crypto";
import { notify } from "../notifications/notify.js";
import { assertHumanPublish } from "./machine-origin.service.js";
import { notifyStaleTranslations } from "./entry-coverage.service.js";
import { AppError } from "../../utils/app-error.js";
import { logger } from "../../lib/logger.js";
import { lapseExpiredPins } from "./entry-pin.service.js";

/**
 * The repeatable content-schedule sweep (M16 T16.3): publish/unpublish entries
 * whose `scheduledPublishAt`/`scheduledUnpublishAt` have fallen due, then clear
 * the field (in the repo helpers) so a re-run never double-fires. A due entry
 * that is no longer publishable is left as a draft and the ops inbox is alerted
 * — the sweep never throws, so one bad entry can't stall the rest. Mirrors
 * `reservation-release`.
 */

export interface ScheduleSweepResult {
  published: number;
  unpublished: number;
  skipped: number;
  /** Editorial pins whose expiry has passed (M44 T44.4a). */
  lapsedPins: number;
}

/**
 * Tell the operators a due publish was refused: once per entry, schedule and
 * refusal (F-386). The key carries the entry, the time it was scheduled for and
 * the reason, so the minute-by-minute sweep asks for the same delivery again and
 * the notifier answers it once; a new schedule, or a different reason, is news.
 */
async function alertScheduleFailed(
  entry: { id: string; title: string; contentTypeId: string; scheduledPublishAt?: Date | null },
  reason: string,
): Promise<void> {
  const type = await findContentTypeById(entry.contentTypeId);
  const refusal = createHash("sha256").update(reason).digest("hex").slice(0, 16);
  await notify(
    "content.schedule_failed",
    { entryTitle: entry.title, entryType: type?.key ?? entry.contentTypeId, reason },
    {
      dedupeKey: `content-schedule-refused:${entry.id}:${entry.scheduledPublishAt?.toISOString() ?? "none"}:${refusal}`,
    },
  );
}

/** The most batches of due entries one sweep walks: 100 each, so a backlog cannot hold a sweep for ever. */
const MAX_DUE_BATCHES = 50;

/**
 * What a refusal says, in English, for the operators' mail: the refusal's own message and, for a
 * field map, each field's reason (a message key, so it is resolved with that field's parameters).
 */
function refusalText(err: unknown): string {
  if (!(err instanceof AppError)) return err instanceof Error ? err.message : "not publishable";
  const params = err.messageParams ? { params: err.messageParams } : {};
  const head = resolveMessage(err.messageKey ?? "", "en", { fallback: err.message, ...params });
  const fields = (err.details?.fields ?? {}) as Record<string, string>;
  const fieldParams = (err.details?.fieldParams ?? {}) as Record<
    string,
    Record<string, string | number>
  >;
  const reasons = Object.entries(fields)
    .map(([field, key]) =>
      resolveMessage(key, "en", {
        fallback: key,
        params: { ...err.messageParams, ...fieldParams[field] },
      }),
    )
    .filter((text) => !head.includes(text));
  return reasons.length > 0 ? `${head} ${reasons.join(" ")}` : head;
}

/** One due publish: the checks, the publish, and what to tell whom when it does not happen. */
async function publishDue(
  entry: Awaited<ReturnType<typeof findDuePublish>>[number],
  result: ScheduleSweepResult,
): Promise<void> {
  try {
    await assertReferencesPublishable(entry.id);
    // D45.1 — a schedule is not a person. An entry carrying machine-written
    // fields stays a draft until somebody reviews it, and the operator who
    // set the schedule is told why rather than left wondering.
    await assertHumanPublish(entry.id, null);
  } catch (err) {
    result.skipped += 1;
    await alertScheduleFailed(entry, refusalText(err));
    return;
  }
  try {
    const published = await publishEntry(entry.id); // also clears scheduledPublishAt
    await snapshotEntry(published, "SCHEDULED_PUBLISH", null);
    await bustContentPagesForEntry(entry.id);
    await alertIfMissingDefaultLocale(published); // opt-in SEO guard (M28 T28.11)
    result.published += 1;
  } catch (err) {
    // A refusal is met inside the publish itself: a module's (M76 T76.4), or a template's. Both
    // are skipped, and the operator told in the refusal's words.
    result.skipped += 1;
    if (err instanceof AppError) {
      await alertScheduleFailed(entry, refusalText(err));
      return;
    }
    // Anything else is recorded, and the operator told once (F-387).
    logger.error({ entryId: entry.id, err }, "scheduled publish failed");
    await alertScheduleFailed(entry, "The scheduled publish failed unexpectedly.");
  }
}

export async function runDueContentSchedules(now = new Date()): Promise<ScheduleSweepResult> {
  const result: ScheduleSweepResult = {
    published: 0,
    unpublished: 0,
    skipped: 0,
    lapsedPins: 0,
  };

  // Entries refused or failed in this sweep stay due, so each batch passes over the ones already
  // met: a hundred refused entries cannot hide the hundred and first (F-388).
  const met = new Set<string>();
  for (let batch = 0; batch < MAX_DUE_BATCHES; batch++) {
    const due = await findDuePublish(now, 100, [...met]);
    if (due.length === 0) break;
    for (const entry of due) {
      met.add(entry.id);
      await publishDue(entry, result);
    }
  }

  // Passed over in the same way (#341): an entry that cannot be taken down stays due, and must
  // not hold the ones behind it on the site past their time.
  const tried: string[] = [];
  for (let batch = 0; batch < MAX_DUE_BATCHES; batch++) {
    const due = await findDueUnpublish(now, 100, tried);
    if (due.length === 0) break;
    for (const entry of due) {
      tried.push(entry.id);
      try {
        const unpublished = await unpublishEntry(entry.id); // also clears scheduledUnpublishAt
        await snapshotEntry(unpublished, "SCHEDULED_UNPUBLISH", null);
        await bustContentPagesForEntry(entry.id);
        result.unpublished += 1;
      } catch (err) {
        logger.error({ entryId: entry.id, err }, "scheduled unpublish failed");
      }
    }
  }

  // The stale-translation digest rides on the recurring content sweep rather
  // than taking a queue of its own (M45 T45.2e). It is a content fact on a
  // schedule, this sweep already runs on one, and a second recurring job for
  // one deduped email would be machinery nobody would look at again.
  await notifyStaleTranslations(now);
  // Translation jobs that can no longer finish are failed here (F-188).
  await sweepStaleTranslationJobs(now);

  // A pin falling due is a timed content transition, exactly like the two
  // above, so it rides the same sweep rather than taking a cadence of its own
  // (M44 T44.4a). Anything else would give an editor two different answers to
  // "when does something scheduled actually happen".
  result.lapsedPins = await lapseExpiredPins(now);

  // An early-access window opens with no write, so no save asks for the sitemap
  // that must now name the page (#336).
  const built = await sitemapBuiltAt();
  if (built && (await earlyAccessOpenedBetween(built, now))) requestSitemapRegeneration();

  return result;
}
