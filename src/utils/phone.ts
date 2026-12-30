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

/**
 * Digits in the two Arabic-script blocks, read as the ASCII digits they are.
 *
 * A keyboard set to Persian types `۰۹۱۲…` (U+06F0–U+06F9) and one set to
 * Arabic types `٠٩١٢…` (U+0660–U+0669). Both are the same number as `0912…`,
 * and a box that refused them would refuse a person for the keyboard they
 * have. `\d` in a JavaScript pattern without the `u` flag is ASCII only, so
 * the fold has to happen before any digit is matched.
 *
 * Invisible format characters (`\p{Cf}`: the left-to-right and right-to-left
 * marks, the isolates, the zero-width joiners) are dropped too: an RTL
 * contacts app puts them around a number when it is copied, and they are
 * presentation, never part of the number.
 */
export function asciiDigits(raw: string): string {
  return raw
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\p{Cf}/gu, "");
}

/**
 * What `typed` says in ASCII digits, where that is something else than what was
 * typed; null otherwise. For a search or a lookup that tries both.
 */
export function inAsciiDigits(typed: string): string | null {
  const written = asciiDigits(typed).trim();
  return written === "" || written === typed.trim() ? null : written;
}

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
  const cleaned = asciiDigits(raw).replace(PRESENTATION, "");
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
  const digits = asciiDigits(raw).replace(/[^\d]/g, "");
  // One leading zero is the trunk prefix; two would have been `00<country>`,
  // which the line above already read.
  if (!/^0[1-9]\d+$/.test(digits)) return null;
  return normalisePhoneNumber(`+${defaultCallingCode}${digits.slice(1)}`);
}

/** The fewest digits looked for once a leading zero is dropped: `012` is not a search for `12`. */
const SEARCH_MIN_NATIONAL_DIGITS = 4;

/**
 * The digits to look for in a stored number when an operator types `query`: as
 * typed, and without what differs between two ways to write one number. A
 * whole number is completed by {@link completePhoneNumber} and looked for
 * without the shop's calling code, so `0912…` and `+98912…` each find the
 * other; a part of one is looked for without its trunk zero. Empty for a query
 * that is not only a number, which no phone column is asked about.
 */
export function phoneSearchDigits(
  query: string,
  defaultCallingCode: string | null = null,
): string[] {
  const written = asciiDigits(query).trim();
  if (!/^\+?[\d.]+$/.test(written.replace(PRESENTATION, ""))) return [];
  const digits = written.replace(/\D/g, "");
  if (digits === "") return [];
  const whole = completePhoneNumber(written, defaultCallingCode)?.slice(1) ?? digits;
  const national =
    defaultCallingCode && whole.length > 10 && whole.startsWith(defaultCallingCode)
      ? whole.slice(defaultCallingCode.length)
      : whole.replace(/^0+/, "");
  return [
    ...new Set([digits, ...(national.length >= SEARCH_MIN_NATIONAL_DIGITS ? [national] : [])]),
  ];
}
