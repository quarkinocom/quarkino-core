import { randomUUID } from "node:crypto";

/**
 * What an operator is told when a provider refuses, and what they are not
 * (#917).
 *
 * ## The defect this file comes from
 *
 * `/verify` and `/test` answered `{ ok: false, error }` where `error` was the
 * provider's own exception message, truncated to 200 characters. Truncation is
 * not redaction: the first 200 characters of an SMTP rejection are the part
 * that names the account, the host and the reason —
 *
 * > `Invalid login: 535 5.7.8 authentication failed for mailer with <secret>`
 *
 * — and it reached an admin response body verbatim. The SMS provider was the
 * counter-example in the same tree: `TwilioError` refuses to carry the vendor
 * message, and its own comment says why, "an error string can carry a key
 * back". Two providers on one surface with opposite postures, one of them safe.
 *
 * ## Why this is not `ChannelFailureClass`
 *
 * That set — `retry_here` / `retry_elsewhere` / `terminal` — answers **what
 * should the system do next**. This one answers **what went wrong, for a
 * person**. They are different axes and neither substitutes for the other: an
 * authentication failure and a refused recipient are both `terminal` and want
 * completely different sentences, while a timeout and a connection refusal are
 * both `retry_elsewhere` and an operator fixes them in different places.
 *
 * Conflating them would have been the cheaper thing and it would have produced
 * a diagnosis that cannot distinguish "your password is wrong" from "that
 * address does not exist".
 */
export const FAILURE_REASONS = [
  /** The provider rejected our credentials. */
  "auth",
  /** We could not reach the provider at all: DNS, TLS, refused socket. */
  "connection",
  /** We reached it and it did not answer in time. */
  "timeout",
  /** It answered and declined — a rejected recipient, content it will not carry. */
  "refused",
  /** Nothing in the message matched. The raw text is in the log under the id. */
  "unknown",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/**
 * Patterns per reason, ordered, first match wins.
 *
 * Read against the message AND the error's `code`, because Node's network
 * errors carry the useful part in `code` (`ECONNREFUSED`, `ETIMEDOUT`) and
 * nothing in the text. Deliberately conservative: anything unrecognised is
 * `unknown` with the raw text logged, rather than guessed into a class an
 * operator would act on.
 */
const PATTERNS: ReadonlyArray<readonly [FailureReason, RegExp]> = [
  ["auth", /\b(535|534|530|401|403)\b|auth|credential|password|unauthor|forbidden|invalid login/i],
  ["timeout", /timed?[ _-]?out|etimedout|esockettimedout|deadline exceeded/i],
  [
    "connection",
    /econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|socket|tls|certificate|dns/i,
  ],
  [
    "refused",
    /\b(550|551|552|553|554|450|451|452|400|404|422)\b|reject|refus|blocked|blacklist|not allowed|invalid recipient|does not exist/i,
  ],
];

/** Everything an error offers that a pattern may read. */
function readable(err: unknown): string {
  if (err === null || err === undefined) return "";
  if (typeof err === "string") return err;
  const parts: string[] = [];
  if (err instanceof Error) parts.push(err.name, err.message);
  const record = err as Record<string, unknown>;
  for (const field of ["code", "errno", "responseCode", "status", "statusCode"]) {
    const value = record[field];
    if (typeof value === "string" || typeof value === "number") parts.push(String(value));
  }
  // An error-shaped object with none of the fields above, or a plain value.
  // `String()` on a bare object yields "[object Object]", which no pattern
  // matches — so the honest answer is the JSON, and `unknown` when even that
  // fails. A classifier that silently reads nothing would answer `unknown`
  // for everything and look like it was working.
  if (parts.length === 0) {
    try {
      parts.push(JSON.stringify(err) ?? "");
    } catch {
      parts.push("");
    }
  }
  return parts.join(" ");
}

/** Which of the five this is. Never throws; `unknown` is a real answer. */
export function classifyProviderFailure(err: unknown): FailureReason {
  const text = readable(err);
  for (const [reason, pattern] of PATTERNS) {
    if (pattern.test(text)) return reason;
  }
  return "unknown";
}

/**
 * The message key an operator is shown for each reason.
 *
 * A key rather than a sentence, so the answer is translated like every other
 * refusal and so `message-key-reachability.test.ts` can see it — a dynamic
 * prefix it already knows how to read (W8.6).
 */
export function failureReasonMessageKey(reason: FailureReason): string {
  return `notification.provider_failed_${reason}`;
}

/**
 * The id that joins the response to the log line (AC1, AC2).
 *
 * The body carries a classification and this id; the log carries this id and
 * the provider's own words. So support can still resolve the exact failure, and
 * the response cannot be mined for a host name or a credential fragment by
 * somebody who should not have one.
 */
export function newCorrelationId(): string {
  return randomUUID();
}
