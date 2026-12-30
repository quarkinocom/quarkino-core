import { describe, expect, it } from "vitest";
import { indexSchemas } from "./schema-index.js";
import { withoutComments } from "./org-scope-predicates.js";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * BUG-API-02 (#531) AC9 — a list response may not forget its page metadata.
 *
 * The defect: `GET /catalog/brands` returned `{ brands: [...] }` built from a
 * hard-coded `pageSize: 100`. A caller with 140 brands received 100 of them,
 * a 200, and no way whatsoever to learn that 40 were missing. Silent truncation
 * is the worst failure mode an API has — it looks exactly like success.
 *
 * A helper alone cannot prevent that; it only makes the right thing available.
 * This test is what makes it structural, the way Quark's shared list-view class
 * was: a response schema that exposes an array of records must also expose
 * `total`, `page` and `pageSize`, or it must say in words why it does not.
 *
 * The escape hatch is deliberate and narrow. Some arrays are genuinely not list
 * views — a registry bounded by the build, a nested composition belonging to
 * its parent, a tree that cannot be sliced and stay a tree. Those are exempt by
 * naming themselves in EXEMPT below, WITH the reason. What is refused is a new
 * list endpoint quietly shipping without page metadata.
 *
 * 🔴 **There are two escape hatches, because there are two different claims
 * (#845).** `EXEMPT` says *this really is a collection and deliberately does not
 * page*. `NOT_A_LIST` says *this is not a collection at all — the array the
 * sweep saw belongs to an object inside the response*. Written as one map they
 * are indistinguishable, and a reader cannot tell which they are looking at
 * without opening the schema. That is not a documentation problem: #823 is an
 * entry whose sentence described the two entries beneath it, sitting unread in
 * a map of 115, and an exemption with the wrong reason reads as a decision
 * rather than as the oversight it is. Each map now asserts the shape it claims,
 * so at least the half that is structural cannot be wrong quietly.
 */

const REPO_ROOT = process.cwd();

const REQUEST_SCHEMA = /(?:Body|Query|Querystring|Params)\w*Schema$/;

/**
 * Schemas whose OWN top-level array is not a paginable list. Each entry states
 * why, because an exemption without a reason is indistinguishable from an
 * oversight — and each one is checked to really have a top-level array, because
 * an exemption from a MISCLASSIFICATION belongs in `NOT_A_LIST` instead.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  declaredFilterSchema:
    "what ONE report, exporter or widget declares its filters in, a small JSON Schema (#20): the arrays " +
    "inside it are `required`, its own names, and a filter's `options`, a closed list in code.",
  requesterTicketSchema:
    "one ticket as its requester reads it (#340), with the `followUps` opened from it: each its id and " +
    "number, a handful at most, since each is a new ticket the requester wrote after this one closed.",
  // The shop's search box: a few matches per keystroke, never a page to walk.
  suggestResponseSchema:
    "the shop's search box suggestions: at most `limit` (default 5, at most 10) collections and " +
    "products for what was typed so far, each array capped by `maxItems`; the full, paged answer " +
    "is `GET /catalog/products?search=`",
  // A basket's few suggestions: a short row with a limit, not a list.
  cartSuggestionsResponseSchema:
    "what goes with a basket: a short row of at most `limit` products (default 8, at most 20), " +
    "never a page to walk; the full, paged catalogue is `GET /catalog/products`",
  // #182 C5a (D-011 §9): a thread is read from a point, by `seq`, not by page.
  messageListResponseSchema:
    "a helpdesk conversation's thread: paged by `afterSeq`/`beforeSeq` and `limit` (at most 100), " +
    "answering `lastSeq` and `hasMore`, the one list D-011 §9 takes out of the page contract",
  // #222: a vocabulary, held in code.
  auditActionsResponseSchema:
    "the words the audit log's filters take: every action and kind of record, declared in code and " +
    "read whole into a picker",
  // #222: three answers with a short list inside.
  broadcastDetailResponseSchema:
    "ONE broadcast, with `skippedByReason`: one row per reason a recipient was passed over, a " +
    "handful the send path declares",
  translatableTypesResponseSchema:
    "the kinds of record the code declares translatable, narrowed to the caller's capabilities: " +
    "as many as the composed modules register, never a page of rows",
  ipBlockOverviewResponseSchema:
    "the block counts, with `daily`: always thirty days, a chart's points and not rows to page",
  // #182 C5b: two answers of a write, each bounded by what was written.
  participantsResponseSchema:
    "who follows one helpdesk conversation, answered by the follow and unfollow that change it: " +
    "a handful of operators on one record, never a list view",
  bulkResponseSchema:
    "one result per id a helpdesk bulk was sent (at most 100), in the order sent: the request's " +
    "own outcome, as `runBulkAction`'s is, never a page of rows",
  // #182 C8: the strategies a team's routing may take, beside its settings.
  departmentSettingsResponseSchema:
    "a team's helpdesk settings and the keys of the routing strategies this instance composes: a " +
    "handful of keys from code (three built in, and what a module adds), never rows",
  // #183 D5: a team's office hours, inside its settings.
  officeHoursSchema:
    "one business calendar: at most 12 intervals a weekday and 366 dates that differ, bounded by " +
    "the schema; a value of the settings, never rows",

  applyImportResponseSchema:
    "one apply's outcome; `skips` is a bounded report inside it (a number of rows per reason, the counts whole), not a list to page",
  // #248: a card's `variants` is not a list view; the CARDS are, and they are paginated.
  productCardSchema:
    "one product's variants on sale, the same closed set its own page lists whole, at most MAX_LIVE_VARIANTS (100, `maxItems`), a cap enforced one creation at a time per product (`test/integration/variant-limit.test.ts`); the page of cards that carries them is paginated",
  // D-012 D: the languages this build knows, and the translated types a new default touches.
  localesResponseSchema:
    "the languages this build knows (the kernel's, each module's, the directory's): a closed set the language screen reads whole",
  localeImpactResponseSchema:
    "one row per type translated as whole rows, a closed set the composition decides; read whole before a new default is confirmed",
  // Division packs: the packs the image carries, read whole by the Packs tab.
  divisionPackListResponseSchema:
    "the division packs this image carries: a small set fixed by the build, one card each, never a page",
  divisionPackDetailResponseSchema:
    "ONE division pack, answered bare: its top-level arrays are its own `levels`, `requires` and " +
    "`sources`, a handful each, fixed by the pack's file and read whole.",
  // #182 C6: a ticket's thread is read by its gapless `seq`, not by page.
  requesterThreadSchema:
    "a ticket's thread, paged by `afterSeq`/`beforeSeq` and `limit` (at most 100) over a gapless " +
    "`seq`, with `lastSeq` beside it: the cursor a chat client already keeps, and a page number " +
    "would move under it as messages arrive",
  // #183 D3: a realtime ticket names the topics it opens.
  widgetRealtimeTicketSchema:
    "a one-use realtime ticket and the thread topics it opens: the visitor's open conversations, " +
    "at most 16 (the realtime layer's ceiling of topics per connection), not a collection to page",
  requesterMessageSchema:
    "one message; its `attachments` are the files on it, at most five (the reply's own bound), " +
    "read whole with the message",
  // #144, #146: registries the code declares, read whole by a form builder.
  couponRuleTypeListResponseSchema:
    "the rule types the code registers: a fixed, small set a form is built from, never a page",
  optionSourceListSchema:
    "the option sources the code registers: a fixed, small set a form is built from, never a page",
  // #79: the desk's team picker.
  helpdeskTeamListResponseSchema:
    "the active teams of one organisation, a handful an administrator makes by hand; a picker reads them whole",
  // #135: the forms that carry one question, bounded at 200 with the real `total`
  // beside them; read whole, before the question is changed or deleted.
  fieldUsageResponseSchema:
    "the forms of one organisation that carry one question, bounded at 200 with the real total; read whole before a change",
  // #135: the providers the code registers, by channel kind: a closed set.
  providerCatalogueResponseSchema:
    "the notification providers the registry holds, bounded by the build and not by data, and read whole by the form",
  // #14 (F-226, F-261): the instance's model vendors, and what their answers cost.
  automationProviderSchema:
    "one configured vendor with the names of its credential fields; not a list view",
  automationAdapterSchema:
    "one adapter with the fields its form asks for, which the adapter declares in code",
  automationProviderListResponseSchema:
    "the ordered route of each purpose, a handful of rows an operator configures by hand and reads whole",
  suggestionQualityResponseSchema: "one row per declared assist action, a closed set in the code",
  // #10 (F-117): one draft order, with the codes this request took off it.
  // `couponsDropped` is bounded by the codes one order may carry.
  // #10 (F-516): one order with the moves the reader may make from its state, a
  // handful the workflow defines; not a list view.
  adminOrderDetailResponseSchema:
    "one order with the workflow moves its reader may make from its state, a handful the workflow defines; not a list view",
  draftOrderResponseSchema:
    "one draft order with the codes the request took off it, bounded by the codes an order may carry; not a list view",
  // #94: what a shipping form is built from. Both arrays are what the registries
  // hold, bounded by the build and not by data, and read whole by the form.
  // A shop's gift packaging options: a handful an operator types in (a box, a
  // bag, a ribbon), ordered by position and read whole by one settings tab.
  giftPackagingListResponseSchema:
    "the gift packaging options an operator keeps, a handful typed in by hand; read whole by one settings tab",
  shippingDescriptorsResponseSchema:
    "the shipping rule types and carrier providers the registries hold, bounded by the build; read whole by a form",
  // #1470 D7: one tax zone, one tax rate. `countryCodes` and `components` are
  // the parts of the one row, not rows; the zones and rates are paged by their lists.
  taxZoneSchema: "one tax zone with its own country, region and postcode lists; not a list view",
  taxRateSchema: "one tax rate with its own components; not a list view",
  // One gift packaging option with its prices, one per currency: the parts of
  // the one row, read and written whole.
  giftPackagingOptionSchema:
    "one gift packaging option with its own prices, one per currency; not a list view",
  // The answer to a reorder: what went into the cart and what did not, bounded
  // by the lines of the one order being bought again.
  reorderResponseSchema:
    "the outcome of one reorder: the lines added and skipped, bounded by the one order's own lines",
  // #1470 D2: one delivery with the tries made at it. `attemptLog` is that
  // delivery's own history, bounded by its route and its retries; the
  // collection of deliveries is `listDeliveriesResponseSchema`, which is paged.
  deliveryDetailSchema:
    "one delivery with its own tries, bounded by its route and its retries; not a list view",
  // #1470 D1: one invoice or credit note. Its `lines`, `creditNotes` and `renders`
  // are the parts of the one record, bounded by what was issued; the collection
  // of documents is `listFiscalDocumentsResponseSchema`, which is paged.
  fiscalDocumentDetailSchema:
    "one document with its own lines, the credit notes that correct it and its rendered pages; not a list view",
  // M81 T81.4: the operator's view of the live connections. `processes` is
  // the API and worker processes of one instance that reported in the last
  // thirty seconds: as many rows as the deployment has replicas, and the
  // `totals` beside it are over all of them.
  realtimeOverviewResponseSchema:
    "the processes of one instance, a handful, with their totals beside them; not a list view",
  // M81 T81.3: a topic's log read from a cursor. Its `events` are the next
  // offsets of an append-only log, read forward from `after` and continued by
  // the `cursor` answered; there is no page to count and no total to give.
  topicEventsResponseSchema:
    "a log read forward from a cursor (`after` → `cursor`), not a list view: no page, no total",
  // --- reached this rule only when #922 closed their roots -------------------
  //
  // Thirteen schemas arrived at once, and not because thirteen list endpoints
  // shipped: these responses existed with `additionalProperties: true` at the
  // root, so there was no declared shape for the sweep to read. Closing the
  // roots did not create the arrays — it made them describable. Five siblings
  // that arrived in the same batch turned out to be real #531 defects and were
  // fixed rather than excused (the notification feed, saved articles, the two
  // moderation queues and the public profile all paged their QUERY and not
  // their ANSWER). These thirteen are the ones where the array is not a page.
  optionImagesResponseSchema:
    "the images of each value of ONE product's options (#1347), the panel's product screen read " +
    "beside its variants. Bounded by what the product type declares, its option fields times " +
    "their value lists, and each value holds at most twenty images; a page would split one " +
    "product's gallery across requests.",
  termsDocumentResponseSchema:
    "ONE document with its versions (M80 T80.15). `versions` is the whole of a small set an " +
    "operator writes by hand, a few a year, and the screen that reads this shows them all " +
    "to say which is current; the list of documents is `GET /admin/documents/`, which is paged.",
  currentTermsDocumentResponseSchema:
    "the current text of one document (M80 T80.15). Its array is `availableLocales`: the " +
    "languages that one version is written in, bounded by the instance's locales.",
  myTermsDocumentsResponseSchema:
    "where a person stands on EACH document that is in force (M80 T80.15): a client reads it " +
    "after sign-in to learn everything that is owed, and a page of it would hide an owed " +
    "document behind a second request. The set is the documents an operator has written, a " +
    "handful by nature.",
  channelPatternListResponseSchema:
    "the approved patterns bound on ONE channel (M80 T80.10): at most one per event, audience and " +
    "enabled language, so the list cannot outgrow the event registry times the languages. It " +
    "also carries how the gateway takes values, which a form reads once with the list.",
  myIdentitiesResponseSchema:
    "a person's outside identities (M81 T81.11): at most one per identity provider, by a unique " +
    "index, and a provider is a composed module's declaration, so the list is a handful and is " +
    "read whole. `DELETE /me/identities/{provider}` answers the same list with one fewer.",
  walletTopUpProductsResponseSchema:
    "the price list a top-up screen shows (M80 T80.5): the products on sale, at most a hundred " +
    "by the service's own bound and a handful in practice, read whole with the mode beside " +
    "them. The operator's paged list is `GET /admin/wallet/top-up-products/`.",
  walletStatementSummaryResponseSchema:
    "what a range of a wallet's statement adds up to (M80 T80.4): `kinds` holds one row per kind " +
    "and direction that was written in the range, a set bounded by the kinds the enabled modules " +
    "declare and not by how many entries there are. It is the totals of a list, not a page of one; " +
    "the list itself is `GET …/entries`, by cursor.",
  facetsResponseSchema:
    "counts beside the catalogue, not a page of it (#1286): `attributes` holds one entry per " +
    "field the product type marks `facet: true`, bounded by the type's own form, and a sidebar " +
    "that paged its filter boxes would hide some from a shopper. The other arrays are the same " +
    "aggregation, written through a shared constant this sweep does not follow.",
  adminUnitListResponseSchema:
    "ONE product's units (#1280): its own unit and its variants, bounded by what one product is " +
    "sold as rather than by the instance's data, and read whole to set their stock thresholds. " +
    "Paging it would show an operator half of one product's stock.",
  meDashboardSchema:
    "the one-call dashboard bootstrap (M22 T22.5), not a list view. Three arrays, all capped by " +
    "the composite itself: `recentNotifications` is the feed's first five, `announcements` five " +
    "and `faq` six, taken with a literal `take` in `publishedEntriesOfType`. They are teasers " +
    "whose full collections page elsewhere — `GET /me/notifications` for the first, the content " +
    "reads for the other two — and paging a bootstrap would mean asking a client to fetch page " +
    "two of a screen's opening state.",
  adminCaseDetailSchema:
    "ONE case in full, for the CRM (M22). Its arrays — `timeline`, `documents`, `statuses` — all " +
    "belong to that case: a case's own history, the files attached to it, and the statuses its " +
    "content type defines. Each is bounded by the case rather than by the instance's data, and " +
    "`GET /admin/cases` is the paginated collection this is one member of.",
  caseDocumentListSchema:
    "ONE case's document checklist (M22). `checklist` is the required document TYPES its case " +
    "type declares — a config-owned set that cannot grow without an operator editing the type — " +
    "and `documents` is what has been uploaded against them, bounded by the same checklist. " +
    "Paging a checklist would offer to show somebody half of what they still owe.",
  specSheetSchema:
    "ONE entry's specification sheet (M15). `groups` is the spec FORM's structure, which an " +
    "operator authors and which is bounded by the form rather than by any row count. A sheet is " +
    "read as a whole — half a spec table is a worse answer than none — and the collection this " +
    "belongs to is the entry list.",
  specComparisonSchema:
    "the comparison matrix (M15 T15.6), bounded twice over by the REQUEST. `entries` is the " +
    "slugs the caller asked to compare, capped at `MAX_COMPARE_ENTRIES` (5) with a 400 past it, " +
    "and `groups` is the primary entry's spec form. Paging a comparison would hand back some of " +
    "the columns somebody explicitly named.",
  contentPageResponseSchema:
    "one composed PAGE (M46 T46.3a), which is a document rather than a collection. `breadcrumbs` " +
    "is the ancestor trail of one entry, bounded by the hierarchy's own depth cap, and the " +
    "sections beside it belong to the same entry. The one thing here that IS a collection — " +
    "`reverse`, the entries pointing at this one — carries its own `total`/`page`/`pageSize` " +
    "per relation key, which is where the page metadata belongs.",
  featureSchema:
    "one FEATURE in the catalogue (M23). Its arrays are `dependsOn` and `dependents` — the other " +
    "features it needs and the ones that need it — which are edges of a graph declared in code, " +
    "not rows anybody accumulates. A feature with a second page of dependencies is not a paging " +
    "problem.",
  featureListResponseSchema:
    "the feature catalogue itself (M23), on the `filterDiscoverySchema` precedent: a CODE-OWNED " +
    "vocabulary rather than data. The set is the registry in `feature-flags.service.ts` and " +
    "cannot grow without a deploy. It is also read whole by definition — the panel renders every " +
    "toggle on one screen, and `PUT /admin/features` writes the end state back, so a client that " +
    "saw page one and saved would disable everything on page two.",
  featureBulkResponseSchema:
    "the outcome of ONE bulk write (M23), on the `mintCodesResponseSchema` precedent. `results` " +
    "is one row per key the caller just submitted, positional with their own request, and the " +
    "counts beside it — `processed`, `succeeded`, `failed` — are the authoritative summary. " +
    "Paginating a receipt would make an operator page through their own request to find out " +
    "which part of it failed.",
  translatableEntityResponseSchema:
    "ONE entity's translatable fields (M45). `enabledLocales` is the instance's locale set and " +
    "`fields` is that entity type's translatable field list — both config-owned, both bounded by " +
    "a deploy or an operator's edit rather than by data. It is an editor's payload: a translator " +
    "works through the whole form, and half a form is a way to ship half a translation.",
  translationCoverageResponseSchema:
    "a coverage REPORT for one entity type in one locale (M45). `missing` is explicitly capped " +
    "in `coverage.service.ts` — `missing.slice(0, limit)`, default bounded, max 1000, with the " +
    "comment `high-cardinality` next to the declaration — precisely because it is a sample and " +
    "not a browsable list. The authoritative figures are `total` and `translated` beside it, and " +
    "`total` here counts the ENTITIES of that type rather than a page, which is why it reads as " +
    "half a pagination triple and is not one.",
  publicConfigResponseSchema:
    "the storefront's boot call (M23 T23.5), read once at page load. `features` is the enabled " +
    "public feature keys — the code-owned registry again — and `commerce.currencies` is every " +
    "ACTIVE currency, which an operator configures and which a client needs in full to format a " +
    "price at all. A storefront that received half the currency table would render half its " +
    "prices wrong rather than fewer.",
  adminUgcDetailSchema:
    "ONE post in full, for moderation (M24 T24.6). `thread` is that post's own conversation at " +
    "any status and `reports` is the complaints against it — both bounded by the post, and both " +
    "the reason a moderator opened it. The queue this is one member of, `GET /admin/ugc`, pages.",

  adminUserRoleResponseSchema:
    "the reply to ONE role flip (#817), not a list view. The array is `roleKeys` \u2014 the grants " +
    "this account holds afterwards \u2014 and it is bounded by how many roles the instance has " +
    "defined, not by a page size. It exists so an operator cannot believe a re-promotion created a " +
    "blank administrator; paging it would be offering to read half of what somebody may do.",
  webauthnCredentialResponseSchema:
    "the reply to ONE enrolment (#856), not a list view. The array is `recoveryCodes` \u2014 a " +
    "fixed-size batch minted in that response and never readable again, so there is no second " +
    "page and a cursor would describe rows that do not exist in a readable form. It is also " +
    "usually absent: codes appear only when this passkey has just become the account's ONLY " +
    "second factor. Paging the one showing of a recovery path would be a way to lose half of it.",
  slotUpdateResponseSchema:
    "the reply to ONE slot update (M30 T30.43, #763), not a list view. The array is " +
    "`overSubscribed` \u2014 the dates that update just left holding more deliveries than the " +
    "slot claims to \u2014 and it is bounded by the method's own delivery window, which caps at " +
    "`maxAdvanceDays` (365). It is also usually absent: it appears only when the change caused " +
    "it, which is the whole point of it. Paginating a warning attached to a write would mean an " +
    "operator learning about page one of what they had just done.",
  availabilityResponseSchema:
    "the operator's calendar for one method (M30 T30.43, #764). The array is `days`, and its " +
    "length is the method's OWN bookable window \u2014 `resolveBookableDates` applies lead days, " +
    "the cut-off, closed weekdays, holidays and `maxAdvanceDays`, so the bound is the " +
    "configuration rather than a page size. That is deliberate and stated in the route: there is " +
    "no `from`/`to`, precisely so nobody can ask it to enumerate a year. A calendar paged in " +
    "sevens would also be a worse calendar than one bounded at thirty.",
  savedSearchListSchema:
    "one visitor's OWN saved searches (M66 T66.4, #433), bounded at " +
    "`MAX_SAVED_SEARCHES_PER_USER`. The limit is not a page size \u2014 it is refused at the " +
    "point of saving, with the number named \u2014 so there is no second page and a cursor " +
    "would describe nothing. A person who has reached their limit is better served by being " +
    "told so than by being offered another page of their own list.",
  relatedEntriesSchema:
    "the entries related to ONE entry (M66 T66.3, #430). Bounded at `MAX_RELATED_PER_ENTRY` in " +
    "the PRECOMPUTATION, not at the read: the table physically cannot hold a twenty-first row " +
    "for an entry, so there is no second page to fetch and a cursor would describe nothing. " +
    "The bound exists because co-occurrence over a popular entry produces a long tail of pairs " +
    "sharing one or two readers that nobody would ever scroll to \u2014 paginating it would be " +
    "offering to page through rows that are deliberately not stored.",
  fieldConditionSchema:
    "not a response at all (M58 T58.2, #188): ONE field's visibility rule, embedded in the " +
    "content-type, form and field-set contracts on both the request and the response side. The " +
    "array this sweep sees is `equals` \u2014 the values a multi-select condition is met by, " +
    "written by whoever declared the field, in one object. Paginating a comparison is not a " +
    "thing; the COLLECTION is the type's `fields`, which is a document, and the types " +
    "themselves paginate at `GET /admin/content-types`.",
  fieldComputationSchema:
    "the same shape and the same reason one task later (M58 T58.5, #191): ONE field's formula. " +
    "The array is `args`, the closed calculator's operands \u2014 bounded by " +
    "`MAX_COMPUTE_NODES` in `services/fields/compute.ts` rather than by anything anybody " +
    "accumulates, and nested rather than listed. A second page of an expression would be half " +
    "an expression.",
  onboardingTourResponseSchema:
    "the first-run tour (M62b T62.7): one ordered sequence a client walks from the first step to " +
    "the last, not a page of anything. A page of coach-marks is not a thing \u2014 a panel that " +
    "had to fetch page two mid-tour would show the person a gap \u2014 and the bound is " +
    "authorial rather than technical: an instance that wrote two hundred steps has a content " +
    "problem, not a pagination one. The COLLECTION behind it is `/admin/content/entries` for the " +
    "`tour` type, which paginates.",
  divisionSiblingsResponseSchema:
    "the sibling set THIS reorder just wrote (M54 T54.4 AC 5), on the `mintCodesResponseSchema` " +
    "precedent: the outcome of one action rather than a page of anything. It is bounded by the " +
    "request \u2014 `reorderDivisionsBodySchema` caps `orderedIds` at 500 \u2014 so the answer " +
    "can never be larger than the order the operator just submitted, and paginating it would " +
    "make them page through their own arrangement to see whether it took. The places as a " +
    "COLLECTION are `GET /admin/divisions`, which paginates.",

  reviewDetailResponseSchema:
    "ONE entry's review sheet (M61 T61.7 AC 5): the array is that entry's machine-written " +
    "fields, bounded by the content type's own field count — a document, not a collection. " +
    "Paginating it would make a reviewer page through the page they are reviewing; the " +
    "COLLECTION view is the review queue beside it, which paginates.",
  memorySavingsResponseSchema:
    "an AGGREGATE of a window, not a page of anything (M61 T61.1 AC 4): the array is one row " +
    "per currency the instance's serves ever avoided spend in — bounded by the currencies the " +
    "providers have been priced in, which is a handful for the life of the instance. The " +
    "collection behind it is the ledger, and the ledger's own reads paginate.",
  mintCodesResponseSchema:
    "what THIS write just created (M55 T55.4d), on the `remarkWriteResponseSchema` precedent: the " +
    "outcome of one action, not a page of anything. It is bounded by the codes the operator just " +
    "pasted \u2014 the request schema caps them at 200 \u2014 and paginating the receipt for a " +
    "batch somebody submitted whole would make them page through their own paste to find out " +
    "what happened. The rulebook's codes as a COLLECTION are `GET /admin/coupons`, which is " +
    "paginated.",
  labelOperatorsResponseSchema:
    "a permission LIST, not a page of records (M56 T56.7, #227) \u2014 the operators one label is " +
    "restricted to, written back whole by the same endpoint that reads it. Paging it would break " +
    "the write: the body is the END STATE, so a client that saw page one and saved would revoke " +
    "everybody on page two. It is bounded by the schema at 200 ids, which is the number of " +
    "administrators an instance has, not a number that grows with its data.",
  exportQuotaResponseSchema:
    "one operator's standing against the export quota (M56 T56.5, #379) \u2014 five scalars and " +
    "one array. The array is `definitionKeys`, the DISTINCT exporters that operator ran in the " +
    "period, and it is bounded by the exporter registry rather than by anything anybody " +
    "accumulates: a dozen keys today, and it cannot grow without a deploy. Paging it would also " +
    "make the response mean the wrong thing \u2014 the point of the list is that it is the whole " +
    'answer to "what did they take", and half of that answer reads as an operator who exported ' +
    "less than they did.",
  remarkWriteResponseSchema:
    "the array is `mentionsNotDelivered` (M51 T51.7a, #228) \u2014 which of THIS write's mentions " +
    "reached nobody. It is bounded by the handles the author just typed into one remark, it is " +
    "the outcome of the action rather than a collection, and a second page of it would mean the " +
    "author had to paginate their own sentence.",
  notificationPreferencesResponseSchema:
    "the whole of one person's notification settings (M51 T51.2b, #341), on the " +
    "`filterDiscoverySchema` precedent: a CODE-OWNED vocabulary rather than rows anybody " +
    "accumulates. The array is the notification groups, a closed set in " +
    "`services/notifications/events/groups.ts` that cannot grow without a deploy, minus the " +
    "operator-only ones. A settings screen showing page one of somebody's preferences is a " +
    "screen where the switch they came to change is on page two \u2014 and a partial write back " +
    "from such a page is how a default overwrites an answer.",
  filterDiscoverySchema:
    'METADATA about a list rather than a page of one (M44 T44.6d). It answers "what can this ' +
    "list be filtered by\", and the answer is the registry's declarations — a fixed, code-owned " +
    "set of about a dozen, not rows anybody accumulates. A client paging through the description " +
    "of a filter UI in order to draw it would be the wrong shape, and the count cannot grow " +
    "without a deploy.",
  adminFilterDiscoverySchema:
    "the same document for a panel caller (#1012), inheriting `filterDiscoverySchema`'s reason " +
    "entirely. It is a separate schema rather than one optional field on that one because " +
    "`parameters` — what the list narrows by outside the registry — exists only for " +
    "`admin_entries`, a surface a public caller cannot ask about at all; declaring it on the " +
    "public route would have been a response property that route can never emit. Its second " +
    "array is the admin entry list's own query parameters, read from the endpoint's " +
    "querystring, and paging a description of its controls would be the wrong shape twice over.",
  claimSchema:
    "not a list response at all (M40 T40.1c) — it is ONE return, and the array the matcher sees " +
    "is its items. A return's items are bounded by the lines of the order it is against, and a " +
    "second page of them is a screen nobody would draw.",
  orderTrackerResponseSchema:
    "what happened to ONE order, oldest first (M50 T50.8, #229), on the `claimListResponseSchema` " +
    "precedent below: a property of that order rather than a page of things. It is bounded by the " +
    "order's own events and returns, which is a handful — and a PAGED tracker would be worse than " +
    "an unpaged one, because half a story read in the wrong order is what a customer would take " +
    "away from it. The operator's equivalent (`GET /admin/timeline/{targetType}/{targetId}`) IS " +
    "paginated, because it serves a record type with no such bound.",
  claimListResponseSchema:
    "the returns raised against ONE order (M40 T40.1c), on the `paymentLinkListResponseSchema` " +
    "precedent below: a property of that order rather than a page of things. It is bounded by " +
    "how many times a customer sent something back from one purchase, which is a handful. The " +
    "operator's actual list view (`GET /admin/claims`) is paginated.",
  publicPlanListResponseSchema:
    "the membership SHELF (#1043, M48 T48.1a AC6) — what a shop offers, not a page of things. " +
    "Bounded by how many plans an operator has written, which is the same bound as the " +
    "navigation menu it feeds: a storefront renders the whole shelf on one page so a customer " +
    "can compare tiers, and a second page of memberships is not a screen anybody designs. " +
    "Paginating it would also make the response vary by query, which is what lets it be served " +
    "anonymously with `Cache-Control: public` today. The operator's own catalogue " +
    "(`GET /admin/membership-plans`) is where a long list is read, and it is paginated.",
  mandateListResponseSchema:
    "the cards ONE person has authorised for automatic renewal (M48 T48.4c), on the " +
    "`pushDeviceListResponseSchema` precedent: a property of that account rather than a page of " +
    "things. It is bounded by how many cards one person has given us, and the screen it feeds is " +
    "a revoke list where seeing all of them at once is the point.",
  ownWaitlistResponseSchema:
    "the products ONE account is waiting for, on the `subscriptionListResponseSchema` precedent: " +
    "a property of that account rather than a page of things, bounded by what one person asked " +
    "to be told about and capped at 200 newest. The screen it feeds is a list of stop buttons.",
  subscriptionListResponseSchema:
    "the memberships ONE person holds (M48 T48.1b AC4), on the `pushDeviceListResponseSchema` " +
    "precedent: a property of that account rather than a page of things. It is bounded by how " +
    "many memberships one customer has ever taken, and the screen it feeds shows the current one " +
    "with its history beneath — seeing them all at once is the point.",
  subscriptionResponseSchema:
    "ONE membership. Its array is `entitlements` — what the plan confers, from a registry " +
    "declared in code and bounded by the build, exactly as `planResponseSchema` below.",
  planResponseSchema:
    "ONE plan (M48 T48.1a). Its array is `entitlements` — the keys that plan confers, drawn from " +
    "a registry declared in code and bounded by the build. A second page of one plan's own " +
    "entitlements is a screen nobody would draw, and the plan LIST is a different schema that " +
    "carries its page metadata.",
  entitlementListResponseSchema:
    "the entitlement REGISTRY itself (M48 T48.2a) — declared in code, not stored, because an " +
    "entitlement no read path checks is a promise the server never keeps. Bounded by the build " +
    "on the `channelResponseSchema` precedent, and it feeds a picker an operator reads whole.",
  planCategoryListResponseSchema:
    "the plan-category VOCABULARY (M48 T48.1a), on the `claimReasonListResponseSchema` precedent " +
    "directly below: a category exists only so that “at most one active membership per category” " +
    "has a subject, and an instance has a handful. It is rendered as a picker beside the plan " +
    "form rather than paged through.",
  adminClaimReasonListResponseSchema:
    "the same handful of return reasons, with their rules, for the screen that edits them (D6 of #1470): returned whole, as the customer's list is.",
  claimReasonListResponseSchema:
    "the reason VOCABULARY (M40 T40.1b) — the seeded rows plus whatever an owner added, " +
    "rendered as a picker. On the same footing as the other vocabularies here: a customer choosing " +
    "why they are returning something does not page through the options.",
  orderDocumentListResponseSchema:
    "the fiscal documents issued for ONE order (M40 T40.3a) — its invoice and any credit notes " +
    "against it. A property of that order, bounded by how many times money went back on one " +
    "sale, and the customer reads them as a set rather than paging through them.",
  pushDeviceListResponseSchema:
    "the browsers ONE person registered for push (M41 T41.1f) — a property of that account, not " +
    "a page of things, on the `deskAddressListResponseSchema` precedent. It is bounded by how " +
    "many devices one person uses, and the screen it feeds is a revoke list where seeing all of " +
    "them at once is the point.",
  channelResponseSchema:
    "ONE channel. Its array is `configFields` — the config SCHEMA the plugin declares (M41 " +
    "T41.1b), which the admin form is generated from. It is bounded by how many settings a " +
    "gateway needs, which is under ten, and it is code-owned rather than data. A second page of " +
    "a form's own fields is a screen nobody would draw, and the channel LIST is a different " +
    "schema that carries its own metadata.",
  previewResponseSchema:
    "ONE rendered message (M41 T41.1c). Its array is `args` — the ordered arguments a " +
    "pattern-approved gateway's template takes — and it is bounded by the event's declared " +
    "variables. Paging the arguments of a single message would mean rendering half of it.",
  sensitiveActionsResponseSchema:
    "the declared sensitive actions and their policies (M47 T47.3a). A REGISTRY compiled into " +
    "the build, not rows: `SENSITIVE_ACTIONS`, where adding one is a code change with a boot " +
    "guard behind it, so there is no page 2 and never will be. Paginating it would also make " +
    "the page an operator reads to understand the thresholds depend on a cursor, which is the " +
    "opposite of what that page is for.",
  shortLinkClicksResponseSchema:
    "one short link's clicks per DAY (M47 T47.2b) — a time series with a from/to, not a page " +
    "of things. It is bounded by the range the caller asked for, which is the bound the " +
    "contract is really asking about, and a chart that arrived one page at a time would be a " +
    "chart nobody could draw.",
  paymentLinkListResponseSchema:
    "the links minted for ONE order (M39 T39.5a) — a property of that order, not a page of " +
    "things, on the `labelsOnRecordResponseSchema` precedent below. It is bounded by how many " +
    "links an operator minted for one sale, which is a handful; a second page of them is a " +
    "screen nobody would draw.",
  deskPieceLookupResponseSchema:
    "a type-ahead, not a list view (M39 T39.1d). An operator is on the phone narrowing towards " +
    "ONE piece, and the answer to a query that matches more than a screenful is a better query, " +
    "not page 2 — nobody pages through a search box. It is hard-capped server-side, which is the " +
    "bound the contract is really asking about, and the catalogue's actual list view " +
    "(`/admin/entries`) is paginated.",
  deskCustomerLookupResponseSchema:
    "the same, and more deliberately: this is a PII surface. Paginating it would turn a " +
    "type-ahead into a way to walk the customer database a page at a time, which is precisely " +
    "what the minimum query length and the hard cap exist to prevent. The customer LIST view " +
    "(`/admin/users`) is paginated and is where a bounded walk belongs.",
  deskAddressListResponseSchema:
    "one customer's saved addresses (M39 T39.1d) — a property of that customer, not a page of " +
    "things, on the `labelsOnRecordResponseSchema` precedent. It is bounded by how many " +
    "addresses one person saved.",
  storageLocationListResponseSchema:
    "the instance's storage locations configured in the panel (#158) — bounded by the number of " +
    "buckets an operator set up, on the `exportDestinationListResponseSchema` precedent below.",
  storageStatusResponseSchema:
    "one object, the instance's storage state; its `locations` array is every configured store, " +
    "bounded the same way, and each is probed: a page of a status would be a partial status.",
  exportDestinationListResponseSchema:
    "where ONE organisation delivers scheduled exports (M57 T57.10, #370) \u2014 a piece of " +
    "instance configuration, bounded by the number of buckets somebody set up, on the " +
    "`deskAddressListResponseSchema` precedent. A pagination envelope here would be paperwork " +
    "over a list whose realistic maximum is a handful, and #531's contract is about lists whose " +
    "size the CALLER does not control. If an instance ever has enough of these to page, it " +
    "becomes a list like any other.",
  exportScheduleSchema:
    "ONE recurring export (M57 T57.10, #370), not a page of them. Its array is `columnKeys` \u2014 " +
    "which columns this schedule resolved \u2014 on `exportPresetSchema`'s reasoning directly " +
    "below: a property of the schedule, bounded by the exporter's own column set.",
  exportScheduleListResponseSchema:
    "the standing instructions ONE organisation keeps (M57 T57.10, #370), on the " +
    "`exportDestinationListResponseSchema` precedent above. Each row is a file somebody decided " +
    "to send every night, so the realistic ceiling is what a team can keep track of \u2014 and " +
    "the caller does not control the count, which is what #531's contract is about.",
  exportScheduleRunListResponseSchema:
    "ONE schedule's firing history (M57 T57.10, #370), already bounded by the service at a fixed " +
    "depth rather than by a page size the caller supplies. Deeper history is not a second page " +
    "of this endpoint: it is the audit log, which is paginated.",
  exportPresetSchema:
    "ONE saved column set (M57 T57.7, #376), not a page of them. The array it carries is " +
    "`columnKeys` \u2014 which columns this one preset names \u2014 on `transferJobSchema`'s " +
    "reasoning directly below: it is a property of the preset, bounded by the exporter's own " +
    "column set, and page 2 of a column list is a screen nobody would draw.",
  exportPresetListResponseSchema:
    "what ONE operator saved for themselves (M57 T57.7, #376), on the `mandateListResponseSchema` " +
    "precedent: a property of that account rather than a page of things. Nobody else's presets " +
    "are reachable through it \u2014 the owner is in the query, not in a filter \u2014 so the " +
    "count is bounded by how many column sets one person chose to name, which is a handful. " +
    "#531's contract is about lists whose size the CALLER does not control, and this is the " +
    "opposite case: if an operator ever accumulates enough presets to need a page, they have " +
    "made that true themselves and this becomes a list like any other.",
  transferJobSchema:
    "ONE export or import job (M42 T42.1a), not a page of them. The array it carries is " +
    "`columnKeys` — which columns this one job wrote — a property of the job in the same way " +
    "`labelsOnRecordResponseSchema`'s marks are a property of a record. It is bounded by the " +
    "exporter's own column set, and page 2 of a file's column list is a screen nobody would " +
    "draw. The actual list view, `listExportJobsResponseSchema`, IS paginated.",
  importerCatalogResponseSchema:
    "the importer REGISTRY (M42 T42.2f), and the exporter catalogue's twin directly below — " +
    "every importer the code declares that this actor may run, bounded by the definitions in " +
    "`src/services/import/definitions/` rather than by data. The panel reads it whole to render " +
    "a picker.",
  exporterCatalogResponseSchema:
    "the exporter REGISTRY (M42 T42.1c) — every exporter the code declares that this actor may " +
    "run, with the columns and filter schema each declares. Bounded by the definitions in " +
    "`src/services/export/definitions/`, not by data, and the panel reads it whole to render a " +
    "picker. Exactly the `reportCatalogResponseSchema` reasoning directly below, for exactly the " +
    "same kind of object: a second page of a code-owned registry is a screen nobody would draw.",
  reportCatalogResponseSchema:
    "the report REGISTRY (M43 T43.1b) — every report the code declares that this actor may run. " +
    "It is bounded by the definitions in `src/services/reports/definitions/`, not by data, and " +
    "the panel reads it whole to render a picker. A second page of a code-owned registry is a " +
    "screen nobody would draw, and the same reasoning the dashboard's widget catalog is built on.",
  labelsOnRecordResponseSchema:
    "the labels ON one record (M37 T37.4a) — a property of that record, not a page of things. " +
    "It is bounded by how many marks an operator put on one row, it is returned as the RESULT of " +
    "applying or removing one, and a second page of a record's own chips is a screen nobody " +
    "would draw. The label VOCABULARY, which is the actual list view, is paginated.",
  remarkThreadResponseSchema:
    "one conversation, not a page of them (M37 T37.3a). A thread is read whole — page 2 of a " +
    "reply chain is a conversation nobody can follow — and it is bounded by the thread itself, " +
    "which is one indexed lookup on the denormalised root. The LIST of a record's remarks, which " +
    "is the actual list view, is paginated.",
  duplicateEntryResponseSchema:
    "the RESULT of one duplication (M45 T45.1a) — the copies this request just made, not a page " +
    "of anything. It is bounded by `MAX_COPY_COUNT`, the caller chose the number, and page 2 of " +
    'an answer to "here is what I just created for you" is a screen nobody would draw. The ' +
    "entry list, which is the actual list view, is paginated.",
  assistActionsResponseSchema:
    "the CLOSED set of assist actions (M45 T45.3a) — the code-declared `assistActions`, filtered " +
    "to the ones this operator may run. A vocabulary is not a page of things, and the whole point " +
    "of the set is that a reader can see all of it at once.",
  entryCoverageResponseSchema:
    "coverage for ONE entry's sisterhood (M45 T45.2e) — one row per ENABLED LOCALE, which is an " +
    "install-level list an operator chose and is bounded by it. A second page of the languages " +
    "this instance speaks is a screen nobody would draw, and the counts at the top are the whole " +
    "point of reading it in one piece.",
  publicLayoutSchema:
    "the composition ITSELF (M46 T46.3a) — the rows of one page, which is the thing the " +
    "storefront renders in a single pass. It is bounded by the fifty-row cap on a composition, " +
    "and a page delivered half at a time is not a page.",
  layoutTemplateSchema:
    "ONE template and its structure (M46 T46.2a) — the rows a page is built from, not a page of " +
    "templates. It is bounded by the fifty-row cap a composition has, and an editor picking a " +
    "layout looks at the whole shape at once. The template LIST, which is the actual list view, " +
    "is paginated.",
  layoutRowSchema:
    "one row of a composed page (M46 T46.1a) — its `columns`, and each column's `blockIds`. A row " +
    "is a SHAPE, and the shape's own allow-list bounds the array at four; page 2 of a row's " +
    "columns is not a thing anyone could render.",
  layoutRowsResponseSchema:
    "a page's whole composition (M46 T46.1a) — the structure of ONE entry, not a page of things. " +
    "The editor draws every row at once because the rows are the page, and it is bounded by the " +
    "fifty-row cap on a composition rather than by data growth. Paging it would mean an editor " +
    "could not see the page they are laying out.",
  channelListResponseSchema:
    "every notification channel an OPERATOR has configured (M11 T11.1) \u2014 rows created, edited " +
    "and deleted through this same route, so these are data and not a registry. The entry used to " +
    "sit among the build-owned registries with a sentence describing the provider registry NESTED " +
    "inside it: one channel's `configFields` is what a plugin declares, and that is " +
    "`channelResponseSchema`'s exemption, not this one (#920). The real reason is bounded COUNT \u2014 " +
    "an instance wires up one mailer, perhaps an SMS gateway, perhaps a push config \u2014 and both " +
    "the picker and the event-routing screen read every option at once.",
  // #172: the locations a stock transfer picks from, a handful per organisation.
  stockLocationListResponseSchema:
    "the locations of the operator's organisations, a handful each, read whole by the transfer form's two pickers",
  // #172: the same locations, with what each holds of one unit.
  unitLocationListResponseSchema:
    "the locations of the unit's own organisation, a handful, each with its balance: the transfer form shows them all at once",
  stockReasonListResponseSchema:
    "the reason vocabulary (M38 T38.3a) — a closed list an operator keeps in their head, a " +
    "dozen rows bounded by what they chose to define rather than by data. It is rendered as a " +
    "PICKER beside a movement form, which needs all of it at once: page 2 of a dropdown is a " +
    "screen nobody would draw. It is also filtered by kind, which is the narrowing that " +
    "actually matters here.",
  // --- registries bounded by the build, not by data ---
  bulkActionsResponseSchema: "the registry of bulk actions the build declares",
  movementKindListResponseSchema:
    "the stock-movement kinds the build declares in `MOVEMENT_KINDS` (M38 T38.3a) — code, not " +
    "data, and there is deliberately no way for data to add one.",
  navigationResponseSchema: "the admin nav tree, declared in code",
  widgetCatalogResponseSchema: "the dashboard widget registry, declared in code",
  adminProfileSchema: "the signed-in admin's capability list, derived from their role",
  resourceFieldMetadataSchema:
    "one resource's own field definitions (M35 T35.3a) — a description of a " +
    "thing, not a page of things. A panel renders the whole editor at once, and " +
    "page 2 of a form's fields is a form nobody can submit. The set is bounded " +
    "by how many fields somebody attached to one content type, not by data " +
    "growth.",
  canonicalResponseSchema:
    "the canonical URL for ONE path or entry, with its locale alternates (M65 T65.2). The array " +
    "is the translation sisters the caller may read \u2014 bounded by how many locales the " +
    "instance has enabled, not by data growth, and read by a storefront that is about to render " +
    "one page and needs every `hreflang` at once. Page 2 of 'what other languages is this page " +
    "in' would not be an answer.",
  capabilityCatalogueResponseSchema:
    "the role editor's catalogue (M72 T72.5) — every capability this instance can grant, " +
    "bounded by the modules it has enabled, and offered whole: page 2 of what a role may be " +
    "given is a checklist nobody can fill in.",
  reminderListResponseSchema:
    "the scheduled reminders (#1333): the ones the enabled modules define, four today, a row " +
    "each that an operator switches. The code declares them and nobody can add one, so the " +
    "list is offered whole; what grows is a reminder's occurrences, and those are paged.",
  permissionCatalogResponseSchema:
    "the permission matrix — a catalog, not a list view. The panel renders the " +
    "whole grid at once and page 2 of a permission matrix is a grid nobody can " +
    "use (M33 T33.2d).",
  myOrganizationsResponseSchema:
    "the caller's own memberships — a resolution result, not a list view. It is " +
    "what a client may send in `X-Organization`, so a client that had to page " +
    "through it could not render a switcher without N requests (M33 T33.4c).",
  preferencesResponseSchema:
    "the account holder's own preferences (M34 T34.6a) — a REGISTRY the build declares, one entry " +
    "per switch, rendered as a single settings screen. Page 2 of 'what may we email you about' is " +
    "not a thing, and there is nothing to page over: the array's length is the number of " +
    "preferences the code declares.",
  authConfigResponseSchema:
    "the sign-in descriptor (M34 T34.4a). Its arrays are the identifiers and methods this " +
    "instance offers — a fixed, tiny set the build knows about, read by a login screen that must " +
    "render all of them at once. Page 2 of 'how you may sign in' is not a thing.",
  permissionExplainResponseSchema:
    "the roles consulted while answering one permission question — an " +
    "explanation, not a list view. Bounded by how many roles the subject holds, " +
    "and page 2 of somebody's two roles would not be an answer (#151).",
  userRolesResponseSchema:
    "one user's own roles and the capabilities they resolve to — a resolution " +
    "result, not a list view. Bounded by how many roles exist, and page 2 of " +
    "somebody's three roles would be a meaningless answer (M33 T33.1c).",

  assetUsagesResponseSchema:
    "where ONE asset is used (M36 T36.2c) — the list an operator reads BEFORE " +
    "deciding whether to force a deletion. Page 2 of 'what will break' is not " +
    "an answer anybody can act on, and paging it is how people learn to pass " +
    "`force` without reading it. Bounded by how many records use one file.",
  uploadPolicySchema:
    "ONE upload policy (M36 T36.1d) — a description of a rule, not a page of " +
    "rules. Its arrays are the rule's own allow-lists: which media types, " +
    "extensions and asset kinds it accepts. Page 2 of a policy's MIME list is " +
    "a policy nobody can evaluate, and the list VIEW next to it " +
    "(`uploadPolicyListResponseSchema`) is paginated like every other.",

  // --- fragments exported so they can be shared (#1096) ---
  // Each is a PART of a response, exported so another schema or the shared
  // component registry can name it — and the array the sweep sees is one the
  // parent record owns whole.
  entrySeoComponentSchema:
    "one entry's SEO overrides. `keywords` is at most twenty (`validateSeo`), and is the " +
    "entry's own keyword list rather than a collection anybody browses.",
  menuItemNodeSchema:
    "one menu item and its CHILDREN — a tree, three levels at most (`MAX_MENU_DEPTH`). A " +
    "page of a tree is a set of orphans whose parents fell on another page.",
  publicMenuItemSchema:
    "the public form of the same tree node, with the same three-level bound and the same " +
    "reason a tree is not paged.",
  termNodeSchema:
    "one term and its CHILDREN — a tree, six levels at most (`MAX_TERM_DEPTH`). #531 already " +
    "settled that the taxonomy tree is served whole; this is its node.",
  publicTermNodeSchema:
    "the public form of the same term node, served whole for the reason #531 gave for the " +
    "public tree: slicing it returns children whose parents are on another page.",
  ugcCollectionPlanSchema:
    "one visitor's collection plan. `fields` is at most the ten UGC field keys, and is the " +
    "form to render, not a list.",

  // --- compositions that belong to a single parent record ---
  bulkRunResponseSchema: "one result per id the caller itself submitted",
  caseDetailSchema: "the case's own timeline",
  caseTrackSchema: "the case's own timeline",
  // The named components (#1133): each is one record, and its arrays are that
  // record's own parts.
  publicEntryComponentSchema: "an entry's blocks, terms and locales",
  entryComponentSchema: "one entry's blocks, references and machine-written fields",
  cartComponentSchema: "one basket's own lines, coupons and the items it dropped",
  translationGroupResponseSchema: "one row per configured locale",
  breadcrumbSchema: "the trail to one entry, bounded by tree depth",
  formSchema: "one form's fields",
  publicFormSchema: "one form's fields",
  eventResponseSchema: "one event's declared variables and channels",
  templateResponseSchema: "one template's declared variables",
  orderComponentSchema: "one order's lines and events",
  customerOrderComponentSchema: "one order's lines, as its customer may see them (F-065)",
  adminOrderComponentSchema: "one order's lines and events, as an operator reads them (#312)",
  phoneProofOrderComponentSchema:
    "one order's lines, as a guest who proved it with its phone may see them",
  orderWorkflowResponseSchema: "the workflow definition — states and transitions",
  // 🔴 This one was INVISIBLE to the rule until #953 made the scanner ignore
  // comments: the sentence above `checksNotEvaluated` contains a colon, which
  // the depth-0 scan read as a property separator and then swallowed the
  // property itself. A genuine top-level array, exempt on its merits — the set
  // of byte checks a simulation could not run is fixed and short, and paging it
  // would hide the thing it exists to state.
  simulateUploadResponseSchema: "the byte checks a simulated upload could not evaluate",
  entrySpecViewResponseSchema: "the disabled-id sets for one entry",
  entryTermsResponseSchema:
    "the whole set of terms one entry has, as the PUT beside it replaces it (#368): a page of it would be replaced as the whole",
  saleRulesResponseSchema: "the rule panels the build declares",
  saleRulesPreviewResponseSchema: "the changes one previewed rule would make",
  dashboardResponseSchema: "the admin's own saved widget layout",
  savedLayoutResponseSchema: "the admin's own saved widget layout",
  widgetCatalogItemSchema: "one widget's supported sizes",
  recoveryCodesResponseSchema: "exactly ten codes, issued as a set",
  webauthnCredentialsResponseSchema: "the user's own registered authenticators",
  checkoutPaymentMethodsResponseSchema: "the methods valid for one cart, shown together",
  offersResponseSchema: "the shipping quotes for one cart, compared side by side",
  publicMenuSchema: "a menu tree — slicing it orphans children",
  publicTaxonomyResponseSchema: "a term tree — slicing it orphans children",
  customerGroupMembershipResponseSchema: "one customer's resolved groups, strongest first",
  webhookEventCatalogueResponseSchema:
    "the events composed on this instance (#1246 T7), a catalogue of the build's and not rows " +
    "that grow: a few dozen at most, read whole to choose what to subscribe to",

  // --- protocol shapes with their own format ---
  robotsResponseSchema: "robots.txt is a whole document",
  jsonLdResponseSchema: "a JSON-LD graph is a whole document",

  // --- aggregates keyed by their own grouping ---
  adminSearchResponseSchema: "results grouped by entity type, each group capped",

  // --- one record whose own array is a diagnostic, not a collection ---
  reportAnnotationSchema:
    "ONE annotation (M59 T59.4), not a list of them. Its array is `mentionsNotDelivered` \u2014 " +
    "the handles this note named that nobody was told about \u2014 bounded by the handles the " +
    "author typed into one note. Paging a diagnostic about the note you just wrote is not a " +
    "thing anyone could ask for. The annotations themselves travel inside the report RUN " +
    "response, which carries its page metadata.",
};

/**
 * Schemas the matcher reached into an ENVELOPE to find an array in (#845).
 *
 * A separate map because it answers a separate question. An entry in `EXEMPT`
 * says *this response really is a collection and deliberately does not page*;
 * an entry here says *this response is not a collection at all — the array the
 * sweep saw belongs to an object inside it*. Written as one map, the two are
 * indistinguishable in form, and #823 is what that costs: a wrong reason and a
 * right one sat three lines apart, both reading as considered.
 *
 * Every entry names the array the matcher found, because that is the claim this
 * map makes and the assertion below checks the position rather than the prose.
 * An entry that is wrong about the SHAPE now fails — the entry that is wrong
 * about the JUDGEMENT still cannot, which is why each one also says what the
 * envelope is.
 */
const NOT_A_LIST: Readonly<Record<string, string>> = {
  broadcastMessageResponseSchema:
    "ONE rendered message (#222). The envelope is `message`, an object; the array inside it is " +
    "`buttons`, the ones its author wrote, at most what a chat message holds.",
  widgetPageSchema:
    "ONE chat widget as its page renders it (#183 D3), not a collection. The arrays inside it are " +
    "the teams the widget offers (`widget.departments`, `availability.departments`), chosen by its " +
    "operator and read whole by the pre-chat form, and its configuration's form fields.",
  widgetConfigSchema:
    "ONE chat widget's configuration (#183 D2), not a collection. The arrays inside it are its " +
    "pre-chat form's `fields` (at most 10) and each select field's `options` (at most 20): a form " +
    "as its operator wrote it, read and written whole, so a second page of it would be a " +
    "half-edited form.",
  methodDetailResponseSchema:
    "ONE shipping method (F-496). The envelope is `method`, an object; the arrays inside it are " +
    "its own `rules` and `rulesPreview`: the method's rule list as stored, and what each rule " +
    "does to a sample parcel. Both are bounded by the rules an operator wrote on this one method " +
    "and are read and written whole, so a second page of them would be a half-edited rule list.",
  rulebookPreviewResponseSchema:
    "the OUTCOME of one evaluation (M55 T55.4c). The envelope is `preview`, an object; the " +
    "array two levels inside it is `giftProductIds` \u2014 the pieces this one draft would add " +
    "to this one sample cart, bounded by the gift rules the operator just wrote. A second page " +
    "of it would mean paginating the answer to a what-if. \ud83d\udd34 This is the entry #845 " +
    'was written from: its old reason said "the array the matcher sees is `giftProductIds`", ' +
    "which is a description of the MATCHER sitting in a map about the RULE.",
  previewImportResponseSchema:
    "a SAMPLE, not a page (M42 T42.2b). The envelope is `summary`; the arrays inside it are the " +
    "first ten rows of each category \u2014 create, update, skip, error \u2014 shown so an " +
    "operator can recognise what their file will do before agreeing to it. Paging through them " +
    "would be paging through an illustration: the authoritative numbers are the `counts` beside " +
    "them, and the rows that actually failed are downloadable as a correctable report rather " +
    "than browsable here.",
  assistSuggestionResponseSchema:
    "one invocation's answer (M45 T45.3c). The envelope is `suggestion`; inside it are " +
    "`suggestions`, bounded by the action's own `maxSuggestions` of at most ten, and the " +
    "`sentFields`/`omitted` pair, which is the egress boundary made visible rather than a list " +
    'view. Page 2 of "here are three alternatives, pick one" is a screen nobody would draw.',
  translationJobResponseSchema:
    "ONE translation job (M45 T45.2c). The envelope is `job`; the arrays inside it are " +
    "`targetLocales`, `onlyFields` and the per-field `results` \u2014 a report addressed by the " +
    "job it belongs to, bounded by the fields of one entry times the locales one run asked for. " +
    'Page 2 of "why did the Persian version fail" is a screen nobody would draw.',
  serialLookupResponseSchema:
    "one physical piece (M38 T38.2b). The envelope is `item`; the array inside it is " +
    "`orderLines`, that piece's own history \u2014 bounded by how many times one object has " +
    "been sold, which is once for almost every piece and a handful for the rest. It is the " +
    "ANSWER to a lookup by serial rather than a list view.",
  taxResolveResponseSchema:
    "the single rate that resolved for one supply (M50). The envelope is `rate`; the array " +
    "inside it is `components` \u2014 the parts one rate is assembled from, which is a " +
    "breakdown of one number rather than a collection of rates. The rates as a COLLECTION are " +
    "`GET /admin/tax/rates`, which paginates.",
  invoiceResponseSchema:
    "ONE order's invoice (M50). The envelope is `invoice`; the arrays inside it are its lines " +
    "and its tax breakdown, bounded by the order they document. An invoice is a document that " +
    "has to be shown whole \u2014 half of one is not a smaller invoice, it is a wrong one.",
  orderWithdrawalResponseSchema:
    "ONE order's withdrawal (M50 T50.8). The envelope is `withdrawal`; the array inside it is " +
    "`notes`, the statutory text shown with the deadline. It is one customer's own answer about " +
    "one order, and the orders as a COLLECTION paginate.",
};

/** Top-level `properties:` block of a schema body. */
function topLevelProperties(body: string): string | null {
  const at = body.indexOf("properties:");
  if (at === -1) return null;
  const open = body.indexOf("{", at);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}") {
      depth--;
      if (depth === 0) return body.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * 🔴 Prose is not structure — strip it before scanning (#953).
 *
 * `directProperties` reads TypeScript source, and a doc comment is source. One
 * colon inside a comment — "resolved at the place of supply: a digital supply
 * is taxed where the customer is" — is a depth-0 `:` to the scanner, and the
 * value it then captures runs from the middle of the sentence through the end
 * of the property that follows. That property is consumed and never examined
 * on its own, so **a list response could hide from this rule behind a sentence
 * about itself**. Found when adding a comment to a schema deleted its
 * exemption, which is a fail-closed registry noticing its own blind spot in the
 * one direction that reports rather than the one that stays quiet.
 */
function stripComments(source: string): string {
  return withoutComments(source, { blank: true });
}

/**
 * The depth-0 keys of a `properties:` block, paired with their raw value text.
 * Written by hand rather than parsed as JSON because these are TypeScript
 * object literals with comments and spreads in them.
 */
function directProperties(source: string): string[] {
  const properties = stripComments(source);
  const values: string[] = [];
  let depth = 0;
  for (let i = 0; i < properties.length; i++) {
    const c = properties[i]!;
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === ":" && depth === 0) {
      let start = i + 1;
      while (start < properties.length && /\s/.test(properties[start]!)) start++;
      let end = start;
      let inner = 0;
      for (let j = start; j < properties.length; j++) {
        const d = properties[j]!;
        if (d === "{" || d === "[") inner++;
        else if (d === "}" || d === "]") {
          inner--;
          if (inner === 0) {
            end = j;
            break;
          }
        } else if (d === "," && inner === 0) {
          end = j - 1;
          break;
        }
      }
      values.push(properties.slice(start, end + 1));
      i = end;
    }
  }
  return values;
}

/**
 * Where a property's array is — its own, or one in an envelope it holds (#845).
 *
 * Deliberately NOT restricted to the property's own `type`. An envelope with
 * one collection inside it (`{ job: { results: [...] } }`) is exactly the shape
 * a list response takes when somebody wraps it, and narrowing this to depth one
 * would drop every such response out of the corpus — a rule that asks about
 * fewer things is not a more precise rule, it is a smaller one. The only thing
 * blanked is an array's OWN `items`, so a page of strings is not counted twice.
 *
 * 🔴 **But the two cases are not the same fact, and #845 is what happens when
 * one word covers both.** `rulebookPreviewResponseSchema` has one top-level
 * property, `preview`, of `type: "object"`; its only array — `giftProductIds` —
 * is two levels down inside it. The sweep called it a list response, so somebody
 * wrote it an exemption, and that exemption's prose says as much without meaning
 * to: *"The array the matcher sees is `giftProductIds`."* An exemption from a
 * misclassification and an exemption from the RULE are indistinguishable in
 * form, and the map holds 115 of them — which is the condition under which
 * #823's wrong reason survived beside a right one.
 *
 * So the matcher still reaches into envelopes and now SAYS which it found. The
 * two answers go to two maps, and each map asserts the classification it claims.
 */
type ArrayPosition = "own" | "nested";

/**
 * The depth-zero value of one key in an object literal (`type`, `anyOf`, …).
 *
 * 🔴 Structural rather than textual, and that is the repair. The matcher this
 * replaces blanked a nested block with a GREEDY `items:\s*\{[\s\S]*\}`, which
 * runs to the LAST brace in the property rather than the matching one. A
 * property that happens to declare `items` before `type` — nothing forbids it,
 * and a formatter could produce it — had its own `type: "array"` eaten by the
 * blanking and dropped out of the corpus entirely. A sweep whose reach depends
 * on the order somebody wrote two keys in is a sweep that can be switched off
 * by a refactor nobody reviews.
 */
function declarationOf(value: string, key: string): string | null {
  if (!value.startsWith("{")) return null;
  const inner = value.slice(1, -1);
  let depth = 0;
  let keyStart = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) keyStart = i + 1;
    else if (c === ":" && depth === 0) {
      if (inner.slice(keyStart, i).trim() !== key) continue;
      let nested = 0;
      for (let j = i + 1; j < inner.length; j++) {
        const d = inner[j]!;
        if (d === "{" || d === "[") nested++;
        else if (d === "}" || d === "]") nested--;
        else if (d === "," && nested === 0) return inner.slice(i + 1, j).trim();
      }
      return inner.slice(i + 1).trim();
    }
  }
  return null;
}

