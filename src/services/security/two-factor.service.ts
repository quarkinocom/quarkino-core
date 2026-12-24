import { firstNameOf } from "../user/addressee.js";
import { signInNameOf } from "../auth/sign-in-name.js";
import { assertFactorChangeProven } from "./factor-change.js";
import { proofFor, type ProofRequest } from "./proof-lockout.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import {
  bumpLastStep,
  clearTwoFactor,
  consumeRecoveryCode,
  countActiveRecoveryCodes,
  enableTwoFactor as enableTwoFactorRow,
  removeAllSecondFactors,
  replaceRecoveryCodes,
  setPendingSecret,
} from "../../repositories/security/two-factor.repository.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../../lib/security/totp.js";
import { generateRecoveryCodes, hashRecoveryCode } from "../../lib/security/recovery-codes.js";
import { verifyPassword } from "../../utils/password.js";
import { getTwoFactorIssuer } from "../settings/security-settings.js";
import { notify } from "../notifications/notify.js";
import { userRequiresSecondFactor } from "./two-factor-login.service.js";
import { countWebAuthnCredentialsForUser } from "../../repositories/security/webauthn.repository.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { assertOutranksEveryRoleOf } from "../authz/guards.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "../../utils/app-error.js";

/**
 * Self-service TOTP 2FA (M20 T20.6). Deliberately user-agnostic — an admin uses
 * it now, a customer can later — so it always works off the acting `userId`
 * alone. Secrets are encrypted at rest via the M10 secret-box; recovery codes
 * are only ever returned in plaintext at enable/regenerate and stored hashed.
 */

type UserRecord = NonNullable<Awaited<ReturnType<typeof findUserById>>>;

async function loadUser(userId: string): Promise<UserRecord> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  return user;
}

export interface TwoFactorSetupResult {
  otpauthUri: string;
  secret: string;
}

/**
 * Start enrolment: mint a fresh secret, stash it (encrypted) as the *pending*
 * secret — not yet active — and hand back the base32 + provisioning URI for the
 * user's authenticator app.
 */
export async function beginTwoFactorSetup(
  userId: string,
  stepUpVerified = false,
): Promise<TwoFactorSetupResult> {
  const user = await loadUser(userId);
  await assertFactorChangeProven(user, stepUpVerified);
  const secret = generateTotpSecret();
  await setPendingSecret(userId, encryptSecret(secret));
  const issuer = await getTwoFactorIssuer();
  return { secret, otpauthUri: otpauthUri({ secret, accountName: signInNameOf(user), issuer }) };
}

export interface TwoFactorEnableResult {
  recoveryCodes: string[];
}

/**
 * Finish enrolment: verify a code against the pending secret, promote it to the
 * active secret, generate the recovery-code set (returned once), and alert the
 * account owner. Rejects when there is no pending secret or the code is wrong —
 * 2FA stays off in both cases.
 */
export async function enableTwoFactor(
  userId: string,
  code: string,
  stepUpVerified = false,
): Promise<TwoFactorEnableResult> {
  const user = await loadUser(userId);
  // Enabling replaces the secret and every recovery code: asked here too, not
  // only at setup, because this is the write (F-006).
  await assertFactorChangeProven(user, stepUpVerified);
  if (!user.twoFactorPendingSecret) {
    throw new BadRequestError({ messageKey: "security.2fa_setup_first" });
  }

  const pendingSecret = decryptSecret(user.twoFactorPendingSecret);
  const verified = verifyTotp(pendingSecret, code);
  if (!verified.ok) {
    throw new BadRequestError({ messageKey: "security.2fa_code_invalid" });
  }

  await enableTwoFactorRow(userId, user.twoFactorPendingSecret, verified.step);
  const { plain, hashes } = generateRecoveryCodes();
  await replaceRecoveryCodes(userId, hashes);

  await notify(
    "auth.2fa_enabled",
    { at: new Date().toISOString() },
    { user: contactAddressOf(user) },
  );
  await recordAudit({
    actorId: userId,
    action: AuditAction.AccountTwoFactorEnable,
    targetType: "user",
    targetId: userId,
  });

  return { recoveryCodes: plain };
}

