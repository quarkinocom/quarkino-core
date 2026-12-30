import { resolveSettingValues, type OrganizationContext } from "../settings/setting-resolution.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { mediaPath } from "../../lib/storage/keys.js";
import { NEUTRAL_SITE_NAME } from "../settings/site-identity.js";

/**
 * Site-wide structured data (schema.org) the storefront embeds on every page:
 * an Organization (brand identity) and a WebSite (with a search action). Built
 * entirely from the settings store; missing optional fields are omitted rather
 * than null-filled so the JSON-LD stays valid.
 */

export interface SiteJsonLdContext {
  /** Storefront origin (Organization/WebSite url). */
  webUrl: string;
  /** API origin that serves the /media proxy (for the logo URL). */
  mediaBaseUrl: string;
  /** Whose identity it is: the storefront's organisation, or null for the instance's. */
  organization: OrganizationContext | null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export async function buildSiteJsonLd(ctx: SiteJsonLdContext): Promise<Record<string, unknown>[]> {
  // 🔴 NINE queries became one, and this is the reader AC 4 was written for
  // (#731). Nine `findSetting` calls is nine round trips on a public page, and
  // putting the overlay behind each of them would have made it eighteen.
  //
  // Every key here is genuinely overridable — branding, contact and social
  // belong to whoever the page is describing — so resolving is not a formality
  // the way it is for `locales` or `robots`. The organisation is the
  // storefront's (F-421), so the name beside a shop's address is that shop's;
  // what it has not set, and a request without a key, is the instance's.
  const values = await resolveSettingValues(
    [
      "site_title",
      "legal_name",
      "tagline",
      "logo",
      "contact_email",
      "contact_phone",
      "instagram_url",
      "tiktok_url",
      "pinterest_url",
    ],
    ctx.organization,
  );
  const [legalName, tagline, contactEmail, contactPhone, ig, tt, pin] = [
    "legal_name",
    "tagline",
    "contact_email",
    "contact_phone",
    "instagram_url",
    "tiktok_url",
    "pinterest_url",
  ].map((key) => values.get(key));

  const name = str(values.get("site_title")) ?? NEUTRAL_SITE_NAME;

  let logoUrl: string | null = null;
  const logoId = str(values.get("logo"));
  if (logoId) {
    const asset = await findAssetById(logoId);
    if (asset && asset.kind === "IMAGE") logoUrl = ctx.mediaBaseUrl + mediaPath(asset.id, "webp");
  }

  const sameAs = [ig, tt, pin].map((s) => str(s)).filter((v): v is string => v !== null);

  const organization: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name,
    url: ctx.webUrl,
  };
  const legal = str(legalName);
  if (legal) organization.legalName = legal;
  if (logoUrl) organization.logo = logoUrl;
  if (sameAs.length) organization.sameAs = sameAs;

  const email = str(contactEmail);
  const phone = str(contactPhone);
  if (email || phone) {
    organization.contactPoint = [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        ...(email ? { email } : {}),
        ...(phone ? { telephone: phone } : {}),
      },
    ];
  }

  const website: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    url: ctx.webUrl,
    potentialAction: {
      "@type": "SearchAction",
      target: `${ctx.webUrl}/search?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };
  const description = str(tagline);
  if (description) website.description = description;

  return [organization, website];
}
