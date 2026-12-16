import { expect } from "vitest";
import { ERROR_CODES } from "../../src/i18n/error-codes.js";
import { publishedErrorKeys } from "../../src/i18n/error-keys.js";
import type { LightMyRequestResponse } from "fastify";

/**
 * Response-contract assertions (M30 T30.6).
 *
 * Every failing request in this API returns one envelope —
 * `{ error: { code, message, details? } }` — with `code` drawn from the
 * {@link ERROR_CODES} registry. Asserting only `res.statusCode` lets an
 * endpoint drift off that envelope, or invent a code no client knows, while its
 * tests stay green. These helpers assert the shape and the registry membership
 * together, so the contract is checked wherever an error is expected rather
 * than only in the cross-cutting sweep.
 */

const REGISTERED: ReadonlySet<string> = new Set(Object.values(ERROR_CODES));

/** Keys that must never appear in a response body, at any depth. */
const FORBIDDEN_KEYS = [
  "passwordHash",
  "password_hash",
  "twoFactorSecret",
  "two_factor_secret",
  "recoveryCodes",
  "recovery_codes",
  "recoveryCodeHashes",
  "tokenHash",
  "token_hash",
  "refreshToken",
  "refresh_token",
  "accessToken",
  "access_token",
  "otpHash",
  "otp_hash",
  "emailVerificationTokenHash",
] as const;

interface ErrorEnvelope {
  code?: unknown;
  key?: unknown;
  message?: unknown;
  details?: { fields?: Record<string, string> } & Record<string, unknown>;
}

function parse(res: LightMyRequestResponse): ErrorEnvelope {
  let body: unknown;
  try {
    body = res.json();
  } catch {
    throw new Error(
      `expected the error envelope but the body is not JSON ` +
        `(status ${res.statusCode}): ${res.body.slice(0, 120)}`,
    );
  }
  const envelope = (body as { error?: ErrorEnvelope }).error;
  if (!envelope || typeof envelope !== "object") {
    throw new Error(
      `expected { error: { code, message } } but got ${JSON.stringify(body).slice(0, 160)}`,
    );
  }
  return envelope;
}

/**
 * Assert a failing response: the status, the envelope shape, and that `code` is
 * both the one expected and a member of the registry. Returns the envelope so a
 * test can go on to assert `details`.
 */
export function expectError(
  res: LightMyRequestResponse,
  status: number,
  code?: keyof typeof ERROR_CODES,
): ErrorEnvelope {
  const envelope = parse(res);
  expect(
    res.statusCode,
    `expected ${status} but got ${res.statusCode}: ${res.body.slice(0, 120)}`,
  ).toBe(status);
  expect(typeof envelope.code, `error.code must be a string, got ${typeof envelope.code}`).toBe(
    "string",
  );
  expect(
    typeof envelope.message,
    `error.message must be a string, got ${typeof envelope.message}`,
  ).toBe("string");
  expect(
    REGISTERED.has(String(envelope.code)),
    `"${String(envelope.code)}" is not in the ERROR_CODES registry — ` +
      `add it to src/i18n/error-codes.ts or use a registered code`,
  ).toBe(true);
  // Every refusal says which one it is, and says it with a key the published
  // list has (M80 T80.6). The list is read off the throw sites; this is the
  // other direction, read off what a request was actually answered with, and it
  // is how a key that reached a throw as data and escaped the scan is found.
  expect(typeof envelope.key, `error.key must be a string, got ${typeof envelope.key}`).toBe(
    "string",
  );
  //
  // The list is the one the app built last in this process publishes: the
  // core's, and that of each module outside the core it was composed with
  // (#1381), so a module's own refusal is held to the module's own list.
  expect(
    publishedErrorKeys().includes(String(envelope.key)),
    `"${String(envelope.key)}" is not in the list of error keys — run \`npm run gen:error-keys\`; ` +
      "if the list does not change, the key reaches its throw as data and the site belongs in " +
      "scripts/error-keys/declared.ts; a key of a module outside the core is in the list beside " +
      "its module.ts, which the module's definition hands over as `errorKeys`, and one it hands " +
      "the core as data is declared in error-keys.declared.ts beside it (#1419)",
  ).toBe(true);
  assertNoUnboundPlaceholder(envelope);
  if (code) {
    expect(envelope.code, `expected error code ${code}`).toBe(ERROR_CODES[code]);
  }
  return envelope;
}

/**
 * 🔴 No rendered refusal may still contain a `{placeholder}` (#974, W8.5).
 *
 * An operator was shown `No model provider is configured for {purpose}` —
 * literally, braces and all — because one throw site of a placeholder message
 * did not bind it. TypeScript cannot see that: `params` is
 * `Record<string, string | number>`, so an absent key is as acceptable as any
 * present one.
 *
 * Checked HERE rather than in one test, because here it runs on every refusal
 * the whole endpoint suite asserts — a population no hand-written list could
 * reach, and one that grows with the suite instead of going stale.
 *
 * **What it cannot see, stated rather than implied:** a message no test
 * renders. That is the honest bound of a rendered check, and it is exactly why
 * `test/endpoint/_meta/message-params-bound.test.ts` exists beside it: the
 * static rule reads every throw site, including the ones nothing exercises. The
 * two are complementary, not redundant — this one catches a placeholder the
 * catalogue spells differently from the throw site, which the static rule reads
 * as bound.
 */
