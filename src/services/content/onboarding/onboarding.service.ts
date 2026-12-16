import { prisma } from "../../../database/prisma.js";
import { findSisterInLocale, listEntries } from "../../../repositories/content/entry.repository.js";
import {
  listProgressForUser,
  markStepComplete,
} from "../../../repositories/onboarding/onboarding-progress.repository.js";
import { isFeatureEnabled } from "../../features/feature-flags.service.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import { NotFoundError } from "../../../utils/app-error.js";

/**
 * The first-run tour, and this account's progress through it (M62b T62.7, #8).
 *
 * ## The tour is content
 *
 * Its steps are entries of the `tour` content type, so an instance edits and
 * translates its own onboarding in the panel it already has, without a
 * frontend deploy. That is the white-label argument applied to first run.
 *
 * ## The contract when the tour changes (AC 6) — written down, not emergent
 *
 * Progress is recorded against a step's authored **`step_key`**, never against
 * an entry id. From that one choice the whole contract follows:
 *
 *   - **Re-authoring a step keeps its progress.** Rewriting the copy, fixing
 *     the target, or re-creating the entry under the same key leaves everybody
 *     who finished it finished.
 *   - **A NEW step is incomplete for everyone**, including users who finished
 *     the tour before it was added. They see the tour again, at the new step.
 *   - **Translating a step does not re-run it.** Sisters share one key, so
 *     switching language does not reset the tour.
 *   - **Removing a step leaves an orphan progress row**, which is harmless: the
 *     tour is assembled from the authored steps, and a row nothing points at is
 *     simply never read. It is deliberately not swept — re-adding a step under
 *     its old key restores its progress, which is the behaviour an editor who
 *     deleted a step by mistake expects.
 *
 * The alternative — keying by entry id — is the shortcut this comment exists to
 * refuse. An entry id is per-locale and is re-minted whenever a step is
 * re-authored, so it silently resets every user's progress the first time an
 * instance improves its own onboarding.
 *
 * 🔒 Progress belongs to the actor. Every function here takes the user id from
 * the session (see the routes); nothing in the request names a user, so there
 * is no shape of call that reaches somebody else's progress (AC 5).
 */

/** The tour's content type key, which content's reference data creates (`tourType`). */
export const TOUR_TYPE_KEY = "tour";

/** Authored field keys on a step entry. */
const STEP_KEY_FIELD = "step_key";
const STEP_BODY_FIELD = "step_body";
const STEP_TARGET_FIELD = "step_target";
const STEP_FEATURE_FIELD = "step_feature";

export interface TourStep {
  /** The stable identity progress is recorded against. */
  key: string;
  title: string;
  body: string | null;
  /** Opaque to the backend: whatever the panel attaches the coach-mark to. */
  target: string | null;
  /** The locale this step was actually served in — not always the one asked for. */
  locale: string;
  completed: boolean;
  completedAt: string | null;
}

export interface OnboardingTour {
  /** The locale asked for, echoed so a client can see what it negotiated. */
  locale: string;
  steps: TourStep[];
  /** How many of the steps SHOWN are done — the denominator excludes steps a
   *  disabled feature removed, so a tour can always reach 100 %. */
  completedCount: number;
  totalCount: number;
}

