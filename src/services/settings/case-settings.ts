import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";

/**
 * Admin-editable case-engine settings (M22 T22.7). The tracking-code prefix is a
 * Setting — never hard-coded — so a white-label instance brands its codes
 * (e.g. `REPAIR-XXXX`) without a code change or migration. Document upload
 * policy is shared with media (`media_document_allowed_mime`), and the case
 * status set / required docs live in each content type's `config.case`.
 */

export const CASE_TRACKING_PREFIX_KEY = "case_tracking_prefix";

/** The default prefix when the Setting is unset or invalid. */
export const DEFAULT_TRACKING_PREFIX = "CASE";

/** Prefixes are short, uppercase, alphanumeric (safe inside an unambiguous code). */
const PREFIX_PATTERN = /^[A-Z0-9]{2,12}$/;

/** The configured tracking-code prefix, falling back to the default when unset/invalid. */
export async function getCaseTrackingPrefix(
  organization?: OrganizationContext | null,
): Promise<string> {
  const value = await resolveSettingValue(CASE_TRACKING_PREFIX_KEY, organization);
  const raw = typeof value === "string" ? value.trim().toUpperCase() : "";
  return PREFIX_PATTERN.test(raw) ? raw : DEFAULT_TRACKING_PREFIX;
}
