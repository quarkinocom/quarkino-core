import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "../models/common.schemas.js";

/**
 * The one place an offset is computed (BUG-API-02 / #531).
 *
 * Before this, every list endpoint did its own
 * `Math.min(Math.max(query.pageSize ?? 20, 1), 100)` and its own `(page - 1) *
 * pageSize`. Fifteen endpoints did it; sixty-three skipped it entirely and
 * returned a silently truncated array with no total. A helper does not make
 * conformity structural the way a base class would — the conformance test does
 * that — but it removes every reason to hand-roll it.
 *
 * The bounds are asserted here as well as in the schema. The schema is the
 * primary gate and returns a 400; this is the second line for a caller that
 * reaches the service directly (a job, a script, another service), where there
 * is no schema in the path at all.
 */

/**
 * A type ALIAS, not an interface, deliberately.
 *
 * TypeScript grants an implicit index signature to a type alias of an object
 * type but not to an interface, and the list contract's input carries one so it
 * can read a resource's declared date-range parameters by name. As an interface
 * this was not assignable to that input, so every controller and route that
 * typed its querystring as `PageRequest` needed a hand edit to adopt a filter
 * contract. One line here instead of twenty there.
 */
export type PageRequest = {
  page?: number | undefined;
  pageSize?: number | undefined;
};

export interface ResolvedPage {
  /** 1-based, as the caller sees it. */
  page: number;
  pageSize: number;
  /** Prisma `skip` — the offset. */
  skip: number;
  /** Prisma `take`. */
  take: number;
}

export function resolvePage(input: PageRequest = {}): ResolvedPage {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const requested = Math.floor(input.pageSize ?? PAGE_SIZE_DEFAULT);
  const pageSize = Math.min(Math.max(requested, 1), PAGE_SIZE_MAX);
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * The response metadata, spread alongside the endpoint's own named items key:
 *
 *     return { brands, ...pageMeta(total, resolved) };
 *
 * The key stays named rather than becoming a generic `items`, because the
 * fifteen endpoints that already paginate use their own name and #531 requires
 * them to migrate with identical observable behaviour.
 *
 * `total` is the real count of matching rows across all pages — never the
 * length of the page being returned. It is present even when the result fits a
 * single page, so a client never has to infer it from the array's length.
 */
export function pageMeta(total: number, resolved: ResolvedPage) {
  return { total, page: resolved.page, pageSize: resolved.pageSize };
}
