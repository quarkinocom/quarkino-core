import { namedSchema } from "./named-schema.js";

/**
 * Shared OpenAPI/JSON-Schema pieces referenced across routes so the generated
 * docs have clean, reusable components instead of duplicated inline shapes.
 */

/**
 * The single error envelope every failing request returns (see
 * errorHandler.plugin.ts). Registered as a component via `fastify.addSchema`
 * in swagger.plugin.ts, then referenced with `{ $ref: "ErrorResponse#" }`.
 */
export const errorResponseSchema = {
  $id: "ErrorResponse",
  type: "object",
  description: "Standard error envelope returned by every failing request.",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "key", "message"],
      properties: {
        code: {
          type: "string",
          description: "Stable, machine-readable error code.",
          examples: ["UNAUTHORIZED"],
        },
        key: {
          type: "string",
          description:
            "Which refusal this is: stable, the same in every language, and more precise than " +
            "`code` (`wallet.insufficient_funds` under `CONFLICT`). Every key the API can answer " +
            "with is listed in the document's `x-error-keys`. Since 2.0.0.",
          examples: ["auth.missing_or_invalid_access_token"],
        },
        message: {
          type: "string",
          description: "Human-readable explanation of what went wrong (localized per request).",
          examples: ["Missing or invalid access token."],
        },
        details: {
          type: "object",
          description:
            "Optional structured detail. Field-level validation errors appear under `fields` " +
            "as a `{ fieldName: message }` map, with `fieldKeys` naming the same rejections " +
            "language-independently. A refusal that sets `Retry-After` repeats it as " +
            "`retryAfterSeconds`.",
          additionalProperties: true,
          properties: {
            fields: {
              type: "object",
              description: "Per-field validation messages, keyed by field name.",
              additionalProperties: { type: "string" },
              examples: [{ email: 'must match format "email"' }],
            },
            fieldKeys: {
              type: "object",
              description:
                "Which rejection each field in `fields` met, keyed by the same field names.",
              additionalProperties: { type: "string" },
              examples: [{ email: "validation.format" }],
            },
            fieldParams: {
              type: "object",
              description:
                "What a field's message names, keyed by the same field names, where the " +
                "refusal has values to give: enough to build the sentence from `fieldKeys` in " +
                "another language.",
              additionalProperties: {
                type: "object",
                additionalProperties: { type: ["string", "number"] },
              },
              examples: [{ hero: { titles: "Summer sale", entryIds: "cmentry01" } }],
            },
            retryAfterSeconds: {
              type: "number",
              description: "The `Retry-After` header's value, when the response carries one.",
            },
          },
        },
      },
    },
  },
} as const;

/** Reference to the shared error component, for use in route `response` maps. */
export const errorRef = { $ref: "ErrorResponse#" } as const;

/** The marker `openResponse` stamps, and the conformance rule looks for. */
export const OPEN_RESPONSE_MARKER = "Open by design — ";

/**
 * The decisions behind the open response nodes, each written once (#1096).
 *
 * #922 measured 305 nested nodes that Fastify filters nothing on, over 150
 * schema paths — and they were not 150 decisions. Almost all of them are one of
 * the few below, repeated wherever the thing recurs: an entry's `data` appears
 * under eleven operations, a field's `config` under twenty. Naming each
 * decision once is what lets a reader see that it IS one decision, and makes a
 * new open node either reuse a reason on this list or say why it is new.
 *
 * What is NOT here is as deliberate. A fixed shape that was merely never
 * declared — an order's `shipTo`, a menu's nested `children`, a term page's
 * entries — has its properties now, because "nobody wrote the schema" is not a
 * reason and would read like one if it were phrased as one.
 */
export const OPEN_REASON = {
  /** `entry.data`, a block's `data`, a version's snapshot of them, a form's answers. */
  authoredContent:
    "an entry's data follows its content type's field set, which operators define at runtime",
  /** A field's, spec key's or member's `config`. */
  fieldConfig: "a field's config follows its field type, whose own schema validates it on write",
  /** A case's data: the answers to its type's case form. */
  formAnswers: "the answers to a form operators define at runtime, keyed by that form's fields",
  /** `valueSchema`, `filterSchema`, a widget's `configSchema`. */
  jsonSchema: "a JSON Schema document — its keywords are JSON Schema's, not this API's",
  /** A report's, an export's or a saved search's `filters`. */
  filters: "filters follow the filter schema its report or exporter declares",
  /** Report rows, totals, drill-through records, a widget's data. */
  reportOutput: "a report's rows and totals follow that report's own definition",
  /** Payment-method, carrier and channel `settings`/`config`. */
  providerSettings:
    "a provider's options follow that provider; credentials are refused here on write " +
    "(`assertNoCredentialShapedKeys`) and live in the secret box",
  /** Audit metadata, a timeline node's payload, a notification's data. */
  eventPayload: "an event's payload is shaped by its event kind",
  /** A saved view's query, and an audience built from one. */
  savedViewQuery: "a saved view's query is in the filter language of the grid it was saved from",
  /** A JSON-LD node, public or site-wide. */
  jsonLd: "a JSON-LD node in the schema.org vocabulary, which is schema.org's and open by design",
  /** Configuration a feature reads from a content type or a rule. */
  featureConfig: "each feature reads its own section, validated by that feature on write",
} as const;