function stringField(data: unknown, key: string): string | null {
  const value = (data as Record<string, unknown> | null)?.[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * The most steps a tour can have. See the `take` in {@link listTourSpine}.
 */
const TOUR_MAX_STEPS = 100;

/**
 * The published steps of the tour, in authored order, in the DEFAULT locale.
 *
 * The default locale is the spine: it decides which steps exist and in what
 * order, and each step is then resolved into the reader's locale one by one.
 * The alternative — listing in the reader's locale — makes the tour SHORTER in
 * an under-translated language rather than falling back, which is the failure
 * AC 1 forbids.
 */
async function listTourSpine(): Promise<
  { id: string; translationGroupId: string; locale: string; title: string; data: unknown }[]
> {
  const type = await prisma.contentType.findUnique({
    where: { key: TOUR_TYPE_KEY },
    select: { id: true, isActive: true },
  });
  // No type seeded, or an instance that switched the tour off entirely: an
  // empty tour, never a 404 (AC 3).
  if (!type || !type.isActive) return [];

  const defaultLocale = await getDefaultLocale();
  const { items } = await listEntries({
    contentTypeId: type.id,
    status: "PUBLISHED",
    filter: { locale: defaultLocale },
    // Declared, not inherited (#916). Without it the shared lister applies
    // `take: params.take ?? 20` and a tour of twenty-five steps silently
    // becomes a tour of twenty — a new operator finishes a walkthrough that
    // stopped five steps short and is told nothing.
    //
    // A BOUND rather than no bound, deliberately, and the two are different
    // defects: an unbounded read of a content type anybody can author is a
    // page-size hole, and this read has no pagination to fall back on. The
    // number is far above any tour a person would write — a walkthrough of a
    // hundred steps has failed at being a walkthrough — so reaching it is an
    // authoring problem, and one an author can see, rather than a reader
    // silently getting less than was written.
    take: TOUR_MAX_STEPS,
  });
  return items;
}

/**
 * Whether a step applies to this instance (AC 4).
 *
 * A step naming no feature always applies. A step naming one is shown only
 * while that feature is enabled — and an UNKNOWN key counts as disabled,
 * because `isFeatureEnabled` already answers "no" for a key the registry does
 * not have and a second convention here would be a second answer to the same
 * question. A typo therefore hides a step rather than pointing a new operator
 * at a surface that does not exist, which is the safer direction: the tour is
 * the thing that is supposed to be trustworthy on day one.
 */
async function stepApplies(data: unknown): Promise<boolean> {
  const feature = stringField(data, STEP_FEATURE_FIELD);
  if (!feature) return true;
  return isFeatureEnabled(feature);
}

/**
 * The tour as this user should see it: localised, feature-filtered, with their
 * progress attached.
 *
 * The localisation is the EXISTING content i18n path (AC 1) — the spine's
 * `translationGroupId` handed to `findSisterInLocale`, exactly as
 * `entry-translation`, `translate-job` and `content-i18n-alert` do it — and the
 * fallback is the default-locale row the spine already holds. There is no
 * locale query in this file; a structural test asserts that, because a second
 * resolution that merely agreed with the first today is the thing AC 1 is
 * about.
 */
export async function getOnboardingTour(userId: string, locale: string): Promise<OnboardingTour> {
  const spine = await listTourSpine();
  const progress = new Map(
    (await listProgressForUser(userId)).map((row) => [row.stepKey, row.completedAt]),
  );

  const steps: TourStep[] = [];
  for (const entry of spine) {
    const key = stringField(entry.data, STEP_KEY_FIELD);
    // A step with no authored key cannot carry progress, so it is not a step.
    // Omitted rather than served with a synthesised key, which would look
    // complete-able and then lose the completion on the next re-author.
    if (!key) continue;
    if (!(await stepApplies(entry.data))) continue;

    const sister =
      entry.locale === locale
        ? null
        : await findSisterInLocale(entry.translationGroupId, locale, { publishedOnly: true });
    const source = sister ?? entry;
    const completedAt = progress.get(key) ?? null;

    steps.push({
      key,
      title: source.title,
      body: stringField(source.data, STEP_BODY_FIELD),
      target: stringField(source.data, STEP_TARGET_FIELD),
      locale: source.locale,
      completed: completedAt !== null,
      completedAt: completedAt?.toISOString() ?? null,
    });
  }

  return {
    locale,
    steps,
    completedCount: steps.filter((step) => step.completed).length,
    totalCount: steps.length,
  };
}

/**
 * Records a step as complete for this account (AC 2).
 *
 * The key is checked against the SPINE, not against the filtered tour: a step
 * whose feature was switched off between the read and the write is still a real
 * step, and refusing it would fail a client that is merely a moment behind. A
 * key that no authored step carries is a 404 — otherwise the table would accept
 * any string a client invented and grow rows nothing can ever read.
 */
export async function completeOnboardingStep(
  userId: string,
  stepKey: string,
  locale: string,
): Promise<OnboardingTour> {
  const spine = await listTourSpine();
  const known = spine.some((entry) => stringField(entry.data, STEP_KEY_FIELD) === stepKey);
  if (!known) throw new NotFoundError({ messageKey: "onboarding.step_unknown" });

  await markStepComplete(userId, stepKey);
  // The whole tour back, not just the row written: the client's next render
  // needs the new counts anyway, and a second round trip to get them is how a
  // progress bar ends up disagreeing with the steps beside it.
  return getOnboardingTour(userId, locale);
}
