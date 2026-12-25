import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import type { AddressDTO } from "../account/address.types.js";

/** Compact user row for the admin list. Never carries secrets. */
export interface AdminUserListItem {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

/** Full admin view of a user: profile + address book + activity counts. */
export interface AdminUserDetail extends AdminUserListItem {
  phoneVerifiedAt: string | null;
  /**
   * A new number waiting for the code sent to it (#252), or null. Not the
   * account's number, and no way in, until the code is entered.
   */
  pendingPhone: { phone: string; expiresAt: string } | null;
  locale: string;
  marketingConsent: boolean;
  updatedAt: string;
  deletedAt: string | null;
  counts: { addresses: number; submissions: number };
  addresses: AddressDTO[];
  /** Who the person is to other systems (M81 T81.11), oldest first. */
  identities: AdminUserIdentity[];
}

export interface AdminUserIdentity {
  provider: string;
  /** The provider's name; its key where no composed unit declares it. */
  label: string;
  /** The provider's id for the person. */
  subject: string;
  linkedAt: string;
  verifiedAt: string;
  lastSeenAt: string | null;
}

export interface AdminUserListResult {
  /** Each account with what the modules say beside it (#222), by the module's key. */
  users: (AdminUserListItem & { summaries: Record<string, unknown> })[];
  total: number;
  page: number;
  pageSize: number;
}