/**
 * A 2xx body Fastify may NOT filter, with the reason it may not (#922).
 *
 * 🔴 Fastify serialises every response through its declared schema and silently
 * drops properties the schema does not name. That behaviour — not the mapper —
 * is what holds most "this field is never returned" claims in this codebase;
 * `#815`'s `passwordHash` case was held by the schema, and so were two others
 * found in the same round. A root `additionalProperties: true` switches it off
 * for the whole body: any property a mapper returns reaches the client, today
 * and after every future refactor of that mapper.
 *
 * Forty-three operations were in that state, and almost all of them by
 * inheritance — an inline `{ type: "object", additionalProperties: true }`
 * written when the route was new and never revisited. Those declare their
 * properties now. A few are genuinely open, and forcing them to declare would
 * make the document lie instead of the code; those call this, and the reason
 * travels in the published document rather than in a comment the spec drops.
 *
 * `spec-open-response` in `test/endpoint/_conformance/rules.ts` fails in both
 * directions: an open node with no marker, and a marker on a node that is not
 * open — at every depth since #1096, which triaged the 305 nested nodes #922
 * measured and left. The request-side sibling of this question was settled by
 * `test/endpoint/_meta/request-schema-strictness.test.ts` (#530); this is the
 * response half.
 *
 * Pass one of {@link OPEN_REASON} where the decision is one that recurs, so the
 * same decision reads the same way on every endpoint that makes it.
 */
export function openResponse(reason: string): OpenObject<"object">;
export function openResponse(
  reason: string,
  options: { nullable: true },
): OpenObject<readonly ["object", "null"]>;
export function openResponse(
  reason: string,
  options: { nullable?: boolean } = {},
): OpenObject<"object" | readonly ["object", "null"]> {
  return {
    type: options.nullable ? (["object", "null"] as const) : "object",
    additionalProperties: true,
    description: `${OPEN_RESPONSE_MARKER}${reason}`,
  };
}

interface OpenObject<T> {
  readonly type: T;
  readonly additionalProperties: true;
  readonly description: string;
}

/**
 * A single VALUE of no fixed type, with the reason (#922).
 *
 * `openResponse` covers the common case — a JSON column, a per-event payload —
 * but a few fields are genuinely polymorphic without being objects: a spec
 * key's value is a string, a number, a date or a list depending on the key's
 * own type. An untyped schema node passes the value through unchanged while
 * its SIBLINGS stay filtered, which is the distinction worth keeping: the
 * escape hatch is one property wide, not one object wide.
 */
export function openValue(reason: string) {
  return { description: `${OPEN_RESPONSE_MARKER}${reason}` } as const;
}

/** The wildcard media range, for a file served under its own type. */
export const ANY_MEDIA = "*/*";

/**
 * A 2xx that is a FILE, not a JSON body (#1096).
 *
 * Seven downloads declared `200: {}`, which the generator publishes as an
 * `application/json` body of no schema — the one shape that says both "this is
 * JSON" and "anything goes", neither of which is true. Their handlers send a
 * stream or a buffer, which Fastify never serialises, so the schema filtered
 * nothing because there was nothing to filter; the document was simply wrong
 * about what arrives. Where the file keeps its own type (an asset, an
 * applicant's upload) the media type is the wildcard range, which Fastify
 * matches as its fallback.
 */
export function fileResponse(mediaType: string, description: string) {
  return {
    description,
    content: { [mediaType]: { schema: { type: "string", format: "binary" } } },
  } as const;
}

// ---------------------------------------------------------------------
// Pagination (BUG-API-02 / #531)
//
// Every list endpoint answers three questions: which slice was asked for, which
// slice came back, and how many there are in total. Before this existed each
// endpoint answered them its own way — 15 did, 63 did not, and two sibling
// endpoints in one file disagreed — so the shape is declared once here and
// referenced, exactly as `ErrorResponse#` already is.
//
// Offset rather than cursor, deliberately. Cursor pagination is faster on deep
// pages and stabler under concurrent writes, and it makes a total expensive or
// impossible. Almost every list here backs an admin grid where "page 3 of 771"
// IS the interaction, and the total is a stated requirement. Where a list is
// genuinely large or feed-shaped — change history, the stock ledger,
// notification deliveries — keyset is the documented escape hatch, chosen per
// endpoint with its reason recorded, never as a silent difference between two
// endpoints that look alike.
// ---------------------------------------------------------------------

