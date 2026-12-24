/**
 * OpenAPI schemas for the unified public search endpoint (M17). Tokenless,
 * cacheable; `q` is required (an empty query is a 400).
 */

export const searchQuerySchema = {
  type: "object",
  required: ["q"],
  properties: {
    q: {
      type: "string",
      minLength: 1,
      description:
        "The search query. Matches whole words with a prefix on the last token " +
        '(as-you-type); a quoted `"exact phrase"` matches in order.',
    },
    types: {
      type: "string",
      description:
        "Optional comma-separated content-type keys to restrict entry results " +
        "(e.g. `product,article`). Only `searchable` types match; taxonomy terms " +
        "are always included regardless of this filter.",
    },
    locale: {
      type: "string",
      minLength: 2,
      maxLength: 10,
      description:
        "Locale to scope entry results to. Omitted, it is the instance's default locale " +
        "(`i18n_default_locale`).",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 50, default: 20 },
  },
  additionalProperties: false,
} as const;

const searchResultSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["entry", "term"] },
    type: { type: "string", description: "Content-type key (entry) or taxonomy key (term)." },
    slug: { type: "string" },
    title: { type: "string" },
    url: { type: "string", description: "Best-effort public path/URL for the result." },
    snippet: {
      type: "string",
      description: "A highlighted excerpt (`<mark>…</mark>`) of the matched text.",
    },
    score: { type: "number", description: "Relevance rank (higher is more relevant)." },
  },
} as const;

export const searchResponseSchema = {
  type: "object",
  properties: {
    query: { type: "string" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
    total: { type: "integer" },
    results: { type: "array", items: searchResultSchema },
  },
} as const;
