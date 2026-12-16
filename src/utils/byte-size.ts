/**
 * @file src/utils/byte-size.ts
 * @description One place that turns a byte ceiling into a refusal an operator can act on.
 *
 * ## The defect this exists for (#1026)
 *
 * Every "that file is too large" refusal in the codebase was built the same way:
 *
 * ```ts
 * params: { mb: Math.round(ceiling / (1024 * 1024)) }
 * ```
 *
 * `Math.round` on a value expressed in megabytes, with no floor and no
 * fractional part, fails in two directions and the common one is the dangerous
 * one:
 *
 * 1. **Any ceiling below 512 KB renders `0 MB`** — a limit no file can satisfy.
 *    Avatar, thumbnail and document-preview policies all live here, and an
 *    operator reading it learns that nothing is uploadable, which is false.
 * 2. 🔴 **Any ceiling that rounds UP renders a limit LARGER than the real one.**
 *    A 1.5 MB policy reported 2 MB. That is worse than saying nothing: the
 *    operator believes the number, re-exports at 1.8 MB, is refused again with
 *    the same sentence, and concludes the system is broken rather than their
 *    file too big.
 *
 * `Math.floor` fixes (2) and leaves (1). Only a unit that can express the real
 * value fixes both.
 *
 * ## Why three message keys rather than one parameter
 *
 * The obvious repair — send bytes and let the caller pick a unit — puts the unit
 * WORD outside the message catalogue, and this repository keeps every translated
 * word in it: the Persian sentence for a kilobyte limit says «کیلوبایت», not
 * "KB". So the unit is chosen here and the sentence that names it is chosen with
 * it, which keeps the number exact AND both locales natural.
 *
 * The keys are passed in as literals rather than built by concatenation. A
 * `` `${base}_kb` `` would be a message key no grep and no reachability guard
 * could see — see `test/endpoint/_meta/message-key-reachability.test.ts`, whose
 * first rule is exactly "a key nothing names".
 */

/** The three sentences one ceiling can need, largest unit first. */
export interface ByteLimitMessages {
  /** `{mb}` — used when the ceiling is at least one mebibyte. */
  mb: string;
  /** `{kb}` — at least one kibibyte. */
  kb: string;
  /** `{bytes}` — below that, where a fraction of a kilobyte helps nobody. */
  bytes: string;
}

const KIB = 1024;
const MIB = 1024 * 1024;

/**
 * At most one decimal place, and no trailing `.0`.
 *
 * `1.5` rather than `1.5000000000000002`, and `5` rather than `5.0` — a whole
 * number that renders with a decimal point reads as a precision the limit does
 * not have. Rounded DOWN, never up: a stated limit must never be larger than
 * the real one, which is failure (2) above and the reason this file exists.
 */
function oneDecimalFloor(value: number): number {
  return Math.floor(value * 10) / 10;
}

/**
 * The message key and parameters for "the ceiling is {n} of some unit".
 *
 * ```ts
 * throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, ceiling));
 * ```
 *
 * A ceiling of 0 or less is reported in bytes, which is the honest answer for a
 * policy configured to accept nothing: "larger than the 0 bytes this policy
 * allows" is strange to read and exactly true, where "0 MB" was strange to read
 * and wrong about three orders of magnitude.
 */
export function byteLimitRefusal(
  messages: ByteLimitMessages,
  bytes: number,
): { messageKey: string; params: Record<string, string | number> } {
  if (bytes >= MIB) {
    return { messageKey: messages.mb, params: { mb: oneDecimalFloor(bytes / MIB) } };
  }
  if (bytes >= KIB) {
    return { messageKey: messages.kb, params: { kb: oneDecimalFloor(bytes / KIB) } };
  }
  return { messageKey: messages.bytes, params: { bytes: Math.max(0, Math.floor(bytes)) } };
}

/** The policy ceiling refusal, in its three units (#1026). */
export const UPLOAD_TOO_LARGE: ByteLimitMessages = {
  mb: "upload.too_large",
  kb: "upload.too_large_kb",
  bytes: "upload.too_large_bytes",
};

/**
 * The request-ceiling refusal, in its three units.
 *
 * Sub-megabyte is reachable here for the same reason it is above: an admin
 * upload NARROWS the parser's limit to the policy's, so the number this renders
 * is a policy's ceiling whenever one applied.
 */
export const OVER_REQUEST_CEILING: ByteLimitMessages = {
  mb: "upload.over_request_ceiling",
  kb: "upload.over_request_ceiling_kb",
  bytes: "upload.over_request_ceiling_bytes",
};