/**
 * The longest a single PATH segment bound to a parameter may be (#876).
 *
 * 🔴 Fastify's router refuses a longer one BEFORE validation runs, so this is a
 * ceiling over every `maxLength` a path parameter declares — and its default of
 * 100 silently was one. Twenty-six parameters declared a bound above it (two at
 * 512, twenty at 200, four at 128), which meant the document told a caller a
 * limit the router would never let them reach: at 101 characters the answer was
 * a 414 carrying Fastify's own body rather than the contract envelope, on a
 * route whose schema said 200 was fine.
 *
 * Set here, consumed by `Fastify({ maxParamLength })`, and asserted against
 * every declared path bound by the conformance sweep — so the two can no longer
 * disagree without something failing. A segment longer than THIS is still the
 * router's refusal, now in the envelope; it is a transport-level answer like
 * 413 and is not declared per operation (a 429 is: once, shared, `openapi-shared.ts`).
 */
export const MAX_PATH_PARAM_LENGTH = 512;

/** The page size a caller gets when they do not ask for one. */
export const PAGE_SIZE_DEFAULT = 20;

/**
 * The largest page a caller may ask for. Asking for more is a 400, not a quiet
 * clamp: a caller who requests 500 and silently receives 100 has been truncated
 * without being told, which is the defect this whole contract exists to remove.
 */
export const PAGE_SIZE_MAX = 100;

/** The version a record was read at: an opaque token to send back with a change (#95). */
export const recordVersionSchema = {
  type: "string",
  format: "date-time",
  description: "Send it back with a change, so that a save over somebody else's is refused.",
} as const;

/** The version a change is based on. Without it, the last save wins. */
export const expectedVersionSchema = {
  type: "string",
  format: "date-time",
  maxLength: 40,
  description:
    "The `version` the record was read at. When somebody saved it since, the change is " +
    "refused with 409 `common.changed_since_read`. Without it, the last save wins.",
} as const;

/**
 * Spread into a list endpoint's querystring schema:
 *
 *     export const listFooQuerySchema = {
 *       type: "object",
 *       properties: { ...paginationQueryProperties, status: { type: "string" } },
 *       additionalProperties: false,
 *     } as const;
 */
export const paginationQueryProperties = {
  page: {
    type: "integer",
    minimum: 1,
    default: 1,
    description: "1-based page number.",
  },
  pageSize: {
    type: "integer",
    minimum: 1,
    maximum: PAGE_SIZE_MAX,
    default: PAGE_SIZE_DEFAULT,
    description: `Rows per page (1–${PAGE_SIZE_MAX}). Asking for more is refused, not clamped.`,
  },
} as const;

/**
 * Spread into a list endpoint's response schema alongside its items array.
 * Always present — including on the first page and on a single-page result, so
 * a client never has to guess whether the metadata was omitted or the list was
 * short.
 */
/**
 * A complete querystring schema for a list endpoint that takes NO other filter
 * — the common case. A list with its own filters spreads
 * `paginationQueryProperties` into its own schema instead.
 *
 * `additionalProperties: false` is what makes an unknown `?limit=` or `?per_page=`
 * a 400 rather than a silent full-table read (see the request-validation
 * contract, #530).
 */
export const paginationQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

/**
 * The shared actor representation (#545), wherever a response carries a bare
 * actor id:
 *
 *     properties: { authorId: { … }, author: actorSchema, … }
 *
 * The id STAYS. This is additive: a client that learned to live without the
 * object keeps working, and one that wants a name stops needing a request per
 * row to get it.
 *
 * A named component since #1133. It was inlined into 108 places, so a generated
 * client had 108 structurally identical actor types and no `Actor`. Routes use
 * {@link actorSchema}, the reference; this definition is registered once,
 * as the kernel's shared schema (`KERNEL_SHARED_SCHEMAS`).
 */
export const actorComponentSchema = {
  $id: "Actor",
  type: ["object", "null"],
  required: ["id", "displayName", "avatarUrl", "deleted"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    displayName: {
      type: "string",
      description:
        "Never empty. The account's name, or its email local part, or the " +
        "tombstone for an erased account; a service client's own name where one acted.",
    },
    avatarUrl: {
      type: ["string", "null"],
      description:
        "Only ever set on a PUBLIC surface, and only for a profile the user " +
        "made public and a moderator approved.",
    },
    deleted: {
      type: "boolean",
      description:
        "The account was erased. Clients localise their own wording from this " +
        "rather than matching on `displayName`.",
    },
  },
} as const;

/** An actor, by reference to the one `Actor` component (#1133). */
export const actorSchema = { $ref: "Actor#" } as const;