function assertNoUnboundPlaceholder(envelope: ErrorEnvelope): void {
  const fields = envelope.details?.fields;
  const rendered: [string, string][] = [["error.message", String(envelope.message ?? "")]];
  /*
   * 🔴 The per-field half, and it is not the same check twice (#1099).
   *
   * `details.fields` values are localised too, and with the ERROR's params —
   * the ones shaped for the one-line banner. So a field whose reason key
   * interpolates something the banner never mentions renders with the brace
   * intact, in the map a panel puts beside the input, while `error.message`
   * above is clean. `channel-admin.service.ts` was one careless key away from
   * exactly that: a required-field reason of `validation.type` would have shown
   * "Must be of type {type}" on every offending field.
   */
  if (fields && typeof fields === "object" && !Array.isArray(fields)) {
    for (const [field, value] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof value === "string") rendered.push([`details.fields.${field}`, value]);
    }
  }
  for (const [where, message] of rendered) {
    const unbound = message.match(/\{\w+\}/g);
    expect(
      unbound,
      `the refusal still carries ${unbound?.join(", ") ?? ""} at ${where} — a parameter the ` +
        `throw site never bound reached the reader (code ${String(envelope.code)}): ${message}`,
    ).toBeNull();
  }
}

/**
 * Assert a **400 `REQUEST_VALIDATION`** that names the offending field — the
 * SCHEMA half of field validation, produced by AJV before a handler runs.
 *
 * The named field is the point: `details.fields` is the contract the admin
 * panel renders inline errors from, so "it 400s" is not enough to prove the
 * endpoint is usable.
 *
 * 🔴 This is not the assertion for a service-level refusal. A domain
 * `ValidationError` is **422 `VALIDATION_FAILED`** (`src/utils/app-error.ts`),
 * and using this helper on one fails with a status mismatch that reads like a
 * bug in the endpoint. Use `expectFieldValidationError` for that half — it
 * exists because the two were being hand-asserted, which is how a 422 comes to
 * be checked for its status and not for the `details.fields` the whole contract
 * is about.
 */
export function expectValidationError(res: LightMyRequestResponse, field?: string): void {
  assertFieldsNamed(expectError(res, 400, "REQUEST_VALIDATION"), field);
}

/**
 * Assert a **422 `VALIDATION_FAILED`** that names the offending field — the
 * SERVICE half, where a rule AJV cannot express refuses a value the schema
 * accepted (a cross-field rule, a scheme, an unknown reference).
 *
 * Same contract, same `details.fields`, different status and different code,
 * because they are produced in different layers. A surface that answers one
 * where its neighbour answers the other is what wave 7 is about.
 */
export function expectFieldValidationError(
  res: LightMyRequestResponse,
  field?: string,
): ErrorEnvelope {
  const envelope = expectError(res, 422, "VALIDATION_FAILED");
  assertFieldsNamed(envelope, field);
  return envelope;
}

function assertFieldsNamed(envelope: ErrorEnvelope, field?: string): void {
  const fields = envelope.details?.fields;
  expect(
    fields && typeof fields === "object",
    `a validation error must carry details.fields; got ${JSON.stringify(envelope.details)}`,
  ).toBe(true);
  if (field) {
    expect(Object.keys(fields ?? {}), `expected details.fields to name "${field}"`).toContain(
      field,
    );
  }
}

/** Every path at which a forbidden key appears, so the failure names the location. */
function findForbidden(value: unknown, path = "body", found: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, i) => findForbidden(item, `${path}[${i}]`, found));
    return found;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if ((FORBIDDEN_KEYS as readonly string[]).includes(key)) found.push(`${path}.${key}`);
      findForbidden(child, `${path}.${key}`, found);
    }
  }
  return found;
}

/**
 * Assert no credential material anywhere in a response body, at any nesting
 * depth. Depth is the whole point: a user object is usually safe at the top
 * level and leaks when it is embedded in an order, a case timeline or a list
 * row that nobody re-checked.
 */
export function expectNoPii(body: unknown): void {
  const leaked = findForbidden(body);
  expect(leaked, `credential material leaked into the response at: ${leaked.join(", ")}`).toEqual(
    [],
  );
}

/** The forbidden key list, exported so the meta-test can prove it is non-empty. */
export const PII_KEYS: readonly string[] = FORBIDDEN_KEYS;

/**
 * Keys that are INTERNAL: an operator's working memory, never a customer's
 * (M37 T37.3b).
 *
 * Separate from {@link FORBIDDEN_KEYS} on purpose. Those are credential
 * material and must not appear in ANY response, admin included. These are
 * perfectly legitimate on an admin payload and a disclosure on a customer one,
 * so the two lists cannot be merged without either weakening the first or
 * breaking every admin CRUD assertion.
 */
const INTERNAL_KEYS = [
  "remark",
  "remarks",
  "remarkCount",
  "internalNote",
  "internalNotes",
  "internalLabels",
  "labelAssignments",
] as const;

/** Every path at which an internal key appears, so a failure names the location. */
function findInternal(value: unknown, path = "body", found: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, i) => findInternal(item, `${path}[${i}]`, found));
    return found;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if ((INTERNAL_KEYS as readonly string[]).includes(key)) found.push(`${path}.${key}`);
      findInternal(child, `${path}.${key}`, found);
    }
  }
  return found;
}

/**
 * Assert no internal annotation anywhere in a CUSTOMER-facing response body.
 *
 * The runtime half of T37.3b. The static half — a sweep over every declared
 * customer-facing response schema — is `internal-annotations.test.ts`, and it
 * is the one that covers an endpoint nobody remembered to call this on.
 */
export function expectNoInternalAnnotations(body: unknown): void {
  const leaked = findInternal(body);
  expect(
    leaked,
    `an internal annotation leaked into a customer-facing response at: ${leaked.join(", ")}`,
  ).toEqual([]);
}

/** The internal key list, exported so the scan and the meta-test share one source. */
export const INTERNAL_ANNOTATION_KEYS: readonly string[] = INTERNAL_KEYS;
