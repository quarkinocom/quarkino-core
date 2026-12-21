import { acceptancesForRegistration, type AcceptedDocument } from "../documents/terms.service.js";
import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  createIdentity,
  findIdentity,
  findIdentityOfUser,
  listIdentitiesOfUser,
  stampIdentityReachability,
  touchIdentity,
  unlinkIdentityIfNotLast,
} from "../../repositories/identity/external-identity.repository.js";
import {
  attachVerifiedPhoneToUser,
  createUserFromIdentity,
  findUserById,
  findUserByPhone,
} from "../../repositories/user/user.repository.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { provisionAccount } from "../auth/account-points.js";
import { readOtpIdentifier } from "../auth/otp.service.js";
import { accountMaySignIn } from "../auth/sign-in-gate.js";
import {
  accountMergeMode,
  enabledIdentifiers,
  enabledMethods,
  identityProvidersCreatingAccounts,
  otpPolicy,
  registrationOpen,
} from "../settings/auth-settings.js";
import { absorbAccounts } from "../account/merge/absorb.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { userRequiresSecondFactor } from "../security/two-factor-login.service.js";
import type { IdentityProvider } from "./define.js";
import { declaredIdentityProvider, identityProviderSwitchedOn } from "./registry.js";

/**
 * Outside identities (M81 T81.11, D81.9): a person as another system knows
 * them, and an account that starts from that.
 *
 * ## What this trusts, and what it never does
 *
 * 🔒 Every function here takes the caller's word that `(provider, subject)` is
 * who it is talking to. The caller is a module that has **itself** verified
 * that: a provider's signed callback, a webhook's secret. Nothing here can
 * check it, so nothing here is reachable from an HTTP route of the core
 * (`test/unit/identity-sign-in-importers.test.ts` lists who imports `signIn`),
 * bar one that is held to the same: the Google door (M81 T81.22), which
 * verifies Google's signature on a token and names the subject in it.
 *
 * An identity is matched by `(provider, subject)` and by nothing else. What a
 * provider says of a person (a name, a handle, an address, a number) is kept
 * as `profile` and never used to find an account: a handle changes hands, and
 * an address a provider merely reports is how one person is signed in to
 * another's account. OpenID Connect says the same of its own claims (Core
 * 1.0 §5.7: only `sub` with `iss` identifies an end-user), and the study of
 * pre-hijacked accounts (Sudhodanan and Paverd, 2022) is the catalogue of what
 * follows from matching on an unproved identifier. Two accounts become one
 * only through T81.12, which asks.
 */

export interface IdentityRef {
  readonly provider: string;
  readonly subject: string;
}

export interface IdentityProfileInput {
  /** What the provider said of the person: a display name, a handle. A small JSON object. */
  profile?: Record<string, unknown>;
}

const SUBJECT_MAX = 255;
/** A profile is a display name and a handle, not a document. */
const PROFILE_MAX_BYTES = 4096;

const isControlCharacter = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
};

const invalidReference = () => new BadRequestError({ messageKey: "identity.invalid_reference" });

/** The provider composed and switched on here, or the refusal. */
async function requireProvider(key: unknown): Promise<IdentityProvider> {
  const provider = typeof key === "string" ? declaredIdentityProvider(key) : undefined;
  if (!provider || !(await identityProviderSwitchedOn(provider))) {
    throw new BadRequestError({
      messageKey: "identity.unknown_provider",
      params: { provider: String(key) },
    });
  }
  return provider;
}

/**
 * A subject as it is stored: the provider's id, as text, exactly. Not trimmed
 * and not lower-cased: an id is the provider's to define, and two ids that
 * differ in case may be two people there.
 */
function readSubject(subject: unknown): string {
  if (typeof subject !== "string" || subject === "" || subject.length > SUBJECT_MAX) {
    throw invalidReference();
  }
  // No space around it and no control character in it: an id that came out of
  // a parser that way is a parsing mistake, and it would name nobody twice.
  if (subject !== subject.trim() || [...subject].some(isControlCharacter)) {
    throw invalidReference();
  }
  return subject;
}

