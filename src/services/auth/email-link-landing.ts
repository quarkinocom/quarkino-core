import type { User } from "../../generated/prisma/client.js";
import { adminAppBase } from "../../utils/admin-app-url.js";
import { activeMemberships } from "../organization/membership.service.js";
import { organizationById } from "../settings/setting-resolution.js";
import { getStorefrontUrl } from "../settings/storefront-url.js";
import type { VerifyEmailOutcome } from "./email-verification.service.js";

/** The account an emailed link belongs to, as far as where it lands. */
export type LinkAccount = Pick<User, "id" | "role">;

/**
 * Where the browser goes after an emailed address link (#214).
 *
 * The ACCOUNT decides, read from the row the token was found on. The request
 * names no destination and none is read from it, so a link cannot be made to
 * redirect anywhere an operator did not configure.
 *
 * - An operator lands on the panel's account page, which shows their address:
 *   `{ADMIN_APP_URL}/account?emailStatus=…`. In a browser with no session the
 *   panel asks them to sign in first and then opens it. Without `ADMIN_APP_URL`
 *   nothing says where the panel is, and they land where a customer does.
 *   (`adminAppBase` would name this API, which has no page.)
 * - A customer lands on `/email-verified?status=…`, on the storefront of the organisation they belong to. One
 *   in several belongs to no single shop, and one in none, the ordinary
 *   shopper, to the instance's: both land on the instance's storefront.
 * - A token nobody holds says nothing about who followed it, and lands there too.
 */
export async function emailLinkLanding(
  account: LinkAccount | null,
  status: VerifyEmailOutcome,
  config: { ADMIN_APP_URL?: string; PUBLIC_APP_URL: string },
): Promise<string> {
  if (account?.role === "ADMIN" && config.ADMIN_APP_URL?.trim()) {
    const page = new URL(`${adminAppBase(config)}/account`);
    page.searchParams.set("emailStatus", status);
    return page.toString();
  }
  const page = new URL("/email-verified", await storefrontOf(account));
  page.searchParams.set("status", status);
  return page.toString();
}

async function storefrontOf(account: LinkAccount | null): Promise<string> {
  // Every account is enrolled in the root organisation, which is the instance
  // and no shop of its own.
  const memberships = (account ? await activeMemberships(account.id) : []).filter(
    (membership) => !membership.isRoot,
  );
  return getStorefrontUrl(
    memberships.length === 1 ? organizationById(memberships[0]!.organizationId) : null,
  );
}
