/** The longest address SMTP can carry (RFC 5321 §4.5.3.1.3, less its angle brackets). */
export const MAX_EMAIL_LENGTH = 254;

const SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Whether a string looks like one address: something, an at sign, a name with a
 * dot in it. Deliberately not a full RFC 5322 validator.
 *
 * The length comes first. The pattern tries every dot of a long run, which is
 * quadratic, and no string past the limit is an address anyway.
 */
export function isEmailShaped(value: string): boolean {
  return value.length <= MAX_EMAIL_LENGTH && SHAPE.test(value);
}
