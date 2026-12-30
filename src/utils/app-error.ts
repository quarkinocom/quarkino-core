import { ERROR_CODES } from "../i18n/error-codes.js";

/**
 * How a thrown error names its human message (M27 T27.4). A throw may pass a
 * plain English string (legacy / one-off) OR a stable `messageKey` (+ `params`)
 * that the error handler localizes through the i18n catalog. Convention for keys
 * is `domain.reason` (e.g. `user.not_found`) — see the `i18n` skill.
 */
export interface AppErrorInit {
  /** English default message (used as the catalog fallback). */
  message?: string;
  /** Stable `domain.reason` catalog key; when set, the handler localizes it. */
  messageKey?: string;
  /** Interpolation values for the resolved message (`{param}` placeholders). */
  params?: Record<string, string | number>;
  /**
   * Placeholders whose value is a catalogue KEY, not text (#221): each is
   * resolved in the reader's language before the message is, so a refusal can
   * name a level, a kind or a status in their words rather than as the code
   * spells it. A key the catalogue lacks is inserted as it is. Several keys are
   * joined as the reader's language joins a list (#358).
   */
  terms?: MessageTerms;
  /**
   * What each field's own message says beside `fieldParams`, by field name: words
   * of the catalogue, and values only a sentence needs (a place counted from one).
   * Read by the error handler and never answered, so `fieldParams` stays what a
   * client reads.
   */
  fieldWords?: FieldWords;
  /**
   * The whole sentence, where the refusal has no key of its own and answers its
   * class's default one: a catalogue key with what it says.
   */
  says?: PhraseTerm;
  /** Structured extras for the client, serialised under `error.details` (only where a class passes them on). */
  details?: Record<string, unknown>;
}

/** A catalogue phrase with values, or words, of its own ("3 orders", "tier 2, Fee"). */
export interface PhraseTerm {
  readonly key: string;
  readonly params?: Readonly<Record<string, string | number>>;
  readonly terms?: MessageTerms;
}

/** One word or phrase of the catalogue. */
export type MessageTerm = string | PhraseTerm;

/** A placeholder's catalogue word, or several (`AppErrorInit.terms`). */
export interface MessageTerms {
  readonly [placeholder: string]: MessageTerm | readonly MessageTerm[];
}

/** What a field's message says that its `fieldParams` do not, by field name. */
export type FieldWords = Readonly<
  Record<string, { readonly params?: PhraseTerm["params"]; readonly terms?: MessageTerms }>
>;

/** What each field's own message interpolates, by field name. */
export type FieldParams = Readonly<Record<string, Record<string, string | number>>>;

/** Normalize a subclass argument that may be a bare message or an init object. */
function toInit(init: string | AppErrorInit | undefined, fallbackMessage: string): AppErrorInit {
  if (typeof init === "string") return { message: init };
  return { message: fallbackMessage, ...(init ?? {}) };
}

/**
 * Base class for every domain-level error the app throws on purpose (as
 * opposed to unexpected bugs). The global error handler (see
 * src/plugins/errorHandler.plugin.ts) knows how to turn any AppError into a
 * clean JSON response with the right status code — everything else falls
 * back to a generic 500.
 *
 * `code` is always drawn from the {@link ERROR_CODES} registry. `message` is
 * the English default. `messageKey` (+ `messageParams`), when present, is the
 * i18n catalog key the handler resolves for the request's locale — falling back
 * to `message` if the key is unmapped. `details` carries optional structured
 * extras (e.g. per-field validation messages) serialised under `error.details`.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly messageKey?: string;
  public readonly messageParams?: Record<string, string | number>;
  /** Placeholders named by catalogue key (`AppErrorInit.terms`), resolved for the reader. */
  public readonly messageTerms?: MessageTerms;
  /** Words of the fields' messages (`AppErrorInit.fieldWords`): never answered. */
  public readonly fieldWords?: FieldWords;
  /** The sentence of a refusal without a key of its own (`AppErrorInit.says`). */
  public readonly says?: PhraseTerm;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
    messageKey?: string,
    messageParams?: Record<string, string | number>,
    messageTerms?: MessageTerms,
    wording?: Pick<AppErrorInit, "fieldWords" | "says">,
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.messageKey = messageKey;
    this.messageParams = messageParams;
    this.messageTerms = messageTerms;
    this.fieldWords = wording?.fieldWords;
    this.says = wording?.says;
  }
}

