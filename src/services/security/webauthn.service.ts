import { createHash, randomUUID } from "node:crypto";
import { spendChallenge } from "./challenge-spend.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { signInNameOf } from "../auth/sign-in-name.js";
import { assertFactorChangeProven } from "./factor-change.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyInstance } from "fastify";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { findUserById } from "../../repositories/user/user.repository.js";
import {
  countWebAuthnCredentialsForUser,
  createWebAuthnCredential,
  deleteWebAuthnCredentialForUser,
  findWebAuthnCredentialById,
  listWebAuthnCredentialsForUser,
  updateWebAuthnCredentialCounter,
} from "../../repositories/security/webauthn.repository.js";
import { getWebauthnConfig } from "../settings/security-settings.js";
import { generateRecoveryCodes } from "../../lib/security/recovery-codes.js";
import {
  countActiveRecoveryCodes,
  replaceRecoveryCodes,
} from "../../repositories/security/two-factor.repository.js";
import { BadRequestError, NotFoundError, UnauthorizedError } from "../../utils/app-error.js";

/**
 * WebAuthn / passkey second factor (M20 T20.9), a thin wrapper over
 * `@simplewebauthn/server` (pinned) — the CBOR/COSE/attestation crypto can't be
 * hand-rolled safely. Only public material is stored (public key + counter); the
 * private key never leaves the authenticator. The per-ceremony challenge is held
 * statelessly in a short-lived purpose-scoped JWT (rejected as a session by the
 * auth guards), and RP-ID/origin come from Settings for the white-label domain.
 */

const CHALLENGE_TTL = "5m";
const CHALLENGE_TTL_SECONDS = 300;

function parseTransports(value: string | null): string[] | undefined {
  if (!value) return undefined;
  const list = value.split(",").filter(Boolean);
  return list.length ? list : undefined;
}

export interface WebAuthnCredentialDTO {
  id: string;
  label: string | null;
  transports: string[] | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listWebAuthnCredentials(userId: string): Promise<WebAuthnCredentialDTO[]> {
  const rows = await listWebAuthnCredentialsForUser(userId);
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    transports: parseTransports(row.transports) ?? null,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  }));
}

/** Whether the user has at least one passkey (a WebAuthn second factor). */
export function userHasWebAuthn(userId: string): Promise<boolean> {
  return countWebAuthnCredentialsForUser(userId).then((n) => n > 0);
}

/**
 * What finishing a passkey enrolment answers with: the credential, plus the
 * recovery codes when this passkey has just become the account's only way in
 * (#856).
 *
 * 🔴 The codes sit BESIDE the credential's own fields rather than nesting it
 * under a `credential` key, and the difference matters. Nesting reads better and
 * is a breaking change — every client reading `id` at the top level would get
 * `undefined` — while this is a `response-property-added` and nothing else.
 *
 * It was nested in the first draft, and typecheck passed: `reply.send()` is
 * loosely typed, so nothing objected, and the route's response schema would have
 * silently STRIPPED the new shape down to an empty object at runtime. A service
 * return type is not the contract; the schema on the route is.
 */
export type WebAuthnRegistrationResult = WebAuthnCredentialDTO & {
  /** Shown once, at the moment the account first depends on this passkey. */
  recoveryCodes?: string[];
};

export interface RegistrationOptionsResult {
  options: PublicKeyCredentialCreationOptionsJSON;
  token: string;
}

/** Step 1 of enrolment — issue creation options + a challenge-bearing token. */
export async function beginWebAuthnRegistration(
  fastify: FastifyInstance,
  userId: string,
  stepUpVerified = false,
): Promise<RegistrationOptionsResult> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  // F-009: a passkey added to an account that already has a second factor is a
  // new way past it. The challenge minted here is what the finish step checks,
  // so asking here closes both.
  await assertFactorChangeProven(user, stepUpVerified);
  const config = await getWebauthnConfig();
  const existing = await listWebAuthnCredentialsForUser(userId);

  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpID,
    userName: signInNameOf(user),
    userID: new TextEncoder().encode(userId),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({
      id: c.credentialId,
      transports: parseTransports(c.transports) as never,
    })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });

  const token = fastify.jwt.sign(
    { userId, purpose: "webauthn-reg", challenge: options.challenge },
    { expiresIn: CHALLENGE_TTL },
  );
  return { options, token };
}

