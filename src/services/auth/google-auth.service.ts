import { firstNameOf } from "../user/addressee.js";
import { acceptancesForRegistration, type AcceptedDocument } from "../documents/terms.service.js";
import { registrationOpen } from "../settings/auth-settings.js";
import { assertDoorMayCreateBy } from "./required-identifiers.js";
import { signInNameOf } from "./sign-in-name.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyInstance } from "fastify";
import {
  verifyGoogleIdToken,
  type GoogleIdentityPayload,
} from "../../lib/google/verify-id-token.js";
import { provisionAccount } from "./account-points.js";
import {
  createUser,
  findUserByEmail,
  findUserById,
  recordGoogleLogin,
} from "../../repositories/user/user.repository.js";
import { ConflictError, ForbiddenError, UnauthorizedError } from "../../utils/app-error.js";
import { GOOGLE_IDENTITY_PROVIDER, googleProfile } from "../identity/google.js";
import { findByIdentity, linkIdentity, signInByIdentity } from "../identity/identity.service.js";
import { accountMaySignIn } from "./sign-in-gate.js";
import {
  mintTwoFactorChallenge,
  userRequiresSecondFactor,
} from "../security/two-factor-login.service.js";
import { isTrustedDevice } from "../security/trusted-device.service.js";
import { recordAttempt } from "../security/login-attempt.service.js";
import { issueTokenPair } from "./token.service.js";
import type { IssuedTokenPair, TokenMeta } from "./token.service.js";
import { notify } from "../notifications/notify.js";
import { linkVerifiedAddressHistory } from "../notifications/history-linking.js";
import { toAuthenticatedUser } from "../../utils/user-view.js";
import type { AuthenticatedUser } from "../../models/auth/auth.types.js";

type UserRecord = NonNullable<Awaited<ReturnType<typeof findUserByEmail>>>;

export interface GoogleLoginParams {
  idToken: string;
  ipAddress?: string;
  userAgent?: string;
  /** The browser's `trusted_device` cookie, which skips only the SECOND step. */
  trustedDeviceToken?: string;
  /** The request's negotiated locale — captured as `preferredLocale` for a
   * brand-new Google user (M27 T27.10). Ignored for an existing account. */
  signupLocale?: string;
  /** What a FIRST sign-in accepts (#1377). Ignored for an existing account. */
  acceptedDocuments?: readonly AcceptedDocument[];
  /** What the client called its device (`X-Device-Id`), kept with an acceptance. */
  deviceId?: string;
}

export interface GoogleLoginResult {
  user: AuthenticatedUser;
  tokens: IssuedTokenPair;
  isNewUser: boolean;
}

/**
 * The second-factor fork, identical in shape to the one `/auth/otp/verify`
 * returns (#834).
 *
 * `authResultSchema` in `auth.routes.ts` already spreads
 * `...twoFactorChallengeProps`, so this shape was declared on this route from
 * the day it was written and simply never produced.
 */
export interface GoogleTwoFactorRequired {
  twoFactorRequired: true;
  challengeToken: string;
}

/** The one answer this door gives a credential it will not sign in. */
const refused = () =>
  new UnauthorizedError({ messageKey: "auth.invalid_or_expired_google_credential" });

/**
 * Resolves which User a verified Google credential belongs to, creating
 * either the identity link, the User, or both as needed:
 *
 *  - Google account already linked here before -> reuse that User.
 *  - First time this Google account is seen, but the email matches a User
 *    created through the OTP flow -> link to that existing User instead of
 *    creating a duplicate (this is the whole point of matching by email).
 *  - Neither exists -> create both.
 *
 * ## The link is an outside identity (M81 T81.22)
 *
 * Finding, linking and refusing go through the identity service every other
 * provider's module goes through, under the provider `google` and the subject
 * Google gives (`sub`): one table answers "which account is this outside
 * person", and unlinking and merging are written once. This door is entitled
 * to give the service its word for the subject because it has done what the
 * service asks of a module first: `verifyGoogleIdToken` checked Google's
 * signature and the audience, and `sub` is read from that verified token and
 * from nowhere else (`test/unit/identity-sign-in-importers.test.ts`).
 *
 * What stays the door's own is the SECOND case above. The identity contract
 * never finds an account by an address a provider reports, and says why;
 * Google's is the one address this instance has always taken on a provider's
 * word, because the token carries `email_verified` and the door refuses one
 * that does not. So the account is found or made here, by email, as before,
 * and then linked through the service. Whether that stays is the owner's.
 *
 * The service's refusals are answered as this door has always answered a
 * credential it will not accept, 401 with the one key, so that neither a
 * deactivated account nor an account that already has another Google link is
 * told apart from a token that did not verify.
 */
