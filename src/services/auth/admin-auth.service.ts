import { firstNameOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { proofFor, type ProofRequest } from "../security/proof-lockout.js";
import { acceptPassword } from "./password-policy.js";
import { signInWithPassword } from "./password-login.js";
import type { FastifyInstance } from "fastify";
import { resolveCapabilities } from "../authz/capability-resolver.js";
import {
  findUserByEmail,
  findUserById,
  recordSuccessfulLogin,
  updateAdminCredentials,
} from "../../repositories/user/user.repository.js";
import { issueTokenPair, type IssuedTokenPair, type TokenMeta } from "./token.service.js";
import { verifyPassword } from "../../utils/password.js";
import {
  BadRequestError,
  ConflictError,
  StepUpRequiredError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import { notify } from "../notifications/notify.js";
import { revokeOtherSessions } from "../security/session.service.js";
import { resolveTwoFactorStatus, roleKeysOf } from "../security/two-factor-policy.js";
import { isDeveloperCapability } from "../authz/capabilities.js";
import { type TwoFactorChallenge } from "../security/two-factor-login.service.js";
import { type AntiAutomationChallenge } from "../security/anti-automation.service.js";
import type { AdminProfileDTO } from "../../models/admin/admin.types.js";
import { localeDirection } from "../../i18n/locales.js";
import { assertEnabledLocale, getDefaultLocale, isEnabledLocale } from "../i18n/locale-settings.js";
import { normalise } from "./identifiers.js";
import { pendingEmailChangeOf, requestEmailChange } from "./email-change.service.js";

/**
 * The panel locale a just-authenticated admin will see (M27 T27.10): their
 * `panelLocale`, else the site `preferredLocale`, floored to an enabled locale.
 * Used for the login response, which has no per-request negotiation context.
 */
async function adminEffectiveLocale(user: UserRecord): Promise<string> {
  const pref = user.panelLocale ?? user.locale;
  return (await isEnabledLocale(pref)) ? pref : await getDefaultLocale();
}

function loginContext(email: string | null, ipAddress?: string) {
  // The operator's sign-in name. One with no email (M80 T80.16) is shown empty
  // rather than as another identifier the template calls an email.
  return { email: email ?? "", ip: ipAddress ?? "unknown", at: new Date().toISOString() };
}

type UserRecord = NonNullable<Awaited<ReturnType<typeof findUserById>>>;

function pendingEmailOf(user: UserRecord): {
  pendingEmail: string | null;
  pendingEmailExpiresAt: string | null;
} {
  const pending = pendingEmailChangeOf(user);
  return {
    pendingEmail: pending?.email ?? null,
    pendingEmailExpiresAt: pending?.expiresAt.toISOString() ?? null,
  };
}

async function toAdminProfile(user: UserRecord, effectiveLocale: string): Promise<AdminProfileDTO> {
  // From the user's ROLES, so the panel is told exactly what the gate will
  // enforce (M33 T33.1e). A login that advertises a wider set than the request
  // hook honours is a support ticket waiting to happen.
  const [capabilities, roles] = await Promise.all([
    resolveCapabilities(user.id),
    roleKeysOf(user.id),
  ]);
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    roles,
    // Advisory only — the backend stays the enforcer; the panel uses these to
    // show/hide UI. `isDeveloper` = holds any developer-only capability.
    capabilities,
    isDeveloper: capabilities.some(isDeveloperCapability),
    // M27 T27.10 — the two locale identities + the locale THIS response was
    // negotiated in (`panelLocale` wins over `preferredLocale` on `/admin/*`).
    preferredLocale: user.locale,
    panelLocale: user.panelLocale ?? null,
    effectiveLocale,
    direction: localeDirection(effectiveLocale),
    // Surfaced only — the frontend decides whether to force/offer enrolment.
    twoFactor: await resolveTwoFactorStatus(user),
    passwordChangeRequired: user.passwordChangeRequired,
    // F-004: an asked-for move of the login address waits for the link sent to
    // the new one. Named as `GET /me/profile` names it.
    ...pendingEmailOf(user),
  };
}

export interface AdminLoginParams {
  email: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
  /** The `trusted_device` cookie value, if any — may skip the 2FA step. */
  trustedDeviceToken?: string;
  /** Anti-automation (T20.12): a previously-issued PoW prefix + its solution. */
  powPrefix?: string;
  powSolution?: string;
  captchaToken?: string;
}

export interface AdminLoginResult {
  admin: AdminProfileDTO;
  tokens: IssuedTokenPair;
}

/**
 * Password login for back-office admins. A single generic error is returned
 * whether the email is unknown, the account isn't an admin, is disabled, or
 * the password is wrong — so the endpoint never reveals which admin emails
 * exist. verifyPassword is still run on a dummy-safe path only when a hash is
 * present; the small timing difference is acceptable for a low-traffic,
 * rate-limited admin login.
 */
export async function loginAdmin(
  fastify: FastifyInstance,
  params: AdminLoginParams,
): Promise<AdminLoginResult | TwoFactorChallenge | AntiAutomationChallenge> {
  // The checks live in ONE place now (M34 T34.4b): the lockout window, the
  // anti-automation gate, the enumeration-blunting comparison and the second
  // factor are shared with the customer password path. Two copies of a security
  // property drift in exactly the places nobody looks.
  //
  // What stays here is what is genuinely ADMIN: the success notification and
  // the profile this surface answers with.
  const outcome = await signInWithPassword(fastify, {
    identifier: params.email,
    password: params.password,
    context: "admin",
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
    trustedDeviceToken: params.trustedDeviceToken,
    powPrefix: params.powPrefix,
    powSolution: params.powSolution,
    captchaToken: params.captchaToken,
  });

  if (outcome.kind === "antiAutomation") return outcome.challenge;
  if (outcome.kind === "twoFactor") {
    return { twoFactorRequired: true, challengeToken: outcome.challengeToken };
  }

  const { user } = outcome;
  await recordSuccessfulLogin(user.id, Boolean(user.emailVerifiedAt));

  const meta: TokenMeta = { ipAddress: params.ipAddress, userAgent: params.userAgent };
  const tokens = await issueTokenPair(fastify, user.id, meta);

  await notify("admin.login.succeeded", loginContext(user.email, params.ipAddress), {
    dedupeKey: `admin-login-ok-${user.id}-${Date.now()}`,
  });

  return { admin: await toAdminProfile(user, await adminEffectiveLocale(user)), tokens };
}

export async function getAdminProfile(
  userId: string,
  effectiveLocale: string,
): Promise<AdminProfileDTO> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  return toAdminProfile(user, effectiveLocale);
}

