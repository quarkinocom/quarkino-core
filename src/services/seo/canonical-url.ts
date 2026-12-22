import { Prisma } from "../../generated/prisma/client.js";
import { normalisePath } from "./url-path.js";

/**
 * What the canonical URL of an entry is — the one implementation (M65 T65.2, #505).
 *
 * ## The rule has not changed. What changed is how many places state it
 *
 * `seo.canonicalPath` when the entry declares one, otherwise `/{slug}`. That is
 * exactly what M8, M28 and M47 all already did — and each of them wrote it out
 * again. When this file was created the same six lines existed in **five**
 * places, four in TypeScript and one in SQL:
 *
 * | where | what it decides |
 * | --- | --- |
 * | `entry-redirect.service.ts` | where an automatic redirect POINTS after a move |
 * | `sitemap/contributors.ts` | which URL is PUBLISHED for an entry |
 * | `sitemap/registry.ts` | whether a routable type is missing from the sitemap |
 * | `content/seo/entry-jsonld.ts` | the `url` in an entry's JSON-LD |
 * | `repositories/content/search.repository.ts` | the `path` a search hit carries |
 *
 * Two of them said in a comment that they were deliberately matching another —
 * which is agreement by discipline, and discipline is a property of the people
 * reading the file rather than of the code. #505's breakdown predicted a third
 * reader would be where they start to disagree. There were already five.
 *
 * They agreed, in a sense that hides the risk: they agreed on the RULE and
 * differed on the treatment. Only the redirect mirror normalised its answer, so
 * an operator who typed `canonicalPath` as `/Shoes/` produced `/shoes` from one
 * reader and `/Shoes/` from the other four — a canonical pointing at a URL that
 * redirects, which is the exact defect this task exists to prevent.
 *
 * ## The SQL is generated from here too
 *
 * The search repository cannot call a TypeScript function from inside a
 * `$queryRaw`, so it takes `CANONICAL_PATH_SQL` from this module and
 * interpolates it. One definition, expressed twice, in one file where the two
 * expressions can be read against each other — and a test drives a corpus
 * through both, against a real database, asserting they answer the same.
 *
 * ## What this deliberately does not cover
 *
 * **Short links have no canonical, by construction** (F2, D65.4). A short link
 * is always a 302 to its target and never serves content, so it produces no
 * duplicate content to canonicalise. #505's premise — "duplicate content across
 * composed URLs AND short links" — is half wrong, and stating that here is the
 * point: the next person to read the issue will otherwise add the missing half.
 */

/** The columns an entry's canonical is computed from. Nothing else is consulted. */
export interface CanonicalSubject {
  slug: string;
  seo: Prisma.JsonValue | null;
  /**
   * The address a type that composes its URLs gives the entry, `/hub/piece`
   * (F-419). Set by the readers that know the hierarchy; absent means `/{slug}`.
   * A declared `canonicalPath` still wins over it.
   */
  composedPath?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The rule itself, before normalisation: the declared path, else the composed
 * address when the type composes one, else `/{slug}`.
 *
 * Exported for exactly two callers — `canonicalPathOf` below, and the test that
 * holds `CANONICAL_PATH_SQL` to the same answer. It is the half the SQL can
 * express, so it is the half the two are compared on. Nothing else should call
 * it: a caller that wants "the canonical" wants the normalised one.
 */
export function declaredCanonicalPathOf(entry: CanonicalSubject): string {
  const declared =
    isRecord(entry.seo) && typeof entry.seo.canonicalPath === "string"
      ? entry.seo.canonicalPath
      : null;
  return declared ?? entry.composedPath ?? `/${entry.slug}`;
}

/**
 * The canonical path of an entry, normalised.
 *
 * `null` for an entry whose declared `canonicalPath` is not a path at all —
 * which `normalisePath` decides, and which is the same answer the redirect
 * mirror has always given.
 *
 * Normalisation is what the four other readers were missing, and it is not
 * cosmetic: `/Shoes/` and `/shoes` are one page to every router, and a
 * canonical that names the un-normalised form points at a URL that redirects —
 * which is the exact defect a canonical exists to prevent.
 */
export function canonicalPathOf(entry: CanonicalSubject): string | null {
  return normalisePath(declaredCanonicalPathOf(entry));
}

/**
 * The absolute canonical URL, or `null` when the instance has no storefront
 * address configured.
 *
 * The origin comes from the caller rather than from the environment, in the
 * shape `redirect.service.ts` established: a service that reached for the value
 * itself would be one no test could point at a different origin. Since #712 the
 * caller's value is a resolved SETTING rather than `PUBLIC_WEB_URL`, so an
 * operator can change it without a deployment — but it is still
 * **instance-wide**, because no public request can resolve an organisation from
 * its host yet. That half of #712 is a product decision, not a refactor.
 */
export function canonicalUrlOf(entry: CanonicalSubject, storefrontUrl: string): string | null {
  const path = canonicalPathOf(entry);
  if (!path) return null;
  const origin = storefrontUrl.trim().replace(/\/+$/, "");
  return origin ? `${origin}${path}` : null;
}

/**
 * The same rule as an SQL expression, for callers inside a `$queryRaw`.
 *
 * It reads `e.seo` and `e.slug`, so the query must alias the entries table as
 * `e` — the one coupling, and the alternative was a fifth hand-written copy.
 *
 * 🔴 It answers `declaredCanonicalPathOf`, NOT `canonicalPathOf`, and the
 * difference is declared rather than hidden: `normalisePath` decodes,
 * collapses, lower-cases and truncates, and none of that is worth a per-row
 * function call inside a full-text search ranking. A search hit's `path` is a
 * link the storefront follows, and the un-normalised form reaches the same
 * page. A canonical STATEMENT is a different claim, and that one goes through
 * `canonicalPathOf`.
 */
export const CANONICAL_PATH_SQL = Prisma.sql`coalesce(e.seo ->> 'canonicalPath', '/' || e.slug)`;
