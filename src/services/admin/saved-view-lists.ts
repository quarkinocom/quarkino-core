import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { FastifyInstance } from "fastify";
import { ValidationError } from "../../utils/app-error.js";
import type { AdminResource } from "./admin-resources.js";

/**
 * The admin list a saved view of each resource filters (#147).
 *
 * One URL per resource: the list's OWN route, so the schema a view's filters are
 * checked against and the query a count runs through are the list's, not copies
 * of it that drift. `test/endpoint/admin/saved-view-lists.test.ts` pins that every
 * URL is a real GET route and that this covers every resource a view can be
 * saved for.
 *
 * `reports` is not here on purpose: a report favourite's query is the report's
 * own, not a filter over a list (see `saved-view-reach.ts`), so it has no count.
 */
export const SAVED_VIEW_LIST_URLS = {
  users: "/admin/users",
  orders: "/admin/orders",
  entries: "/admin/entries",
  submissions: "/admin/submissions",
  coupons: "/admin/coupons",
  taxonomies: "/admin/taxonomies",
  media: "/admin/media",
  forms: "/admin/forms",
  specs: "/admin/spec-forms",
  cases: "/admin/cases",
  case_documents: "/admin/cases/documents",
  ugc: "/admin/ugc",
  public_profiles: "/admin/ugc/profiles",
} as const satisfies Record<AdminResource, string>;

/** The decoration the schemas are kept in: a child instance inherits it from the root. */
const DECORATION = "savedViewListSchemas";
type ListSchemas = Map<string, Record<string, unknown>>;

/**
 * Remember the querystring schema of each saved-view list as its route is
 * registered, so a view's filters are checked against the list's own schema
 * rather than a copy. Called once, before any route registers.
 */
export function collectViewListSchemas(app: FastifyInstance): void {
  const wanted = new Set<string>(Object.values(SAVED_VIEW_LIST_URLS));
  const found = new Map<string, Record<string, unknown>>();
  app.decorate(DECORATION, found);
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const url = route.url.length > 1 ? route.url.replace(/\/$/, "") : route.url;
    const querystring = (route.schema as { querystring?: Record<string, unknown> } | undefined)
      ?.querystring;
    if (methods.includes("GET") && wanted.has(url) && querystring) found.set(url, querystring);
  });
}

/** How many views of one page are counted; the rest answer `count: null`. */
export const MAX_COUNTED_VIEWS = 20;
/** How long one count may take before it answers `null`. */
export const COUNT_TIMEOUT_MS = 2000;

/** Paging and ordering are the VIEW's other keys (or the list's), never a filter. */
const NOT_A_FILTER = new Set(["page", "pageSize", "sort", "limit", "offset", "cursor"]);

const MAX_COLUMNS = 50;
const MAX_NAME = 80;

/** The named shape of a view's `query`: `{ filters, sort, columns }`. */
export interface NamedViewQuery {
  filters?: Record<string, unknown>;
  sort?: string;
  columns?: string[];
}

/**
 * Is this the named shape? A query that carries any of its three keys is one;
 * anything else is the free-form object older clients saved, kept as it was.
 */
export function isNamedViewQuery(query: unknown): query is NamedViewQuery {
  return (
    typeof query === "object" &&
    query !== null &&
    !Array.isArray(query) &&
    ["filters", "sort", "columns"].some((key) => key in query)
  );
}

/** What the saved-view service needs of the list behind a resource. */
export interface ViewLists {
  /** The list's querystring schema, or undefined when the route is not there (feature off). */
  schemaOf(resource: string): Record<string, unknown> | undefined;
  /** How many rows the list answers for these filters; throws on any failure. */
  count(resource: string, filters: Record<string, unknown>): Promise<number>;
}

const ajv = new Ajv({ coerceTypes: true, allErrors: false, strict: false });
addFormats.default(ajv);
const compiled = new WeakMap<object, ValidateFunction>();

function validator(schema: object): ValidateFunction {
  let fn = compiled.get(schema);
  if (!fn) {
    fn = ajv.compile(schema);
    compiled.set(schema, fn);
  }
  return fn;
}

const refuse = (field: string, key: string, params?: Record<string, string>): never => {
  throw new ValidationError({ [field]: key }, { messageKey: key, ...(params ? { params } : {}) });
};

