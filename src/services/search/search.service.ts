import { getTermPathPattern } from "../seo/term-path.js";
import { BadRequestError } from "../../utils/app-error.js";
import { Prisma } from "../../generated/prisma/client.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { entitlementSql } from "../membership/content-gate.js";
import { buildSearchQuery } from "../../repositories/content/search-sql.js";
import {
  MATCH_END,
  MATCH_START,
  searchEntriesAndTerms,
} from "../../repositories/content/search.repository.js";
import { escapeHtml } from "../notifications/render/interpolate.js";
import {
  SEARCH_PROVIDERS,
  SEARCH_RUN,
  type SearchProvider,
} from "../../modules/content/public/search.js";
import { defineStrategy } from "../strategies/define.js";
import { strategyFor } from "../strategies/registry.js";
import { decorated } from "../decoration/registry.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { logger } from "../../lib/logger.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * The excerpt as safe HTML (F-058): the author's text escaped, and the only
 * markup the one the search adds, `<mark>` around each match. The text is raw —
 * a field holding `<script>` holds it here too — so escaping comes first and the
 * match markers become tags after, never the other way round.
 */
export function markedExcerpt(raw: string): string {
  return escapeHtml(raw).split(MATCH_START).join("<mark>").split(MATCH_END).join("</mark>");
}
/**
 * Unified public search (M17): ranked results across searchable content entries
 * and active taxonomy terms, with highlighted snippets. Read-only, tokenless.
 *
 * Since M76 T76.6 the engine is a strategy (`content.search.provider`): this
 * file keeps what every engine shares (the query rules, the reader's
 * entitlements, the paging, the absolute URLs) and ships the built-in one.
 */

/** Which engine answers: a provider's key. Unset, or one no enabled module contributes, is `postgres`. */
export const SEARCH_PROVIDER_KEY = "search_provider";

/** PostgreSQL full-text search over the entries and terms tables: the engine content ships. */
const postgres: SearchProvider = {
  async search(query) {
    const { rows, total } = await searchEntriesAndTerms({
      // The caller has refused a query with nothing to search for.
      tsquery: buildSearchQuery(query.text) ?? "",
      locale: query.locale,
      typeKeys: query.typeKeys ? [...query.typeKeys] : null,
      skip: query.skip,
      take: query.take,
      // In the QUERY, so `total` and the page both describe the set this reader
      // may actually see.
      entitlementSql: entitlementSql(
        { keys: new Set(query.entitlementKeys), graceBoundary: null, inGrace: false },
        Prisma.raw(`e."requires_entitlement"`),
      ),
      storefront: query.storefront,
      termPathPattern: await getTermPathPattern(),
    });
    return {
      hits: rows.map((row) => ({
        kind: row.kind,
        type: row.ref,
        slug: row.slug,
        title: row.title,
        path: row.path,
        snippet: markedExcerpt(row.snippet),
        score: row.rank,
      })),
      total,
    };
  },
};

export const postgresSearch = defineStrategy(SEARCH_PROVIDERS, {
  key: "postgres",
  label: "PostgreSQL full-text search (built in)",
  implementation: postgres,
});

const warned = new Set<string>();

/** The engine the setting names, or the built-in one while that engine's module is not enabled (AC2). */
async function chosenProvider(): Promise<SearchProvider> {
  const key = await resolveSettingValue(SEARCH_PROVIDER_KEY);
  if (typeof key !== "string" || key === "" || key === SEARCH_PROVIDERS.defaultKey) return postgres;
  const chosen = strategyFor(SEARCH_PROVIDERS, key);
  if (chosen) return chosen;
  if (!warned.has(key)) {
    warned.add(key);
    logger.warn(
      { setting: SEARCH_PROVIDER_KEY, provider: key },
      "search: the chosen provider is not composed here (its module is not enabled); the built-in postgres engine answers",
    );
  }
  return postgres;
}

const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 20;

export interface SearchResult {
  kind: "entry" | "term";
  /** Content-type key (entry) or taxonomy key (term). */
  type: string;
  slug: string;
  title: string;
  url: string;
  snippet: string;
  score: number;
}

export interface SearchResponse {
  query: string;
  page: number;
  pageSize: number;
  total: number;
  results: SearchResult[];
}

export interface SearchParams {
  q?: string;
  types?: string;
  locale?: string;
  page?: number;
  pageSize?: number;
}

/** Parse `?types=a,b,c` into a clean key list, or null when unset/empty. */
function parseTypes(types: string | undefined): string[] | null {
  if (!types) return null;
  const keys = types
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return keys.length > 0 ? [...new Set(keys)] : null;
}

export async function search(
  params: SearchParams,
  webUrl = "",
  /**
   * Who is searching (M48 T48.2b AC2).
   *
   * Search is one of the two surfaces the breakdown names as where gated
   * content leaks. Threaded in rather than defaulted, so a caller that forgets
   * it produces a guest's results — the safe direction — rather than
   * everybody's.
   */
  userId: string | null = null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
): Promise<SearchResponse> {
  const rawQuery = (params.q ?? "").trim();
  const tsquery = buildSearchQuery(rawQuery);
  // A search needs a query: an empty/whitespace/punctuation-only q is a 400,
  // never a match-everything scan.
  if (!tsquery) {
    throw new BadRequestError({ messageKey: "search.query_required" });
  }

  const page = params.page && params.page > 0 ? Math.floor(params.page) : 1;
  const pageSize = Math.min(
    params.pageSize && params.pageSize > 0 ? Math.floor(params.pageSize) : DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
  );
  const locale = await localeOrDefault(params.locale);
  const typeKeys = parseTypes(params.types);

  const entitlements = await resolveEntitlements(userId);
  const provider = await chosenProvider();
  const { hits, total } = await decorated(
    SEARCH_RUN,
    provider.search,
  )({
    text: rawQuery,
    locale,
    typeKeys,
    skip: (page - 1) * pageSize,
    take: pageSize,
    entitlementKeys: [...entitlements.keys],
    storefront,
  });

  const results: SearchResult[] = hits.map((hit) => ({
    kind: hit.kind,
    type: hit.type,
    slug: hit.slug,
    title: hit.title,
    url: webUrl ? webUrl + hit.path : hit.path,
    snippet: hit.snippet,
    score: hit.score,
  }));

  return { query: rawQuery, page, pageSize, total, results };
}
