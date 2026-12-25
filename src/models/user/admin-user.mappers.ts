import type { User } from "../../generated/prisma/client.js";
import type { UserWithDetail } from "../../repositories/user/user.repository.js";
import { toAddressDTO } from "../account/address.mappers.js";
import type { AdminUserDetail, AdminUserListItem } from "./admin-user.types.js";

/**
 * Admin user DTO mappers. They **explicitly whitelist** fields — `passwordHash`
 * and any token material are structurally absent from the output, so a leak
 * can't happen by forgetting to strip a field.
 */

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toAdminUserListItem(u: User): AdminUserListItem {
  return {
    id: u.id,
    email: u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    role: u.role,
    status: u.status,
    emailVerifiedAt: iso(u.emailVerifiedAt),
    lastLoginAt: iso(u.lastLoginAt),
    createdAt: u.createdAt.toISOString(),
  };
}

export function toAdminUserDetail(u: UserWithDetail): AdminUserDetail {
  return {
    ...toAdminUserListItem(u),
    phoneVerifiedAt: iso(u.phoneVerifiedAt),
    // Live only: a lapsed change is no change (#252).
    pendingPhone:
      u.pendingPhone && u.pendingPhoneExpiresAt && u.pendingPhoneExpiresAt.getTime() > Date.now()
        ? { phone: u.pendingPhone, expiresAt: u.pendingPhoneExpiresAt.toISOString() }
        : null,
    locale: u.locale,
    marketingConsent: u.marketingConsent,
    updatedAt: u.updatedAt.toISOString(),
    deletedAt: iso(u.deletedAt),
    counts: { addresses: u._count.addresses, submissions: u._count.formSubmissions },
    addresses: u.addresses.map(toAddressDTO),
    // The label is the key here: the service that knows which providers are
    // composed names them (`getUserForAdmin`).
    identities: u.externalIdentities.map((identity) => ({
      provider: identity.provider,
      label: identity.provider,
      subject: identity.subject,
      linkedAt: identity.createdAt.toISOString(),
      verifiedAt: identity.verifiedAt.toISOString(),
      lastSeenAt: iso(identity.lastSeenAt),
    })),
  };
}