async function resolveUserForGoogleLogin(
  googlePayload: GoogleIdentityPayload,
  email: string,
  params: GoogleLoginParams,
  logger: FastifyInstance["log"],
): Promise<{ user: UserRecord; isNewUser: boolean }> {
  const ref = { provider: GOOGLE_IDENTITY_PROVIDER.key, subject: googlePayload.sub };
  const profile = googleProfile(googlePayload);

  if (await findByIdentity(ref)) {
    let userId: string;
    try {
      // Refuses a deactivated account, and refreshes what Google says of the
      // person (its address and picture change over time) for one that may.
      ({ userId } = await signInByIdentity(ref, { profile, logger }));
    } catch (err) {
      if (err instanceof ForbiddenError) throw refused();
      throw err;
    }
    const user = await findUserById(userId);
    if (!user) throw refused();
    return { user, isNewUser: false };
  }

  let user = await findUserByEmail(email);
  const isNewUser = !user;
  if (!user) {
    // Google vouches for an email address and nothing else (M80 T80.16).
    await assertDoorMayCreateBy("email");
    // F-019: and a first sign-in makes an account only where the instance lets
    // one be made, as the code door asks. Refused in the shape every other
    // refusal on this door has, so a closed registration does not tell a
    // caller which addresses have accounts.
    if (!(await registrationOpen())) throw refused();
    // A new account owes the documents required at registration (#1377). An
    // account found by its address above is an existing one and is never
    // asked here; the guard is what asks it. The ID token stays good for its
    // hour, so the person refused here signs in again with what is owed.
    const acceptances = await acceptancesForRegistration(params.acceptedDocuments, {
      ipAddress: params.ipAddress,
      deviceId: params.deviceId,
    });
    try {
      user = await createUser(email, acceptances, params.signupLocale);
    } catch (err) {
      // Same race-condition guard used in auth.service.ts: two simultaneous
      // first-time logins for the same brand-new email can't both win the
      // create() — the loser just re-reads the row the winner created.
      user = await findUserByEmail(email);
      if (!user) {
        throw err;
      }
    }
  }

  try {
    // A double-submitted Google popup is not an error: linking the identity
    // the account already has refreshes it and returns.
    await linkIdentity(user.id, ref, { profile, logger, newAccount: isNewUser });
  } catch (err) {
    // 403: the account the address names may not sign in. 409: it already has
    // another Google account linked, or this one was linked elsewhere in the
    // same moment. Neither is signed in, and neither is told which it was.
    if (err instanceof ForbiddenError || err instanceof ConflictError) throw refused();
    throw err;
  }

  return { user, isNewUser };
}

/**
 * A `LoginAttempt` row for the Google door (#834).
 *
 * Without it a Google sign-in is invisible to the soft lockout and absent from
 * the customer's own security-activity feed — so the feed says "you last signed
 * in three weeks ago" to somebody who signs in daily through Google, which is
 * worse than no feed because it is read as reassurance.
 *
 * 🔴 `assessSignIn` is deliberately NOT called here, and that is a decision
 * rather than an omission carried forward. #834 lists it alongside this row as
 * "the same omission, decide together". It is not the same: the risk assessment
 * exists on the PASSWORD door only, and `/auth/otp/verify` has never had it
 * either. Adding it to Google alone would remove the asymmetry this issue is
 * about and create a new one between the two passwordless doors in the same
 * commit. Risk assessment on the passwordless doors is one decision for both of
 * them, and it is filed rather than smuggled in here.
 */