/** Step 2 of enrolment — verify the attestation and store the credential. */
export async function finishWebAuthnRegistration(
  fastify: FastifyInstance,
  userId: string,
  token: string,
  response: RegistrationResponseJSON,
  label?: string,
): Promise<WebAuthnRegistrationResult> {
  let payload: { userId?: string; purpose?: string; challenge?: string };
  try {
    payload = fastify.jwt.verify(token);
  } catch {
    throw new BadRequestError({ messageKey: "security.webauthn_challenge_expired" });
  }
  if (payload.purpose !== "webauthn-reg" || payload.userId !== userId || !payload.challenge) {
    throw new BadRequestError({ messageKey: "security.webauthn_challenge_invalid" });
  }

  const config = await getWebauthnConfig();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: payload.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: false,
    });
  } catch {
    // The library throws, rather than answering false, for a wrong origin or
    // challenge, and a malformed attestation: that is the same refusal as a
    // verification that said no (F-272), not a server error.
    throw new BadRequestError({ messageKey: "security.webauthn_verify_failed" });
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new BadRequestError({ messageKey: "security.webauthn_verify_failed" });
  }

  // The token is spent here, after the attestation verified (a typo or a
  // cancelled prompt does not burn it) and before the credential is written
  // (F-273). It carries no `jti`, so the claim is on the token's own digest.
  if (
    !(await spendChallenge(
      `webauthn-reg:${createHash("sha256").update(token).digest("hex")}`,
      CHALLENGE_TTL_SECONDS,
    ))
  ) {
    throw new BadRequestError({ messageKey: "security.webauthn_challenge_used" });
  }

  const { credential } = verification.registrationInfo;
  let stored;
  try {
    stored = await createWebAuthnCredential({
      userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64"),
      counter: BigInt(credential.counter),
      transports: credential.transports?.join(",") ?? null,
      label: label?.trim() || null,
    });
  } catch (error) {
    // Where the claim above could not be made (it fails open with no Redis),
    // the unique index on the credential id is still the net.
    if (isUniqueViolation(error)) {
      throw new BadRequestError({ messageKey: "security.webauthn_challenge_used" });
    }
    throw error;
  }

  const recoveryCodes = await issueRecoveryCodesIfUnrecoverable(userId);
  await announcePasskeyChange(userId, "added", stored.id);
  return {
    id: stored.id,
    label: stored.label,
    transports: parseTransports(stored.transports) ?? null,
    createdAt: stored.createdAt.toISOString(),
    lastUsedAt: null,
    ...(recoveryCodes ? { recoveryCodes } : {}),
  };
}

/**
 * Recovery codes for an account whose ONLY way in is now this passkey (#856).
 *
 * `userRequiresSecondFactor` returns true for an account with any passkey, so
 * enrolling one while TOTP is off means the first factor stops signing the
 * person in. Before this, every door then shut behind them:
 *
 *  - the emailed code still worked and was worthless on its own;
 *  - `completeTwoFactorLogin`'s code branch was guarded by `user.twoFactorSecret
 *    &&`, so a recovery code could not even be attempted;
 *  - `replaceRecoveryCodes` was called only from the two TOTP enrolment paths,
 *    so there were none to attempt;
 *  - `regenerateRecoveryCodes` refused with `security.2fa_not_enabled` — the
 *    endpoint that exists to hand out recovery codes refusing the one account
 *    that most needed them;
 *  - and removing the passkey needs a session they cannot get.
 *
 * One lost or reset phone and the account was gone, with no self-service route
 * back and no server-side one short of a database edit. It lands hardest on the
 * people who enrolled the STRONGER factor, which the product would advise.
 *
 * Returned **once**, at the moment the dependency is created, which is the only
 * moment the person can be told what they now depend on.
 *
 * 🔴 Not when the account already has a second step with its codes. An account
 * that enrolled TOTP first has ten codes, and one that holds another passkey
 * has the set it printed at that one: a second set would silently invalidate
 * it — replacing a recovery path is not the same as creating one. Codes with no
 * second step behind them (F-274) are stale, and are replaced.
 */
export async function issueRecoveryCodesIfUnrecoverable(
  userId: string,
): Promise<string[] | undefined> {
  const user = await findUserById(userId);
  if (user?.twoFactorSecret && user.twoFactorEnabledAt) return undefined;
  // Codes still in use are kept only while there is a second step they stand
  // behind: another passkey than the one just written. With this the only one,
  // the unused codes are the leftovers of keys removed long ago, the person
  // may not have the paper, and a new set is issued (F-274).
  const otherPasskeys = (await listWebAuthnCredentialsForUser(userId)).length - 1;
  if (otherPasskeys > 0 && (await countActiveRecoveryCodes(userId)) > 0) return undefined;

  const { plain, hashes } = generateRecoveryCodes();
  await replaceRecoveryCodes(userId, hashes);
  return plain;
}