function readProfile(profile: unknown): Prisma.InputJsonValue | undefined {
  if (profile === undefined) return undefined;
  if (profile === null || typeof profile !== "object" || Array.isArray(profile)) {
    throw invalidReference();
  }
  let json: string;
  try {
    json = JSON.stringify(profile);
  } catch {
    throw invalidReference();
  }
  if (Buffer.byteLength(json, "utf8") > PROFILE_MAX_BYTES) throw invalidReference();
  return JSON.parse(json) as Prisma.InputJsonValue;
}

/** The account an identity names, or null. Says nothing of whether it may be used. */
export async function findByIdentity(ref: IdentityRef): Promise<{ userId: string } | null> {
  await requireProvider(ref.provider);
  const identity = await findIdentity({
    provider: ref.provider,
    subject: readSubject(ref.subject),
  });
  return identity ? { userId: identity.userId } : null;
}

export interface IdentitySignInOptions extends IdentityProfileInput {
  /** The language of a brand-new account. Ignored for an existing one. */
  locale?: string;
  /**
   * The documents the person accepted, read for a NEW subject only (#1377):
   * where a document is required at registration, the module shows it in its
   * own way (a bot's message with a button) and passes what was accepted.
   * Ignored for a known subject.
   */
  acceptedDocuments?: readonly AcceptedDocument[];
  logger?: FastifyBaseLogger;
}

/**
 * Find the account an identity names, or make one where the provider may.
 *
 * - A known subject answers its account, whether or not the provider makes
 *   accounts here: closing the list stops new people, not the ones who came
 *   while it was open.
 * - A deactivated or deleted account is refused with
 *   `identity.account_disabled`. A module that serves people outside an HTTP
 *   session has no `authenticate` hook to refuse them; this is its check, and
 *   it is asked at every message, not once.
 * - A new subject makes an account only where the provider says it can
 *   (`createsAccounts`) AND an operator listed it AND the instance takes new
 *   accounts at all (`auth_registration_open`, the M81 review's Q1). The
 *   account has no email and no phone: its profile reports what the instance
 *   requires as `missingIdentifiers`, as an account made by a code does.
 */
export async function signInByIdentity(
  ref: IdentityRef,
  options: IdentitySignInOptions = {},
): Promise<{ userId: string; isNewUser: boolean }> {
  const provider = await requireProvider(ref.provider);
  const key = { provider: provider.key, subject: readSubject(ref.subject) };
  const profile = readProfile(options.profile);

  const known = await findIdentity(key);
  if (known) return answerKnown(known, profile);

  if (
    !provider.createsAccounts ||
    !(await identityProvidersCreatingAccounts()).includes(provider.key)
  ) {
    throw new ForbiddenError({ messageKey: "identity.account_creation_closed" });
  }
  // 🔒 The operator's list says WHICH doors make accounts; this says whether
  // any door does (the M81 review's Q1, the owner's answer). An instance that
  // closed registration is closed to a messenger's bot as it is to a code:
  // the same reader the code's door asks (`registrationOpen`), and the same
  // refusal a module already handles for a provider that is not listed. Asked
  // after `known`, so the people who came while it was open still answer.
  if (!(await registrationOpen())) {
    throw new ForbiddenError({ messageKey: "identity.account_creation_closed" });
  }

  // A new account owes the documents required at registration (#1377), at
  // this door as at a code's: refused with the documents named, and asked
  // after `known`, so the people who came before a document was required
  // still answer. Nothing comes from a request here, so no address is kept.
  const acceptances = await acceptancesForRegistration(options.acceptedDocuments, {});

  let userId: string;
  try {
    userId = (await createUserFromIdentity({ ...key, profile }, acceptances, options.locale)).id;
  } catch (error) {
    // Lost the race for a brand-new subject: the unique index refused this
    // insert and the transaction took its user back. The winner's row is the
    // account; anything else is not a race and is not swallowed.
    const raced = await findIdentity(key);
    if (!raced) throw error;
    return answerKnown(raced, profile);
  }

  // What the modules keep for every account (the wallet's, a welcome grant),
  // exactly as the sign-in doors give it to theirs.
  await provisionAccount({ userId, logger: options.logger });
  await recordAudit(
    {
      actorId: userId,
      action: AuditAction.IdentityLinked,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { provider: provider.key, newAccount: true },
    },
    options.logger,
  );
  return { userId, isNewUser: true };
}

