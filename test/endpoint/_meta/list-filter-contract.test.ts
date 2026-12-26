import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { agreeing, indexSchemas, isPaginated } from "./schema-index.js";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * A paginated list declares what it can be filtered and sorted by (#544 T544.2).
 *
 * `list-pagination-contract.test.ts` is why pagination stayed done after #531:
 * a helper only makes the right thing available, and a rule is what makes it
 * structural. Filtering needs the same, and the measurement says so — of 33
 * paginated list-query schemas, ONE accepts a sort, and 43 call sites reuse
 * `paginationQuerySchema` wholesale, which means pagination and nothing else.
 *
 * The corpus is the ROUTES, not the schemas. A route states literally which
 * querystring goes with which 200 response, so no naming convention has to hold
 * for the rule to see a pair. That matters more than it sounds: M33 T33.5b's
 * scoped-read rule resolved its corpus by naming convention, silently skipped
 * six of fifteen models, and reported a clean zero for weeks.
 *
 * The same lesson is why nothing here is skipped quietly. A route whose schemas
 * cannot be resolved is a FAILURE, not an omission — see the second test.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");
const ROUTES = layerDirs(REPO_ROOT, "routes");
const CONTROLLERS = layerDirs(REPO_ROOT, "controllers");

/**
 * How a querystring declares its filters: it spreads a contract's properties.
 *
 * Either straight from a resource's own contract (`...orderListContract
 * .queryProperties`) or through the shared baseline, which is the same thing
 * pre-spread for the lists that do not earn a bespoke contract.
 */
const DECLARES_CONTRACT =
  /\.\.\.\s*(?:\w+\.queryProperties|(?:ascending)?[Ll]istQueryProperties)\b/;

/**
 * Does this handler hand the WHOLE query on, or only the fields it happened to
 * name?
 *
 * Destructuring statements are removed first; if `request.query` still appears
 * afterwards, the handler forwards it. `const { kind, page, pageSize } =
 * request.query` followed by a call that passes only those three is the shape
 * this catches — and it is not hypothetical. The media list shipped exactly
 * that: its schema declared the contract's `sort` and date bounds, and the
 * handler dropped them on the floor, so the OpenAPI document advertised filters
 * the runtime ignored. Declaring a filter nobody forwards is worse than
 * declaring none, because a client builds against the document.
 */
function forwardsWholeQuery(body: string): boolean {
  const withoutDestructuring = body.replace(/const\s*\{[\s\S]*?\}\s*=\s*request\.query\s*;/g, "");
  return /request\.query/.test(withoutDestructuring);
}

/** Every exported handler in `src/controllers`, by name. */
function indexHandlers(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of CONTROLLERS.flatMap((dir) => walk(dir))) {
    const source = readFileSync(file, "utf8");
    const starts = [...source.matchAll(/^export (?:async )?function (\w+)\s*\(/gm)].map((m) => ({
      name: m[1]!,
      index: m.index,
    }));
    for (let i = 0; i < starts.length; i++) {
      const body = source.slice(starts[i]!.index, starts[i + 1]?.index ?? source.length);
      const list = out.get(starts[i]!.name) ?? out.set(starts[i]!.name, []).get(starts[i]!.name)!;
      list.push(body);
    }
  }
  return out;
}

/**
 * Paginated lists that deliberately take no filters, each with its reason.
 *
 * Narrow on purpose: a list nobody can sort is a real cost, so "it is small" is
 * only a reason when the list is bounded by something other than data.
 */
const NO_FILTERS: Readonly<Record<string, string>> = {
  "admin/orders.routes.ts → /deliveries":
    "the seats booked from one delivery day to another (#348). The range IS the question, so `from` and " +
    "`to` are required, and they are calendar days as the seat keeps them, not instants a contract " +
    "bounds; a round is read by day and hour, and in no other order.",
  "admin/cases.routes.ts → /:id/assignees":
    "who one case may be given to (#349): the operators narrowed by the assignment's own test, so " +
    "no table; ordered by name, for a dialog.",
  "admin/organizations.routes.ts → /organizations/:id/assignable-roles":
    "the roles the caller may give (#349): narrowed by the write's own rule, so no table; in the " +
    "roles' own order, for a dialog.",
  "admin/people.routes.ts → /":
    "the people of one organisation (#222), who are no table: a row is put together from what " +
    "each module's records say of a person. It declares its own sorts, by those dates and the " +
    "name, and a search; a field of the account is exactly what it may not filter by.",
  "helpdesk/admin-operators.routes.ts → /operators":
    "who may take one conversation or one team's work (#183): the team's members, or the " +
    "organisation's operators, narrowed by the assignment's own test, so no table; ordered by " +
    "name, and a date or a sort over people a dialog picks from would answer no question.",
  "helpdesk/requester.routes.ts → /tickets":
    "a person's own helpdesk tickets (#182 C6), newest activity first, with the one filter a " +
    "requester has a use for: what they are told the status is. A person has a handful of " +
    "tickets on one screen; an operator's queue, which has the sorts and ranges, is C5's.",
  "admin/departments.routes.ts → /:id/members":
    "one department's roster (#181): leads first, then in the order they joined. A team is a " +
    "handful of people on one screen; the person to find is found in the organisation's member " +
    "list, which has the filters, and the date a person joined a team bounds nothing.",
  "admin/i18n.routes.ts → /messages":
    "the catalogue's keys in one locale (#20 D14, D-012 C): a set the build decides, in one fixed " +
    "order, by key, which is how an operator finds the sentence to change. It has the filters " +
    "that matter (`unit`, `state`, `q`); a message has no date, and an override's is not what " +
    "anybody looks a sentence up by.",
  "reference/reference.routes.ts → /divisions":
    "the places inside one place, for an address form's next select: the operator's order " +
    "(`sortOrder`, then name) is the order the form shows, and a place has no date a visitor " +
    "could ask a range of. `parentId` is the one filter, and it is required.",
  "reference/reference.routes.ts → /divisions/search":
    "a search: the order is the relevance (a name that starts with the query first, then the " +
    "shallower place, then the name), and `country`, `within` and `level` are its filters. A " +
    "place has no date a visitor could ask a range of.",
  "admin/privacy.routes.ts → /requests":
    "the privacy requests (#1470 D10): two small tables merged by one fixed order, newest first, " +
    "because the two kinds share no column an operator could sort by. It has the filters that " +
    "matter (`kind`, `status`, `userId`, `dueBefore`); a due date is the one date, bounded by " +
    "`dueBefore`, so there is no range to declare.",
  "admin/cases.routes.ts → /documents":
    "the case documents across cases (F-246, #129): a work queue by default (`pending`, oldest " +
    "first) with the review status as its one filter, and newest first for every other view. " +
    "The id and the date it was uploaded are the only things to order or bound by, and the case " +
    "list beside it has the filters that matter.",
  // --- a list of labels, read off the rows that carry them -------------------
  "admin/media.routes.ts → /folders":
    "the folders in use (#1470 D3): the distinct `folder` labels on an organisation's assets, " +
    "each with its count, in name order. A folder is a label and not a record, so there is no " +
    "date to bound and no second order worth offering; a picker pages through the names and " +
    "narrows by typing. The library list beside it has the contract (`mediaListContract`).",
  // --- a protocol document, paged by the protocol's own limit ---------------
  "seo/seo.routes.ts → /sitemap":
    "the storefront's sitemap data (#1139). It is paged because the sitemap protocol caps a " +
    "file at 50,000 URLs and a file over the cap is rejected wholesale — not because a caller " +
    "chooses a page size, and there is no `pageSize` to send. A filter contract here would be a " +
    "way to ask for PART of what the site publishes, and the answer to that question is not a " +
    "sitemap. The order is not a preference either: the set is split AFTER sorting so a URL " +
    "stays on the same page across rebuilds, and a `sort` would reshuffle every page on every " +
    "request and make each one look modified to a crawler.",
  // --- a stored question, run as it was stored ------------------------------
  "account/saved-searches.routes.ts → /:id/run":
    "running one saved search (M66 T66.4, #433). 🔴 It takes NO filters on purpose: the " +
    "narrowing lives inside the saved search and is validated against the content filter " +
    "registry when it runs. A filter contract here would be a way to modify a stored question " +
    'at the moment of running it, which is precisely what "re-authorised at execution" must ' +
    "not become \u2014 and it would give the endpoint a second vocabulary that could disagree " +
    "with the one the search was saved against.",
  "admin/links.routes.ts → /checks":
    "the outbound link checks this organisation has asked for (M65 T65.5), newest first. It is " +
    "paginated because runs are `retained` and therefore accumulate for as long as the instance " +
    "lives \u2014 but a run has no attribute anybody would search on: it has a date, a status " +
    "and five counters, and the newest is the one that matters. A `defineListContract` here " +
    "would publish sortable columns for a screen whose only ordering question was already " +
    "answered. The findings inside ONE run are the thing worth narrowing, and they are a " +
    "document rather than a list \u2014 they arrive with the run at `/checks/:id`.",
  // --- a buyer's own library, which is short by construction ----------------
  "account/me-downloads.routes.ts → /downloads":
    "the files ONE account has bought (M62b T62.8), newest purchase first. It is paginated " +
    "because a list contract says every list is, not because anybody will reach page two: the " +
    "row count is the number of digital files this person has ever paid for. A " +
    "`defineListContract` would publish sortable columns and date ranges for a screen whose " +
    "whole content fits above the fold, and the one narrowing that matters — my own purchases — " +
    "is not a filter but the scope. #530's strict querystring refuses every key this exemption " +
    "might otherwise hide.",

  // --- a record, in the order it was made -----------------------------------
  "admin/support-visits.routes.ts → /:visitId":
    "the acts of ONE support visit (M64 T64.2), oldest first. The order is not a preference — " +
    "it is the record: a reviewer asking what support did is asking what happened and then what " +
    "happened next, and a list re-sorted by target or action is a different document. The " +
    "narrowing that matters is the visit, and that is the path parameter rather than a filter. " +
    "It is paginated because every list here is, and the VISITS themselves — the collection " +
    "this is one member of — carry the full contract at `GET /admin/support-visits`, sortable " +
    "and date-ranged, which is where a question about many visits belongs.",

  // --- a curated rail, in the order somebody arranged it ---------------------
  "admin/collections.routes.ts → /:id/items":
    "the members of a collection (M52 T52.4), in the order an operator dragged them into. " +
    "`position` IS the contract: it is unique within the collection, so the order is already " +
    "total and needs no tiebreaker, and a rail re-sorted by title or date is no longer the " +
    "thing the editor arranged. A `defineListContract` here would publish sortable columns for " +
    "a screen whose entire purpose is that it does not sort.",
  "public/collections.routes.ts → /:key":
    "the same rail as a visitor sees it (M52 T52.6), and for the same reason — plus one this " +
    "surface has on its own. Every declared filter is a probe: a caller who can narrow the set " +
    "can subtract two answers and learn about the members that were filtered out, which is the " +
    "question the visibility filter exists to refuse. #530's strict querystring refuses every " +
    "key not declared here, so the absence is enforced rather than assumed.",

  // --- four more that #922 made visible -------------------------------------
  //
  // None is a new endpoint. Each answered with an open root, so nothing could
  // tell its 200 was a list, and two of them declared their querystring as an
  // anonymous literal — which this rule resolves by NAME and therefore reported
  // as "no querystring schema at all". Both are named consts now, so the
  // report says what is true and the judgement is here rather than in a
  // misleading line.
  "account/me-dashboard.routes.ts \u2192 /notifications":
    "the dashboard's notification feed (M22 T22.5), which is the SAME table as `GET /me/inbox` " +
    "read for a different screen \u2014 so the reasoning there applies verbatim: newest-first or " +
    "not at all, and a `defineListContract` would publish `kind`, `title` and `read_at` as " +
    "sortable columns of somebody's own notifications. The two questions a person asks of that " +
    "table, unread-only and by group, ARE declared \u2014 on `inboxQuerySchema`, at the inbox " +
    "route, which is the surface built to ask them. This one is the dashboard's summary strip.",
  "account/me-saved-articles.routes.ts \u2192 /saved-articles":
    "one person's own bookmarks (M22 T22.5), newest saved first. The order is the only one that " +
    "means anything \u2014 a reading list sorted by title is a different product \u2014 and a " +
    "contract would publish sortable columns of a join table whose rows are `entryId` and " +
    "`createdAt`. The articles themselves are filterable where they live, on the content list. " +
    "It is paginated because it grows with use, which is the defect #922 exposed and this task " +
    "fixed; publishing filters over it is a separate question with a different answer.",
  "admin/ugc.routes.ts \u2192 /profiles":
    "the public-profile moderation queue (M24 T24.7), oldest-pending first. The one narrowing a " +
    "moderator wants IS declared \u2014 `status`, on `profileQuerySchema` \u2014 and it is the " +
    "whole of the screen's purpose: show me what is waiting. A `defineListContract` would " +
    "publish `handle`, `display_name` and `bio` as sortable columns, which sorts a work queue by " +
    "the strings under review rather than by how long somebody has been waiting for an answer.",
  "ugc/profiles.routes.ts \u2192 /:handle":
    "ONE person's public posts, newest first (M24 T24.7) \u2014 the second half of a profile page " +
    "rather than a browsable collection. Every declared filter on it is also a probe, in the " +
    "same way as the comment and review reads above: the set is APPROVED and non-private posts, " +
    "and a caller who can narrow it can subtract two answers and learn about the ones that were " +
    "moderated away. It carries page metadata as of #922 because a prolific member has more than " +
    "one page of posts; it carries no filters for the reason above.",

  // --- a public UGC thread, where a filter is a probe ------------------------
  "ugc/ugc-content.routes.ts \u2192 /:typeKey/:slug/comments":
    "the approved comments on one entry (M24 T24.5). It reaches this rule only now: its 200 " +
    "was an open root until #922, so nothing could tell it was a paginated list. The ordering " +
    "question IS answered — `sort` takes `newest|oldest` — but as a CURATED enum rather than a " +
    "column contract, and the difference is the point on this surface. `listApprovedRootComments` " +
    "returns approved, non-private posts and hides everything else; a caller who can narrow by " +
    "column can subtract two answers and learn about the posts that were filtered out, which is " +
    "the question moderation exists to refuse. That is `public/collections.routes.ts` reasoning " +
    "on a set whose hidden members are REJECTED and SPAM. #530's strict querystring refuses " +
    "every key not declared here, so the absence is enforced rather than assumed.",
  "ugc/ugc-content.routes.ts \u2192 /:typeKey/:slug/reviews":
    "the approved reviews on one entry (M24 T24.5), and the same reason exactly — plus a sharper " +
    "version of it. `sort` takes `recent|top|helpful`, three orderings a storefront asks for; a " +
    "column contract would publish `rating` as a narrowable field, and a caller who can ask for " +
    "the one-star reviews and compare the count with the published aggregate has learned what " +
    "was moderated away from a surface that shows a rating average precisely so it does not " +
    "have to show the individual judgements behind it.",

  // --- finding a place by typing its name -----------------------------------
  "admin/divisions.routes.ts \u2192 /search":
    "the place PICKER (M54 T54.4 AC 4), not a browsable table \u2014 an operator types part of a " +
    "name and chooses one of the answers. Its order is the answer's usefulness: shallowest " +
    "first, so a country precedes the city inside it, then alphabetical. A `defineListContract` " +
    "here would publish sortable COLUMNS of `divisions`, among them `path` and `depth`, which " +
    "are derived tree internals and answer no question an operator has \u2014 and sorting a " +
    "picker by `created_at` would rank the answers by when somebody happened to seed them. The " +
    "one narrowing that matters, `level`, is declared on `divisionSearchQuerySchema`; the " +
    "BROWSE read beside it (`GET /admin/divisions`) is a table and carries a full contract.",

  // --- what the translation memory learned, newest change first -------------
  "admin/translation-memory.routes.ts → /":
    "the translation memory's own contents (M61 T61.1) — what the platform has learned, read " +
    "newest change first because the question it answers is 'what did it just pick up, and is " +
    "it right'. A `defineListContract` here would publish sortable columns and locale-pair " +
    "filters for a workbench screen that does not exist; the day one does, its contract arrives " +
    "with the screen that asks those questions, and until then #530's strict querystring " +
    "refuses every key this exemption might otherwise hide.",

  // --- the review queue, worked in order --------------------------------------
  "admin/translation-review.routes.ts → /":
    "the drafts a machine wrote into, oldest first (M61 T61.7) — a QUEUE, worked in arrival " +
    "order, not browsed. Filters would let a reviewer cherry-pick the easy entries while the " +
    "oldest machine text ages unpublished, which is the failure a queue exists to prevent; the " +
    "one narrowing that matters (my organisation's) is not a filter but the scope.",

  // --- the glossary, read as a dictionary -----------------------------------
  "admin/glossary.routes.ts → /":
    "a tenant's brand vocabulary (M61 T61.2), read alphabetically by term or not at all — a " +
    "dictionary sorted by update date is not a screen anybody would draw. A `defineListContract` " +
    "would publish sortable columns of a table whose useful order is fixed; the workbench that " +
    "one day needs a locale filter brings its contract with it, and until then #530's strict " +
    "querystring refuses every key.",

  // --- somebody's own inbox, which has one order and two filters ------------
  "account/inbox.routes.ts → /inbox":
    "a person's own notifications (M41 T41.3c). It is read newest-first or not at all — a bell " +
    "icon sorted by title is not a screen anybody would draw — and the two filters it does take " +
    "are the two questions somebody asks of their own inbox: what have I not read, and show me " +
    "only the order ones. Both are declared on `inboxQuerySchema`. A `defineListContract` here " +
    "would publish sortable COLUMNS of `user_notifications`, which are `kind`, `title` and " +
    "`read_at` — none of which is an order anybody wants, and one of which would let a client " +
    "page through their own notifications alphabetically.",

  // --- assets nothing references, oldest first ------------------------------
  "admin/media.routes.ts → /orphans":
    "the orphan asset report (M56 T56.4, #212). It is a REPORT rather than a list view, and it " +
    "is read oldest-first or not at all: the question is what has been sitting unreferenced " +
    "longest, and the order is the answer. It is also not a page over a table \u2014 the rows " +
    "are the survivors of a content scan applied to a bounded candidate set, so a sort pushed " +
    "into the database would order the CANDIDATES and hand back a different set, which is a " +
    "different bug from a differently-ordered one. A `defineListContract` here would publish " +
    "sortable columns of `assets`, and one of them is `storage_key` \u2014 the column the " +
    "response schema deliberately withholds, because a report that counts private files must " +
    "not become a way to address them.",

  // --- what one import changed, in the order it changed it ------------------
  "admin/imports.routes.ts → /jobs/:id/records":
    "the touched-record ledger of ONE import (M42 T42.2e). It is read in the order the file was " +
    "applied or not at all — the question is what this job did, and the answer is a sequence " +
    "whose meaning is its order. Re-sorting it by `target_type` would group a run by entity and " +
    "lose the correspondence to the operator's spreadsheet, which is the only thing that lets " +
    "them find the line that caused a row. It is bounded by one job rather than by data, and it " +
    "is already narrowed to a single `job_id` by the path before any filter could apply. A " +
    "`defineListContract` here would publish sortable COLUMNS of `transfer_touched_records` — " +
    "`target_id` among them — which is an ordering over other people's record identifiers and " +
    "answers no question anybody has.",

  // --- one operator's own record of what they took --------------------------
  "admin/exports.routes.ts → /jobs":
    "an operator's OWN export jobs (M42 T42.1e). It is read newest-first or not at all — an " +
    "export history sorted by definition key is not a screen anybody would draw — and it is " +
    "bounded by what one person ran rather than by data. The one filter it takes, `status`, is " +
    "the only question asked of it: which of mine are still running. A `defineListContract` here " +
    "would publish sortable COLUMNS of `transfer_jobs`, and two of them — `token_hash` and " +
    "`object_key` — are the columns the response schema deliberately withholds; publishing them " +
    "as an ORDER would let a client sort by a credential digest and learn something from the " +
    "ordering.",

  // --- a standing instruction, and its own firing history -------------------
  "admin/report-schedules.routes.ts → /":
    "the schedules of one organisation (M43 T43.3c). It is bounded by how many an operator set " +
    "up rather than by data — a handful, not a table — and it is read newest-first or not at " +
    "all. A `defineListContract` here would publish sortable COLUMNS of `report_schedules`, and " +
    "one of them is `signature`, which exists to make a duplicate refusable and says nothing " +
    "anybody should be able to ORDER by. The one narrowing that matters is not a filter at all: " +
    "the list already contains exactly the schedules whose report this caller may run.",
  "admin/report-schedules.routes.ts → /:id/runs":
    "one schedule's firing history (M43 T43.3c AC5), newest-first, already bounded to the most " +
    "recent runs. It answers one question — did the Monday report go out, and if not why — and " +
    "a client sorting it by `reason` or paging it alphabetically is not a screen anybody would " +
    "draw. It is a sub-resource of a single row rather than a list view over a table.",

  // --- aggregates, not list views ------------------------------------------
  // --- the records behind one cell, in one fixed order ----------------------
  "admin/reports.routes.ts → /:key/drill-through":
    "the records behind one cell of a report (M59 T59.2). It is not a browsable grid and must " +
    "not become one: the population is fixed by the cell's grouping keys and by the summary's " +
    "own window and filters, which are the report's declaration rather than this route's, and " +
    "the order is fixed at newest-first with an id tiebreaker so a page cannot drop or repeat a " +
    "record. A client-chosen sort would be the first way the record set stops matching the " +
    "figure it was opened from \u2014 which is the one property this endpoint exists to hold. " +
    "The window and the report's own filters ARE accepted here, identically to the run route " +
    "above, because the records must be computed over the same population the number was.",

  "admin/reports.routes.ts → /:key":
    "a report, not a list. Its rows are aggregate GROUPS over a period, and it already takes the " +
    "period it aggregates by (from/to/granularity/calendar). Sorting groups by a column would be " +
    "sorting a summary, and there is no record to bound. Since M43 this one route serves every " +
    "report there is, and each report's OWN filters are declared by the report and published on " +
    "`GET /admin/reports` — a `defineListContract` here could only describe the filters they " +
    "have in common, which is exactly the period query it already takes.",

  // --- a merged read, where a client-chosen sort has nothing to sort ---------
  "admin/timeline.routes.ts → /:targetType/:targetId":
    "a timeline is read in time order or not at all — sorting it by actor or by kind answers a " +
    "different question, and there is no second order anybody has asked for. It is also a MERGE " +
    "of two sources: the declared nodes and the rows borrowed from `order_events` / " +
    "`case_events` through an adapter (M37 D37.4). A client-chosen sort would have to be pushed " +
    "into both, and the adapter's table does not carry the columns to push it into — which is " +
    "exactly the coupling the adapter exists to avoid. `occurredAt` descending is the contract.",

  // --- a sort allow-list that is not columns -------------------------------
  "catalog/catalog.routes.ts → /products":
    "the public catalogue already declares a sort allow-list, and it is a SEMANTIC one — " +
    "`newest`, `featured`, `price_asc`, `price_desc`. None of those is a column: `featured` is a " +
    "composite ordering and the two price sorts depend on the resolved price context (campaigns, " +
    "price lists, currency), which is computed per request and not stored on the row. An " +
    "alias-to-column contract cannot express them, and replacing them would be a breaking change " +
    "to the storefront for no gain.",
  "search/search.routes.ts → /":
    "global search, ordered by relevance. Relevance is not a column and so cannot be an alias — " +
    "the same reason the admin entry list refuses `sort` combined with `q`.",

  // --- the storefront: filters exist, but they are the content model's -----
  "content/content.routes.ts → /:typeKey":
    "the public content list. It already filters by locale, free text, taxonomy terms and the " +
    "content type's own fields; its ordering is the editor-controlled `sortOrder`, which is what " +
    "a storefront is supposed to show and not something a visitor reorders.",
  "content/content.routes.ts → /:typeKey/:slug/reverse/:relationKey":
    'the public "what links here" list for one entry — a composition belonging to that entry, ' +
    "bounded by how many things reference it.",
  "taxonomy/taxonomies.routes.ts → /:key/terms/:slug":
    "the public term page: one term's published entries, in the editor-controlled order.",
  "catalog/catalog-collections.routes.ts → /collections":
    "the storefront collection index, in the merchandiser's chosen order. Reordering it is a " +
    "merchandising decision, not a visitor's.",
  "catalog/catalog-collections.routes.ts → /collections/:slug":
    "one collection's products, as merchandised.",
  "catalog/catalog-collections.routes.ts → /brands": "the storefront brand index, as merchandised.",
  "catalog/catalog-collections.routes.ts → /brands/:slug": "one brand's products, as merchandised.",
};

/**
 * The exemption key: the last two path segments, not the basename.
 *
 * `wallet.routes.ts` exists twice — `commerce/` for the customer's own wallets
 * and `admin/` for the operator's view — and both register a list on `/`. A
 * basename key would have exempted both when only one was meant, silently. The
 * schema index refuses to guess between two same-named schemas for the same
 * reason; this is that rule applied to routes.
 */
function routeKey(route: { file: string; path: string }): string {
  const parts = route.file.split("/");
  return `${parts.slice(-2).join("/")} → ${route.path}`;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

interface ListRoute {
  file: string;
  path: string;
  querystring: string | null;
  response: string;
  /** The handler identifier the route registers, when it names one. */
  handler: string | null;
  /** The registration text, for a route that inlines its handler instead. */
  block: string;
}

interface Unresolved {
  file: string;
  detail: string;
}

const VERB = /fastify\.(get|post|put|patch|delete)\b/g;

function collect(): { lists: ListRoute[]; unresolved: Unresolved[] } {
  const index = indexSchemas(REPO_ROOT);
  const lists: ListRoute[] = [];
  const unresolved: Unresolved[] = [];

  for (const file of ROUTES.flatMap((dir) => walk(dir))) {
    const source = readFileSync(file, "utf8");
    const rel = relative(REPO_ROOT, file);
    const starts = [...source.matchAll(VERB)].map((m) => ({ verb: m[1]!, index: m.index }));

    for (let i = 0; i < starts.length; i++) {
      const start = starts[i]!;
      if (start.verb !== "get") continue;
      const block = source.slice(start.index, starts[i + 1]?.index ?? source.length);

      const response = block.match(/response:\s*\{([\s\S]{0,400}?)\}/);
      if (!response) continue;
      const ok = response[1]!.match(/\b200:\s*(\w+)/);
      // An inline 200 schema (`{ type: "object", … }`) is not a named list
      // response; the pagination rule reads named schemas and so does this.
      if (!ok) continue;

      const responseName = ok[1]!;
      const paginated = agreeing(index, responseName, isPaginated);
      if (paginated === null) {
        // Unknown name, or two definitions that disagree. Either way the rule
        // CANNOT answer, and answering "not a list" would be the silent skip.
        if (index.has(responseName)) {
          unresolved.push({
            file: rel,
            detail: `200 response \`${responseName}\` is declared in ${index
              .get(responseName)!
              .map((d) => d.file)
              .join(" and ")}, and they disagree about being paginated`,
          });
        } else if (/^[a-z]/.test(responseName) && responseName.endsWith("Schema")) {
          unresolved.push({ file: rel, detail: `200 response \`${responseName}\` was not found` });
        }
        continue;
      }
      if (!paginated) continue;

      const path = (block.match(/\(\s*\n?\s*"([^"]*)"/) ?? [])[1] ?? "?";
      const qs = block.match(/querystring:\s*(\w+)/);
      // The handler is the last identifier before the call closes.
      const handler = block.match(/,\s*(\w+),?\s*\)\s*;/);
      lists.push({
        file: rel,
        path,
        querystring: qs ? qs[1]! : null,
        response: responseName,
        handler: handler ? handler[1]! : null,
        block,
      });
    }
  }
  return { lists, unresolved };
}

describe("a paginated list declares its filters (#544 T544.2)", () => {
  const { lists, unresolved } = collect();
  const index = indexSchemas(REPO_ROOT);

  it("finds the paginated list routes at all — the matcher must not rot", () => {
    // Pins the corpus rather than asserting a weak lower bound. T33.5b's rule
    // asserted "more than four" models resolved; nine did, so it passed while
    // skipping six.
    expect(lists.length).toBeGreaterThan(50);
    expect(lists.some((l) => l.file.includes("orders.routes"))).toBe(true);
    expect(lists.some((l) => l.file.includes("content-entries.routes"))).toBe(true);
  });

  it("resolves every route it looked at — an unresolvable one is a hole", () => {
    expect(
      unresolved.map((u) => `${u.file}: ${u.detail}`),
      "these routes reference a 200 response this rule could not resolve, so it could not tell " +
        "whether they are lists. Fix the reference or the index — do not let them pass silently:\n  " +
        unresolved.map((u) => `${u.file}: ${u.detail}`).join("\n  "),
    ).toEqual([]);
  });

  it("every paginated list declares a filter contract, or says why it has none", () => {
    const offenders: string[] = [];
    for (const route of lists) {
      const key = routeKey(route);
      if (key in NO_FILTERS) continue;
      if (!route.querystring) {
        offenders.push(`${key}  [no querystring schema at all]`);
        continue;
      }
      const declares = agreeing(index, route.querystring, (b) => DECLARES_CONTRACT.test(b));
      if (declares !== true) offenders.push(`${key}  → ${route.querystring}`);
    }
    // AC4, literally. The burn-down: 62 measured over the whole tree with
    // callbacks split (the first scan said 60; the shared schema index found
    // three list responses a one-line schema had been swallowing), then
    // 56 → 48 → 41 → 31 → 18 → 13 → 8 → 4 → 0 as each resource adopted a
    // contract or was classified as not a filterable grid.
    expect(
      offenders,
      `${offenders.length} paginated list(s) accept no declared sort or date range. Give the ` +
        `resource a \`defineListContract\` and spread its \`queryProperties\` into the ` +
        `querystring schema, or add it to NO_FILTERS in this file WITH the reason:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The rule proved against text that breaks it. A rule nobody has watched fail
  // is a rule nobody has tested — T33.5c found one of its own passing vacuously.
  // -------------------------------------------------------------------------

  it("recognises a querystring that declares a contract, and one that does not", () => {
    const declared = `
      type: "object",
      additionalProperties: false,
      properties: { ...orderListContract.queryProperties, status: { type: "string" } },
    `;
    const bare = `
      type: "object",
      additionalProperties: false,
      properties: { ...paginationQueryProperties, status: { type: "string" } },
    `;
    expect(DECLARES_CONTRACT.test(declared)).toBe(true);
    expect(DECLARES_CONTRACT.test(bare)).toBe(false);
    // The shared baseline counts too — it is the same contract, pre-spread.
    expect(DECLARES_CONTRACT.test("properties: { ...listQueryProperties }")).toBe(true);
    expect(DECLARES_CONTRACT.test("properties: { ...ascendingListQueryProperties }")).toBe(true);
    // …but the pagination-only spread it replaces still does not.
    expect(DECLARES_CONTRACT.test("properties: { ...paginationQueryProperties }")).toBe(false);
  });

  it("does not accept a contract that is merely MENTIONED but never spread", () => {
    // The defect one axis over: a parameter is not a control, and an import is
    // not a declaration. T33.3c needed a second rule for this shape and T33.5c
    // rebuilt it; requiring the spread is what makes it fall out here.
    const mentioned = `
      type: "object",
      properties: { ...paginationQueryProperties },
      // orderListContract.queryProperties belongs here eventually
    `;
    expect(DECLARES_CONTRACT.test(mentioned)).toBe(false);
  });

  it("reads pagination from the response the same way the sibling rule does", () => {
    expect(isPaginated("properties: { ...paginationMetaProperties }")).toBe(true);
    expect(isPaginated("properties: { total: {}, page: {}, pageSize: {} }")).toBe(true);
    expect(isPaginated('properties: { items: { type: "array" } }')).toBe(false);
  });

  it("a list that DECLARES filters has a handler that forwards them", () => {
    // The half a schema-level rule cannot see. `#544 T544.3` shipped one list
    // whose querystring declared the contract and whose handler destructured
    // `{ kind, page, pageSize }`, so `sort` and the date bounds never reached
    // the service. A declaration nobody forwards is worse than no declaration.
    const handlers = indexHandlers();
    const offenders: string[] = [];
    const unresolvable: string[] = [];
    let checked = 0;

    for (const route of lists) {
      if (!route.querystring) continue;
      if (agreeing(index, route.querystring, (b) => DECLARES_CONTRACT.test(b)) !== true) continue;
      const key = routeKey(route);
      if (!route.handler) {
        // An INLINE handler — `async (request, reply) => …` written straight
        // into the registration. There is no name to look up, and the body is
        // already here, so it is checked in place rather than reported as
        // unresolvable.
        if (/\(\s*request\s*,\s*reply\s*\)\s*=>/.test(route.block)) {
          checked++;
          if (!forwardsWholeQuery(route.block)) offenders.push(`${key} → (inline handler)`);
          continue;
        }
        unresolvable.push(`${key}: no handler identifier found`);
        continue;
      }
      const bodies = handlers.get(route.handler);
      if (!bodies || bodies.length === 0) {
        unresolvable.push(`${key}: handler \`${route.handler}\` not found in src/controllers`);
        continue;
      }
      checked++;
      // Every definition of the name must forward, for the same reason the
      // schema index refuses to guess between two same-named schemas.
      if (!bodies.every(forwardsWholeQuery)) offenders.push(`${key} → ${route.handler}`);
    }

    expect(
      unresolvable,
      `could not resolve the handler for these, so the rule could not check them:\n  ` +
        unresolvable.join("\n  "),
    ).toEqual([]);
    // Non-vacuous: the six lists T544.3 adopted are the ones this can check.
    expect(checked).toBeGreaterThanOrEqual(6);
    expect(
      offenders,
      `these declare filters and then hand their service only the fields they named, so the ` +
        `declared \`sort\` and date bounds never reach the query. Pass \`request.query\` ` +
        `through instead of destructuring a subset:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("recognises a handler that drops what it declared", () => {
    const drops = `
      export async function getMediaList(request, reply) {
        const { kind, page, pageSize } = request.query;
        const result = await listMedia({ kind, page, pageSize });
        return reply.code(200).send(result);
      }`;
    const forwards = `
      export async function getMediaList(request, reply) {
        const result = await listMedia({ ...request.query });
        return reply.code(200).send(result);
      }`;
    expect(forwardsWholeQuery(drops)).toBe(false);
    expect(forwardsWholeQuery(forwards)).toBe(true);
  });

  it("no two list routes share an exemption key", () => {
    // The key is two path segments, which is enough today — `wallet.routes.ts`
    // appears in both `commerce/` and `admin/`, each registering a list on `/`,
    // and the basename alone would have exempted both when one was meant. If a
    // third ever collides, this fails rather than exempting it silently.
    const seen = new Map<string, string[]>();
    for (const route of lists) {
      const key = routeKey(route);
      (seen.get(key) ?? seen.set(key, []).get(key)!).push(route.file);
    }
    const collisions = [...seen.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([key, files]) => `${key}: ${files.join(", ")}`);
    expect(
      collisions,
      `two list routes share an exemption key, so exempting one would exempt both. ` +
        `Widen routeKey():\n  ` +
        collisions.join("\n  "),
    ).toEqual([]);
  });

  it("every declared exemption still names a route that exists", () => {
    const present = new Set(lists.map(routeKey));
    const stale = Object.keys(NO_FILTERS).filter((k) => !present.has(k));
    expect(stale, `exempt but no longer a paginated list route:\n  ${stale.join("\n  ")}`).toEqual(
      [],
    );
  });
});
