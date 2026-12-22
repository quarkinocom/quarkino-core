import type { FastifyReply, FastifyRequest } from "fastify";
import {
  deleteSavedSearch,
  listSavedSearches,
  MAX_SAVED_SEARCHES_PER_USER,
  resolveSavedSearch,
  saveSearch,
} from "../../services/content/saved-search.service.js";
import { listPublishedEntries } from "../../services/content/content-read.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/** The signed-in visitor. Every route here is behind `fastify.authenticate`. */
const viewer = (request: FastifyRequest): string => request.user.userId;

export async function getSavedSearches(request: FastifyRequest) {
  return {
    data: await listSavedSearches(viewer(request)),
    limit: MAX_SAVED_SEARCHES_PER_USER,
  };
}

export async function postSavedSearch(
  request: FastifyRequest<{
    Body: { name: string; typeKey: string; filters: Record<string, unknown> };
  }>,
) {
  return { data: await saveSearch(viewer(request), request.body) };
}

/**
 * Run a kept search (AC 3).
 *
 * 🔴 The filters are re-validated and then handed to **the ordinary public list
 * path** — the same one the storefront's own filtered listing uses. That is
 * what makes "re-authorised at execution" true rather than claimed: there is no
 * second read path here with its own idea of what a reader may see, so a saved
 * search cannot drift from the live one.
 */
export async function runSavedSearchById(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
) {
  const userId = viewer(request);
  const { saved, filters } = await resolveSavedSearch(request.params.id, userId);
  const { PUBLIC_APP_URL } = request.server.config;
  // The language the person is reading in (F-446): the run answers in it alone,
  // as the listing it was kept from does on that screen, and not every language
  // of the type at once.
  const locale = await resolveRequestLocale(request);

  return listPublishedEntries(
    saved.typeKey,
    {
      page: request.query.page,
      pageSize: request.query.pageSize,
      // The registry's own key, handed to the option that carries it. The
      // stored record IS the registry's vocabulary — there is no second
      // spelling here that could drift from what `compileFilters` validated.
      //
      // 🔴 This used to read `typeof filters.fields === "string" ? … :
      // undefined`, so a stored TREE — the form the body schema documents —
      // was dropped and the run answered the unfiltered list (#933). Passed
      // through as it is stored: `resolveSavedSearch` has already compiled it
      // and would have refused anything this cannot serve, so narrowing it
      // again here could only lose a predicate, never add one.
      ...(filters.fields === undefined || filters.fields === null
        ? {}
        : { filter: filters.fields as string | Record<string, unknown> }),
      viewerId: userId,
      locale,
      onlyLocale: locale,
      // Never `admin: true`. A saved search is a visitor's, and running it as
      // anything else would let a stored question reach filters its author was
      // never offered.
      admin: false,
    },
    PUBLIC_APP_URL,
    // The storefront's own address (F-445), and its organisation below: a run on one
    // organisation's site answered every organisation's entries, with links of the
    // instance's address, where the listing it was kept from is narrowed.
    await getStorefrontUrl(storefrontSettingsContext(request)),
    userId,
    storefrontReadScope(request),
  );
}

export async function deleteSavedSearchById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteSavedSearch(request.params.id, viewer(request));
  return reply.code(204).send();
}