/**
 * Delete one of the user's own passkeys; 404 if the id isn't theirs.
 *
 * F-009: a passkey is a second factor, so removing one is proven by a step-up
 * (an account with a passkey always has a second factor), written to the audit
 * log and told to the owner, as turning off the authenticator is.
 */
export async function deleteWebAuthnCredential(
  userId: string,
  id: string,
  stepUpVerified = false,
): Promise<void> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  await assertFactorChangeProven(user, stepUpVerified);
  const { count } = await deleteWebAuthnCredentialForUser(id, userId);
  if (count === 0) {
    throw new NotFoundError({ messageKey: "security.webauthn_credential_not_found" });
  }
  await announcePasskeyChange(userId, "removed", id);
}

/** The audit row and the owner's notice for a passkey added or removed (F-009). */
async function announcePasskeyChange(
  userId: string,
  change: "added" | "removed",
  credentialId: string,
): Promise<void> {
  const user = await findUserById(userId);
  await recordAudit({
    actorId: userId,
    action: change === "added" ? AuditAction.AccountPasskeyAdd : AuditAction.AccountPasskeyRemove,
    targetType: "user",
    targetId: userId,
    metadata: { credentialId },
  });
  if (user) {
    await notify(
      change === "added" ? "auth.passkey_added" : "auth.passkey_removed",
      { at: new Date().toISOString() },
      { user: contactAddressOf(user) },
    );
  }
}

export interface AuthenticationOptionsResult {
  options: PublicKeyCredentialRequestOptionsJSON;
  token: string;
}

/**
 * Login step — issue assertion options for a user's passkeys plus a
 * challenge-bearing token. `userId` comes from the already-verified 2FA
 * challenge (see the login flow).
 */
export async function beginWebAuthnAuthentication(
  fastify: FastifyInstance,
  userId: string,
): Promise<AuthenticationOptionsResult> {
  const credentials = await listWebAuthnCredentialsForUser(userId);
  if (credentials.length === 0) {
    throw new BadRequestError({ messageKey: "security.webauthn_no_passkeys" });
  }
  const config = await getWebauthnConfig();
  const options = await generateAuthenticationOptions({
    rpID: config.rpID,
    userVerification: "preferred",
    allowCredentials: credentials.map((c) => ({
      id: c.credentialId,
      transports: parseTransports(c.transports) as never,
    })),
  });

  const token = fastify.jwt.sign(
    { userId, purpose: "webauthn-auth", challenge: options.challenge, jti: randomUUID() },
    { expiresIn: CHALLENGE_TTL },
  );
  return { options, token };
}

export interface VerifyAssertionParams {
  authToken: string;
  response: AuthenticationResponseJSON;
  expectedUserId: string;
}

/**
 * Verify a login assertion: matches the presented credential to the user,
 * checks the signature + RP-ID/origin, and enforces clone detection (a counter
 * that fails to advance is rejected). On success the counter is advanced.
 * Throws (generic) on any failure; the caller maps it to a 401.
 */
export async function verifyWebAuthnAssertion(
  fastify: FastifyInstance,
  params: VerifyAssertionParams,
): Promise<void> {
  const invalid = new UnauthorizedError({ messageKey: "security.webauthn_verification_failed" });

  let payload: { userId?: string; purpose?: string; challenge?: string; jti?: string };
  try {
    payload = fastify.jwt.verify(params.authToken);
  } catch {
    throw invalid;
  }
  if (
    payload.purpose !== "webauthn-auth" ||
    !payload.challenge ||
    payload.userId !== params.expectedUserId
  ) {
    throw invalid;
  }

  const credential = await findWebAuthnCredentialById(params.response.id);
  if (!credential || credential.userId !== params.expectedUserId) {
    throw invalid;
  }

  const config = await getWebauthnConfig();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: payload.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: false,
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array(Buffer.from(credential.publicKey, "base64")),
        counter: Number(credential.counter),
        transports: parseTransports(credential.transports),
      },
    });
  } catch {
    throw invalid;
  }

  if (!verification.verified) {
    throw invalid;
  }

  // Clone detection: a non-zero counter that doesn't advance means two copies of
  // the credential exist. (Authenticators that always report 0 opt out.)
  const newCounter = BigInt(verification.authenticationInfo.newCounter);
  if (newCounter !== 0n && newCounter <= credential.counter) {
    throw invalid;
  }
  // The assertion's challenge is spent once, as a login challenge is (#838): an
  // authenticator that does not count (counter 0) cannot be caught by the
  // clone check above, and its assertion would otherwise be good for the
  // whole life of the token.
  if (payload.jti && !(await spendChallenge(payload.jti, CHALLENGE_TTL_SECONDS))) {
    throw invalid;
  }
  await updateWebAuthnCredentialCounter(credential.id, newCounter);
}
