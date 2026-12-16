import {
  FALLBACK_BRAND_NAME,
  safeColor,
  safeFontStack,
  safeImageUrl,
  theme,
  type EmailBrand,
} from "../../../lib/email/theme.js";
import { localeDirection } from "../../../i18n/locales.js";
import { escapeHtml } from "./interpolate.js";

/** A language tag and nothing else — it lands in an attribute. */
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

/**
 * The shell's language and direction, from the locale of the copy it wraps
 * (#1276). An unusable tag is English, left to right — what every message was
 * declared before, right or not.
 */
export function shellLanguage(locale: string | null | undefined): {
  lang: string;
  dir: "ltr" | "rtl";
} {
  const tag = locale?.trim() ?? "";
  const lang = LANGUAGE_TAG.test(tag) ? tag : "en";
  return { lang, dir: localeDirection(lang.split("-")[0]!.toLowerCase()) };
}

/**
 * The email shell as a pure string (no React at send time): a header, the one
 * content slot the admin-editable body goes into, a footer. Only the chrome is
 * fixed, and even the chrome is the instance's — its logo, colour and font from
 * `brand` (#1275). Without a brand it is the neutral shell, named from
 * `siteName` when the render context has one.
 *
 * The logo is LINKED, not attached. A CID attachment is inconsistent in webmail
 * and a data URI is stripped by Gmail and blocked by Outlook; a hosted image is
 * the one form that renders across clients, and a client that blocks images
 * shows its `alt`, which is the instance's name.
 */
export function wrapEmailHtml(
  bodyHtml: string,
  options: {
    preview: string;
    brand?: EmailBrand | undefined;
    siteName?: string | undefined;
    /** The locale of the copy in `bodyHtml`. */
    locale?: string | null | undefined;
  },
): string {
  const { colors } = theme;
  const brand = options.brand;
  const year = new Date().getUTCFullYear();
  // The instance's own name when it has one; the neutral fallback otherwise —
  // never another client's (#121).
  const name = escapeHtml(brand?.name.trim() || options.siteName?.trim() || FALLBACK_BRAND_NAME);
  const accent = safeColor(brand?.accentColor, colors.accent);
  const font = safeFontStack(brand?.fontFamily);
  const logoUrl = safeImageUrl(brand?.logoUrl);
  const { lang, dir } = shellLanguage(options.locale);
  const align = dir === "rtl" ? "right" : "left";

  const header = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" alt="${name}" width="180" style="display:block;margin:0 auto;max-width:180px;height:auto;border:0;" />`
    : `<div style="color:${colors.text};font-family:${font};font-size:22px;font-weight:bold;letter-spacing:0.5px;">${name}</div>`;

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="x-apple-disable-message-reformatting" />
  </head>
  <body dir="${dir}" style="margin:0;padding:32px 0;background-color:${colors.page};font-family:${font};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(options.preview)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${colors.page};">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background-color:${colors.surface};border-top:4px solid ${accent};">
            <tr>
              <td style="padding:40px;">
                <div style="text-align:center;padding-bottom:16px;">
                  ${header}
                </div>
                <hr style="border:none;border-top:1px solid ${colors.divider};margin:0 0 28px;" />
                <div dir="${dir}" lang="${lang}" style="color:${colors.text};font-family:${font};font-size:15px;line-height:1.6;text-align:${align};">
                  ${bodyHtml}
                </div>
                <hr style="border:none;border-top:1px solid ${colors.divider};margin:28px 0 16px;" />
                <div style="color:${colors.muted};font-size:12px;text-align:center;">
                  ${name} &middot; &copy; ${year}
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