export class TooManyOtpRequestsError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(
      init,
      "Too many verification codes requested for this email. Please wait before trying again.",
    );
    super(429, ERROR_CODES.OTP_RATE_LIMITED, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * Too many of an expensive request — counted per ACCOUNT, not per address.
 *
 * Distinct from the app-wide limiter, which counts per IP and cannot tell one
 * signed-in person from another behind the same office router. A full data
 * export is expensive to build and is the most attractive request somebody
 * holding a stolen session can make, so it is throttled by who is asking.
 */
export class RateLimitedError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Too many requests. Please try again later.");
    super(429, ERROR_CODES.RATE_LIMITED, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * A limit a module counts itself, reached (M81 T81.18). It knows when its
 * window ends, and the error handler says so in `Retry-After`: a generic HTTP
 * client waits by the header, and the envelope repeats it.
 */
export class LimitReachedError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, init?: string | AppErrorInit) {
    const o = toInit(init, "Too many requests. Please try again later.");
    super(429, ERROR_CODES.RATE_LIMITED, o.message!, undefined, o.messageKey, o.params);
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

export class InvalidOtpError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Invalid or expired verification code.");
    super(400, ERROR_CODES.OTP_INVALID, o.message!, o.details, o.messageKey, o.params);
  }
}

/**
 * A second code asked for before the instance's wait is over (M80 T80.9). It
 * says how long is left, so a client shows a countdown and not a guess.
 */
export class OtpTooSoonError extends AppError {
  constructor(retryAfterSeconds: number, init?: string | AppErrorInit) {
    const o = toInit(init, "A code was just sent. Please wait before asking for another.");
    super(
      429,
      ERROR_CODES.OTP_RATE_LIMITED,
      o.message!,
      { retryAfterSeconds },
      o.messageKey,
      o.params,
    );
  }
}

export class OtpLockedError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Too many incorrect attempts. Please request a new code.");
    super(429, ERROR_CODES.OTP_LOCKED, o.message!, undefined, o.messageKey, o.params);
  }
}

export class UnauthorizedError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Unauthorized.");
    super(401, ERROR_CODES.UNAUTHORIZED, o.message!, undefined, o.messageKey, o.params);
  }
}

export class BadRequestError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Bad request.");
    super(400, ERROR_CODES.BAD_REQUEST, o.message!, o.details, o.messageKey, o.params, o.terms, o);
  }
}

export class ForbiddenError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "You do not have permission to perform this action.");
    super(403, ERROR_CODES.FORBIDDEN, o.message!, undefined, o.messageKey, o.params, o.terms);
  }
}

/**
 * The session signed in with a password somebody else set, and may do nothing
 * but change it (IDEA-71.1). 403 rather than 401: the session is valid, and
 * signing in again would only land in the same place.
 */
export class PasswordChangeRequiredError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Choose a new password before continuing.");
    super(403, ERROR_CODES.PASSWORD_CHANGE_REQUIRED, o.message!, undefined, o.messageKey, o.params);
  }
}

/** A sensitive action needs a recent re-authentication (step-up) — M20 T20.11. */
export class StepUpRequiredError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Recent re-authentication is required for this action.");
    super(403, ERROR_CODES.STEP_UP_REQUIRED, o.message!, undefined, o.messageKey, o.params);
  }
}

export class NotFoundError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Not found.");
    super(404, ERROR_CODES.NOT_FOUND, o.message!, undefined, o.messageKey, o.params);
  }
}

export class InsufficientStockError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Not enough stock for the requested quantity.");
    super(409, ERROR_CODES.INSUFFICIENT_STOCK, o.message!, undefined, o.messageKey, o.params);
  }
}

export class ConflictError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "The request conflicts with the current state.");
    // `details` passed on (#246): a conflict that names the thing it collided
    // with lets the client act on it without another read.
    super(409, ERROR_CODES.CONFLICT, o.message!, o.details, o.messageKey, o.params, o.terms);
  }
}

/**
 * The INSTANCE refers to something this build does not have, and the caller can
 * route around it (#1098, the `stored` side of `api-contract-standards.md` §1):
 * a payment provider the instance is configured to use that no module
 * registers.
 *
 * 503, because "this way to pay is not available" is true and something a
 * customer at a payment step can act on — choose another method. Either 4xx it
 * replaced told them they had made a mistake, and they had typed nothing.
 */
