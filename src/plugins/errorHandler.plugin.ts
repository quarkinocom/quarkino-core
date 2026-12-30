import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { limitThatEnded } from "../database/session-limits.js";
import {
  AppError,
  BadGatewayError,
  LimitReachedError,
  ServiceUnavailableError,
} from "../utils/app-error.js";
import { ProviderError } from "../services/automation/providers/types.js";
import type { FieldParams, FieldWords, MessageTerm, MessageTerms } from "../utils/app-error.js";
import { StoredObjectMissingError } from "../lib/storage/media-storage.js";
import { ERROR_CODES } from "../i18n/error-codes.js";
import { resolveErrorMessage } from "../i18n/error-catalog.js";
import { keyExists, resolveMessage } from "../i18n/message-catalog.js";
import { INVALID_FIELD_KEY, defaultErrorKey, errorKeyOf } from "../i18n/error-keys.js";
import { languageOfHeader, resolveRequestLocale } from "../i18n/request-locale.js";
import { MULTIPART_FILE_LIMIT, MULTIPART_REQUEST_CEILING_BYTES } from "./multipart.plugin.js";
import { decorated } from "../services/decoration/registry.js";
import {
  HTTP_NOT_FOUND,
  NOT_FOUND,
  type NotFoundCall,
} from "../modules/kernel/public/not-found.js";
import { OVER_REQUEST_CEILING, byteLimitRefusal } from "../utils/byte-size.js";

/** A single AJV validation error as Fastify attaches it to `error.validation`. */
interface AjvError {
  instancePath?: string;
  keyword?: string;
  message?: string;
  params?: {
    missingProperty?: string;
    additionalProperty?: string;
    type?: string | string[];
    limit?: number;
    format?: string;
    allowedValues?: unknown[];
  };
}

/** AJV keyword → catalog key (M27 T27.5). An unmapped keyword falls back below. */
const AJV_KEYWORD_KEY: Readonly<Record<string, string>> = {
  required: "validation.required",
  type: "validation.type",
  minLength: "validation.minLength",
  maxLength: "validation.maxLength",
  minItems: "validation.minItems",
  maxItems: "validation.maxItems",
  minimum: "validation.minimum",
  maximum: "validation.maximum",
  enum: "validation.enum",
  pattern: "validation.pattern",
  format: "validation.format",
  additionalProperties: "validation.additionalProperties",
};

