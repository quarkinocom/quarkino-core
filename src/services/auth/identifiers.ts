import { prisma } from "../../database/prisma.js";
import type { User } from "../../generated/prisma/client.js";
import { asciiDigits, completePhoneNumber } from "../../utils/phone.js";
import { isEmailShaped } from "../../utils/email.js";

/**
 * What a person may type in the "who are you" box (M34 T34.4b).
 *
 * ## One normalisation, used on the way in AND on the way out
 *
 * The breakdown named this task's main risk in as many words: "identifier
 * normalisation mismatches between write and lookup create duplicate accounts
 * or unreachable ones". So there is exactly one `normalise` here, and both the
 * write path and the lookup path call it. Not a convention — a function, in one
 * place, that the uniqueness constraint in the database is defined in terms of.
 *
 * The failure it prevents is quiet in both directions. Store `Ali` and look up
 * `ali` and the account is unreachable; store both and the unique index has two
 * rows that a case-insensitive human considers the same person.
 *
 * ## Enabled is decided elsewhere
 *
 * This module knows how to READ an identifier, never whether an instance
 * accepts one. That is `auth-settings.ts`, and keeping them apart is what lets
 * an identifier be turned off without the lookup forgetting how to parse it —
 * which is exactly what AC4 needs: an account created while phone was enabled
 * must stay reachable by its other identifiers afterwards.
 */

export const IDENTIFIER_TYPES = ["email", "phone", "username"] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

/** Digits, optionally with a leading `+`. Everything else is punctuation. */
const PHONE_DIGITS = /[^\d+]/g;
const USERNAME_SHAPE = /^[a-z0-9._-]{3,32}$/;

/**
 * The stored form of an identifier, or null when the input is not one.
 *
 * Deliberately total: every caller gets the same answer for the same input, and
 * "not a valid X" is a value rather than an exception, because the lookup path
 * asks this about several types in a row and only one of them will match.
 */
export function normalise(type: IdentifierType, raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  switch (type) {
    case "email": {
      const value = trimmed.toLowerCase();
      return isEmailShaped(value) ? value : null;
    }
    case "phone": {
      // Punctuation is presentation: `+39 333 123 4567`, `+39-333-1234567` and
      // `+393331234567` are one number, and a person will type whichever their
      // contacts app showed them.
      // `۰۹۱۲…` and `٠٩١٢…` are `0912…` typed on another keyboard.
      const digits = asciiDigits(trimmed).replace(PHONE_DIGITS, "");
      const value = digits.startsWith("+") ? `+${digits.slice(1).replace(/\+/g, "")}` : digits;
      // Short enough to be a typo rather than a number. Deliberately not a full
      // E.164 validation: this is a lookup key, and refusing a legitimate
      // national format would make an account unreachable.
      return value.replace(/^\+/, "").length >= 6 ? value : null;
    }
    case "username": {
      const value = trimmed.toLowerCase();
      return USERNAME_SHAPE.test(value) ? value : null;
    }
  }
}

/**
 * Which types this input could be, in the order worth trying.
 *
 * An `@` settles it. A leading `+` or a run of digits says phone. Everything
 * else that looks like a handle is a username. Returning a LIST rather than one
 * answer matters: `07700900123` is a plausible phone and a plausible username,
 * and guessing wrong would refuse a real account.
 */
export function candidateTypes(raw: string): IdentifierType[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.includes("@")) return ["email"];
  const out: IdentifierType[] = [];
  if (normalise("phone", trimmed)) out.push("phone");
  if (normalise("username", trimmed)) out.push("username");
  return out;
}

/**
 * Find the account this input names, among the identifiers an instance accepts.
 *
 * `enabled` is passed in rather than read here, so a caller that has already
 * resolved the instance's configuration does not resolve it again — and so this
 * function stays testable without a settings row.
 *
 * Returns the TYPE it matched on as well as the user, because the caller needs
 * to know which identifier a one-time code should be sent to.
 */
export async function findUserByIdentifier(
  raw: string,
  enabled: readonly IdentifierType[],
  options: { defaultCallingCode?: string | null } = {},
): Promise<{ user: User; type: IdentifierType; value: string } | null> {
  for (const type of candidateTypes(raw)) {
    if (!enabled.includes(type)) continue;
    for (const value of lookupForms(type, raw, options.defaultCallingCode ?? null)) {
      const user = await prisma.user.findUnique({ where: identifierWhere(type, value) });
      if (user) return { user, type, value };
    }
  }
  return null;
}

/**
 * The stored forms an identifier may be under, the loose form first.
 *
 * A phone number is stored in E.164 when it came through a one-time code
 * (`otp.service.ts` completes `0912…` with the instance's calling code before
 * the account is made), so the national form a person types at the password
 * box is not the key that account is under. Trying the completed form second
 * finds it; trying the loose form first keeps every account stored under the
 * number as typed reachable exactly as before. With no calling code there is
 * no completed form, and nothing is guessed.
 */
function lookupForms(
  type: IdentifierType,
  raw: string,
  defaultCallingCode: string | null,
): string[] {
  const value = normalise(type, raw);
  if (!value) return [];
  if (type !== "phone") return [value];
  const completed = completePhoneNumber(raw.trim(), defaultCallingCode);
  return completed && completed !== value ? [value, completed] : [value];
}

/** The unique-key predicate for one identifier type. */
export function identifierWhere(
  type: IdentifierType,
  value: string,
): { email: string } | { phone: string } | { username: string } {
  switch (type) {
    case "email":
      return { email: value };
    case "phone":
      return { phone: value };
    case "username":
      return { username: value };
  }
}

/** The identifiers an account actually holds, normalised, for a descriptor or a check. */
export function identifiersOf(user: Pick<User, "email" | "phone" | "username">): {
  type: IdentifierType;
  value: string;
}[] {
  const out: { type: IdentifierType; value: string }[] = [];
  if (user.email) out.push({ type: "email", value: user.email });
  if (user.phone) out.push({ type: "phone", value: user.phone });
  if (user.username) out.push({ type: "username", value: user.username });
  return out;
}