/**
 * Check a named query on save (#147): its three keys have the right types, and
 * every filter is one the target list takes, with a value it would accept.
 * 422 on the exact field (`query.filters.status`), so the panel can mark it.
 *
 * A free-form query (none of the three keys) is not checked here: it was never
 * given a shape, and refusing it would break every view already saved.
 */
export function assertNamedViewQuery(
  resource: string,
  query: unknown,
  lists: ViewLists | undefined,
): void {
  if (!isNamedViewQuery(query)) return;
  const { filters, sort, columns } = query as Record<string, unknown>;
  if (sort !== undefined && (typeof sort !== "string" || sort.length === 0 || sort.length > 200)) {
    refuse("query.sort", "saved_view.sort_invalid");
  }
  if (columns !== undefined) {
    if (
      !Array.isArray(columns) ||
      columns.length > MAX_COLUMNS ||
      columns.some((c) => typeof c !== "string" || c.length === 0 || c.length > MAX_NAME)
    ) {
      refuse("query.columns", "saved_view.columns_invalid");
    }
  }
  if (filters === undefined) return;
  if (typeof filters !== "object" || filters === null || Array.isArray(filters)) {
    refuse("query.filters", "saved_view.filters_invalid");
  }
  const schema = lists?.schemaOf(resource);
  // No list behind the resource (a report favourite, or the module is off):
  // nothing to check the filters against.
  if (!schema) return;
  const properties = (schema.properties ?? {}) as Record<string, object>;
  for (const [key, value] of Object.entries(filters as Record<string, unknown>)) {
    if (NOT_A_FILTER.has(key) || !Object.prototype.hasOwnProperty.call(properties, key)) {
      refuse(`query.filters.${key}`, "saved_view.filter_unknown", { filter: key });
    }
    if (!validator(properties[key]!)(value)) {
      refuse(`query.filters.${key}`, "saved_view.filter_invalid", { filter: key });
    }
  }
}

/** The querystring a filter object becomes: arrays are repeated keys, the rest strings. */
export function toQueryString(filters: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    const items: unknown[] = Array.isArray(value) ? value : [value];
    for (const item of items) {
      params.append(key, typeof item === "object" ? JSON.stringify(item) : `${item as string}`);
    }
  }
  params.set("page", "1");
  params.set("pageSize", "1");
  return params.toString();
}

const HOP_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding"]);

/**
 * The lists, reached through the running server and AS THE CALLER (#147).
 *
 * A count is the list's own `total`, got by calling the list with the caller's
 * own credentials. That is the point rather than a shortcut: the count then
 * honours the same permission, tenant scope and validation as the list does, and
 * cannot disclose a row the operator could not see in it.
 */
export function listsThrough(
  app: FastifyInstance,
  headers: Record<string, string | string[] | undefined>,
): ViewLists {
  const forwarded: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_HEADERS.has(name)) continue;
    forwarded[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  const urlOf = (resource: string): string | undefined =>
    (SAVED_VIEW_LIST_URLS as Record<string, string>)[resource];
  return {
    schemaOf(resource) {
      const url = urlOf(resource);
      return url
        ? (app as unknown as Record<string, ListSchemas>)[DECORATION]?.get(url)
        : undefined;
    },
    async count(resource, filters) {
      const url = urlOf(resource);
      if (!url) throw new Error("no list");
      const res = await app.inject({
        method: "GET",
        url: `${url}?${toQueryString(filters)}`,
        headers: forwarded,
      });
      if (res.statusCode !== 200) throw new Error(`list answered ${res.statusCode}`);
      const total = res.json<{ total?: unknown }>().total;
      if (typeof total !== "number") throw new Error("list has no total");
      return total;
    },
  };
}

/** One view's count: its list's total, or null for anything that cannot be counted. */
export async function countView(
  lists: ViewLists,
  resource: string,
  query: unknown,
): Promise<number | null> {
  // Only the named shape says which part of the query is the filters.
  if (!isNamedViewQuery(query) || !(resource in SAVED_VIEW_LIST_URLS)) return null;
  const filters = query.filters ?? {};
  try {
    return await Promise.race([
      lists.count(resource, filters),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), COUNT_TIMEOUT_MS).unref()),
    ]);
  } catch {
    return null;
  }
}
