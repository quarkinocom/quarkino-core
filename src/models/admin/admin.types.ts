import type { UserRole } from "../../generated/prisma/enums.js";
import type { TwoFactorStatus } from "../../services/security/two-factor-policy.js";
import type { AnyCapability } from "../../services/authz/capabilities.js";
import type { LocaleDirection } from "../../i18n/locales.js";

export interface AdminProfileDTO {
  id: string;
  /** Null for an operator whose account has no email (M80 T80.16). */
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: UserRole;
  /** Capability tier (M9 RBAC); null = legacy full access (treated as SUPER_ADMIN). */
  /** The keys of the roles this admin holds (#537). */
  roles: string[];
  /** Resolved capability list for this tier — advisory, for rendering only. */
  capabilities: AnyCapability[];
  /** True for the M26 developer/owner tier (holds the developer-only capabilities). */
  isDeveloper: boolean;
  /** Site language preference (M27 T27.10; `User.locale`). */
  preferredLocale: string;
  /** Admin panel language (M27 T27.10). Null = follow `preferredLocale`/default. */
  panelLocale: string | null;
  /** The locale THIS response was negotiated in (panel wins on `/admin/*`). */
  effectiveLocale: string;
  /** Text direction of `effectiveLocale` — "ltr" | "rtl". */
  direction: LocaleDirection;
  twoFactor: TwoFactorStatus;
  /**
   * The password was set by somebody else, and until it is changed with
   * `PATCH /admin/auth/me` every other admin route answers 403
   * `PASSWORD_CHANGE_REQUIRED` (IDEA-71.1).
   */
  passwordChangeRequired: boolean;
  /** A requested move of the login address, until its link is followed (F-004). */
  pendingEmail: string | null;
  pendingEmailExpiresAt: string | null;
}

export interface AdminLoginBody {
  email: string;
  password: string;
  powPrefix?: string;
  powSolution?: string;
  captchaToken?: string;
}

export interface UpdateAdminCredentialsBody {
  email?: string;
  currentPassword?: string;
  newPassword?: string;
  /** Admin panel language (M27 T27.10); null clears it (follow site pref). */
  panelLocale?: string | null;
}

/** #803 — the body of `POST /admin/auth/password-reset`. */
export interface AdminPasswordResetRequestBody {
  email: string;
}

/** #803 — the body of `POST /admin/auth/password-reset/complete`. */
export interface AdminPasswordResetCompleteBody {
  token: string;
  password: string;
}
