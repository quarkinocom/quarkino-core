/**
 * What the OpenAPI document says once, for every operation it applies to.
 *
 * Applied to the finished document by `swagger.plugin.ts`, never to the route
 * schemas: nothing here reaches a validator or a serializer, so a request that
 * is served today is served the same way, and a body is written as it was.
 */

import type { MultipartBody } from "../models/openapi-extensions.js";
import { IF_MATCH_DESCRIPTION } from "../models/order/order.schemas.js";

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
        description: IF_MATCH_DESCRIPTION,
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

// ---------------------------------------------------------------------------
// The ceiling of money (#86)
// ---------------------------------------------------------------------------

/**
 * A money property: an integer of a currency's minor units, named `…Minor` or
 * `…Cents` (both are minor units: the second is the older spelling that the
 * order desk and the order's own columns kept).
 */
const MONEY_PROPERTY = /(Minor|Cents)$/;

/** Where a schema sits, so an exclusion can say which one it means. */
export interface MoneyRoot {
  kind: "schema" | "operation" | "webhook";
  /** The component's name, the operation's path, or the webhook's name. */
  name: string;
  method?: string;
  side?: "request" | "response";
}

/**
 * Money properties that carry NO `maximum` on purpose: values that are computed
 * rather than stored or authored, and may honestly pass 32 bits. Each says why.
 * A new one is a decision, in the open: the test fails on a money property that
 * has neither a maximum nor an entry here, and on an entry that matches nothing.
 */
export interface MoneyExclusion {
  reason: string;
  root: (root: MoneyRoot) => boolean;
  /** The property's path inside its root: `money.tax.totalMinor`, `kinds[].totalMinor`. */
  property: RegExp;
}

export const MONEY_EXCLUSIONS: readonly MoneyExclusion[] = [
  {
    reason:
      "A cart's computed sums (lines × quantity, charges, tax). Nothing is stored from them: " +
      "the order made from a cart is refused above the ceiling at checkout (422 `money.amount_too_large`).",
    root: (root) => root.kind === "schema" && root.name === "Cart",
    property: /^money\./,
  },
  {
    reason:
      "An estimate of what a bulk translation costs, and what the translation memory saved: " +
      "sums of vendor spend over many calls, never a stored price.",
    root: (root) =>
      root.kind === "operation" &&
      /^\/admin\/i18n\/(bulk-translate|translation-memory)/.test(root.name),
    property: /(^|\.)(estimatedCostMinor|estimatedAvoidedCostMinor|avoidedCostMinor)$/,
  },
  {
    reason:
      "A wallet's drift is the sum of its whole ledger minus its balance, and a statement's " +
      "total per kind is a sum over a period: aggregates of entries, each of which fits, " +
      "and neither is a column.",
    root: () => true,
    property: /(^|\.)(driftMinor|kinds\[\]\.totalMinor)$/,
  },
];

export interface MoneyCeilingReport {
  /** Properties that were given the ceiling. */
  set: number;
  /** Properties that already had a maximum, left as they were. */
  kept: { where: string; maximum: number }[];
  /** How many properties each entry of `MONEY_EXCLUSIONS` left alone (by index). */
  excluded: number[];
}

const integerTyped = (schema: Json): boolean => [schema.type].flat().includes("integer");

/**
 * `maximum: <ceiling>` on every money property of the finished document, request
 * and response side, except the table's. A copy is returned, never the objects
 * the routes were registered with: the route schemas are what Fastify validates
 * with, and a maximum there would turn the service's 422
 * `money.amount_too_large` into a generic 400. This is the document's only.
 * A maximum a property already has is kept, whether it is tighter (the order desk's
 * 100 000 000) or looser than the ceiling (a coupon preview's 10 000 000 000).
 */
export function withMoneyCeiling(
  document: Json,
  ceiling: number,
  report?: MoneyCeilingReport,
): Json {
  // The parts that hold schemas, copied; the rest (`x-error-keys`, `info`, ...)
  // is passed through as it is, so what other code holds by identity stays.
  const components = document.components as Json | undefined;
  const copy: Json = {
    ...document,
    paths: structuredClone(document.paths),
    ...(document.webhooks ? { webhooks: structuredClone(document.webhooks) } : {}),
    ...(components
      ? { components: { ...components, schemas: structuredClone(components.schemas) } }
      : {}),
  };
  const stats: MoneyCeilingReport = report ?? { set: 0, kept: [], excluded: [] };
  stats.set = 0;
  stats.kept = [];
  stats.excluded = MONEY_EXCLUSIONS.map(() => 0);

  const visit = (node: unknown, root: MoneyRoot, trail: string[]): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, root, trail);
      return;
    }
    if (!node || typeof node !== "object") return;
    const schema = node as Json;
    const properties = schema.properties as Record<string, Json> | undefined;
    if (properties && typeof properties === "object") {
      for (const [name, child] of Object.entries(properties)) {
        const path = [...trail, name];
        if (child && MONEY_PROPERTY.test(name) && integerTyped(child)) {
          const dotted = path.join(".").replaceAll(".[]", "[]");
          const exclusion = MONEY_EXCLUSIONS.findIndex(
            (entry) => entry.root(root) && entry.property.test(dotted),
          );
          if (exclusion >= 0) stats.excluded[exclusion] = (stats.excluded[exclusion] ?? 0) + 1;
          else if (typeof child.maximum === "number") {
            stats.kept.push({
              where: `${root.kind} ${root.name} ${dotted}`,
              maximum: child.maximum,
            });
          } else {
            child.maximum = ceiling;
            stats.set += 1;
          }
        }
        visit(child, root, path);
      }
    }
    // Everything else of the node, with the property path unchanged: a combinator,
    // a webhook's `requestBody` and `content`, whatever wraps a schema.
    for (const [key, child] of Object.entries(schema)) {
      if (key === "properties") continue;
      if (key === "items") visit(child, root, [...trail.slice(0, -1), `${trail.at(-1) ?? ""}[]`]);
      else if (key === "additionalProperties") visit(child, root, [...trail, "*"]);
      else visit(child, root, trail);
    }
  };

  const schemas = ((copy.components as Json | undefined)?.schemas ?? {}) as Record<string, Json>;
  for (const [name, schema] of Object.entries(schemas)) {
    visit(schema, { kind: "schema", name }, []);
  }
  for (const { path, method, operation } of operationsOf(copy)) {
    const body = (operation.requestBody as Json | undefined)?.content as
      Record<string, Json> | undefined;
    for (const media of Object.values(body ?? {})) {
      visit(media.schema, { kind: "operation", name: path, method, side: "request" }, []);
    }
    for (const response of Object.values((operation.responses ?? {}) as Record<string, Json>)) {
      const content = response.content as Record<string, Json> | undefined;
      for (const media of Object.values(content ?? {})) {
        visit(media.schema, { kind: "operation", name: path, method, side: "response" }, []);
      }
    }
  }
  const webhooks = (copy.webhooks ?? {}) as Record<string, Json>;
  for (const [name, item] of Object.entries(webhooks)) {
    visit(item, { kind: "webhook", name }, []);
  }
  return copy;
}
