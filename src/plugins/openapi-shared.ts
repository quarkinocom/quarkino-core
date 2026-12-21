/**
 * What the OpenAPI document says once, for every operation it applies to.
 *
 * Applied to the finished document by `swagger.plugin.ts`, never to the route
 * schemas: nothing here reaches a validator or a serializer, so a request that
 * is served today is served the same way, and a body is written as it was.
 */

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
