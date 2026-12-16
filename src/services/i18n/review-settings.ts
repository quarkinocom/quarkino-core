import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Whether machine translations must be APPROVED before they publish or teach
 * the memory (M61 T61.7 AC 4).
 *
 * Its own tiny module rather than a corner of the review service, because two
 * layers read it — the review surface (i18n) and the publish guard
 * (`machine-origin.service.ts`, content) — and either importing the other for
 * one boolean would be a cycle waiting for its second edge.
 *
 * ON by default: an instance that never decided gets the safe bar, and
 * turning review OFF is the recorded act (a `Setting` row somebody edited),
 * never an absent feature. Off only lowers T61.7's addition — D45.1's
 * named-human floor is untouched either way.
 */
export const TRANSLATION_REVIEW_REQUIRED_KEY = "translation_review_required";

export async function translationReviewRequired(): Promise<boolean> {
  const row = await resolveSettingValue(TRANSLATION_REVIEW_REQUIRED_KEY);
  if (row === null || row === null || row === undefined) return true;
  return row !== false && row !== "false" && row !== 0;
}
