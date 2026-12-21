import { sweepStaleTranslationJobs } from "./translate-job.service.js";
import {
  findDuePublish,
  findDueUnpublish,
  publishEntry,
  PublishRefusedError,
  unpublishEntry,
} from "../../repositories/content/entry.repository.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { assertReferencesPublishable } from "./reference.service.js";
import { snapshotEntry } from "./entry-version.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { alertIfMissingDefaultLocale } from "./content-i18n-alert.service.js";
import { notify } from "../notifications/notify.js";
import { assertHumanPublish } from "./machine-origin.service.js";
import { notifyStaleTranslations } from "./entry-coverage.service.js";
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

async function alertScheduleFailed(
  entry: { title: string; contentTypeId: string },
  reason: string,
): Promise<void> {
  const type = await findContentTypeById(entry.contentTypeId);
  await notify(
    "content.schedule_failed",
    { entryTitle: entry.title, entryType: type?.key ?? entry.contentTypeId, reason },
    {},
  );
}

export async function runDueContentSchedules(now = new Date()): Promise<ScheduleSweepResult> {
  const result: ScheduleSweepResult = {
    published: 0,
    unpublished: 0,
    skipped: 0,
    lapsedPins: 0,
  };

  for (const entry of await findDuePublish(now)) {
    try {
      await assertReferencesPublishable(entry.id);
      // D45.1 — a schedule is not a person. An entry carrying machine-written
      // fields stays a draft until somebody reviews it, and the operator who
      // set the schedule is told why rather than left wondering.
      await assertHumanPublish(entry.id, null);
    } catch (err) {
      result.skipped += 1;
      await alertScheduleFailed(entry, err instanceof Error ? err.message : "not publishable");
      continue;
    }
    try {
      const published = await publishEntry(entry.id); // also clears scheduledPublishAt
      await snapshotEntry(published, "SCHEDULED_PUBLISH", null);
      await bustContentPagesForEntry(entry.id);
      await alertIfMissingDefaultLocale(published); // opt-in SEO guard (M28 T28.11)
      result.published += 1;
    } catch (err) {
      // A module's refusal (M76 T76.4) is met inside the publish itself, and is
      // treated as content's own refusals above are: skipped, and the operator
      // told in the refusal's words.
      if (err instanceof PublishRefusedError) {
        result.skipped += 1;
        await alertScheduleFailed(
          entry,
          resolveMessage(err.messageKey ?? "", "en", {
            fallback: err.message,
            ...(err.messageParams ? { params: err.messageParams } : {}),
          }),
        );
        continue;
      }
      logger.error({ entryId: entry.id, err }, "scheduled publish failed");
    }
  }

  for (const entry of await findDueUnpublish(now)) {
    try {
      const unpublished = await unpublishEntry(entry.id); // also clears scheduledUnpublishAt
      await snapshotEntry(unpublished, "SCHEDULED_UNPUBLISH", null);
      await bustContentPagesForEntry(entry.id);
      result.unpublished += 1;
    } catch (err) {
      logger.error({ entryId: entry.id, err }, "scheduled unpublish failed");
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

  return result;
}