/** The depth-zero members of an array literal (`[{…}, {…}]`). */
function literalElements(text: string): string[] {
  const start = text.indexOf("[");
  if (start === -1) return [];
  const out: string[] = [];
  let depth = 0;
  let elementStart = start + 1;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        out.push(text.slice(elementStart, i));
        break;
      }
    } else if (c === "," && depth === 1) {
      out.push(text.slice(elementStart, i));
      elementStart = i + 1;
    }
  }
  return out.map((e) => e.trim()).filter((e) => e.length > 0);
}

/**
 * Whether the array is the property's OWN value, including through a union.
 *
 * `fieldConditionSchema.equals` is why the union arm is here: it is an `anyOf`
 * of a string, a number, a boolean, null and an array of strings. The property
 * has no `type` of its own, and the array is not inside a child object either —
 * it is one of the shapes this property itself may take. Calling that "nested"
 * would file a schema under a claim that is not true of it, which is the exact
 * failure this task exists to end.
 */
function declaresOwnArray(value: string): boolean {
  const own = declarationOf(value, "type");
  if (own !== null && /"array"/.test(own)) return true;
  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    const branches = declarationOf(value, keyword);
    if (branches !== null && literalElements(branches).some(declaresOwnArray)) return true;
  }
  return false;
}

function arrayPositionOf(value: string): ArrayPosition | null {
  if (!value.startsWith("{")) return null;
  if (declaresOwnArray(value)) return "own";
  return /type:\s*\[?\s*"array"/.test(value) ? "nested" : null;
}

/**
 * Every route file, and every `fastify.<verb>("<path>", { … })` inside one.
 *
 * Only what the #920 rule needs: a verb, a path, and the options blob, so an
 * exemption keyed on a schema can be matched to the REGISTRATION that serves
 * it rather than to the file that happens to contain both. A file-level match
 * called `membership-plans.routes.ts` an offender because it has a POST that
 * mints a PLAN — which says nothing about its entitlement registry.
 */
function routeFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts")) out.push(full);
    }
  };
  for (const dir of layerDirs(REPO_ROOT, "routes")) walk(dir);
  return out;
}

