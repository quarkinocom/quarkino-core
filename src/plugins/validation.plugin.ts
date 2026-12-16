import fp from "fastify-plugin";
import { Ajv, type Options as AjvOptions } from "ajv";
import addFormatsModule from "ajv-formats";
import type { FastifySchemaCompiler, FastifySchema } from "fastify";
import type { SharedSchema } from "../models/shared.schemas.js";

/**
 * Request validation, configured **per HTTP part** (T-BUG-API-01).
 *
 * Fastify's defaults are `removeAdditional: true` + `coerceTypes: "array"`
 * applied to every part at once, and that combination made two things untrue:
 *
 *  1. `additionalProperties: false` — declared 189 times across 48 schema files
 *     — rejected nothing. An undeclared property was silently DELETED from the
 *     body before the handler saw it, and the caller got a 200. That is OWASP
 *     API6:2019 (Mass Assignment): binding client data to a model without
 *     whitelist filtering. A misspelled field on an update was discarded and
 *     reported as saved.
 *  2. Types were silently coerced on JSON bodies, so `["a@b.c"]` was unwrapped
 *     and accepted where a string was declared, and `null` on an integer field
 *     became `0`.
 *
 * The fix is not one stricter global object, because the right answer genuinely
 * differs by part:
 *
 * | part          | removeAdditional | coerceTypes | why                                   |
 * |---------------|------------------|-------------|---------------------------------------|
 * | body          | false (refuse)   | false       | JSON carries real types; a string for |
 * |               |                  |             | a number is a caller bug, not ours.   |
 * | querystring   | false (refuse)   | "array"     | everything arrives as text — coercion |
 * | params        | false (refuse)   | "array"     | is the entire point here.             |
 * | headers       | true (drop)      | "array"     | unknown headers are NORMAL. Refusing  |
 * |               |                  |             | them would break proxies and tracing. |
 *
 * `allErrors` stays **off** on purpose. Fastify disabled it in its own defaults
 * because `allErrors: true` is a documented denial-of-service vector — a crafted
 * payload can force unbounded error accumulation. Returning every bad field at
 * once is desirable, but not at that price and not without bounds proved first.
 *
 * @see https://owasp.org/API-Security/editions/2019/en/0xa6-mass-assignment/
 * @see https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/
 * @see https://github.com/fastify/fastify/commit/74c3157 (allErrors DoS)
 */

/** Shared with Fastify's own defaults except where the table above diverges. */
const BASE_OPTIONS: AjvOptions = {
  useDefaults: true,
  // Deliberately false — see the DoS note above. Do not "improve" this.
  allErrors: false,
  // Fastify sets this so a schema can be compiled more than once (e.g. the same
  // shared shape reused across routes) without AJV complaining.
  addUsedSchema: false,
};

/**
 * `ajv-formats` is CommonJS with no `exports` map, so under `NodeNext` TypeScript
 * resolves the module namespace rather than the callable default even though
 * Node's own interop hands us the function at runtime. Unwrap whichever we get.
 * Fastify's own compiler does the equivalent with `require("ajv-formats")(ajv)`
 * — the formats are not optional, since `date-time` (44 uses), `email` (13) and
 * `date` (2) appear across the schemas and would otherwise silently stop being
 * validated.
 */
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv) => void;

function buildAjv(overrides: AjvOptions, schemas: readonly SharedSchema[]): Ajv {
  const ajv = new Ajv({ ...BASE_OPTIONS, ...overrides });
  // `format: "email" | "uri" | "date-time" | ...` is used throughout the
  // schemas and Fastify's built-in compiler wires these up; ours must too.
  addFormats(ajv);
  // What a route names by `$ref` (#1109). `fastify.addSchema` reaches Fastify's
  // OWN compiler; this one builds its instances itself, so it is handed the
  // same list the swagger plugin registers.
  for (const schema of schemas) ajv.addSchema(schema);
  return ajv;
}