async function answerKnown(
  identity: NonNullable<Awaited<ReturnType<typeof findIdentity>>>,
  profile: Prisma.InputJsonValue | undefined,
): Promise<{ userId: string; isNewUser: boolean }> {
  if (!accountMaySignIn(identity.user, "customer")) {
    throw new ForbiddenError({ messageKey: "identity.account_disabled" });
  }
  await touchIdentity(identity.id, profile);
  return { userId: identity.userId, isNewUser: false };
}

/**
 * The provider said the person can no longer be written to there, or was
 * heard from again (M81 T81.16): a bot the person blocked, and the same
 * person writing to it later.
 *
 * A fact about the identity and not about the account: nothing is closed, no
 * session ends, and the person signs in through it as before. What reads it is
 * whoever writes to people through the provider, to know that a silence has a
 * reason. A subject no account holds is not an error and changes nothing.
 */
export async function setIdentityReachable(ref: IdentityRef, reachable: boolean): Promise<void> {
  const provider = await requireProvider(ref.provider);
  await stampIdentityReachability(
    { provider: provider.key, subject: readSubject(ref.subject) },
    reachable,
  );
}

/**
 * Link an identity to an account that exists.
 *
 * 🔒 The caller has proved BOTH halves: that it is talking to the subject (its
 * own verification) and that the same person holds the account (a session of
 * `userId`, or a code the account was sent). Linking on one half is how an
 * account is taken over, so there is no linking by a matching address or
 * number anywhere in this file.
 *
 * Linking the identity the account already has is not an error. Anything else
 * the two unique indexes refuse is 409 `identity.already_linked`: the subject
 * is another account's, or this account has another subject of the provider.
 */
export async function linkIdentity(
  userId: string,
  ref: IdentityRef,
  options: IdentityProfileInput & {
    logger?: FastifyBaseLogger;
    /** The account was made in this same sign-in (the Google door's first), for the audit row. */
    newAccount?: boolean;
  } = {},
): Promise<void> {
  const provider = await requireProvider(ref.provider);
  const key = { provider: provider.key, subject: readSubject(ref.subject) };
  const profile = readProfile(options.profile);
  const user = await findUserById(userId);
  if (!accountMaySignIn(user, "customer")) {
    throw new ForbiddenError({ messageKey: "identity.account_disabled" });
  }

  try {
    await createIdentity(userId, { ...key, profile });
  } catch (error) {
    const held = await findIdentity(key);
    if (held?.userId === userId) {
      await touchIdentity(held.id, profile);
      return;
    }
    if (held || (await findIdentityOfUser(userId, provider.key))) {
      throw new ConflictError({ messageKey: "identity.already_linked" });
    }
    throw error;
  }
  await recordAudit(
    {
      actorId: userId,
      action: AuditAction.IdentityLinked,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { provider: provider.key, newAccount: options.newAccount === true },
    },
    options.logger,
  );
}

/**
 * Remove an account's identity of one provider.
 *
 * Refused with 409 `identity.last_identifier` where the account has no email
 * or phone it can sign in with (only those whose door is switched on count,
 * F-271) and no other identity: what is left could be neither written to nor
 * signed in to. A provider that is no longer composed can still be unlinked,
 * so a person is not left holding a link to a module that was removed.
 */
