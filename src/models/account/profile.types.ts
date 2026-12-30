export interface UpdateProfileBody {
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  /** Site language preference (M27 T27.10; stored in `User.locale`). */
  preferredLocale?: string;
  marketingConsent?: boolean;
  metadata?: Record<string, unknown>;
}

import type { LocaleDirection } from "../../i18n/locales.js";
import type { TwoFactorStatus } from "../../services/security/two-factor-policy.js";

export interface ProfileDTO {
  id: string;
  /** Null for an account the instance does not require an email of (M80 T80.16). */
  email: string | null;
  /** The identifiers this instance requires and the account does not have. */
  missingIdentifiers: Array<"email" | "phone">;
  /**
   * A requested address that is not in force yet (M34 T34.6b), or null.
   *
   * Surfaced on the profile rather than behind its own endpoint because this is
   * where the identity lives and where the change is offered. Absent from the
   * shape would mean the person who started a change has no way to see it is
   * still open — which is the failure the whole two-phase flow exists to avoid.
   */
  pendingEmail: string | null;
  pendingEmailExpiresAt: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  /** Whether a code sent to `phone` has come back, or a provider vouched for it. */
  phoneVerified: boolean;
  /**
   * A requested NUMBER that is not in force yet (#1086), or null.
   *
   * The pending-email pair's reason applies unchanged: the person who asked to
   * move their number has to be able to see that the request is still open, and
   * a shape that omits it leaves them re-submitting a change that is already in
   * flight. `phone` above stays the number that actually signs in.
   */
  pendingPhone: string | null;
  pendingPhoneExpiresAt: string | null;
  /** The user's stored site language preference (`User.locale`). */
  preferredLocale: string;
  /** The locale this very response was negotiated in (M27 T27.10). */
  effectiveLocale: string;
  /** Text direction of `effectiveLocale` — "ltr" | "rtl". */
  direction: LocaleDirection;
  marketingConsent: boolean;
  metadata: Record<string, unknown> | null;
  twoFactor: TwoFactorStatus;
}