export interface UpdateAdminCredentialsParams {
  email?: string;
  currentPassword?: string;
  newPassword?: string;
  /** Admin panel language (M27 T27.10). A string sets it (must be enabled);
   * `null` clears it (follow the site preference / default). */
  panelLocale?: string | null;
}

/**
 * Recent-authentication wall for the credential fields (#804).
 *
 * A live step-up token is proof on its own — it is what the panel already mints
 * on login and refreshes at `POST /me/security/step-up`, so a legitimate admin
 * is not re-prompted seconds after signing in. Without one, the current password
 * is the proof.
 *
 * The two refusals are deliberately different answers. A `currentPassword` that
 * is wrong is a 400 naming that field, the same answer the password branch has
 * always given. NO proof at all is `StepUpRequiredError` (403 `STEP_UP_REQUIRED`)
 * — the client knows that code and knows to run the step-up flow, where a plain
 * 400 would send it to a password prompt it may not be able to satisfy (a 2FA
 * admin steps up with a code, not a password).
 */
async function assertRecentlyAuthenticated(
  user: UserRecord,
  currentPassword: string | undefined,
  stepUpVerified: boolean,
  request: ProofRequest,
): Promise<void> {
  if (stepUpVerified) {
    return;
  }
  if (currentPassword === undefined) {
    throw new StepUpRequiredError();
  }
  await assertCurrentPassword(user, currentPassword, request);
}

/**
 * The current password, counted and limited as the sign-in door counts it
 * (F-005): a wrong one is a failed attempt in the ledger and the lockout holds.
 */
async function assertCurrentPassword(
  user: UserRecord,
  currentPassword: string,
  request: ProofRequest,
): Promise<void> {
  const proof = proofFor(user, request);
  const refusal = () => new BadRequestError({ messageKey: "auth.current_password_incorrect" });
  await proof.assertNotLockedOut(refusal);
  if (!(await verifyPassword(user.passwordHash, currentPassword))) {
    throw await proof.failed("bad_password", "password", refusal);
  }
}

/**
 * Lets an admin change their own email and/or password and/or panel language.
 *
 * Changing the password requires proving the current one (defense against a
 * hijacked, still-open session silently locking out the real admin). Changing
 * the **email** requires the same recent proof (#804): it is the login identity,
 * so moving it is a takeover, not an edit — and one that cannot be undone by its
 * owner, who would then be signing in under an address the account no longer has.
 *
 * The two walls are not identical, on purpose. A step-up token stands in for the
 * password when the email moves, because the step-up flow is itself a
 * re-authentication. It does NOT stand in when the password is REPLACED: there
 * the current password is the thing being retired, and knowing it is the point.
 *
 * `panelLocale` stays free (a string must be an enabled locale, 422 otherwise;
 * `null` clears) — it is a preference, and putting a password prompt in front of
 * a language menu teaches people to type their password at prompts.
 *
 * Past the wall, the email is not written: it becomes the customer's pending
 * change (F-004), which tells the old address, sends the new one a link, and
 * moves the login only when that link is followed. An address that is taken
 * is a 409, after the wall, as before.
 */
