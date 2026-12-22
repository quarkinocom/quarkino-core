import { ERROR_CODES, type ErrorCode } from "./error-codes.js";
import { ERROR_KEYS } from "./error-keys.generated.js";

/**
 * The key an error answers with when its throw site named none (M80 T80.6).
 *
 * `error.code` says what KIND of refusal a response is, and `error.key` says
 * WHICH one. A throw site that passes a `messageKey` has already said which,
 * and that key is the answer. A site that passes none is known only by its
 * class, so its key is the class's: one row per code, and the type makes a new
 * code a compile error until it has one.
 *
 * These are identifiers, not messages. `message` is still resolved from the
 * code, exactly as before; nothing here is looked up in a catalogue, and the
 * `error.` namespace is reserved for this table so no unit can claim it.
 *
 * Both validation codes share one key. A caller acts on a rejected field the
 * same way whether the request schema or a service rejected it, and the field
 * map under `details` says which field either way.
 */
export const DEFAULT_ERROR_KEYS: Readonly<Record<ErrorCode, string>> = {
  [ERROR_CODES.OTP_RATE_LIMITED]: "error.otp_rate_limited",
  [ERROR_CODES.OTP_INVALID]: "error.otp_invalid",
  [ERROR_CODES.OTP_LOCKED]: "error.otp_locked",
  [ERROR_CODES.UNAUTHORIZED]: "error.unauthorized",
  [ERROR_CODES.FORBIDDEN]: "error.forbidden",
  [ERROR_CODES.STEP_UP_REQUIRED]: "error.step_up_required",
  [ERROR_CODES.PASSWORD_CHANGE_REQUIRED]: "error.password_change_required",
  [ERROR_CODES.BAD_REQUEST]: "error.bad_request",
  [ERROR_CODES.NOT_FOUND]: "error.not_found",
  [ERROR_CODES.CONFLICT]: "error.conflict",
  [ERROR_CODES.RATE_LIMITED]: "error.rate_limited",
  [ERROR_CODES.GONE]: "error.gone",
  [ERROR_CODES.INSUFFICIENT_STOCK]: "error.insufficient_stock",
  [ERROR_CODES.SERVICE_UNAVAILABLE]: "error.service_unavailable",
  [ERROR_CODES.BAD_GATEWAY]: "error.bad_gateway",
  [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE]: "error.unsupported_media_type",
  [ERROR_CODES.PAYLOAD_TOO_LARGE]: "error.payload_too_large",
  [ERROR_CODES.URI_TOO_LONG]: "error.uri_too_long",
  [ERROR_CODES.MEDIA_UNSUPPORTED]: "error.media_unsupported",
  [ERROR_CODES.MULTIPART_INVALID]: "error.multipart_invalid",
  [ERROR_CODES.MEDIA_TOO_LARGE]: "error.media_too_large",
  [ERROR_CODES.UPLOAD_QUOTA_EXCEEDED]: "error.upload_quota_exceeded",
  [ERROR_CODES.CLIENT_UPGRADE_REQUIRED]: "error.client_upgrade_required",
  [ERROR_CODES.VALIDATION_FAILED]: "validation.failed",
  [ERROR_CODES.REQUEST_VALIDATION]: "validation.failed",
  [ERROR_CODES.INTERNAL_SERVER_ERROR]: "error.internal",
};

/** The namespace reserved for {@link DEFAULT_ERROR_KEYS}. */
export const DEFAULT_ERROR_KEY_NAMESPACE = "error";

/** The key of a field whose rejection named none. */
export const INVALID_FIELD_KEY = "validation.invalid";

/** The key an error of `code` answers with when nothing more precise is known. */
export function defaultErrorKey(code: string): string {
  return (
    (DEFAULT_ERROR_KEYS as Readonly<Record<string, string>>)[code] ??
    DEFAULT_ERROR_KEYS[ERROR_CODES.INTERNAL_SERVER_ERROR]
  );
}

/** Which refusal this is: the key its throw site named, or its class's. */
export function errorKeyOf(error: { code: string; messageKey?: string | undefined }): string {
  return error.messageKey ?? defaultErrorKey(error.code);
}

/**
 * Every key an instance running these units can answer with: the core's list,
 * and the list of each module outside the core among them (#1381). The core's
 * own array where no unit brings one, so its document is the one it always was.
 */
export function errorKeysOf(
  units: ReadonlyArray<{ readonly errorKeys: readonly string[] }>,
): readonly string[] {
  const own = units.flatMap((unit) => unit.errorKeys);
  if (own.length === 0) return ERROR_KEYS;
  // The order of the generated list: by code unit, not by a locale.
  return [...new Set([...ERROR_KEYS, ...own])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

let published: readonly string[] = ERROR_KEYS;

/**
 * Record what the app built last in this process publishes, as
 * `installProcessComposition` records what it composed. Read outside a request
 * by the test helper `expectError`, which holds a refusal's key to the list of
 * the instance that answered and not to the core's alone.
 */
export function installPublishedErrorKeys(keys: readonly string[]): void {
  published = keys;
}

/** The keys the app built last in this process publishes; the core's before any is built. */
export function publishedErrorKeys(): readonly string[] {
  return published;
}
