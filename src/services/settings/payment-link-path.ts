import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";
import { getStorefrontUrl } from "./storefront-url.js";

/**
 * Where a shop's own site takes a payment link (#348), under `storefront_url`
 * and per organisation as that is: a path with `{token}` in it, such as
 * `/pay/{token}`. Empty until the shop says: the core serves no page and must
 * not send a customer to one it made up.
 */
export const PAYMENT_LINK_PATH_KEY = "payment_link_path";

const PLACEHOLDER = /\{([^}]*)\}/g;

/** The messageKey of what is wrong with a path, or null when it is usable. */
export function paymentLinkPathProblem(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\s\\]/.test(value) ||
    value.length > 200
  ) {
    return "settings.payment_link_path_invalid";
  }
  const names = [...value.matchAll(PLACEHOLDER)].map((match) => match[1]);
  return names.length === 1 && names[0] === "token" ? null : "settings.payment_link_path_invalid";
}

/** The address a customer opens to pay; null while the shop has not said where. */
export async function paymentLinkUrl(
  token: string,
  organization?: OrganizationContext | null,
): Promise<string | null> {
  const path = await resolveSettingValue(PAYMENT_LINK_PATH_KEY, organization);
  if (typeof path !== "string" || paymentLinkPathProblem(path) !== null) return null;
  // The token is base64url: nothing in it needs escaping, in a path or a query.
  return `${await getStorefrontUrl(organization)}${path.replace("{token}", token)}`;
}
