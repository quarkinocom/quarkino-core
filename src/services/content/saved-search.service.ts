import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { compileFilters } from "./filters/registry.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { allowedFilterFieldKeys } from "./filters/allowed-fields.js";

/**
 * Searches a visitor kept (M66 T66.4, #433).
 *
 * ## 🔴 Re-authorised at EXECUTION, always (D66.4)
 *
 * No permission snapshot. No cached result set. What is stored is the
 * QUESTION; what it may return is decided when it runs, by the reader running
 * it, then.
 *
 * A saved query outlives the state it was saved in, and that is the whole
 * point of the feature — somebody saves "boots under 100" in March and opens it
 * in September expecting September's answer. Storing what it returned, or what
 * the saver was allowed to see, would mean a query that keeps showing an entry
 * after it is unpublished, gated, or deleted. The risk is asymmetric: a search
 * that shows too little is a disappointment, and one that shows too much is a
 * disclosure.
 *
 * 🔴 This is also the AC that is invisible in testing, and it is worth saying
 * so: a test saves and runs a query within the same second, and the world has
 * not moved. The tests here move it deliberately — unpublish between the save
 * and the run — because nothing else would.
 *
 * ## 🔴 Validated against the CURRENT vocabulary, on every run (AC 5)
 *
 * `compileFilters` is asked again each time rather than at save only. A filter
 * that was legal in March may not be a filter today: retired, renamed, made
 * admin-only. Its refusals are the mechanism — an unknown filter, one that does
 * not apply to this surface, or one that is not public to a public caller is a
 * refusal with a named key, never silently dropped.
 *
 * That last part is the one that matters here. **Ignoring an unknown filter is
 * how a saved search WIDENS**: drop the clause that narrowed it and the query
 * happily returns everything, which is precisely the failure this AC forbids.
 * So a stale saved search refuses with a specific message naming the filter,
 * and the visitor edits or deletes it. It never quietly returns more.
 */

/**
 * How many searches one visitor may keep (AC 8).
 *
 * Bounded because an unbounded list of stored queries per user is a table that
 * grows with however patient somebody is. Twenty-five is far past what anybody
 * curates by hand and far short of what makes the table interesting.
 */
export const MAX_SAVED_SEARCHES_PER_USER = 25;

/** How long a name may be. A label, not a description. */
export const MAX_SAVED_SEARCH_NAME = 80;

export interface SavedSearchInput {
  name: string;
  typeKey: string;
  filters: Record<string, unknown>;
}

/**
 * Keep a search.
 *
 * Validated at save as well as at run — not because the save-time check is
 * load-bearing (it is not; the run-time one is), but because refusing a
 * nonsense filter at the moment somebody writes it is the difference between a
 * message they can act on and one that surprises them six months later.
 */
export async function saveSearch(userId: string, input: SavedSearchInput) {
  const name = input.name.trim();
  if (!name || name.length > MAX_SAVED_SEARCH_NAME) {
    throw new BadRequestError({ messageKey: "saved_search.name_invalid" });
  }

  const type = await findContentTypeByKey(input.typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  // Throws with the filter's own key when it does not apply. The same call the
  // run makes, so a search cannot be saved in a state that will not run.
  //
  // 🔴 `fieldKeys` is the repair (#933). This call used to omit the allow-list
  // entirely — it was module state set by a wrapper that only the public list
  // path entered — so every field predicate was compiled against the EMPTY SET
  // and refused with `Unknown filter field`, for fields the type declares and
  // the public list filters on happily. A saved search could not hold a search.
  compileFilters(input.filters, {
    surface: "content_list",
    contentTypeKey: input.typeKey,
    fieldKeys: allowedFilterFieldKeys(type),
  });

  const kept = await prisma.savedSearch.count({ where: { userId } });
  const existing = await prisma.savedSearch.findUnique({
    where: { userId_name: { userId, name } },
    select: { id: true },
  });
  if (!existing && kept >= MAX_SAVED_SEARCHES_PER_USER) {
    throw new ConflictError({
      messageKey: "saved_search.limit_reached",
      params: { limit: MAX_SAVED_SEARCHES_PER_USER },
    });
  }

  return prisma.savedSearch.upsert({
    where: { userId_name: { userId, name } },
    create: {
      userId,
      name,
      typeKey: input.typeKey,
      filters: input.filters as Prisma.InputJsonValue,
    },
    update: { typeKey: input.typeKey, filters: input.filters as Prisma.InputJsonValue },
  });
}

/** This visitor's searches, newest first. Never anybody else's. */
export async function listSavedSearches(userId: string) {
  return prisma.savedSearch.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: MAX_SAVED_SEARCHES_PER_USER,
  });
}

/**
 * One saved search, if it is this visitor's.
 *
 * 🔒 AC 6. Narrowed by `userId` in the WHERE rather than fetched and then
 * checked, so somebody else's id is a 404 — the same answer as an id that does
 * not exist. Fetching first and comparing after would answer "this exists but
 * is not yours", which is an enumeration oracle.
 */
export async function getSavedSearch(id: string, userId: string) {
  const saved = await prisma.savedSearch.findFirst({ where: { id, userId } });
  if (!saved) throw new NotFoundError({ messageKey: "saved_search.not_found" });
  return saved;
}

export async function deleteSavedSearch(id: string, userId: string): Promise<void> {
  const { count } = await prisma.savedSearch.deleteMany({ where: { id, userId } });
  if (count === 0) throw new NotFoundError({ messageKey: "saved_search.not_found" });
}

/**
 * The filters to run, re-validated now (AC 3, AC 4, AC 5).
 *
 * Returns the stored question after checking it still parses against today's
 * vocabulary. It does not run the listing itself — the caller hands these to
 * the ordinary public list path, which is what makes "re-authorised at
 * execution" true rather than claimed: there is no second read path here with
 * its own idea of what a reader may see.
 */
export async function resolveSavedSearch(id: string, userId: string) {
  const saved = await getSavedSearch(id, userId);
  const filters = (saved.filters ?? {}) as Record<string, unknown>;

  // The type is re-read at RUN time, not trusted from the save: a saved query
  // outlives the state it was saved in, which is the whole point of the
  // feature. A type deleted since is a refusal naming it rather than a crash
  // or an unfiltered list.
  const type = await findContentTypeByKey(saved.typeKey);
  // A stored question about something that no longer exists is a **404**, and
  // that answer was already decided — `saved-searches.test.ts` S8 has asserted
  // it since M66. This lookup is new (the allow-list has to come from the type,
  // #933), so it had to be told what the existing answer is rather than pick
  // one: a 400 here would have turned a scenario green-for-years into a
  // failure, which is how a repair quietly changes a contract.
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  // Refuses with the offending filter's key. NEVER drops it: dropping is how a
  // saved search widens, and a query that returns more than it did is the one
  // failure mode this must not have. That holds for AC4's case too — a field
  // the type has since dropped is refused BY NAME, because silently ignoring
  // the predicate is exactly the widening this rule forbids, and the operator
  // can then see which field went away.
  //
  // 🔴 The second half of #933. This call also omitted the allow-list, so a
  // saved search that somehow held a predicate was refused at every run as
  // well as at save.
  compileFilters(filters, {
    surface: "content_list",
    contentTypeKey: saved.typeKey,
    fieldKeys: allowedFilterFieldKeys(type),
  });

  return { saved, filters };
}