/** The machine field path an AJV error points at (dotted; never a human label). */
function ajvFieldPath(err: AjvError): string {
  let field = (err.instancePath ?? "").replace(/^\//, "").replace(/\//g, ".");
  const extra =
    err.keyword === "required"
      ? err.params?.missingProperty
      : err.keyword === "additionalProperties"
        ? err.params?.additionalProperty
        : undefined;
  if (extra) field = field ? `${field}.${extra}` : extra;
  if (!field) field = err.params?.missingProperty ?? err.params?.additionalProperty ?? "_";
  return field;
}

/** Whether a placeholder holds several words, to be joined as the reader's language joins them. */
const isSeveral = (terms: MessageTerm | readonly MessageTerm[]): terms is readonly MessageTerm[] =>
  Array.isArray(terms);

/** A catalogue word or phrase in the reader's language; a key the catalogue lacks says its last part. */
function wordOf(term: MessageTerm, locale: string): string {
  const { key, params, terms } = typeof term === "string" ? { key: term } : term;
  const said = withTerms(params, terms, locale);
  return resolveMessage(key, locale, {
    ...(said ? { params: said } : {}),
    fallback: key.slice(key.lastIndexOf(".") + 1),
  });
}

/**
 * A message's params with its terms resolved in the reader's language (#221):
 * each term names a catalogue key, or a phrase of the catalogue with values of
 * its own (#362).
 */
function withTerms(
  params: Readonly<Record<string, string | number>> | undefined,
  terms: MessageTerms | undefined,
  locale: string,
): Record<string, string | number> | undefined {
  if (!terms) return params;
  const named: Record<string, string> = {};
  for (const [name, term] of Object.entries(terms)) {
    named[name] = isSeveral(term)
      ? new Intl.ListFormat(locale, { type: "conjunction" }).format(
          term.map((one) => wordOf(one, locale)),
        )
      : wordOf(term, locale);
  }
  return { ...params, ...named };
}

/** A JSON-schema type or format named in the reader's language (#221), or as it is spelled. */
function schemaWord(kind: "type_name" | "format_name", word: string, locale: string): string {
  const key = `validation.${kind}.${word.replace(/-/g, "_")}`;
  return resolveMessage(key, locale, { fallback: word });
}

/** The interpolation params a `validation.*` message may need ({limit}/{type}/…). */
function ajvParams(err: AjvError, locale: string): Record<string, string | number> {
  const p = err.params ?? {};
  const out: Record<string, string | number> = {};
  if (p.type !== undefined) {
    const types = Array.isArray(p.type) ? p.type.map(String) : [String(p.type)];
    out.type = types.map((type) => schemaWord("type_name", type, locale)).join(", ");
  }
  if (typeof p.limit === "number") out.limit = p.limit;
  if (p.format !== undefined) out.format = schemaWord("format_name", String(p.format), locale);
  if (Array.isArray(p.allowedValues)) out.allowed = p.allowedValues.map(String).join(", ");
  return out;
}

/**
 * Turn Fastify/AJV request-schema errors into a localized `{ field: message }`
 * map (M27 T27.5) so the client can highlight exactly which inputs to fix — the
 * same shape domain `ValidationError`s produce under `details.fields`. Each
 * error's `keyword` maps to a `validation.*` catalog key resolved in the request
 * locale; an unmapped keyword falls back to AJV's English `message`.
 */
function mapAjvErrors(errors: AjvError[], locale: string): FieldDetails {
  const fields: Record<string, string> = {};
  const fieldKeys: Record<string, string> = {};
  for (const err of errors) {
    const field = ajvFieldPath(err);
    const key = err.keyword ? AJV_KEYWORD_KEY[err.keyword] : undefined;
    const fallback = err.message ?? "Invalid value.";
    fields[field] = key
      ? resolveMessage(key, locale, { params: ajvParams(err, locale), fallback })
      : resolveMessage(INVALID_FIELD_KEY, locale, { fallback });
    fieldKeys[field] = key ?? INVALID_FIELD_KEY;
  }
  return { fields, fieldKeys };
}

/**
 * What a rejected field is told, twice (M80 T80.6): `fields` is the sentence in
 * the reader's language, as it has been since 1.0.0, and `fieldKeys` is which
 * rejection it was, the same in every language. Two maps over the same field
 * names rather than one map of objects, because `fields` is released as a map
 * of strings and a client reads it as one.
 */
interface FieldDetails {
  fields: Record<string, string>;
  fieldKeys: Record<string, string>;
}

/**
 * Localize a `details.fields` map: each value is resolved through the catalog
 * with the value itself as fallback, so a value that IS a message key (e.g.
 * `validation.required`) is localized while a plain English string passes
 * through unchanged (M27 T27.4). Other detail keys are left as-is.
 */
function localizeDetails(
  details: Record<string, unknown>,
  locale: string,
  params?: Record<string, string | number>,
  words?: FieldWords,
): Record<string, unknown> {
  const fields = details.fields;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return details;
  const localized: Record<string, string> = {};
  const fieldKeys: Record<string, string> = {};
  const own = (details.fieldParams ?? {}) as FieldParams;
  for (const [field, value] of Object.entries(fields as Record<string, unknown>)) {
    localized[field] =
      typeof value === "string"
        ? resolveMessage(value, locale, {
            params: {
              ...params,
              ...own[field],
              ...withTerms(words?.[field]?.params, words?.[field]?.terms, locale),
            },
            fallback: value,
          })
        : String(value);
    // A value that IS a registered key names its own rejection. One that is a
    // sentence somebody wrote at the throw site names none, and says so with
    // the generic key rather than with the sentence.
    fieldKeys[field] = typeof value === "string" && keyExists(value) ? value : INVALID_FIELD_KEY;
  }
  return { ...details, fields: localized, fieldKeys };
}

/**
 * How long a refused caller is asked to wait, when the response says (M80
 * T80.6 AC3): the `Retry-After` header, read back as a number.
 *
 * Read from the reply rather than computed, so the body can never disagree with
 * the header a generic HTTP client acts on, and so a 429 that sets no header
 * (a per-account quota with no window to name) claims nothing.
 */
function retryAfterSeconds(reply: FastifyReply): number | undefined {
  const header = reply.getHeader("retry-after");
  const seconds = Number(Array.isArray(header) ? header[0] : header);
  return header !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * What `@fastify/multipart` aborts with, in the contract envelope (#924, #1038).
 *
 * 🔴 The parser aborts BEFORE any handler, so nothing in a route file can see
 * these and everything about them was wrong at once: the status was the
 * plugin's, the code was `BAD_REQUEST` passed through by the generic sub-500
 * branch below — a 400's code on a 413 and on a 406 — and the message was the
 * plugin's literal English string, the one refusal on the upload surface a
 * Persian client saw in English.
 *
 * Aborting at the parser is the CORRECT engineering: refusing before the file
 * is buffered is the whole point of the limit, and it must never be replaced by
 * reading the bytes to measure them. Only the answer it produces was wrong.
 *
 * **Two of the plugin's statuses are overridden, and that is the whole of the
 * status change.** 406 means "nothing I can produce satisfies your `Accept`"
 * (RFC 9110 §15.5.7); it is not about the body the caller sent. The plugin uses
 * it for a body that is not multipart — which is 415's sentence exactly — and
 * for a field whose declared JSON is not JSON, which is a malformed body and so
 * a 400. Keeping 406 would have meant declaring a fourth status on nine routes
 * for a distinction no client can act on, and it would have LEFT the split it
 * was supposed to close: `Content-Type: application/xml` on the same route is
 * already answered 415 by Fastify's own content-type check. One fact, one
 * status. `docs/api-versioning.md` carries the row.
 *
 * Keyed by the plugin's own error codes; `pre-handler-refusals.test.ts` asserts
 * this table covers every sub-500 error the INSTALLED version defines, read out
 * of its source rather than from a list written here — so a version that adds
 * one reddens rather than falling through to the generic branch.
 */
const PRE_HANDLER_REFUSALS: Readonly<
  Record<
    string,
    {
      /**
       * The status the client sees — always written out, never inherited from
       * the error. Two of these differ from the plugin's own choice, and an
       * inherited status would make the difference invisible here and
       * unassertable there; `pre-handler-refusals.test.ts` compares every row
       * against the installed package and names the two that may disagree.
       */
      status: number;
      code: string;
      messageKey: string;
      params?: Record<string, string | number>;
    }
  >
> = {
  FST_REQ_FILE_TOO_LARGE: {
    status: 413,
    // `MEDIA_TOO_LARGE`, the same code the per-kind 422 uses, because it is the
    // same fact to the caller and has the same remedy — send a smaller file.
    // The status is what separates them: 413 is "bigger than the request may
    // carry", 422 is "bigger than this KIND's policy allows".
    code: ERROR_CODES.MEDIA_TOO_LARGE,
    // Filled per request from `request.uploadCeilingBytes` when a caller
    // narrowed the parser's limit; this is the fallback for the routes that
    // take the instance-wide one. The KEY comes from the helper too, because the
    // unit the sentence names is chosen from the value (#1026).
    ...byteLimitRefusal(OVER_REQUEST_CEILING, MULTIPART_REQUEST_CEILING_BYTES),
  },
  FST_FILES_LIMIT: {
    status: 413,
    code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    messageKey: "upload.too_many_files",
    params: { max: MULTIPART_FILE_LIMIT },
  },
  FST_PARTS_LIMIT: {
    status: 413,
    code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    messageKey: "upload.too_many_parts",
  },
  FST_FIELDS_LIMIT: {
    status: 413,
    code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    messageKey: "upload.too_many_parts",
  },
  FST_INVALID_MULTIPART_CONTENT_TYPE: {
    status: 415,
    code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    // The key the controller's own guard could never reach: `request.file()`
    // THROWS on a non-multipart content type, so the `if (!data)` below it never
    // ran for this case and a translation that exists in both locales was dead.
    messageKey: "media.expected_multipart",
  },
  FST_INVALID_JSON_FIELD_ERROR: {
    status: 400,
    code: ERROR_CODES.MULTIPART_INVALID,
    messageKey: "upload.malformed_multipart",
  },
  FST_PROTO_VIOLATION: {
    status: 400,
    code: ERROR_CODES.MULTIPART_INVALID,
    messageKey: "upload.malformed_multipart",
  },
  FST_MP_PREMATURE_CLOSE: {
    status: 400,
    code: ERROR_CODES.MULTIPART_INVALID,
    messageKey: "upload.malformed_multipart",
  },
};

/**
 * The statuses the table above can produce, for the routes that must declare
 * them — 400, 413 and 415. Derived from the table rather than written out, and
 * read by `thrown-status-declarations.test.ts` rather than repeated there: a
 * status that reached the table without reaching the route declarations is the
 * shape #924 reported, and a list in a third place is how it comes back.
 */
export const MULTIPART_REFUSAL_STATUSES: readonly number[] = [
  ...new Set(Object.values(PRE_HANDLER_REFUSALS).map((row) => row.status)),
].sort((a, b) => a - b);

/**
 * The code a refusal carries when nothing else named one — keyed by its STATUS.
 *
 * 🔴 The generic branch used to answer every sub-500 framework error with
 * `BAD_REQUEST`, which is the name of 400. On a 413, a 414 or a 415 that is a
 * response contradicting itself: a client switching on `error.code` and one
 * switching on the status reach different conclusions about the same refusal
 * (#1038). The rule this table enforces is narrow and checkable — **a code may
 * not name a status other than its own.**
 *
 * 404 takes `NOT_FOUND` but no catalogue entry: it is thrown across the app
 * with precise English fallbacks ("Case not found.") that a catalogue entry
 * would override. The three added for this are thrown by nobody, so their
 * catalogue wording is the only wording they have.
 *
 * A status with no row keeps `BAD_REQUEST` — and `pre-handler-refusals.test.ts`
 * asserts there is no such status among the ones the installed framework and
 * plugins can actually produce.
 */
const CODE_FOR_STATUS: Readonly<Record<number, string>> = {
  404: ERROR_CODES.NOT_FOUND,
  413: ERROR_CODES.PAYLOAD_TOO_LARGE,
  414: ERROR_CODES.URI_TOO_LONG,
  415: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
};

/** The code for a refusal at `status`, defaulting to the 400 it usually is. */
export function codeForStatus(status: number): string {
  return CODE_FOR_STATUS[status] ?? ERROR_CODES.BAD_REQUEST;
}

/** The pre-handler error codes this module answers, for the coverage guard. */
export const PRE_HANDLER_REFUSAL_CODES = Object.keys(PRE_HANDLER_REFUSALS);

/** The status each of those rows answers with, for the guard that compares them. */
export const PRE_HANDLER_REFUSAL_STATUS: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(PRE_HANDLER_REFUSALS).map(([code, row]) => [code, row.status]),
);

/**
 * The message keys those rows resolve, for the guard that every locale has them.
 *
 * A key missing from a locale is not a missing translation — `resolveMessage`
 * falls through to the `fallback`, which on this path is the LIBRARY's English
 * string. That is the exact defect #924 and #1038 reported, so the absence is
 * asserted rather than assumed.
 */
export const PRE_HANDLER_REFUSAL_KEYS = [
  ...new Set(Object.values(PRE_HANDLER_REFUSALS).map((row) => row.messageKey)),
];

/**
 * The keys this module answers with on its own account, for the list of error
 * keys (M80 T80.6): the parser's refusals, a status the framework chose, a
 * request that failed its schema, a route nobody has, and the exception nobody
 * expected. Everything else is thrown, and `scripts/error-keys/scan.ts` reads
 * it at the throw.
 */
export const HANDLER_ERROR_KEYS: ReadonlyArray<{ key: string; status: number; code: string }> = [
  ...Object.values(PRE_HANDLER_REFUSALS).flatMap((row) =>
    // The over-ceiling refusal names its unit from the value (#1026), so it has three keys.
    (row.messageKey === OVER_REQUEST_CEILING.mb
      ? [OVER_REQUEST_CEILING.mb, OVER_REQUEST_CEILING.kb, OVER_REQUEST_CEILING.bytes]
      : [row.messageKey]
    ).map((key) => ({ key, status: row.status, code: row.code })),
  ),
  ...[400, ...Object.keys(CODE_FOR_STATUS).map(Number)].map((status) => ({
    key: defaultErrorKey(codeForStatus(status)),
    status,
    code: codeForStatus(status),
  })),
  {
    key: defaultErrorKey(ERROR_CODES.REQUEST_VALIDATION),
    status: 400,
    code: ERROR_CODES.REQUEST_VALIDATION,
  },
  {
    key: defaultErrorKey(ERROR_CODES.INTERNAL_SERVER_ERROR),
    status: 500,
    code: ERROR_CODES.INTERNAL_SERVER_ERROR,
  },
];

/**
 * The keys this module puts on a field on its own account (`details.fieldKeys`,
 * #349): what the request schema refused it for, and the key of a field whose
 * throw site wrote a sentence.
 */
export const HANDLER_FIELD_KEYS: ReadonlyArray<{ key: string; status: number; code: string }> = [
  ...[...Object.values(AJV_KEYWORD_KEY), INVALID_FIELD_KEY].map((key) => ({
    key,
    status: 400,
    code: ERROR_CODES.REQUEST_VALIDATION,
  })),
  { key: INVALID_FIELD_KEY, status: 422, code: ERROR_CODES.VALIDATION_FAILED },
];

/** The statuses `CODE_FOR_STATUS` names, for the coverage guard. */
export const CODED_STATUSES = Object.keys(CODE_FOR_STATUS).map(Number);

/**
 * The contract envelope for an error Fastify raises BEFORE routing (#876).
 *
 * 🔴 `setErrorHandler` never sees these. A path segment over `maxParamLength`,
 * a URL the parser cannot decode, an async constraint that throws — each is
 * answered by the framework itself, from a body shaped
 * `{ error, code, message, statusCode }`. That is the one response in the API a
 * client written against `{ error: { code, message } }` cannot parse, and it is
 * reachable on every route that takes a path parameter. The not-found handler
 * below was written for exactly this reason and covers a different door.
 *
 * Header-only locale resolution, deliberately, on the 429 precedent: this runs
 * without a route context, and paying for a Redis read and a settings query to
 * tell a caller their URL is malformed is an amplifier rather than a courtesy.
 *
 * The status Fastify chose is kept — 400 for a bad URL, 414 for an over-long
 * segment — because it is the right one; only the body changes. 414 is a
 * transport-level answer like 413 and is not declared per operation (a 429 is: once, shared).
 * Its CODE is `URI_TOO_LONG`, not `BAD_REQUEST`: the code names the status it
 * arrives on, here and in the handler, from one table (#1038).
 */
export function frameworkErrorResponse(
  error: Error & { statusCode?: number },
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const locale = languageOfHeader(request.headers["accept-language"]);
  const status = typeof error.statusCode === "number" ? error.statusCode : 400;
  // The same rule as the handler's: the code names the status it arrived on.
  // 414 was the reason this function exists and was the one carrying 400's code.
  const code = codeForStatus(status);
  void reply.code(status).send({
    error: {
      code,
      key: defaultErrorKey(code),
      message: resolveErrorMessage(code, locale, error.message),
    },
  });
}

/**
 * Central place every thrown error in the app funnels through. Route
 * handlers and services just `throw` — this is the only place that decides
 * what status code and response shape the client actually sees.
 *
 * The response envelope is always `{ error: { code, key, message, details? } }`:
 * `code` is a stable machine code from the registry, `key` says which refusal
 * of that kind this is (M80 T80.6, `src/i18n/error-keys.ts`), `message` is resolved
 * through the i18n catalog seam (English today, localized by M27), and
 * `details` carries structured extras such as per-field validation messages.
 */
/**
 * The kernel's answer to a request no route matched: the envelope 404, which
 * a module's decorator may turn into a redirect (M76 T76.2).
 */
const answerNotFound: NotFoundCall = () => Promise.resolve(NOT_FOUND);

/** What a client is asked to wait before it sends a request the database gave up on again. */
const DATABASE_RETRY_AFTER_SECONDS = 5;

export default fp(function errorHandlerPlugin(fastify: FastifyInstance) {
  fastify.setErrorHandler(async (thrown: Error, request: FastifyRequest, reply: FastifyReply) => {
    // F-313: a model provider's failure is a 502 with a registered key and its
    // CLASS (never the vendor's words, which can carry a credential).
    // #292: a statement PostgreSQL ended at one of the session's limits is a
    // 503 the client may send again, and not a defect of the request.
    const limit = limitThatEnded(thrown);
    const error: Error =
      thrown instanceof ProviderError
        ? new BadGatewayError(
            { errorClass: thrown.errorClass },
            { messageKey: "automation.provider_failed", params: { errorClass: thrown.errorClass } },
          )
        : limit
          ? new ServiceUnavailableError({ messageKey: "database.took_too_long" })
          : thrown;
    if (limit) {
      error.cause = thrown;
      void reply.header("retry-after", String(DATABASE_RETRY_AFTER_SECONDS));
    }
    /**
     * 🔒 A 429 resolves its language from the header alone — no cache read, no
     * query (#685 AC1, kept working through #683).
     *
     * `resolveRequestLocale` validates against the ENABLED set, which is a
     * Redis read and a settings query on a miss. That is the right price for an
     * ordinary response and the wrong one here: a rate limit is issued exactly
     * when the system is under load, and an address block is issued to a caller
     * who is hostile by definition. Paying for I/O to tell them so is the
     * amplifier both paths are shaped to avoid.
     *
     * It also makes #683's guarantee structural rather than coincidental. The
     * limiter's 429 and the abuse gate's are now the same string produced by
     * the same function, so they cannot drift apart the way two independently
     * "equivalent" resolutions would — which is what they were before, and why
     * `abuse-control.test.ts` pins a Farsi refusal for a locale this instance
     * has DISABLED: that is the one observable the two resolutions disagree on.
     */
    const rateLimited = error instanceof AppError && error.code === ERROR_CODES.RATE_LIMITED;
    const locale = rateLimited
      ? languageOfHeader(request.headers["accept-language"])
      : await resolveRequestLocale(request);

    if (error instanceof AppError) {
      // A deliberate 5xx is an INSTANCE fault the caller cannot fix (#1098) —
      // a provider or an effect this build does not have. It is answered in
      // the envelope like any refusal, and it is logged like any 500, because
      // it is precisely the thing somebody should be paged about.
      if (error.statusCode >= 500) request.log.error({ err: error }, error.message);
      // A lost file is a 404 to the caller and news to whoever runs the
      // instance (#192): the record says it is there.
      else if (error instanceof StoredObjectMissingError) {
        request.log.warn({ storageKey: error.storageKey }, error.message);
      }
      // A granular messageKey localizes precisely; otherwise the coarse code is
      // used as the key with the throw's English string as fallback.
      const said = withTerms(error.messageParams, error.messageTerms, locale);
      const message = error.messageKey
        ? resolveMessage(error.messageKey, locale, {
            params: said,
            fallback: error.message,
          })
        : error.says
          ? wordOf(error.says, locale)
          : resolveErrorMessage(error.code, locale, error.message);
      // A limit that knows its window says so in the header (M81 T81.18); the
      // body's `retryAfterSeconds` is then read back from it, as for every 429.
      if (error instanceof LimitReachedError && reply.getHeader("retry-after") === undefined) {
        void reply.header("retry-after", String(error.retryAfterSeconds));
      }
      const wait = error.statusCode === 429 ? retryAfterSeconds(reply) : undefined;
      const details =
        error.details || wait !== undefined
          ? {
              ...(error.details
                ? localizeDetails(error.details, locale, said, error.fieldWords)
                : {}),
              ...(wait !== undefined ? { retryAfterSeconds: wait } : {}),
            }
          : undefined;
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          key: errorKeyOf(error),
          message,
          ...(details ? { details } : {}),
        },
      });
    }

    // Fastify's own schema-validation errors carry a `.validation` array and a
    // 4xx statusCode. Surface them as field-level details instead of masking
    // them with a generic message.
    const fastifyError = error as Error & { statusCode?: number; validation?: AjvError[] };
    if (Array.isArray(fastifyError.validation) && fastifyError.validation.length > 0) {
      return reply.code(fastifyError.statusCode ?? 400).send({
        error: {
          code: ERROR_CODES.REQUEST_VALIDATION,
          key: defaultErrorKey(ERROR_CODES.REQUEST_VALIDATION),
          message: resolveErrorMessage(ERROR_CODES.REQUEST_VALIDATION, locale, error.message),
          details: mapAjvErrors(fastifyError.validation, locale),
        },
      });
    }

    // The parser's aborts, before the generic passthrough below — which is what
    // used to answer them, with a 400's code and the plugin's English string
    // (#924, #1038).
    const refusal = PRE_HANDLER_REFUSALS[(fastifyError as { code?: string }).code ?? ""];
    if (refusal) {
      // The ceiling the message names is the one that actually applied: the
      // admin upload narrows the parser's limit to the policy's, and the abort
      // arrives carrying nothing but a code, so the narrowing caller records it.
      const narrowed = request.uploadCeilingBytes;
      // 🔴 The narrowed ceiling is a POLICY's, so it is the one that can be
      // sub-megabyte — and the unit has to be chosen from the value rather than
      // baked into the sentence, or a 500 KB policy reports "0 MB" (#1026).
      // That makes the message key vary too, so it is re-read here rather than
      // taken from the table above.
      const narrowedRefusal =
        refusal.messageKey === OVER_REQUEST_CEILING.mb && narrowed !== undefined
          ? byteLimitRefusal(OVER_REQUEST_CEILING, narrowed)
          : { messageKey: refusal.messageKey, params: refusal.params };
      return reply.code(refusal.status).send({
        error: {
          code: refusal.code,
          key: narrowedRefusal.messageKey,
          message: resolveMessage(narrowedRefusal.messageKey, locale, {
            params: narrowedRefusal.params,
            fallback: error.message,
          }),
        },
      });
    }

    // Any other error that already carries a 4xx statusCode (e.g. Fastify's own
    // not-found / bad-content-type) — its message passes through as-is, but its
    // CODE names its own status rather than 400's (#1038).
    if (typeof fastifyError.statusCode === "number" && fastifyError.statusCode < 500) {
      const code = codeForStatus(fastifyError.statusCode);
      return reply.code(fastifyError.statusCode).send({
        error: {
          code,
          key: defaultErrorKey(code),
          message: resolveErrorMessage(code, locale, error.message),
        },
      });
    }

    request.log.error(error);
    return reply.code(500).send({
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        key: defaultErrorKey(ERROR_CODES.INTERNAL_SERVER_ERROR),
        message: resolveErrorMessage(
          ERROR_CODES.INTERNAL_SERVER_ERROR,
          locale,
          "Something went wrong.",
        ),
      },
    });
  });

  /**
   * A request for a route that does not exist never reaches the error handler
   * above — Fastify answers it from its own not-found path, which serialises
   * `{ message, error, statusCode }` and would be the one response in the whole
   * API that does not match the contract. A client written against the envelope
   * would fail to parse a simple typo in a URL.
   */
  fastify.setNotFoundHandler(async (request: FastifyRequest, reply: FastifyReply) => {
    /**
     * A module may answer in the envelope's place (M76 T76.2): content serves
     * a moved page BEFORE the not-found response and collects the ones that
     * did not move (M47 T47.1a, T47.1d), by decorating `kernel.http.notFound`.
     * Here, and not in an `onRequest` hook: a request that matched a route
     * never reaches this handler, so a decorator costs it nothing.
     */
    const answer = await decorated(
      HTTP_NOT_FOUND,
      answerNotFound,
    )({
      url: request.url,
      method: request.method,
      referrer: request.headers.referer ?? null,
    });
    if (answer.kind === "redirect") {
      // The stored target is the readable IRI (`/کیف-چرم` — M61 #459, `keep`
      // slugs); an HTTP header is bytes, and Node refuses non-ASCII in
      // `location` outright — the redirect would resolve and then 500 at the
      // header. So the wire boundary encodes (RFC 3986), and ONLY when needed:
      // an ASCII target — including one an operator stored pre-encoded —
      // passes untouched, so nothing double-encodes.
      const target = /[^\x20-\x7e]/.test(answer.target) ? encodeURI(answer.target) : answer.target;
      return reply.code(answer.statusCode).redirect(target, answer.statusCode);
    }

    const locale = await resolveRequestLocale(request);
    return reply.code(404).send({
      error: {
        code: ERROR_CODES.NOT_FOUND,
        key: defaultErrorKey(ERROR_CODES.NOT_FOUND),
        message: resolveErrorMessage(ERROR_CODES.NOT_FOUND, locale, "Not found."),
      },
    });
  });
});
