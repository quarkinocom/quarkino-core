import type { EmailBrand } from "../../lib/email/theme.js";
import { logger } from "../../lib/logger.js";
import { joinPublicUrl, mediaPath } from "../../lib/storage/keys.js";
import { isPubliclyServable } from "../media/scan/resolution.js";
import { findInstanceAsset } from "../organization/instance-references.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import { getSiteName } from "../settings/site-identity.js";

/**
 * The instance's brand as its email shell wears it (#1275), read from the same
 * `branding` settings `GET /config` hands the storefront.
 *
 * Resolved once per send, by whoever renders — `notify()`, the digest close,
 * the previews and the test sends — so every path shows an operator what a
 * recipient gets. The values come back as stored; the shell accepts each one
 * only in a safe shape (`src/lib/email/theme.ts`).
 */

export const EMAIL_BRAND_KEYS = {
  logo: "logo",
  accentColor: "primary_color",
  fontFamily: "font_family",
} as const;

/**
 * Image types every mail client renders. The media pipeline's variants are all
 * WebP, which Outlook for Windows does not show, so the logo is always the
 * ORIGINAL upload, and only when it is one of these. An SVG logo (Gmail strips
 * it) gives the text header instead.
 */
export const EMAIL_SAFE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
]);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The public URL of the logo, or null when there is none an email can show.
 *
 * Decoration-tolerant, as the invoice header is: a logo that cannot be resolved
 * renders the name instead and never fails the send. Read as an INSTANCE asset
 * (#1112): the `logo` setting is instance-wide, so it may name only the
 * instance's own file — never one organisation's, whatever id the row holds.
 */
async function logoUrlFor(logoId: string | null, publicBaseUrl: string): Promise<string | null> {
  if (!logoId || !/^https?:\/\//i.test(publicBaseUrl)) return null;
  try {
    const asset = await findInstanceAsset(logoId);
    if (!asset || asset.kind !== "IMAGE" || !isPubliclyServable(asset)) return null;
    if (!EMAIL_SAFE_IMAGE_TYPES.has(asset.mimeType)) return null;
    return joinPublicUrl(publicBaseUrl, mediaPath(asset.id));
  } catch (error) {
    logger.warn({ err: error }, "email logo unavailable; rendering the name instead");
    return null;
  }
}

/**
 * `publicBaseUrl` is where the API serves `/media` — `PUBLIC_APP_URL`, which a
 * worker reads from the environment like every other out-of-request caller.
 */
export async function getEmailBrand(
  publicBaseUrl: string = process.env.PUBLIC_APP_URL ?? "",
): Promise<EmailBrand> {
  const [name, values] = await Promise.all([
    getSiteName(),
    resolveSettingValues(Object.values(EMAIL_BRAND_KEYS)),
  ]);
  return {
    name,
    logoUrl: await logoUrlFor(text(values.get(EMAIL_BRAND_KEYS.logo)), publicBaseUrl),
    accentColor: text(values.get(EMAIL_BRAND_KEYS.accentColor)),
    fontFamily: text(values.get(EMAIL_BRAND_KEYS.fontFamily)),
  };
}