export interface TwoFactorStatusResult {
  /**
   * TOTP, and only TOTP. Its meaning is UNCHANGED (#857).
   *
   * 🔴 This field used to be the only answer here, and it was read as "is this
   * account protected" — which it is not, and was not, for an account holding a
   * passkey and no TOTP. `enabledAt` and `recoveryCodesRemaining` beside it are
   * TOTP facts, so widening `enabled` to mean "any second factor" would have
   * made all three incoherent together and changed a shipped field's meaning for
   * every existing reader.
   *
   * So it stays what it has always been and `hasSecondFactor` answers the other
   * question. Additive beats redefining — the owner's rule, and here it also
   * happens to produce the more honest object.
   */
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  /**
   * Whether the account is behind a second factor AT ALL — the question the
   * login flow actually asks.
   *
   * Resolved by `userRequiresSecondFactor`, the same call
   * `two-factor-login.service.ts` makes when it decides whether to challenge. It
   * is that call and not a copy of its rule, because a copy is what produced
   * #857: two functions, two meanings, and an account challenged at every
   * sign-in while the security screen said two-factor was off.
   */
  hasSecondFactor: boolean;
  /** The factor `enabled` cannot describe. */
  passkeys: { count: number };
}

/** Read-only status — never exposes the secret. */
export async function getTwoFactorStatus(userId: string): Promise<TwoFactorStatusResult> {
  const user = await loadUser(userId);
  const enabled = Boolean(user.twoFactorEnabledAt);
  return {
    enabled,
    enabledAt: user.twoFactorEnabledAt ? user.twoFactorEnabledAt.toISOString() : null,
    // The rows, whatever the factor: an account with a passkey only was given
    // codes at its first one, and a count of zero would urge it to make new ones
    // (F-574).
    recoveryCodesRemaining: await countActiveRecoveryCodes(userId),
    hasSecondFactor: await userRequiresSecondFactor(user),
    passkeys: { count: await countWebAuthnCredentialsForUser(userId) },
  };
}

/**
 * Whether this account is behind a second factor of any kind.
 *
 * The same question `userRequiresSecondFactor` answers for the login flow, asked
 * here so that this file and that one cannot disagree again — which is #857, and
 * #856 is what the disagreement cost when it reached the recovery path.
 */
async function hasAnySecondFactor(user: UserRecord): Promise<boolean> {
  return userRequiresSecondFactor(user);
}

export interface TwoFactorProofInput {
  password?: string;
  code: string;
}

/**
 * Proves possession before a sensitive 2FA change (regenerate / disable): a
 * valid current TOTP **or** an unused recovery code, plus the account password
 * when the account has one. Consumes the recovery code / advances the TOTP
 * replay step as a side effect of a successful check.
 */
async function assertSecondFactor(
  user: UserRecord,
  input: TwoFactorProofInput,
  request: ProofRequest,
): Promise<void> {
  // 🔴 A passkey-only account is a second-factor account (#856).
  //
  // This read `!user.twoFactorEnabledAt || !user.twoFactorSecret` and threw
  // `security.2fa_not_enabled`, so `regenerateRecoveryCodes` — the endpoint
  // whose whole job is handing out recovery codes — refused the one kind of
  // account that had none and most needed them. It was both wrong and the
  // opposite of helpful, which is the issue's phrasing and it is fair.
  //
  // `hasAnySecondFactor` is the same question the login flow asks. What follows
  // still proves possession; for an account with no TOTP the only proof it can
  // accept is an unused recovery code, which is exactly right — a passkey cannot
  // be presented on this path and the person holding one does not need to be.
  if (!(await hasAnySecondFactor(user))) {
    throw new BadRequestError({ messageKey: "security.2fa_not_enabled" });
  }

  // Password is required only when the account actually has one (customers who
  // sign in with OTP/Google may not).
  // Counted and limited as the sign-in door is (F-007): see `proof-lockout.ts`.
  // The lockout answers with the code refusal, the one a guesser is trying to
  // get past.
  const proof = proofFor(user, request);
  const codeRefused = () => new BadRequestError({ messageKey: "security.code_invalid" });
  await proof.assertNotLockedOut(codeRefused);

  if (user.passwordHash) {
    const ok = await verifyPassword(user.passwordHash, input.password ?? "");
    if (!ok) {
      throw await proof.failed(
        "bad_password",
        "password",
        () => new BadRequestError({ messageKey: "security.password_incorrect" }),
      );
    }
  }

  // TOTP only when the account has it. A passkey-only account skips straight to
  // the recovery code, which is the only thing it can type.
  if (user.twoFactorSecret) {
    const secret = decryptSecret(user.twoFactorSecret);
    const totp = verifyTotp(secret, input.code, { lastStep: user.twoFactorLastStep ?? undefined });
    if (totp.ok) {
      await bumpLastStep(user.id, totp.step);
      return;
    }
  }

  const consumed = await consumeRecoveryCode(user.id, hashRecoveryCode(input.code));
  if (!consumed) {
    throw await proof.failed("twofa_failed", "totp", codeRefused);
  }
}