export async function changeAdminCredentials(
  userId: string,
  params: UpdateAdminCredentialsParams,
  effectiveLocale: string,
  context: {
    /** Derived from the request's `step_up` cookie by the controller — never from
     * the body, which the caller controls. */
    stepUpVerified: boolean;
    /** The raw refresh token of the session making this request, so a password
     * change can end every OTHER session and not this one (#805). Absent means
     * no session is kept — see {@link revokeOtherSessions}. */
    currentSessionId?: string;
    /** Where the proof came from, for the sign-in ledger and its lockout. */
    request?: ProofRequest;
    /** Base URL of this API, for the confirmation link a new address is sent. */
    baseUrl: string;
  },
): Promise<AdminProfileDTO> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }

  const update: { passwordHash?: string; panelLocale?: string | null } = {};

  // F-004: the address is not written here. It becomes a pending change, and
  // moves only when the link sent to the new address is followed: the
  // customer's flow (`email-change.service`), so the old address is told and a
  // typo takes nothing over. The same address as now is no change at all, so a
  // panel that sends its whole form back is not refused for it.
  let newEmail: string | undefined;
  if (params.email !== undefined) {
    await assertRecentlyAuthenticated(
      user,
      params.currentPassword,
      context.stepUpVerified,
      context.request ?? {},
    );
    const email = normalise("email", params.email);
    // A taken address is still a 409 here, as #804 settled it: only a caller
    // past the wall above can see it. Said before any mail goes out.
    if (email && email !== user.email && (await findUserByEmail(email))) {
      throw new ConflictError({ messageKey: "account.email_in_use" });
    }
    if (email !== user.email) newEmail = params.email;
  }

  if (params.newPassword !== undefined) {
    await assertCurrentPassword(user, params.currentPassword ?? "", context.request ?? {});
    // Through the policy, not around it (M34 T34.4c): the length rule in the
    // request schema is a hint for the client, and this is the enforcement.
    update.passwordHash = await acceptPassword(params.newPassword, userId);
  }

  if (params.panelLocale !== undefined) {
    if (params.panelLocale !== null) {
      await assertEnabledLocale(params.panelLocale, "panelLocale");
    }
    update.panelLocale = params.panelLocale;
  }

  // Last of the checks and first of the writes: everything above can still
  // refuse, and a refused request must leave no pending change and send no mail.
  if (newEmail !== undefined) {
    await requestEmailChange({ userId, email: newEmail, baseUrl: context.baseUrl });
  }

  if (update.passwordHash === undefined && update.panelLocale === undefined) {
    // Nothing else to change: return the profile rather than issue an empty
    // UPDATE, read again when an email change was just recorded on it.
    return toAdminProfile(
      newEmail !== undefined ? ((await findUserById(userId)) ?? user) : user,
      effectiveLocale,
    );
  }

  const updated = await updateAdminCredentials(userId, update);

  if (update.passwordHash !== undefined) {
    await endOtherSessionsAfterPasswordChange(user, context.currentSessionId);
  }

  return toAdminProfile(updated, effectiveLocale);
}

/**
 * A password change ends the account's OTHER sessions (#805).
 *
 * Changing a password is what a person does when they believe somebody else has
 * their credentials. That is the whole scenario, and it was the one case where
 * the remedy left the attacker's session running — with no signal to the admin
 * that it had.
 *
 * Only the other sessions: an admin who signs themselves out by changing their
 * own password learns to avoid changing it. Without a current session
 * `revokeOtherSessions` ends them all, which is the safe direction.
 *
 * 🔴 This is immediate, not "within one access-token lifetime", and only because
 * #864 landed first: the access token carries its session's id and the shared
 * guard checks that the row is live, so revoking the row refuses its access
 * token on the very next request. Before #864 this same call would have left
 * every revoked session reading the account for up to fifteen minutes, and the
 * issue's suggestion of an `iat >= passwordChangedAt` floor would have been the
 * only way to close it. That floor is deliberately NOT added: it cannot tell the
 * acting session from the others, because the token that performed the change
 * was also issued before `passwordChangedAt`, so it would sign the admin out and
 * need the response to re-mint a pair to compensate. The row is the better
 * discriminator — it says WHICH session, not WHEN.
 *
 * The residual window is one access-token lifetime for a token minted before
 * #864 deployed, which carries no session id. It closes by itself and cannot
 * re-open.
 *
 * The notice goes to the address the account had when the request ARRIVED. A
 * single call may move the email and the password together, and telling the new
 * address would be telling whoever just took the account.
 */
async function endOtherSessionsAfterPasswordChange(
  user: UserRecord,
  currentSessionId: string | undefined,
): Promise<void> {
  const revoked = await revokeOtherSessions(user.id, currentSessionId);

  if (user.deletedAt) return;
  await notify(
    "account.password_changed",
    {
      firstName: firstNameOf(user),
      at: new Date().toISOString(),
      sessionsEnded: String(revoked),
    },
    { user: contactAddressOf(user), dedupeKey: `password-changed-${user.id}-${Date.now()}` },
  );
}