export async function unlinkIdentity(
  userId: string,
  provider: string,
  options: { actorId?: string; logger?: FastifyBaseLogger } = {},
): Promise<void> {
  const [methods, identifiers, otp] = await Promise.all([
    enabledMethods(),
    enabledIdentifiers(),
    otpPolicy(),
  ]);
  const byCode = methods.includes("otp");
  const byPassword = methods.includes("password");
  const outcome = await unlinkIdentityIfNotLast(userId, provider, {
    emailCode: byCode && otp.identifiers.includes("email"),
    phoneCode: byCode && otp.identifiers.includes("phone"),
    emailPassword: byPassword && identifiers.includes("email"),
    phonePassword: byPassword && identifiers.includes("phone"),
  });
  if (outcome === "not_linked") throw new NotFoundError({ messageKey: "identity.not_linked" });
  if (outcome === "last_identifier") {
    throw new ConflictError({ messageKey: "identity.last_identifier" });
  }
  await recordAudit(
    {
      actorId: options.actorId ?? userId,
      action: AuditAction.IdentityUnlinked,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { provider },
    },
    options.logger,
  );
}

export interface AttachedPhone {
  outcome: "attached" | "unchanged" | "held_by_other" | "absorbed";
  /** With `held_by_other`: the account that holds the number. */
  otherUserId?: string;
  /**
   * With `absorbed`: the surviving account, which held the number and now
   * holds the identity too. The account the call was made for is closed; the
   * caller speaks to this one from here on.
   */
  userId?: string;
}

export interface AttachPhoneOptions {
  provider: string;
  /**
   * Where another account holds the number: absorb THIS account into that one
   * (M81 T81.12), if the instance allows (`auth_account_merge`). The direction
   * is fixed. The account that signs in with the number is the one with
   * orders, consent and a history; the one a provider opened is the newcomer.
   */
  absorb?: boolean;
  logger?: FastifyBaseLogger;
}

/**
 * The provider vouches for a phone number of this person: a messenger's
 * "share my number", which the messenger itself has verified.
 *
 * 🔒 The kernel cannot tell a verified number from a typed one: it takes the
 * caller's word. A chat-bot handler's only source for `phone` is
 * `ownContactPhone(update)` of the `chat_bots` module (M81 review A4), which
 * answers a number only for a contact card whose `user_id` is the sender's
 * own. A forwarded card passed here hands its sender the account that signs
 * in with the card owner's number.
 *
 * - The account must have an identity of that provider: a provider vouches
 *   for the people it knows and for nobody else.
 * - The number is normalised as the sign-in door normalises one, so the code a
 *   person later asks for finds the same account.
 * - A number another account holds changes nothing and answers
 *   `held_by_other` with that account. Nothing is merged here.
 * - A number the account already has is verified if it was not (`attached`)
 *   and otherwise `unchanged`. An account that has a DIFFERENT number keeps
 *   it and answers `unchanged`: replacing what somebody signs in with is the
 *   proved change of `PATCH /me/profile`, not a provider's say-so.
 */
export async function attachVerifiedPhone(
  userId: string,
  phone: string,
  options: AttachPhoneOptions,
): Promise<AttachedPhone> {
  const provider = await requireProvider(options.provider);
  if (!(await findIdentityOfUser(userId, provider.key))) {
    throw new NotFoundError({ messageKey: "identity.not_linked" });
  }
  const policy = await otpPolicy();
  const identifier = readOtpIdentifier(String(phone), policy.defaultCallingCode);
  if (!identifier || identifier.kind !== "phone") {
    throw new BadRequestError({ messageKey: "account.phone_invalid" });
  }
  const number = identifier.value;

  const user = await findUserById(userId);
  if (!user || !accountMaySignIn(user, "customer")) {
    throw new ForbiddenError({ messageKey: "identity.account_disabled" });
  }
  if (user.phone !== null && user.phone !== number) return { outcome: "unchanged" };
  if (user.phone === number && user.phoneVerifiedAt) return { outcome: "unchanged" };

  const holder = await findUserByPhone(number);
  if (holder && holder.id !== userId) return heldByOther(userId, holder, provider, options);

  try {
    await attachVerifiedPhoneToUser(userId, number);
  } catch (error) {
    // Another account took the number between the read and the write: the
    // unique index on `phone` is what decides, and it is answered as held.
    const raced = await findUserByPhone(number);
    if (raced && raced.id !== userId) return heldByOther(userId, raced, provider, options);
    throw error;
  }
  await recordAudit(
    {
      actorId: userId,
      action: AuditAction.IdentityPhoneAttached,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { provider: provider.key },
    },
    options.logger,
  );
  return { outcome: "attached" };
}