export class ServiceUnavailableError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "This service is not available right now.");
    super(503, ERROR_CODES.SERVICE_UNAVAILABLE, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * An upstream service this request depended on failed (502) — a model
 * provider. The caller sent nothing wrong, and the instance itself is up.
 */
export class BadGatewayError extends AppError {
  constructor(details?: Record<string, unknown>, init?: string | AppErrorInit) {
    const o = toInit(init, "An upstream service failed.");
    super(502, ERROR_CODES.BAD_GATEWAY, o.message!, details, o.messageKey, o.params);
  }
}

/**
 * The INSTANCE refers to something this build does not have, and nobody at the
 * request can do anything about it (#1098): an effect key stored on a workflow
 * transition that no module registers.
 *
 * 500, and logged by the error handler, because it is a deploy or configuration
 * fault that should page someone. The 404 it replaced is the class of thing
 * nobody pages about, told to a caller who named nothing.
 */
export class MisconfigurationError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Something went wrong.");
    super(500, ERROR_CODES.INTERNAL_SERVER_ERROR, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * A job the request ran and waited for has FAILED (#1143).
 *
 * The inline exports answer with it: `GET /admin/forms/:id/submissions/export`
 * and a report's `format=csv`. They used to answer 202, which means "accepted,
 * still working" (RFC 9110 §15.3.3) and sent the caller to poll for a file that
 * would never exist. The engine failed on the instance's own data, so nobody at
 * the request can fix it: 500, and logged like any 500. It names the job in
 * `details.jobId`, so the operator can open it and read why.
 */
export class JobFailedError extends AppError {
  constructor(jobId: string, init?: AppErrorInit) {
    const o = toInit(init, "The job failed.");
    super(500, ERROR_CODES.INTERNAL_SERVER_ERROR, o.message!, { jobId }, o.messageKey, {
      jobId,
      ...(o.params ?? {}),
    });
  }
}

/**
 * The client is older than the instance still serves (M80 T80.12). 426 rather
 * than a 4xx about the request: nothing in the request is wrong, and sending it
 * again will not help until the client itself is newer. `details` carries what
 * a client needs to act: the version to reach, and where to get it.
 */
export class UpgradeRequiredError extends AppError {
  constructor(
    required: { minimumVersion: string; storeUrl: string | null },
    init?: string | AppErrorInit,
  ) {
    const o = toInit(init, "This version of the app is no longer supported. Please update it.");
    super(
      426,
      ERROR_CODES.CLIENT_UPGRADE_REQUIRED,
      o.message!,
      { minimumVersion: required.minimumVersion, storeUrl: required.storeUrl },
      o.messageKey,
      o.params,
    );
  }
}

/** A one-time resource (e.g. a single-use download link) that has been consumed, or a record that was absorbed into another. */
export class GoneError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "This link is no longer available.");
    super(410, ERROR_CODES.GONE, o.message!, o.details, o.messageKey, o.params);
  }
}

/**
 * An uploaded file's type isn't in the allow-list (e.g. an SVG or a PDF where
 * an image is expected). 422 so the frontend can surface a field-level message.
 */
export class UnsupportedMediaError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "Unsupported media type.");
    super(422, ERROR_CODES.MEDIA_UNSUPPORTED, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * A caller has used up the upload grants their window allows (M60 T60.3 AC 5).
 *
 * 429, like the limiter, because it IS a "not now" — but under its own code, so
 * a client can tell "slow down" from "come back tomorrow" and an operator can
 * tell a burst from a spend. See `UPLOAD_QUOTA_EXCEEDED`.
 */
export class UploadQuotaExceededError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "The upload allowance for this window has been used up.");
    super(429, ERROR_CODES.UPLOAD_QUOTA_EXCEEDED, o.message!, undefined, o.messageKey, o.params);
  }
}

/** An uploaded file exceeds the byte or pixel-dimension caps. */
export class MediaTooLargeError extends AppError {
  constructor(init?: string | AppErrorInit) {
    const o = toInit(init, "The uploaded media is too large.");
    super(422, ERROR_CODES.MEDIA_TOO_LARGE, o.message!, undefined, o.messageKey, o.params);
  }
}

/**
 * A submission failed field-level validation. Carries a per-field error map so
 * the frontend can highlight exactly which inputs to fix. The map is exposed on
 * the wire under `error.details.fields`; `fields` remains on the instance for
 * producers that read it directly. Field values may be plain strings OR catalog
 * message keys — the handler localizes any value that resolves to a key
 * (M27 T27.4), leaving plain strings untouched.
 *
 * `fieldParams` is what a field's own message interpolates (#96), for a refusal
 * whose fields need different values. It is answered too, beside `fieldKeys`,
 * so a client that translates for itself can name the same things.
 */
/** The English of `validation.failed`, which a ValidationError with no message of its own says. */
const VALIDATION_FAILED_MESSAGE = "Some fields need your attention.";

export class ValidationError extends AppError {
  public readonly fields: Record<string, string>;

  constructor(
    fields: Record<string, string>,
    init?: string | (AppErrorInit & { fieldParams?: FieldParams }),
  ) {
    const o = toInit(init, VALIDATION_FAILED_MESSAGE);
    const fieldParams = typeof init === "object" ? init.fieldParams : undefined;
    super(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      o.message!,
      { fields, ...(fieldParams ? { fieldParams } : {}) },
      // The sentence above the fields is the catalogue's too (#221): a throw that
      // names no key of its own and keeps the default English gets the default
      // key, so a Persian reader is not told it in English.
      o.messageKey ?? (o.message === VALIDATION_FAILED_MESSAGE ? "validation.failed" : undefined),
      o.params,
      o.terms,
      o,
    );
    this.fields = fields;
  }
}