/** Replace the recovery-code set (after proving a second factor). Returns the new codes once. */
export async function regenerateRecoveryCodes(
  userId: string,
  input: TwoFactorProofInput,
  request: ProofRequest = {},
): Promise<TwoFactorEnableResult> {
  const user = await loadUser(userId);
  await assertSecondFactor(user, input, request);

  const { plain, hashes } = generateRecoveryCodes();
  await replaceRecoveryCodes(userId, hashes);
  await recordAudit({
    actorId: userId,
    action: AuditAction.AccountTwoFactorRecoveryRegenerate,
    targetType: "user",
    targetId: userId,
  });
  return { recoveryCodes: plain };
}

/** Fully turn off 2FA (after proving a second factor) and alert the account owner. */
export async function disableTwoFactor(
  userId: string,
  input: TwoFactorProofInput,
  request: ProofRequest = {},
): Promise<void> {
  const user = await loadUser(userId);
  await assertSecondFactor(user, input, request);

  // F-008: the recovery codes stay while a passkey still demands a second
  // step. They are a passkey-only account's only way back (#856), and deleting
  // them with the authenticator left an account one lost phone from gone.
  await clearTwoFactor(userId, {
    keepRecoveryCodes: (await countWebAuthnCredentialsForUser(userId)) > 0,
  });
  await notify(
    "auth.2fa_disabled",
    { at: new Date().toISOString() },
    { user: contactAddressOf(user) },
  );
  await recordAudit({
    actorId: userId,
    action: AuditAction.AccountTwoFactorDisable,
    targetType: "user",
    targetId: userId,
  });
}

export interface SecondFactorRemoval {
  authenticator: boolean;
  passkeys: number;
  codes: number;
}

/**
 * An operator removes a person's lost second step (F-277).
 *
 * The owner's own "disable" needs a code they no longer have, so for somebody
 * who lost the phone and the codes together nothing led back in. This is the
 * way, and it is the account-recovery power: whoever holds it vouches that the
 * caller is who they say they are, so it is `second_factor_reset:manage`, a
 * fresh step-up, and the rank rule every act on another operator's account
 * takes. Never one's own account: that would be a way past the proof the
 * owner's own route asks for.
 *
 * Everything goes at once, the authenticator, the passkeys and the recovery
 * codes: a half-removed second step is a lockout that looks like a fix. The
 * person is told by notification, to the address that is theirs, and the
 * customer-visible activity feed carries the audit row. Asked for an account
 * that has none, nothing is written and nobody is told.
 */
export async function removeSecondFactorForAdmin(
  userId: string,
  actorId: string,
  reach: OrgReach,
): Promise<{ user: { id: string }; removed: SecondFactorRemoval; changed: boolean }> {
  // Recovering an account is the instance's to vouch for: an operator acting for
  // one company is refused whatever their role holds, as on a tax zone.
  assertSpeaksForTheInstance(reach, "security.second_factor_is_the_instances");
  if (userId === actorId) {
    throw new ForbiddenError({ messageKey: "security.second_factor_not_your_own" });
  }
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  await assertOutranksEveryRoleOf(userId, actorId);

  const removed = await removeAllSecondFactors(userId);
  const changed = removed.authenticator || removed.passkeys > 0 || removed.codes > 0;
  if (changed) {
    await recordAudit({
      actorId,
      action: AuditAction.UserSecondFactorRemove,
      targetType: "user",
      targetId: userId,
      metadata: { ...removed },
    });
    await notify(
      "account.second_factor_removed_by_support",
      { firstName: firstNameOf(user), at: new Date().toISOString() },
      { user: contactAddressOf(user) },
    );
  }
  return { user: { id: userId }, removed, changed };
}