export const paginationMetaProperties = {
  total: {
    type: "integer",
    description: "Total rows matching the query, across all pages — not the length of this page.",
  },
  page: { type: "integer", description: "The page actually returned." },
  pageSize: { type: "integer", description: "The page size actually applied." },
} as const;

/** A variant's own sale window (#266), on the product's page and on a card alike. */
export const variantSaleWindowSchema = namedSchema("SaleWindow", {
  type: "object",
  required: ["open"],
  description:
    "This variant's own season. The product's `saleWindow` is open when any one variant's is, so a chosen " +
    "variant is asked here: closed, the basket refuses it with 409 `cart.sale_not_started` or `cart.sale_ended`.",
  properties: {
    open: { type: "boolean", description: "Whether this variant can be bought today." },
    reason: {
      type: "string",
      enum: ["not_yet", "ended"],
      description: "Why not, when `open` is false.",
    },
    on: {
      type: "string",
      description:
        "`YYYY-MM-DD`, in the shop's own time zone: the day it opens for `not_yet`, the last day " +
        "it was on sale for `ended`.",
    },
  },
} as const);

/**
 * The map pin and the second number an address body may carry (#66), on every
 * surface that takes one. Both halves of the pin or neither: the service holds
 * that, and completes the number (`checkedAddressExtras`).
 */
export const addressExtrasBodyProperties = {
  secondPhone: {
    type: ["string", "null"],
    maxLength: 32,
    description:
      "A second number for the courier. May be a landline: nothing is sent to it. A national " +
      "number is completed with the shop's calling code, and it is stored in E.164.",
    examples: ["+390212345678"],
  },
  latitude: {
    type: ["number", "null"],
    minimum: -90,
    maximum: 90,
    description:
      "The map pin, in degrees. Sent with `longitude`, never alone; both null clears it.",
  },
  longitude: { type: ["number", "null"], minimum: -180, maximum: 180 },
  // Taken and not read, so an address an answer gave can be sent back as it came.
  cityName: { type: ["string", "null"], maxLength: 200, readOnly: true, description: "Not read." },
  provinceName: {
    type: ["string", "null"],
    maxLength: 200,
    readOnly: true,
    description: "Not read.",
  },
} as const;

/**
 * The city and the province of an address in the reader's language, from its
 * place (`plugins/place-names.ts`). Null where the address names no place, or
 * its place lies in no city or province: `city` and `province` are the text.
 */
export const placeNameProperties = {
  cityName: { type: ["string", "null"] },
  provinceName: { type: ["string", "null"] },
} as const;

/** The three extras as an address is read back, and its places' names. */
export const addressExtrasProperties = {
  ...placeNameProperties,
  secondPhone: { type: ["string", "null"] },
  latitude: { type: ["number", "null"] },
  longitude: { type: ["number", "null"] },
} as const;

/** `returnUrl` of every start of a payment: one sentence, because one function sends the payer back. */
export const RETURN_URL_DESCRIPTION =
  "The page the payer returns to after a redirect gateway, on an origin the organisation " +
  "allows (its storefront address, or one listed in `storefront_return_origins`). The browser " +
  "arrives there with `payment`, the attempt's id, and `status` (`paid`, `failed`, `cancelled` " +
  "or `pending`: the gateway has not answered yet), set over any of the same name; the page's " +
  "other parameters stay. `status` can be typed by anybody: read `GET /me/payments/{id}` with " +
  "`payment`, whose `payable` names the order or the deposit. A return that names no attempt of " +
  "this shop goes to the storefront's result page with `status` alone. Another origin: 422 " +
  "`payments.return_url_not_allowed`, and no attempt is started. Absent: the storefront's " +
  "result page.";

/**
 * What a report and an exporter declare their filters in, and a dashboard widget
 * its settings, as the catalogues answer it: a small JSON Schema, each filter with its words (backlog 1474).
 */
export const declaredFilterSchema = namedSchema("DeclaredFilters", {
  ...openResponse(OPEN_REASON.jsonSchema),
  properties: {
    type: { type: "string" },
    properties: {
      type: "object",
      description: "One entry for each filter, by the name a request sends it under.",
      additionalProperties: {
        ...openResponse(OPEN_REASON.jsonSchema),
        required: ["label", "labelKey"],
        properties: {
          label: { type: "string", description: "In the request's language (backlog 1474)." },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
          description: { type: "string", description: "In the request's language." },
          descriptionKey: { type: ["string", "null"] },
          options: {
            type: "array",
            description:
              "The values to choose from, where the filter has a known list; absent otherwise. " +
              "`enum`, where there is one, is what a request is held to.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["value", "label", "labelKey"],
              properties: {
                value: { type: "string" },
                label: { type: "string" },
                labelKey: { type: ["string", "null"] },
              },
            },
          },
        },
      },
    },
    required: { type: "array", items: { type: "string" } },
    additionalProperties: { type: "boolean" },
  },
} as const);
