/**
 * The canonical destination form for a phone number: E.164, `+` and digits.
 *
 * Spaces, dashes and parentheses are stripped because people type them; a
 * leading `00` becomes `+` because that is the same number written the other
 * way. Anything else is REFUSED rather than guessed at — a normaliser that
 * invents a country code sends somebody else's phone a stranger's OTP.
 *
 * ## Why this is in `utils` and not in the Twilio provider it came from
 *
 * It was written for SMS egress (M41 T41.1e) and lived beside the gateway that
 * needed it. M54 T54.1 gave it a second caller — a person's stored contact
 * numbers — and an account service importing an SMS provider to borrow a regex
 * is the shape that ends with the regex being copied instead. Moved rather than
 * duplicated: `sms-twilio.provider.ts` re-exports it, so its own callers and
 * its own tests are untouched, and there is still exactly one implementation.
 *
 * ## It is deliberately stricter than `identifiers.ts`
 *
 * `normalise("phone", …)` in `src/services/auth/identifiers.ts` is a LOOKUP
 * key and is loose on purpose: it accepts a national format, because refusing
 * one would make a real account unreachable. This one is a STORAGE form for a
 * number something will later dial, so it demands the country code. Two
 * functions because they answer two questions, and both say which.
 */

/** E.164: `+`, a non-zero country digit, then 7–15 digits in total. */
const E164_SHAPE = /^\+[1-9]\d{6,14}$/;

/**
 * Punctuation people type between the digits.
 *
 * The dashes are spelled out rather than covered by a range because a contacts
 * app will paste a non-breaking hyphen or a figure dash, and a reader should be
 * able to see which characters are meant.
 */
const PRESENTATION = /[\s()‐-―-]/g;

/** The E.164 form of `raw`, or null when it is not a complete number. */
export function normalisePhoneNumber(raw: string): string | null {
  const cleaned = raw.replace(PRESENTATION, "");
  const e164 = cleaned.startsWith("00") ? `+${cleaned.slice(2)}` : cleaned;
  return E164_SHAPE.test(e164) ? e164 : null;
}

/**
 * The E.164 form of a number as somebody wrote it, completing a national one
 * (M80 T80.9; shared with the customers import by #1383).
 *
 * A number written with its country code is taken as written. One in its
 * national form (`0912…`) is completed with `defaultCallingCode`, the
 * instance's own setting, and where the instance has none it is not a complete
 * number: the country is the instance's to state and never this function's to
 * guess.
 */
export function completePhoneNumber(raw: string, defaultCallingCode: string | null): string | null {
  const international = normalisePhoneNumber(raw);
  if (international) return international;
  if (!defaultCallingCode) return null;
  const digits = raw.replace(/[^\d]/g, "");
  // One leading zero is the trunk prefix; two would have been `00<country>`,
  // which the line above already read.
  if (!/^0[1-9]\d+$/.test(digits)) return null;
  return normalisePhoneNumber(`+${defaultCallingCode}${digits.slice(1)}`);
}