async function recordGoogleAttempt(
  fastify: FastifyInstance,
  user: { id: string; email: string | null; phone: string | null },
  params: GoogleLoginParams,
  success: boolean,
  failureReason: string | null,
): Promise<void> {
  await recordAttempt(
    {
      email: signInNameOf(user),
      userId: user.id,
      success,
      failureReason,
      method: "google",
      context: "customer",
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    },
    fastify.log,
  );
}

export async function loginWithGoogle(
  fastify: FastifyInstance,
  params: GoogleLoginParams,
): Promise<GoogleLoginResult | GoogleTwoFactorRequired> {
  const googlePayload = await verifyGoogleIdToken(params.idToken);
  const email = googlePayload.email.trim().toLowerCase();

  const { user, isNewUser } = await resolveUserForGoogleLogin(
    googlePayload,
    email,
    params,
    fastify.log,
  );

  // 🔴 The same rule the other two doors ask, before anything is written
  // (#835). Ordered before `recordGoogleLogin` rather than after it: that call
  // stamps `emailVerifiedAt` and names on the row, and a refused sign-in has no
  // business editing the account it just refused.
  //
  // The refusal reuses `auth.invalid_or_expired_google_credential`, which is what
  // `verifyGoogleIdToken` throws for a token that does not verify at all — so a
  // banned account and a bad token are one answer. A new message key here would
  // have been an oracle for which accounts are disabled, reachable by anyone who
  // can mint a Google token for an address.
  if (!accountMaySignIn(user, "customer")) throw refused();

  // Google vouched for the address (`verifyGoogleIdToken` refuses an unverified
  // one): whatever a guest left under it is now this account's (F-263).
  await linkVerifiedAddressHistory(user.id, email);

  // 🔴 The second factor, composed here because every other first factor
  // composes it (#834). `/auth/otp/verify` and `/auth/password` both call
  // `userRequiresSecondFactor` and hand back a challenge; this door went from
  // `verifyGoogleIdToken` straight to `issueTokenPair`.
  //
  // A second factor exists to survive compromise of the first one. Anybody who
  // took over the customer's Google account walked past it, so the account was
  // only as protected as its weakest enabled method — and `google` is on by
  // default. The OTP and password doors both held; this one did not.
  //
  // `isTrustedDevice` is honoured exactly as `verifyOtpAndLogin` does it: a
  // remembered browser skips the second step and nothing else.
  if (await userRequiresSecondFactor(user)) {
    const trusted = await isTrustedDevice(user.id, params.trustedDeviceToken);
    if (!trusted) {
      await recordGoogleAttempt(fastify, user, params, false, "twofa_required");
      return {
        twoFactorRequired: true,
        challengeToken: mintTwoFactorChallenge(fastify, user.id, "customer"),
      };
    }
  }

  await recordGoogleAttempt(fastify, user, params, true, null);

  const updatedUser = await recordGoogleLogin(user.id, {
    markEmailVerified: !user.emailVerifiedAt,
    firstName: !user.firstName && googlePayload.givenName ? googlePayload.givenName : undefined,
    lastName: !user.lastName && googlePayload.familyName ? googlePayload.familyName : undefined,
  });

  // Provision a first-time Google sign-up as the OTP door does: commerce's
  // wallets (M29 T29.17), through the kernel's point (M76 T76.2).
  if (isNewUser) await provisionAccount({ userId: user.id, logger: fastify.log });

  const meta: TokenMeta = { ipAddress: params.ipAddress, userAgent: params.userAgent };
  const tokens = await issueTokenPair(fastify, updatedUser.id, meta);

  if (isNewUser) {
    await notify(
      "account.welcome",
      { firstName: firstNameOf(updatedUser) },
      {
        user: contactAddressOf(updatedUser),
        dedupeKey: `welcome-${updatedUser.id}`,
        locale: params.signupLocale,
      },
    );
  }

  return { user: toAuthenticatedUser(updatedUser), tokens, isNewUser };
}