/**
 * Another account holds the number the provider vouches for (M81 T81.12).
 *
 * Nothing happens unless the caller asked (`absorb`) AND an operator switched
 * it on (`auth_account_merge`): the answer is `held_by_other`, as before.
 * Where both hold, the person has proved two things, each to somebody
 * entitled to hear it: to the provider, that the number is theirs; to this
 * instance at some earlier sign-in, that the number is the other account's.
 * So this account is absorbed into that one.
 *
 * 🔒 Only where the other account's number is VERIFIED there. A number an
 * account merely carries proves nothing about who holds the account, and
 * merging into it would hand this person somebody else's. And whatever
 * `absorbAccounts` refuses is refused here, thrown as it is
 * (`account.merge_refused` for an administrator's account, `account.merge_blocked`
 * for a hold on a balance): the caller tells the person, and nothing changed.
 *
 * 🔒 And never where the SURVIVING account has a second factor (M81 review
 * A3). A merge moves this account's identity onto the survivor, and from then
 * on whoever the provider says is that subject acts as the survivor inside
 * the chat, where no second step is asked. The provider's word about a number
 * is good until the number changes hands and the messenger has not heard: the
 * previous holder's messenger account then names the new holder's account
 * here. Somebody who enrolled a second factor said a first factor alone is
 * not enough to be them, and a merge on the provider's word is a first factor
 * and nothing more. The answer stays `held_by_other`, so the caller learns
 * nothing about the other account's security; the refusal is logged. An
 * operator's merge (`POST /admin/users/{id}/absorb`) is not refused by this:
 * it is made by a named person, behind a step-up, on the audit trail.
 */
async function heldByOther(
  userId: string,
  holder: {
    id: string;
    phoneVerifiedAt: Date | null;
    twoFactorEnabledAt: Date | null;
    twoFactorSecret: string | null;
  },
  provider: IdentityProvider,
  options: AttachPhoneOptions,
): Promise<AttachedPhone> {
  const held: AttachedPhone = { outcome: "held_by_other", otherUserId: holder.id };
  if (options.absorb !== true) return held;
  if ((await accountMergeMode()) !== "on_verified_identifier") return held;
  if (holder.phoneVerifiedAt === null) return held;
  if (await userRequiresSecondFactor(holder)) {
    (options.logger ?? rootLogger).warn(
      { fromUserId: userId, intoUserId: holder.id, provider: provider.key },
      "identity: a merge on a provider-vouched phone was refused, the surviving account has a second factor",
    );
    return held;
  }
  await absorbAccounts({
    fromUserId: userId,
    intoUserId: holder.id,
    actor: { kind: "module", userId, via: `identity:${provider.key}` },
    reason: "the provider vouched for a phone number the surviving account signs in with",
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return { outcome: "absorbed", userId: holder.id };
}

// ---------------------------------------------------------------------
// What a person and an operator read
// ---------------------------------------------------------------------

export interface IdentityView {
  provider: string;
  /** The provider's name; its key where the module that declared it is not composed. */
  label: string;
  /** The message key of that name, for a caller that translates it. */
  labelKey: string | null;
  linkedAt: string;
  lastSeenAt: string | null;
}

/**
 * A person's own identities: which systems, since when. Never a subject: the
 * list is read on a screen, and another system's id for a person is not
 * something a shoulder needs to see. The export carries it.
 */
export async function listMyIdentities(userId: string): Promise<IdentityView[]> {
  return (await listIdentitiesOfUser(userId)).map((row) => {
    const provider = declaredIdentityProvider(row.provider);
    return {
      provider: row.provider,
      label: provider ? provider.label : row.provider,
      labelKey: provider ? provider.labelKey : null,
      linkedAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
    };
  });
}
