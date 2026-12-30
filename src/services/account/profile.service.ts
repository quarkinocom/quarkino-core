import {
  assertHoldsRequiredIdentifiers,
  missingIdentifiersOf,
} from "../auth/required-identifiers.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { findUserById, updateUserProfile } from "../../repositories/user/user.repository.js";
import { StepUpRequiredError, UnauthorizedError, ValidationError } from "../../utils/app-error.js";
import { resolveTwoFactorStatus } from "../security/two-factor-policy.js";
import { pendingEmailChangeOf } from "../auth/email-change.service.js";
import {
  cancelPhoneChange,
  pendingPhoneChangeOf,
  requestPhoneChange,
  spendPhoneCode,
} from "../auth/phone-change.service.js";
import { normalise } from "../auth/identifiers.js";
import { assertEnabledLocale } from "../i18n/locale-settings.js";
import { localeDirection } from "../../i18n/locales.js";
import type { ProfileDTO, UpdateProfileBody } from "../../models/account/profile.types.js";
import { profileValueCollision, resolveProfileMetadata } from "../user/profile-fields/values.js";

type UserRecord = NonNullable<Awaited<ReturnType<typeof findUserById>>>;

function asMetadataObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function toProfileDTO(user: UserRecord, effectiveLocale: string): Promise<ProfileDTO> {
  const pending = pendingEmailChangeOf(user);
  const pendingPhone = pendingPhoneChangeOf(user);
  return {
    id: user.id,
    email: user.email,
    pendingEmail: pending?.email ?? null,
    pendingEmailExpiresAt: pending?.expiresAt.toISOString() ?? null,
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    phoneVerified: user.phone !== null && user.phoneVerifiedAt !== null,
    pendingPhone: pendingPhone?.phone ?? null,
    pendingPhoneExpiresAt: pendingPhone?.expiresAt.toISOString() ?? null,
    // `User.locale` is the stored site preference, surfaced as `preferredLocale`.
    preferredLocale: user.locale,
    // The locale THIS response was negotiated in (may differ via ?locale/header).
    effectiveLocale,
    direction: localeDirection(effectiveLocale),
    marketingConsent: user.marketingConsent,
    metadata: asMetadataObject(user.metadata),
    // What this instance requires and the account lacks (M80 T80.16). Reported,
    // never enforced on a read: an account made before the rule tightened keeps
    // working, and the client knows what to ask for.
    missingIdentifiers: await missingIdentifiersOf(user),
    // Surfaced only — the frontend decides whether to force/offer enrolment.
    twoFactor: await resolveTwoFactorStatus(user),
  };
}

export async function getProfile(userId: string, effectiveLocale: string): Promise<ProfileDTO> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  return toProfileDTO(user, effectiveLocale);
}

/**
 * Applies a self-service profile edit. The `email` is never editable (enforced
 * by the request schema). `metadata` is shallow-merged so a partial update
 * doesn't drop existing keys.
 */
export async function updateProfile(
  userId: string,
  body: UpdateProfileBody,
  effectiveLocale: string,
  /** Whether the request carries a fresh step-up for this user (F-070). */
  opts: { steppedUp?: boolean } = {},
): Promise<ProfileDTO> {
  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }

  // A locale preference must be one this instance has enabled (422 otherwise).
  if (body.preferredLocale !== undefined) {
    await assertEnabledLocale(body.preferredLocale, "preferredLocale");
  }

  // Declared profile fields are validated by the shared registry (M35 T34.5a);
  // undeclared keys are merged as they always were. An instance with no
  // definitions behaves exactly as it did before this existed.
  const merged: Prisma.InputJsonValue = (await resolveProfileMetadata(
    asMetadataObject(user.metadata) ?? {},
    body.metadata ?? {},
    userId,
    "profile",
  )) as Prisma.InputJsonValue;
  // Written only when the caller sent some — but VALIDATED either way. A
  // required question that is only checked when the client happens to mention
  // it is not required at all, and the person who has never answered one would
  // sail past it by editing their name (T34.5b AC4).
  const metadata = body.metadata !== undefined ? merged : undefined;

  // \u{1F534} The number is NORMALISED before it is compared (#1086).
  //
  // `identifiers.ts` owns what a phone number is, and the stored column holds
  // its normalised form. Comparing the raw body against it would read
  // `+39 333 123 4567` and `+393331234567` as two different numbers, so a
  // client that PATCHes its whole form back would open a pending change for the
  // number the account already has \u2014 and then be refused for requesting no
  // change at all.
  const asked = typeof body.phone === "string" ? normalise("phone", body.phone) : body.phone;
  if (typeof body.phone === "string" && asked === null) {
    throw new ValidationError(
      { phone: "account.phone_invalid" },
      { messageKey: "account.phone_invalid" },
    );
  }

  // Before anything is spent, and only when the number actually MOVES: a
  // request that repeats the number already stored changes nothing and reveals
  // nothing, and charging it would make a client that PATCHes its whole form
  // trip a limit it never exercised.
  const phoneMoves = asked !== undefined && asked !== user.phone;
  // 🔒 Moving or removing the number asks a fresh step-up (F-070), as the
  // email change does. The phone is a sign-in identifier, and where sign-in by
  // phone code is on, a stolen session that points it at the attacker's own
  // number owns the account: the code to the new number proves the attacker
  // holds THAT number, not that the owner asked. Every other edit on this
  // endpoint stays as it was, and a body that repeats the stored number moves
  // nothing and asks nothing.
  if (phoneMoves && !opts.steppedUp) throw new StepUpRequiredError();
  if (phoneMoves) await spendPhoneCode(userId);

  // \u{1F534} A NEW number is requested; only a removal is written (#1086).
  //
  // `User.phone` is a sign-in identifier, and this endpoint used to write one
  // on nobody's word. It now starts the two-phase change in
  // `phone-change.service.ts`: the account keeps the number it has until a code
  // sent to the new one comes back.
  //
  // `phone: null` still applies immediately, and the asymmetry is the point.
  // Proof of possession is what it takes to CLAIM an identifier; giving one up
  // needs no proof, and demanding some would leave a person who has lost their
  // number unable to detach it from their account. Any pending change goes with
  // it \u2014 somebody clearing their number is not still asking for a new one.
  if (phoneMoves && asked === null) {
    // Giving a number up needs no proof, but the account must still be one this
    // instance allows afterwards (M80 T80.16): a number it requires is CHANGED,
    // not removed, and the last identifier an account has is never removed.
    await assertHoldsRequiredIdentifiers({
      email: user.email,
      phone: null,
      edit: { userId, removing: "phone" },
    });
    await cancelPhoneChange(userId);
  } else if (phoneMoves && typeof asked === "string") {
    await requestPhoneChange({ userId, phone: asked });
  }

  // The phone is deliberately absent from this write \u2014 see above, and with it
  // goes the 400 that told a caller whether a number was already registered
  // (#870's oracle, closed rather than metered). The one unique thing left is a
  // profile field whose value was taken in the same moment (F-287).
  let updated: UserRecord;
  try {
    updated = await updateUserProfile(userId, {
      firstName: body.firstName,
      lastName: body.lastName,
      phone: phoneMoves && asked === null ? null : undefined,
      locale: body.preferredLocale,
      marketingConsent: body.marketingConsent,
      metadata,
    });
  } catch (error) {
    // A unique profile field lost in a race (F-287): two requests both read the
    // value as free and the index refused the second.
    const collision = await profileValueCollision(error);
    if (collision) throw collision;
    throw error;
  }

  return toProfileDTO(updated, effectiveLocale);
}