function readSource(file: string): string {
  return withoutComments(readFileSync(file, "utf8"));
}

interface RouteRegistration {
  verb: string;
  path: string;
  /** The options object literal — where a response schema is named. */
  options: string;
}

function routeRegistrations(body: string): RouteRegistration[] {
  const out: RouteRegistration[] = [];
  const CALL = /fastify\.(get|post|put|patch|delete)(?:<[^>]*>)?\(\s*(["'`])([^"'`]*)\2\s*,/g;
  for (const match of body.matchAll(CALL)) {
    let index = match.index! + match[0].length;
    let depth = 0;
    let start = -1;
    for (; index < body.length; index += 1) {
      if (body[index] === "{") {
        if (depth === 0) start = index;
        depth += 1;
      } else if (body[index] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push({
      verb: match[1]!.toUpperCase(),
      path: match[3]! || "/",
      options: start < 0 ? "" : body.slice(start, index + 1),
    });
  }
  return out;
}

const trimSlash = (path: string): string => path.replace(/\/+$/, "") || "/";

/**
 * The identifier a list schema names as its `items:`, or null.
 *
 * What makes "a POST here mints a member of THIS list" checkable rather than
 * assumed from the path.
 */
function itemSchemaOf(name: string): string | null {
  for (const [candidate, definitions] of indexSchemas(REPO_ROOT)) {
    if (candidate !== name) continue;
    for (const definition of definitions) {
      const match = /items:\s*([A-Za-z_$][\w$]*)/.exec(definition.body);
      if (match) return match[1]!;
    }
  }
  return null;
}

interface ListSchema {
  file: string;
  name: string;
  paginated: boolean;
  /** Whether the array is this schema's own top-level property, or nested inside one (#845). */
  position: ArrayPosition;
}

function collect(): ListSchema[] {
  // The shared index, not a local regex (#544 T544.2). The regex this used to
  // carry scanned forward for the next `\n} as const;` at column zero, which a
  // ONE-LINE schema does not have — so a one-liner swallowed the multi-line
  // schema after it and both were read as a single entry under the first name.
  // Four schemas were invisible that way, three of them list responses:
  // `zoneListResponseSchema`, `rateListResponseSchema` and `myUgcListSchema`.
  // All three carry their page metadata, so nothing was broken — but this rule,
  // whose whole job is to keep it that way, was not looking at them.
  const found: ListSchema[] = [];
  for (const [name, definitions] of indexSchemas(REPO_ROOT)) {
    if (REQUEST_SCHEMA.test(name)) continue;
    for (const definition of definitions) {
      const properties = topLevelProperties(definition.body);
      if (!properties) continue;
      const positions = directProperties(properties)
        .map(arrayPositionOf)
        .filter((p): p is ArrayPosition => p !== null);
      if (positions.length === 0) continue;
      found.push({
        file: definition.file.replace(/^src\/models\//, ""),
        name,
        // "own" wins: a schema with a real top-level list AND a nested array is
        // a list response, and the nested one changes nothing about that.
        position: positions.includes("own") ? "own" : "nested",
        paginated:
          /\.\.\.paginationMetaProperties/.test(properties) ||
          (/(^|\n)\s*total:/.test(properties) &&
            /(^|\n)\s*page:/.test(properties) &&
            /(^|\n)\s*pageSize:/.test(properties)),
      });
    }
  }
  return found;
}

describe("list responses carry their page metadata (#531 AC9)", () => {
  const schemas = collect();

  /**
   * One row per schema NAME, because both maps are keyed by name (#845).
   *
   * `indexSchemas` yields a name once per declaration of it, and a handful are
   * declared twice. A name counts as `own` if ANY declaration of it has a
   * top-level array — a schema with a real list and an envelope beside it is a
   * list response — and as paginated only if EVERY declaration carries the
   * metadata, because one declaration that forgot it is exactly the defect.
   */
  const byName = [...new Map(schemas.map((s) => [s.name, s])).keys()].map((name) => {
    const definitions = schemas.filter((s) => s.name === name);
    return {
      name,
      file: definitions[0]!.file,
      position: definitions.some((d) => d.position === "own") ? "own" : "nested",
      paginated: definitions.every((d) => d.paginated),
    };
  });

  it("the matcher says WHICH array it found, whatever order the keys are in (#845)", () => {
    // Hand-written fixtures rather than live schemas: the corpus can only show
    // the cases it happens to contain today, and three of these five are the
    // ones a future schema would hit first.
    expect(
      arrayPositionOf('{ type: "array", items: { type: "object", properties: { t: {} } } }'),
      "a top-level array is this property's own, however deep its items go",
    ).toBe("own");
    expect(
      arrayPositionOf('{ type: "object", properties: { rows: { type: "array", items: {} } } }'),
      "an envelope's array belongs to the envelope, not to the response",
    ).toBe("nested");
    // 🔴 The greedy-regex direction. The matcher this replaced blanked
    // `items:\s*\{[\s\S]*\}` — greedy, so it ran to the LAST brace — and a
    // property declaring `items` before `type` lost its own declaration to the
    // blanking and left the corpus silently.
    expect(
      arrayPositionOf('{ items: { type: "string" }, type: "array" }'),
      "the key order must not decide whether a list is watched",
    ).toBe("own");
    expect(
      arrayPositionOf(
        '{ type: "object", properties: { a: { type: "array", items: { type: "string" } }, ' +
          'b: { type: "array", items: { type: "string" } } } }',
      ),
      "two sibling items blocks must not swallow each other",
    ).toBe("nested");
    // A union arm is one of the shapes the property ITSELF may take, so its
    // array is the property's own — `fieldConditionSchema.equals` is the live
    // case, and reading it as nested filed it under a claim that was not true.
    expect(arrayPositionOf('{ anyOf: [{ type: "string" }, { type: "array", items: {} }] }')).toBe(
      "own",
    );
    expect(arrayPositionOf('{ type: "string", maxLength: 80 }')).toBeNull();
  });

  it("finds the list responses at all — the matcher itself must not rot", () => {
    // Measured 2026-09-18 on the corrected matcher: 217 declarations under 214
    // names — 100 paginated, 106 in EXEMPT, 8 in NOT_A_LIST. The floors sit
    // roughly ten per cent under those, so an ordinary deletion does not trip
    // them and a corpus that halves does. The number this replaced was 60,
    // which the corpus had been three times over for a year.
    expect(schemas.length, "the declaration corpus has collapsed").toBeGreaterThan(190);
    // These three were INVISIBLE to this rule until #544 T544.2 replaced the
    // regex: each is preceded by a one-line schema, which the old pattern let
    // swallow the multi-line schema that followed. Named here so the corpus
    // cannot quietly shrink back.
    const names = new Set(schemas.map((s) => s.name));
    for (const hidden of ["zoneListResponseSchema", "rateListResponseSchema", "myUgcListSchema"]) {
      expect.soft(names, `${hidden} must be in the corpus`).toContain(hidden);
    }
    // 🔴 The second way a schema went missing (#953): a doc comment containing
    // a colon. The scan reads TypeScript source, a comment IS source, and one
    // sentence about a property consumed that property whole. This schema is
    // the one it actually hid — pinned here so the scanner cannot go back to
    // trusting prose. See `stripComments`.
    expect(names, "a doc comment must not be able to hide a property").toContain(
      "simulateUploadResponseSchema",
    );
    // Both classes must be populated, or the two assertions below quietly stop
    // asking anything (#845). A change that made `arrayPositionOf` answer one
    // word for everything would leave one of them with an empty population and
    // a green tick, which is the shape this file already has two incidents of.
    expect(byName.filter((s) => s.position === "own").length).toBeGreaterThan(180);
    expect(byName.filter((s) => s.position === "nested").length).toBeGreaterThanOrEqual(5);
  });

  it("every response with a top-level array is paginated or explicitly exempt", () => {
    const offenders = byName.filter(
      (s) => s.position === "own" && !s.paginated && !(s.name in EXEMPT),
    );
    const report = offenders.map((s) => `  ${s.file}  ${s.name}`).join("\n");
    expect(
      offenders.map((s) => s.name),
      offenders.length === 0
        ? ""
        : `${offenders.length} list response(s) return an array with no total/page/pageSize.\n` +
            "Spread `...paginationMetaProperties` into the schema and resolve the page with " +
            "`resolvePage`/`pageMeta`, or add the schema to EXEMPT in this file WITH the reason " +
            "it is not a list view.\n" +
            report,
    ).toEqual([]);
  });

  it("every response whose only array is nested says so in NOT_A_LIST (#845)", () => {
    const offenders = byName.filter(
      (s) => s.position === "nested" && !s.paginated && !(s.name in NOT_A_LIST),
    );
    const report = offenders.map((s) => `  ${s.file}  ${s.name}`).join("\n");
    expect(
      offenders.map((s) => s.name),
      offenders.length === 0
        ? ""
        : `${offenders.length} schema(s) have no top-level array of their own \u2014 the sweep ` +
            "reached into an envelope to find one. If the envelope IS a wrapped collection, " +
            "paginate it. If it is not, name it in NOT_A_LIST and say which array was found.\n" +
            report,
    ).toEqual([]);
  });

  it("every exemption is still real — a stale one is a hole in the rule", () => {
    const names = new Set(byName.map((s) => s.name));
    const stale = [...Object.keys(EXEMPT), ...Object.keys(NOT_A_LIST)].filter(
      (name) => !names.has(name),
    );
    expect(
      stale,
      stale.length === 0
        ? ""
        : "These schemas are exempt but no longer exist (or no longer return an array at all). " +
            `Remove them:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("each map holds the shape it claims — an exemption is not a misclassification (#845)", () => {
    // 🔴 The assertion #823 needed and did not have. Its exemption's sentence
    // described a DIFFERENT schema, and nothing compared the claim to the
    // thing it was attached to, so a wrong reason read as a decision rather
    // than as an oversight. Prose still cannot be checked — but the CLASS each
    // map asserts can be, and a schema in the wrong map is now a failure
    // instead of a sentence nobody re-reads.
    const position = new Map(byName.map((s) => [s.name, s.position]));
    const misfiled = [
      ...Object.keys(EXEMPT)
        .filter((name) => position.get(name) === "nested")
        .map(
          (name) =>
            `  ${name} is in EXEMPT but has no top-level array \u2014 move it to NOT_A_LIST`,
        ),
      ...Object.keys(NOT_A_LIST)
        .filter((name) => position.get(name) === "own")
        .map(
          (name) => `  ${name} is in NOT_A_LIST but IS a top-level array \u2014 move it to EXEMPT`,
        ),
    ];
    expect(
      misfiled,
      misfiled.length === 0
        ? ""
        : "A schema is filed under a claim that is not true of it:\n" + misfiled.join("\n"),
    ).toEqual([]);
  });

  it("an exemption claiming the array is code-owned is not keyed on a collection with a POST (#920)", () => {
    // 🔴 The generalisation #845, #850 and #920 are three sightings of: an
    // exemption's reason describes something OTHER than the thing it exempts —
    // a neighbour, the entries beneath it, or, here, a registry nested inside
    // the response.
    //
    // Prose cannot be checked, and wave 7's lesson is that a phrase match
    // cannot tell a claim from an explanation. Two weaker rules were written
    // and MEASURED before this one, and both were discarded on the evidence:
    //
    //   · "the reason must mention every significant word of its key" — 77 of
    //     120 entries fail it. A wall, not a guard.
    //   · "the reason must not name a DIFFERENT schema" — all 10 entries that
    //     name one are deliberate `on the X precedent` citations, and #920's
    //     reason names no schema at all, so it catches nothing and nobody.
    //
    // What IS checkable is a claim the code contradicts. Nine entries claim the
    // array is declared by the build; for each, the collection it is keyed on
    // must have no POST at its own path. A POST that mints a member is the
    // plainest possible evidence that the members are data — and it is exactly
    // what `channelListResponseSchema` had, three lines below the GET whose
    // response it was excusing.
    //
    // 🔴 The regex cannot tell a claim from a QUOTATION of a discarded claim.
    // The corrected `channelListResponseSchema` entry re-triggered this rule by
    // explaining, in the old claim's own words, what it used to say — which is
    // wave 7's lesson landing on the very entry that prompted the rule. An
    // exemption narrating its history must describe the old claim rather than
    // quote it, and the alternative (teaching the matcher about quotation
    // marks) is a matcher that can be silenced with punctuation.
    //
    // Scoped to the ROUTE's path, not the file's: `membership-plans.routes.ts`
    // has a POST that mints a PLAN, and a file-level check called its
    // entitlement registry an offender. Measured, path-scoped, the population
    // is nine claims and one violation.
    const CODE_OWNED =
      /declared in code|the build declares|bounded by the build|code, not data|code-owned/i;

    const offenders: string[] = [];
    for (const [name, reason] of Object.entries({ ...EXEMPT, ...NOT_A_LIST })) {
      if (!CODE_OWNED.test(reason)) continue;
      for (const file of routeFiles()) {
        const body = readSource(file);
        if (!new RegExp(`\\b${name}\\b`).test(body)) continue;
        const regs = routeRegistrations(body);
        // GET only. A POST that returns the created row names the ITEM
        // schema in its own 201, so matching every verb read the mint's own
        // registration as the read being exempted and reported it against
        // itself — `channelResponseSchema` and `exporterCatalogResponseSchema`
        // both arrived that way. What is exempted is a READ.
        const reads = regs.filter(
          (r) => r.verb === "GET" && new RegExp(`\\b${name}\\b`).test(r.options),
        );
        for (const served of reads) {
          // 🔴 Not "a POST at this path" — "a POST that returns one of THESE".
          //
          // `POST /admin/exports` sits beside the exporter catalogue and does
          // not mint a catalogue entry: it requests an export JOB. Measured,
          // that was the rule's only false positive, and it is not a quirk —
          // a POST on a collection path meaning "run this" rather than "create
          // one of these" is a deliberate and legitimate shape.
          //
          // What tells them apart is the response. The channel POST answers
          // with `channelResponseSchema`, which is literally the `items:` of
          // the list being exempted; the export POST answers with something
          // else. So the evidence that members are data is a POST that hands
          // one back.
          const item = itemSchemaOf(name);
          const mint = regs.find(
            (r) =>
              r.verb === "POST" &&
              trimSlash(r.path) === trimSlash(served.path) &&
              item !== null &&
              new RegExp(`\\b${item}\\b`).test(r.options),
          );
          if (mint) {
            offenders.push(
              `  ${name} claims the array is declared in code, but ` +
                `${file.replace(REPO_ROOT + "/", "")} serves it at GET ${served.path} beside a ` +
                `POST ${mint.path} that mints a member. Either the members are data and the ` +
                `reason is about something else, or the POST does not belong here.`,
            );
          }
        }
      }
    }
    expect(
      offenders,
      offenders.length === 0
        ? ""
        : "An exemption states a reason the routes contradict:\n" + offenders.join("\n"),
    ).toEqual([]);
  });

  it("a paginated response is not exempt from anything (#845)", () => {
    // The third way an entry rots: the schema gets its page metadata and the
    // exemption stays, so the map keeps a reason for a decision nobody made any
    // more. `fieldListResponseSchema` is why this exists \u2014 it was exempt with
    // a sentence belonging to its neighbours (#823), and the fix that paginated
    // it had no guard to notice the line left behind.
    const paginated = new Set(byName.filter((s) => s.paginated).map((s) => s.name));
    const pointless = [...Object.keys(EXEMPT), ...Object.keys(NOT_A_LIST)].filter((name) =>
      paginated.has(name),
    );
    expect(
      pointless,
      pointless.length === 0
        ? ""
        : "These schemas carry their page metadata and no longer need an exemption. Delete the " +
            `entry:\n  ${pointless.join("\n  ")}`,
    ).toEqual([]);
  });
});