/** The table at the head of this file, one row per part. */
const PART_OPTIONS = {
  body: { removeAdditional: false, coerceTypes: false },
  querystring: { removeAdditional: false, coerceTypes: "array" },
  params: { removeAdditional: false, coerceTypes: "array" },
  headers: { removeAdditional: true, coerceTypes: "array" },
} as const satisfies Record<string, AjvOptions>;

type HttpPart = keyof typeof PART_OPTIONS;
type Validators = Readonly<Record<HttpPart, Ajv>>;

function isHttpPart(value: string | undefined): value is HttpPart {
  return value !== undefined && value in PART_OPTIONS;
}

/**
 * One instance per part, for each distinct list of shared schemas: built once
 * and reused, matching what Fastify's own compiler does — compiling per
 * request would be a real cost. Kept per list rather than per app because
 * `buildApp` runs many times in one test process, and every app of the same
 * units is handed the same schemas: an instance's compiled schemas are then
 * shared across them, as they were when the list was one constant (M76
 * T76.2). A list is its `$id`s, and the same objects under them.
 */
const validatorsByList = new Map<
  string,
  { readonly schemas: readonly SharedSchema[]; readonly validators: Validators }
>();

function validatorsFor(schemas: readonly SharedSchema[]): Validators {
  const key = schemas.map((schema) => schema.$id).join("\n");
  const built = validatorsByList.get(key);
  if (built && built.schemas.every((schema, index) => schema === schemas[index])) {
    return built.validators;
  }
  const validators = Object.freeze(
    Object.fromEntries(
      Object.entries(PART_OPTIONS).map(([part, options]) => [part, buildAjv(options, schemas)]),
    ) as Record<HttpPart, Ajv>,
  );
  validatorsByList.set(key, { schemas, validators });
  return validators;
}

/**
 * `?locale=` is a PROTOCOL-level query parameter, not a per-endpoint one:
 * `resolveRequestLocale` (src/i18n/request-locale.ts) reads `request.query.locale`
 * on every request and documents it as the highest-priority locale source,
 * winning over `Accept-Language` and over the user's stored preference.
 *
 * Almost no query schema declares it, because it never needed declaring — the
 * old `removeAdditional: true` dropped it from `request.query` silently and the
 * locale plugin had already read it. Under strict validation that same request
 * would now be a 400 on nearly every endpoint that has a query schema at all.
 *
 * Declaring it in seventy-odd schemas would be seventy chances to forget, so it
 * is injected once, here, where the rule "every request carries an optional
 * locale" actually lives. A schema that declares `locale` itself is left alone.
 */
function withProtocolQueryParams(schema: FastifySchema): FastifySchema {
  if (typeof schema !== "object" || schema === null) return schema;
  const object = schema as FastifySchema & { type?: unknown; properties?: Record<string, unknown> };
  if (object.type !== "object" || !object.properties) return schema;
  if ("locale" in object.properties) return schema;
  return {
    ...object,
    properties: { ...object.properties, locale: { type: "string" } },
  } as FastifySchema;
}

/**
 * The compiler Fastify calls once per route+part at registration time. An
 * unrecognised part falls back to the body (strictest) instance rather than
 * silently skipping validation.
 */
export function validatorCompilerFor(
  schemas: readonly SharedSchema[],
): FastifySchemaCompiler<FastifySchema> {
  const validators = validatorsFor(schemas);
  return ({ schema, httpPart }) => {
    const ajv = isHttpPart(httpPart) ? validators[httpPart] : validators.body;
    return ajv.compile(httpPart === "querystring" ? withProtocolQueryParams(schema) : schema);
  };
}

export interface ValidationPluginOptions {
  /** The composed shared schemas (`sharedSchemasOf`), which the swagger plugin registers too. */
  readonly schemas: readonly SharedSchema[];
}

export default fp<ValidationPluginOptions>(
  (fastify, options, done) => {
    fastify.setValidatorCompiler(validatorCompilerFor(options.schemas));
    done();
  },
  { name: "validation" },
);
