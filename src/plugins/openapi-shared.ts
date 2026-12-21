/**
 * What the OpenAPI document says once, for every operation it applies to.
 *
 * Applied to the finished document by `swagger.plugin.ts`, never to the route
 * schemas: nothing here reaches a validator or a serializer, so a request that
 * is served today is served the same way, and a body is written as it was.
 */

import type { MultipartBody } from "../models/openapi-extensions.js";

type Json = Record<string, unknown>;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** The operations of a document, with where they are. */
export function operationsOf(document: Json): { path: string; method: string; operation: Json }[] {
  const out: { path: string; method: string; operation: Json }[] = [];
  const paths = (document.paths ?? {}) as Record<string, Json>;
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = item[method] as Json | undefined;
      if (operation && typeof operation === "object") out.push({ path, method, operation });
    }
  }
  return out;
}

/** Name of the shared 429 in `components.responses`. */
export const RATE_LIMITED_RESPONSE = "RateLimited";

/**
 * One 429, with the error envelope and `Retry-After`, for every operation that
 * has a rate-limit tier (#91). The tier is stamped on every route by
 * `rateLimit.plugin.ts`, so every one of them can be refused; the few that
 * declared their own 429 by hand (without the header) now point here too.
 */
export function withSharedRateLimitResponse(document: Json): Json {
  const components = (document.components ??= {}) as Json;
  const responses = (components.responses ??= {}) as Json;
  responses[RATE_LIMITED_RESPONSE] = {
    description:
      "Too many requests: the caller's rate-limit tier for this operation is spent. Wait " +
      "`Retry-After` seconds before sending it again.",
    headers: {
      "Retry-After": {
        description: "Whole seconds until the caller may try again.",
        schema: { type: "integer", minimum: 1 },
      },
    },
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
    },
  };
  for (const { operation } of operationsOf(document)) {
    if (operation["x-rate-limit-tier"] === undefined) continue;
    const declared = (operation.responses ??= {}) as Json;
    declared["429"] = { $ref: `#/components/responses/${RATE_LIMITED_RESPONSE}` };
  }
  return document;
}

// ---------------------------------------------------------------------------
// Request headers and multipart bodies (#87)
//
// All of this is DOCUMENTATION. It is added to the finished document, after the
// routes' schemas were compiled, so none of it reaches a validator: a request
// that is served today is served the same way (no `Accept-Language` is
// required, an odd one is still negotiated down to the default, a missing
// `If-Match` is still the service's 422 and not a schema 400).
// ---------------------------------------------------------------------------

/** `components.parameters` names. */
export const ACCEPT_LANGUAGE_PARAMETER = "AcceptLanguage";
export const ACTING_ORGANIZATION_PARAMETER = "ActingOrganization";

const parameterRef = (name: string) => ({ $ref: `#/components/parameters/${name}` });

/** Whether an operation already names a header, whatever its case. */
function declaresHeader(operation: Json, name: string): boolean {
  const parameters = (operation.parameters ?? []) as { in?: string; name?: string }[];
  return parameters.some(
    (parameter) => parameter.in === "header" && parameter.name?.toLowerCase() === name,
  );
}

/**
 * The operations that resolve an acting organisation: the back office's
 * authenticated ones. `authenticateAdmin` reads `X-Organization` on every
 * `/admin` route but the four that answer before a session exists (`public` in
 * `x-authorization`: sign in, sign out, the password reset pair).
 */
export function resolvesActingOrganization(path: string, operation: Json): boolean {
  return path.startsWith("/admin/") && operation["x-authorization"] !== "public";
}

/**
 * `Accept-Language` on every operation (the locale plugin stamps and negotiates
 * every response, errors included), `X-Organization` on the back office's, and
 * a required `If-Match` where a route says (`x-if-match`).
 */
export function withSharedRequestHeaders(document: Json): Json {
  const components = (document.components ??= {}) as Json;
  const parameters = (components.parameters ??= {}) as Json;
  parameters[ACCEPT_LANGUAGE_PARAMETER] = {
    name: "Accept-Language",
    in: "header",
    required: false,
    description:
      "The languages the caller reads, best first (RFC 9110 q-values). The first one this " +
      "instance has words for wins; anything else, or nothing, is the instance's default. " +
      "`?locale=` beats it. Never refused: an unreadable value is the default. The answer " +
      "names its language in `Content-Language`, and error `message`s are in it.",
    schema: { type: "string", examples: ["fa,en;q=0.8"] },
  };
  parameters[ACTING_ORGANIZATION_PARAMETER] = {
    name: "X-Organization",
    in: "header",
    required: false,
    description:
      "The key of the organisation the operator acts as, one of those `GET /me/organizations` " +
      "lists. Absent: the instance's root organisation. An organisation that does not exist " +
      "and one the operator is not in are both refused 403 `authz.organization_unknown_or_not_a_member`.",
    schema: { type: "string", examples: ["acme"] },
  };

  for (const { path, operation } of operationsOf(document)) {
    const wanted: Json[] = [];
    if (!declaresHeader(operation, "accept-language")) {
      wanted.push(parameterRef(ACCEPT_LANGUAGE_PARAMETER));
    }
    if (
      resolvesActingOrganization(path, operation) &&
      !declaresHeader(operation, "x-organization")
    ) {
      wanted.push(parameterRef(ACTING_ORGANIZATION_PARAMETER));
    }
    // In the form the order-draft writes carry (`draftMutationHeadersSchema`).
    if (operation["x-if-match"] === "required" && !declaresHeader(operation, "if-match")) {
      wanted.push({
        in: "header",
        name: "if-match",
        required: true,
        schema: { type: "string", minLength: 1, maxLength: 20 },
      });
    }
    delete operation["x-if-match"];
    if (wanted.length > 0) {
      operation.parameters = [...((operation.parameters ?? []) as Json[]), ...wanted];
    }
  }
  return document;
}

/**
 * `requestBody` for every operation that declared `x-multipart`.
 *
 * Not a route `body` schema on purpose: the JSON-body validator would run on
 * the multipart request and refuse it, and the parser reads the parts itself.
 */
export function withMultipartBodies(document: Json): Json {
  for (const { operation } of operationsOf(document)) {
    const declared = operation["x-multipart"] as MultipartBody | undefined;
    if (!declared) continue;
    delete operation["x-multipart"];
    const properties: Json = {};
    for (const [name, field] of Object.entries(declared.fields ?? {})) {
      properties[name] = { type: "string", description: field.description };
    }
    properties[declared.file.name] = {
      type: "string",
      format: "binary",
      description: declared.file.description,
    };
    const required = [
      ...Object.entries(declared.fields ?? {})
        .filter(([, field]) => field.required)
        .map(([name]) => name),
      declared.file.name,
    ];
    operation.requestBody = {
      required: true,
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            properties,
            required,
            ...(declared.anyField
              ? { additionalProperties: { type: "string", description: declared.anyField } }
              : {}),
          },
        },
      },
    };
  }
  return document;
}
