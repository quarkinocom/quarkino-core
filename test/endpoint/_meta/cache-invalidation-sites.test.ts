import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  readSourceWithoutComments,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";
import { callGraph, reachersOf, type GraphSite as Site } from "./call-graph.js";
import { inLayer } from "../../helpers/source-layers.js";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

/**
 * What a write invalidates, and what it forgot to (#935, #958).
 *
 * ## Why a registry rather than two fixes
 *
 * The two issues are one root. Deleting an asset busted the composed-page cache
 * and **not** the menu cache, so the public navigation served a dead icon URL
 * for an hour; hiding a review busted **nothing**, because the privacy toggle is
 * a different function from the moderation decision and only the moderation
 * decision remembered.
 *
 * `src/lib/cache/` holds fifteen modules. Exactly one — `content-page-cache` —
 * has a dependency model, and it is a good one: the assembler records what it
 * read as a token, and a write busts by token, so a payload input added next
 * year is invalidated by the line that reads it. The other fourteen are
 * hand-maintained bust lists, and a hand-maintained list is a thing somebody
 * forgets. The wider practice agrees — surrogate keys and tag-based
 * invalidation exist because "tracking all those keys manually leads to bugs,
 * stale data and frustrated users" — and this repository has already proved the
 * model works for one cache.
 *
 * Extending the token model to fourteen more read paths is a wave of its own
 * (§6.4 option A). This file is option B: **the next omission fails the gate**,
 * at a fraction of the cost, and its rows are the census option A would need
 * anyway.
 *
 * ## The two shapes, because there are two
 *
 * - **Rule A — a write busts NOTHING.** #958's shape: two functions change one
 *   thing and only one remembered. It found `setUgcPrivate` (the reported
 *   issue) **and** both organisation-override paths in `settings.service.ts`,
 *   which nobody had reported.
 * - **Rule B — a write busts SOMETHING, and misses a second cache.** #935's
 *   shape, which Rule A is blind to by construction: `deleteMedia` busted the
 *   page cache, so a rule asking "does this write bust" saw a call and passed.
 *
 * ## The judgement half, stated once
 *
 * {@link CACHES}`.embeds` is what a person decides: which models appear in the
 * cached VALUE. Everything else is derived — the module list from the
 * directory, the model of a write from `<client>.<model>.<verb>(` whichever
 * client and layer makes it (#1311), the call graph textually. A judgement written in one place, checked against the
 * schema, is the thing this replaces fourteen scattered decisions with.
 *
 * ## Bounds, stated before the rows are read as a result
 *
 * The call graph is **textual and keyed on functions** (`call-graph.ts`,
 * #1309): a free call is resolved to the function its module declares or
 * imports under that name, through re-exports, and a call that resolves to
 * nothing is no edge. Two exported functions sharing a name — `createForm`
 * exists in both the form and the spec repositories — are told apart by the
 * import. A method call is no edge either, so a dynamic import, a callback, and
 * a registry's dispatch (`action.run(`) are not seen at all: a bust reached
 * only that way is a Rule B row, and a write made only that way is in no rule's
 * population. A silent pass is not a proof.
 */

const CACHE_DIR = join(REPO_ROOT, "src/lib/cache");

interface Cache {
  /**
   * The models whose rows appear in the cached value — the judgement half.
   * Empty means the cached value embeds nothing a write can invalidate, and
   * `why` says what it is instead.
   */
  embeds: string[];
  /** The exported entry point that drops it, or null when it has none. */
  bust: string | null;
  why: string;
}

const CACHES: Readonly<Record<string, Cache>> = {
  "content-page-cache.ts": {
    embeds: [],
    bust: "bustByDependency",
    why: "the one cache with a dependency model: the assembler records what it read as a token and the write busts by token, so its invalidation is DERIVED and needs no row here. It is the shape the other fourteen are measured against",
  },
  "menu-cache.ts": {
    embeds: ["Menu", "MenuItem", "Asset"],
    bust: "bustMenu",
    why: "the assembled public menu, icon URLs included — which is why `Asset` is on the list and why #935 happened",
  },
  "catalog-facets-cache.ts": {
    embeds: ["Entry"],
    bust: "bustCatalogFacets",
    why: "the storefront's facet counts, an aggregate over product entries (#1138). Busted by a generation bump inside `bustContentPagesForEntry`, the call every entry write already makes; the writes that call nothing are bounded by its 60 s TTL",
  },
  "taxonomy-cache.ts": {
    embeds: ["Taxonomy", "Term"],
    bust: "bustTaxonomy",
    why: "the assembled tree and the term pages under it",
  },
  "spec-cache.ts": {
    embeds: ["SpecForm", "SpecGroup", "SpecKey"],
    bust: "bustSpecForm",
    why: "the assembled groups→keys skeleton. Deliberately NOT `Translation`: the module says the skeleton is locale-independent and the labels are layered on per request",
  },
  "redirect-cache.ts": {
    embeds: ["Redirect"],
    bust: "bustRedirects",
    why: "one resolved redirect per path, INCLUDING the negative answer — so creating a redirect for a path that was a 404 has to drop it",
  },
  "translation-cache.ts": {
    embeds: ["Translation"],
    bust: "bustEntityTranslations",
    why: "one entity's translations",
  },
  "storefront-cache.ts": {
    embeds: ["StorefrontKey", "Organization"],
    bust: "bustCachedStorefront",
    why: "a storefront key's organisation, with that organisation's key and root flag (#1106). A revoke busts the key; a suspension, a re-key or a delete of the ORGANISATION busts every key it holds, through `bustStorefrontKeysOf`",
  },
  "currency-cache.ts": {
    embeds: ["Currency"],
    bust: "bustCurrencyConfigCache",
    why: "the resolved currency config",
  },
  "locale-cache.ts": {
    embeds: ["Setting", "OrganizationSetting"],
    bust: "bustLocaleConfigCache",
    why: "the enabled locales and the default, both of which live in the `locales` settings group — so an ORGANISATION override of one is as invalidating as an instance edit, which is the half both override paths were missing",
  },
  "message-override-stamp.ts": {
    embeds: ["MessageOverride"],
    bust: "bumpMessageOverrideStamp",
    why: "not a cache of values but the version stamp of the instance's message overrides (#20 D14, D-012 E): each process holds its own snapshot and reloads it when the stamp moves, and every override write moves it after its commit, through `messageOverridesChanged`. The rows are compared every 30 s as well, so a lost increment heals",
  },
  "feature-flags-cache.ts": {
    embeds: ["FeatureFlag"],
    bust: "bustFeatureStatesCache",
    why: "every flag's state, read on nearly every request",
  },
  "sale-rules-cache.ts": {
    embeds: ["ContentType", "FeatureFlag", "Setting"],
    bust: "bustSaleRulesCache",
    why: "a content type's resolved rules, which fall back through the type, a legacy commerce setting and the module toggle",
  },
  "entitlement-cache.ts": {
    embeds: ["Subscription", "MembershipPlan"],
    bust: "bustEntitlements",
    why: "a person's resolved entitlements. NOT the customer groups: `resolveEntitlements` reads subscription rows only, and a group change reaches this cache through the subscription that granted it",
  },
  "capability-cache.ts": {
    embeds: ["RoleAssignment"],
    bust: "bustUserCapabilities",
    why: "one person's resolved capability set",
  },
  "impersonation-cache.ts": {
    embeds: [],
    bust: null,
    why: "a SIGNAL, not a cache of rows: it records that an operator's impersonations were stopped, and the write that records it is the only thing that changes it",
  },
  "nav-badge-cache.ts": {
    embeds: [],
    bust: null,
    why: "counts for an admin nav badge, TTL-only by design — a badge one minute behind is not a correctness question, and every write that could change one is on a different service",
  },
  "widget-cache.ts": {
    embeds: [],
    bust: null,
    why: "dashboard widget payloads, TTL-only for the same reason; the module exposes a key builder and no bust at all",
  },
};

/** A write that touches an embedded model and busts nothing. */
const SILENT_WRITES: Readonly<Record<string, string>> = {
  "src/services/helpdesk/lifecycle/files.ts::removeFilesOfOrganization":
    "deletes the helpdesk attachment Assets of an organisation being deleted (#182 C12). They are private files, reached only through the helpdesk's signed link, so none is a thing an operator can have chosen as a menu icon; and the organisation whose menus could embed one is itself being deleted",
  "src/services/geo/packs/apply.ts::writeTranslations":
    "runs inside a pack's update, in its transaction; the store's `afterCommit` busts the translations of every place the update wrote, after the commit, as the engine's contract says (a bust before it would let a read cache the old names again)",
  "src/services/geo/packs/apply.ts::createMany":
    "creates places and their names, under fresh ids nothing has cached; a place an operator already made is adopted by setting its `sourceKey` alone, and keeps its own names untouched",
  "src/services/geo/packs/apply.ts::update":
    "inside a pack's update; `afterCommit` busts the translations of the places it wrote, after the commit",
  "src/services/geo/packs/division-pack.service.ts::runDivisionPackJob":
    "an install busts through the store's `afterCommit`; an uninstall deletes places, whose cached translations are keyed by an id nothing names any more, and retires the rest without touching their names",
  "src/services/helpdesk/requester/attachments.service.ts::linkAttachments":
    "files a requester's upload under their helpdesk message (#182 C6): it spends the asset's upload intent and writes an `Attachment` owned by a `helpdesk_message`; a menu's cached icon is a public asset's id in a URL, and a helpdesk file is private and never a menu's",
  "src/services/storage/storage-backfill.service.ts::stampStorageLocations":
    "the upgrade's step records where each object already is (#158): it writes `storage_target` on rows that had none, and the seed of the storage state; a menu's cached icon is the asset's id in a URL, which this does not change",
  "src/services/content/translation-review.service.ts::approveTranslation":
    "claims the draft's version (`updatedAt`, nothing else of the Entry) so an approval of a draft rewritten since is refused (F-335); the facets count entries by status and field values, none of which this changes",
  "src/services/content/field-set.service.ts::updateFieldSetForAdmin":
    "writes a spec key's `config.subFields` and `fieldSetKey`; the cached form is each key's id, key, label, type, unit and options, and carries no config",
  "src/services/import/definitions/entries.import.ts::entriesImport.apply":
    "an import of many rows busts nothing by decision, and the facets' own header says so: the counts are bounded by their 60 s TTL",
  "src/services/media/placeholder-assets.ts::ensurePlaceholderAsset":
    "a menu's cached body holds an icon as the asset's id in a URL, and nothing else of the row; a new placeholder is in no menu yet, and an old one keeps its id",
  "src/services/media/regeneration.service.ts::regeneratePolicyRenditions":
    "rewrites an asset's `variants`; a menu's cached icon is the asset's id in a URL, which the media route resolves on each read",
  "src/services/media/regeneration.service.ts::runRegenerationJob":
    "the job around `regeneratePolicyRenditions`, and silent for its reason",
  "src/services/media/svg-reclean.service.ts::recordBytes":
    "writes the size and checksum of an SVG cleaned in its place; a menu's cached icon is the asset's id in a URL, and its bytes are read from storage by the media route",
  "src/services/media/scan/scan.service.ts::recordVerdict":
    "writes the scan's verdict; an infected asset is withheld by the media route on each read, and a menu's cached icon is only the URL that route answers",
  "src/services/media/scan/scan.service.ts::scanAsset":
    "the scan around `recordVerdict`, and silent for its reason",
  "src/services/media/reference-data.ts::translationStore.create":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; what it seeds is read within the cache's TTL (300 s)",
  "src/services/media/reference-data.ts::translationStore.update":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; what it converges is read within the cache's TTL (300 s)",
  "src/services/reference/reference-data.ts::continentNameStore.create":
    "the reference-data sync; the store's own `afterCommit` busts every continent once the rows stand, which a bust inside the transaction could not",
  "src/services/reference/reference-data.ts::continentNameStore.update":
    "the reference-data sync; the store's own `afterCommit` busts every continent once the rows stand, which a bust inside the transaction could not",
  "src/services/currency/reference-data.ts::currencyStore.create":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; a seeded currency is read within the cache's TTL (60 s)",
  "src/services/catalog/reference-data.ts::productFields.create":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; the sale rules are read again within their TTL (60 s)",
  "src/services/catalog/reference-data.ts::productFields.update":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; the sale rules are read again within their TTL (60 s)",
  "src/services/content/onboarding/reference-data.ts::tourTypeStore.create":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; the sale rules are read again within their TTL (60 s)",
  "src/services/content/onboarding/reference-data.ts::tourTypeStore.update":
    "the reference-data sync, a deploy step run from the CLI outside the app's process; the sale rules are read again within their TTL (60 s)",
  "src/services/membership/mandate.service.ts::revokeMandate":
    "revokes the stored card and turns renewal off on its subscriptions; the cached row is status, term, quota and entitlements, and carries neither `autoRenew` nor the mandate",
  "src/services/membership/mandate.service.ts::stopRenewalsOn":
    "writes `autoRenew` and `mandateId` only; neither is in the cached row, and access runs to the end of the term either way",
  "src/services/membership/subscription.service.ts::attachMandate":
    "writes `mandateId` only, which the cached row does not carry; access is the same on any card",
  "src/services/membership/subscription.service.ts::setAutoRenew":
    "writes `autoRenew` only, which the cached row does not carry",
  "src/services/membership/plan.service.ts::createPlan":
    "a plan that did not exist has no subscription, so no cached row names its entitlements",
  "src/services/membership/plan.service.ts::deletePlan":
    "refused while any subscription holds the plan, so none of the cached rows can be its",
  "src/services/order/workflow/effects.ts::run":
    "the one direct write is the mandate a settled order attaches to its subscriptions, `mandateId` only; the effects that start or end a membership go through the subscription service, which busts",
  "src/services/content/glossary.service.ts::bumpRevision":
    "increments the organisation's `glossaryRevision`; the cached storefront is the key's id and the organisation's id, key and root flag",
  "src/services/content/glossary.service.ts::createGlossaryTerm":
    "its organisation write is `bumpRevision`, and silent for its reason",
  "src/services/content/glossary.service.ts::updateGlossaryTerm":
    "its organisation write is `bumpRevision`, and silent for its reason",
  "src/services/content/glossary.service.ts::deleteGlossaryTerm":
    "its organisation write is `bumpRevision`, and silent for its reason",
  "src/services/content/glossary.service.ts::importGlossaryTerms":
    "its organisation write is `bumpRevision`, and silent for its reason",
  "src/services/organization/organization-admin.service.ts::createOrganization":
    "an organisation that did not exist has no storefront key, and the cache is filled only from a key that resolved",
  "src/services/organization/storefront-key.service.ts::createStorefrontKey":
    "a key that did not exist was never cached: `resolveStorefrontKey` stores a hit and never a miss",
  "src/services/seo/redirect-resolver.ts::countHit":
    "counts a hit; the cached rule is where a path goes, and a count moves nothing",
  "src/services/seo/redirect-resolver.ts::writeRedirectHits":
    "writes the buffered hit counts; the cached rule carries no count",
  "src/services/seo/redirect-resolver.ts::startRedirectHitFlusher":
    "the timer around `flushRedirectHits`, and silent for its reason",
  "src/services/content/visit.service.ts::runVisitAggregation":
    "writes its own cursor, a private `content`-group row; the locale cache reads the `locales` group and the sale rules the `commerce` one",
  "src/services/content/visit.service.ts::recordBotFilteringStart":
    "writes a private `content`-group row once, the first day crawlers were told apart; neither cached group",
  "src/services/settings/ensure-secret.ts::ensureDbSecret":
    "provisions a secret in the `system` group (or the caller's own); never `locales` or `commerce`, never public, and no page reads a secret",
  "src/services/content/entry-admin.service.ts::setEntryScheduleForAdmin":
    "stores when an Entry will publish or unpublish, and changes neither its status nor its document now. The worker that flips the status when it falls due calls `bustContentPagesForEntry`, which bumps the facets (#1138)",
  "src/services/case/case-document.service.ts::deleteCaseDocumentForUser":
    "deletes a case-document Asset. A case document is private and reached through its own signed token, so it is not a thing an operator can have chosen as a menu icon — but the ROW is an Asset, and if that ever stops being true this is the site that has to change",
  "src/services/content/content-preview.service.ts::revokePreviewTokens":
    "bumps an Entry's `previewTokenVersion` and nothing else. No facet reads it: the counts are over published documents, and a preview token is how a DRAFT is shown (#1138)",
  "src/services/content/content-type-admin.service.ts::createContentTypeDef":
    "creates a ContentType. A type that did not exist has no cached rule bundle to invalidate; the UPDATE path beside it busts",
  "src/services/form/form-submission.service.ts::submitForm":
    "creates an Asset from a FILE value. A new asset is in no menu",
  "src/services/media/media.service.ts::createAssetDeduped":
    "creates an Asset. Nothing references it yet — the dedupe may return an EXISTING row, and that row's menus are unchanged by a second upload of the same bytes",
  "src/services/media/media.service.ts::rescanMedia":
    "puts an asset back to waiting for its scan's verdict and writes nothing else; the media route withholds it on each read until then, and what is cached is only the URL that route answers, as for `recordVerdict`",
  "src/services/media/media.service.ts::setFocalPoint":
    "rebuilds an image's cropping renditions IN PLACE, under the same object keys, so cached markup still points at the right objects. The bytes behind them change, which is a CDN's question and not this cache's",
  "src/services/order/claim/claim.service.ts::raiseOnOrder":
    "creates evidence Assets. A new asset is in no menu",
  "src/services/payments/payment-receipt.service.ts::submitReceipt":
    "spends a receipt Asset's upload intent (#1091; the order's claim calls this one since M81 T81.8). The write sets `uploadIntentUsedAt` and nothing else — not the storage key, the mime type, the variants or anything a menu icon renders — and the row is a private receipt nobody could have chosen as an icon in the first place. The sibling below is the one to read if that stops being true",
  "src/services/spec/spec-admin.service.ts::createSpecFormForAdmin":
    "creates a SpecForm. A form that did not exist has no cached skeleton; every other write in that service busts",
  "src/services/ugc/ugc-post.service.ts::createPost":
    "creates an Asset for an attachment. A new asset is in no menu",
};

/** A write that busts one cache and is entitled not to bust another. */
const PARTIAL_BUSTS: Readonly<Record<string, string>> = {
  "src/services/ugc/ugc-post.service.ts::createPost":
    "writes the post and the attachment rows of its own file, and drops the composed pages " +
    "that show the post. An attachment of a post is not an icon of any menu item, so the menu " +
    "cache that embeds `Asset` holds nothing this write changes.",
  "src/services/order/workflow/workflow.service.ts::bumpWorkflowVersion":
    "writes the workflow's revision number, a Setting of its own key, and drops the workflow " +
    "cache that reads it. It is not in the `locales` group, and no content type's sale rules " +
    "fall back to it, so neither of the two caches that embed `Setting` holds it.",
};

/**
 * The page-cache bust, which is the one Rule A cannot reach.
 *
 * `content-page-cache` embeds nothing declarable: it is keyed by DEPENDENCY
 * TOKEN, and what a page depends on is whatever its assembler happened to read.
 * That is the right design — it is the model the other fourteen are measured
 * against — and it is exactly why a model-join rule is blind to it.
 *
 * So Rule C asks a different question, one that needs no embeds list: **inside a
 * module that busts the page cache somewhere, does every write bust it?** Two
 * functions changing one thing where only one remembered is #958 itself, and
 * this rule found it, both of `settings.service.ts`'s organisation-override
 * paths, an operator reply that changes a page's comment count, a term delete
 * whose RENAME sibling busts, and both halves of the content-type field attach.
 *
 * `bustKernelInput` and `bustDependency` since M76 T76.2 (#1319), when the media
 * and settings services stopped calling content's `bustPageDependency` and bust
 * the kernel's inputs through the index directly, and `invalidateSetting`, the
 * settings service's one call for it, which a module may wrap. Without them both
 * files leave this rule's population and it passes over their writes without a
 * word.
 */
const PAGE_BUST =
  /\b(bustPageDependency|bustContentPagesForEntry|bustByDependency|hardBustByDependency|bustAllAudiences|markStale|bustKernelInput|bustDependency|invalidateSetting|refreshSpecForm)\s*\(/;

const SILENT_OF_PAGE: Readonly<Record<string, string>> = {
  "src/services/ugc/ugc-post.service.ts::editOwnPost":
    "only a post still awaiting moderation can be edited by its author, and no page shows a post " +
    "that is not approved",
  "src/services/ugc/ugc-engagement.service.ts::reactToPost":
    "a like or dislike moves a post's own counters, which the composed page does not carry: it carries the rating average and the comment count only",
  "src/services/content/field-set.service.ts::createFieldSetForAdmin":
    "a set that did not exist is attached to no definition, so no page was assembled from it",
  "src/services/content/field-set.service.ts::deleteFieldSetForAdmin":
    "a set a definition still uses is refused, so only an unused set goes, and no page was assembled from it",
  "src/services/spec/spec-admin.service.ts::createSpecFormForAdmin":
    "a form that did not exist is on no type, so no page carries its sheet",
  "src/services/taxonomy/taxonomy-admin.service.ts::createTaxonomyForAdmin":
    "a vocabulary that did not exist has no term on any entry, so no page shows it; its own cache is dropped",
  "src/services/content/entry-pin.service.ts::writeAcrossGroup":
    "the write under a pin and an unpin, which each bust every entry it returns",
  "src/services/content/entry-admin.service.ts::purgeDeletedEntry":
    "only an entry already in the trash is purged, and trashing it dropped its pages; nothing has been assembled from it since",
  "src/services/content/entry-duplicate.service.ts::copyOne":
    "one copy inside the duplicate's transaction; `duplicateEntry` busts every entry written once it commits",
  "src/services/taxonomy/term-admin.service.ts::createTermForAdmin":
    "a term that did not exist is on no entry, so no page was assembled from it; the taxonomy's own cache is dropped",
  "src/services/taxonomy/term-admin.service.ts::reorderTermsForAdmin":
    "a page shows its entry's terms as they were attached, not in the tree's order; the order among siblings belongs to the taxonomy's cache, which is dropped",
  "src/services/content/content-type-admin.service.ts::createContentTypeDef":
    "a content type that did not exist has no composed page to invalidate",
  "src/services/content/entry-admin.service.ts::setEntryScheduleForAdmin":
    "a schedule changes what will render LATER; nothing renders differently now, and the worker that flips the status when it falls due busts then",
  "src/services/content/layout/layout-template.service.ts::createLayoutTemplate":
    "a layout template is not publicly composable — the status constraint keeps a template out of PUBLISHED, which is what the public read filters on",
  "src/services/content/layout/layout-template.service.ts::updateLayoutTemplate":
    "as above: no public page composes from a template",
  "src/services/content/layout/layout-template.service.ts::deleteLayoutTemplate":
    "as above: no public page composes from a template",
  "src/services/media/media.service.ts::createAssetDeduped":
    "a new asset is on no page yet, and the dedupe branch returns an EXISTING row whose pages are unchanged by a second upload of the same bytes",
  "src/services/media/media.service.ts::rescanMedia":
    "puts an asset back to waiting for its scan's verdict and writes nothing else; the media route withholds it on each read until then, and what is cached is only the URL that route answers, as for `recordVerdict`",
  "src/services/media/media.service.ts::setFocalPoint":
    "the cropping renditions are rebuilt IN PLACE under the same object keys, so cached markup still points at the right objects. The bytes behind them changed, which is a CDN's question and not this cache's",
  "src/services/content/content-field-admin.service.ts::createContentFieldDef":
    "a definition that did not exist is attached to no content type, so no page renders it; attaching it is the content type's write, which busts (#1422)",
  "src/services/content/content-field-admin.service.ts::removeContentFieldDef":
    "refused while any content type attaches the definition, so no page renders the row it deletes (#1422)",
  "src/services/content/content-field-admin.service.ts::deactivateContentFieldDef":
    "retirement takes the definition out of the type builder's picker and nothing else: a page renders an attached field whatever its `isActive`, so nothing composed changes (#1422)",
  "src/services/ugc/ugc-admin.service.ts::moderateProfile":
    "the page's UGC block carries rating aggregates and an approved-COMMENT count, and nothing from `PublicProfile` — a moderation decision on a profile changes neither",
};

// --- derivation ------------------------------------------------------------

const SCHEMA = withoutComments(readSchemaSources());
const SCHEMA_MODELS = new Set([...SCHEMA.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]!));

/**
 * A write, through whichever client makes it (#1311): `prisma.`, a
 * transaction's `tx.`, a `client.` or `db.` handed in. The receiver is any
 * name; what makes it a write of a model is the middle segment, which must be
 * one the schema declares, so `seen.entries.delete(` on a map is not one.
 */
const WRITE_VERBS =
  /\b\w+\.(\w+)\.(create|createMany|createManyAndReturn|update|updateMany|delete|deleteMany|upsert)\(/;

/**
 * The call graph of src, keyed on functions (#1309, `call-graph.ts`): a free
 * call resolved through its module's declarations and imports, a member call
 * no edge.
 */
const GRAPH = callGraph(
  sourceFiles().map((file) => {
    const rel = file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file;
    return { rel, source: readSourceWithoutComments(rel) };
  }),
);
const SITES = GRAPH.sites;
const CALLEES = GRAPH.callees;

/**
 * `module::fn` → the models that function writes / destroys directly, in
 * whichever layer it sits (#1311): a service that writes through `tx` is a
 * writer as a repository is.
 */
function directWrites(verbs: RegExp): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const site of SITES) {
    const models = new Set<string>();
    for (const m of site.source.matchAll(new RegExp(verbs.source, "g"))) {
      const model = m[1]![0]!.toUpperCase() + m[1]!.slice(1);
      if (SCHEMA_MODELS.has(model)) models.add(model);
    }
    if (models.size) out.set(site.node, models);
  }
  return out;
}

const WRITERS = directWrites(WRITE_VERBS);

/**
 * Which models a service function writes: the repository functions it calls,
 * resolved through its imports by the graph above, so two exported functions
 * sharing a name (`createForm` in both the form and the spec repositories)
 * are told apart.
 */
function modelsTouched(site: Site, table: Map<string, Set<string>>): Set<string> {
  // Its own writes, then those of the functions it calls. A repository
  // function's writes are its helpers' too, however deep: `publishEntry`
  // writes nothing itself and `writeEntryTracked`, which it calls, does.
  // Read one call deep, a publish wrote no Entry and owed no cache (#1311).
  const models = new Set<string>(table.get(site.node) ?? []);
  for (const callee of CALLEES.get(site.node) ?? []) {
    for (const model of throughRepositories(callee, table)) models.add(model);
  }
  return models;
}

const IN_REPOSITORIES = new Map(
  SITES.map((site) => [site.node, inLayer(site.rel, "repositories")]),
);

/** What `node` writes, and what the repository functions it calls write, to any depth. */
function throughRepositories(
  node: string,
  table: Map<string, Set<string>>,
  seen = new Set<string>(),
): Set<string> {
  const models = new Set<string>(table.get(node) ?? []);
  if (!IN_REPOSITORIES.get(node) || seen.has(node)) return models;
  seen.add(node);
  for (const callee of CALLEES.get(node) ?? []) {
    if (!IN_REPOSITORIES.get(callee)) continue;
    for (const model of throughRepositories(callee, table, seen)) models.add(model);
  }
  return models;
}

const BUST_CALL = /\b(bust[A-Z]\w*|markStale)\s*\(/;

const REACH = new Map(
  Object.entries(CACHES)
    .filter(([, cache]) => cache.bust !== null)
    .map(([file, cache]) => [file, reachersOf(GRAPH, `src/lib/cache/${file}::${cache.bust!}`)]),
);

/**
 * How many functions a bust may be reached by before its reach is a bridge,
 * not a call chain (#1308). A helper that borrowed a famous name (`notify`)
 * once joined hundreds of callers to four busts, each then "reached" by about
 * 2 950 functions, and #935's own regression passed. Since #1309 the real
 * chains here are 6 to 105 long.
 */
const MAX_REACH = 400;

const cachesEmbedding = (models: Set<string>) =>
  Object.entries(CACHES).filter(([, cache]) => cache.embeds.some((m) => models.has(m)));

const bustsCache = (site: Site, file: string) => REACH.get(file)?.has(site.node) ?? false;

const CALLERS = GRAPH.callers;
const SITE_OF = new Map(SITES.map((site) => [site.node, site]));

/**
 * Whether a write in `site` is followed by a bust on every way into it
 * (#1311). The function busts by itself (a bust call in its text, or the bust
 * of a cache in `touched` reached through its calls); or it is a helper, and
 * every function that calls it is covered in turn. A helper handed a
 * transaction's client cannot bust inside the transaction: the bust belongs
 * after the commit, in the function that opened it, and that is where it is
 * looked for. A function nothing in `src/` calls by name (an entry point, a
 * callback) has nobody to carry it, and must bust itself or say why not.
 */
function bustedOnEveryPath(
  site: Site,
  touched: readonly string[],
  seen = new Set<string>(),
): boolean {
  if (BUST_CALL.test(site.source)) return true;
  if (touched.some((file) => bustsCache(site, file))) return true;
  if (seen.has(site.node)) return false;
  seen.add(site.node);
  const callers = [...(CALLERS.get(site.node) ?? [])]
    .map((node) => SITE_OF.get(node))
    .filter((caller): caller is Site => caller !== undefined && caller.node !== site.node);
  return callers.length > 0 && callers.every((caller) => bustedOnEveryPath(caller, touched, seen));
}

// --- the rules -------------------------------------------------------------

describe("what a write invalidates (#935, #958)", () => {
  it("reaches each bust through call chains, not through a name two functions share (#1308, #1309)", () => {
    const sizes = Object.fromEntries([...REACH].map(([file, set]) => [file, set.size]));
    const bridged = Object.keys(sizes).filter((file) => sizes[file]! > MAX_REACH);
    expect(
      bridged,
      `a bust reached by more than ${MAX_REACH} functions is bridged by a shared name: ${JSON.stringify(sizes)}`,
    ).toEqual([]);
    // The floor beside the ceiling: a graph that resolved no call at all would
    // pass the ceiling for every bust and fail Rule B for the wrong reason.
    const unreached = Object.keys(sizes).filter((file) => sizes[file]! < 2);
    expect(unreached, `a bust no function reaches: ${JSON.stringify(sizes)}`).toEqual([]);
  });

  it("every cache module has a row, and every row a module", () => {
    const onDisk = readdirSync(CACHE_DIR)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .sort();
    expect(onDisk.length, "the cache directory read as empty").toBeGreaterThan(10);
    expect(
      onDisk,
      "a cache module ships with no row here. Say what its value embeds and how it is busted — " +
        "or that it is TTL-only, with the reason.",
    ).toEqual(Object.keys(CACHES).sort());
  });

  it("every embedded model is a model the schema declares", () => {
    // The judgement half is the only hand-written input, so it is checked
    // against something: a row naming `SpecForm` when the model was renamed
    // would silently stop matching any write and the rules would go quiet.
    const unknown = Object.entries(CACHES).flatMap(([file, cache]) =>
      cache.embeds.filter((model) => !SCHEMA_MODELS.has(model)).map((m) => `${file} → ${m}`),
    );
    expect(unknown, "a cache row names a model `prisma/schema/` does not declare").toEqual([]);
  });

  it("every declared bust exists in its module", () => {
    for (const [file, cache] of Object.entries(CACHES)) {
      if (cache.bust === null) continue;
      const source = readFileSync(join(CACHE_DIR, file), "utf8");
      expect
        .soft(source, `${file} declares ${cache.bust} and does not export it`)
        .toContain(`export async function ${cache.bust}`);
    }
  });

  it("🔴 sees a write whichever client makes it and whichever layer it sits in (#1311)", () => {
    // A transaction's client, in a service: the shape the scan could not see.
    expect(WRITERS.get("src/services/seo/entry-redirect.service.ts::recordPathMoves")).toEqual(
      new Set(["Redirect"]),
    );
    // `prisma.`, in a service and not in a repository.
    expect(
      WRITERS.get("src/services/content/entry-translation.service.ts::unlinkTranslation"),
    ).toEqual(new Set(["Entry"]));
    // And never a method of the same outline on something that is not a model.
    const written = new Set([...WRITERS.values()].flatMap((models) => [...models]));
    expect([...written].filter((model) => !SCHEMA_MODELS.has(model))).toEqual([]);
    const embedded = new Set(Object.values(CACHES).flatMap((cache) => cache.embeds));
    const services = SITES.filter(
      (site) =>
        inLayer(site.rel, "services") &&
        [...(WRITERS.get(site.node) ?? [])].some((model) => embedded.has(model)),
    );
    // Before #1311 no service function was a writer at all: the table held repositories only.
    expect(services.length).toBeGreaterThan(40);
  });

  it("🔴 RULE A — a write that touches a cached entity busts something, or says why not", () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const site of SITES) {
      if (!inLayer(site.rel, "services")) continue;
      const models = modelsTouched(site, WRITERS);
      const touched = cachesEmbedding(models);
      if (touched.length === 0) continue;
      checked += 1;
      if (
        bustedOnEveryPath(
          site,
          touched.map(([file]) => file),
        )
      ) {
        continue;
      }
      const key = `${site.rel}::${site.name}`;
      if (key in SILENT_WRITES) continue;
      offenders.push(
        `${key} — writes ${[...models].join(", ")} → ${touched.map(([c]) => c).join(", ")}`,
      );
    }
    expect(checked, "no write of a cached entity was found at all").toBeGreaterThan(10);
    expect(
      offenders,
      "a write touches a model a cache embeds and busts nothing. Bust it, or add a row to " +
        "SILENT_WRITES saying why the cached value is unaffected:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 RULE B — a write that busts one cache busts every cache it invalidates", () => {
    // The shape Rule A is blind to by construction, and #935 exactly: a
    // function that busts SOMETHING passes any rule that asks "does this write
    // bust". `deleteMedia` dropped the composed pages and left the menu.
    const offenders: string[] = [];
    let checked = 0;
    for (const site of SITES) {
      if (!inLayer(site.rel, "services")) continue;
      if (!BUST_CALL.test(site.source)) continue;
      // Every write, not only a destroy (decided at #1311). A row that is
      // edited goes stale in a cache as a deleted one does, and the facets
      // cache is owed by entry writes that never delete: read over destroys
      // alone, no site that owes it was ever checked.
      const destroyed = modelsTouched(site, WRITERS);
      const owed = cachesEmbedding(destroyed);
      if (owed.length === 0) continue;
      checked += 1;
      const missing = owed.filter(([file]) => !bustsCache(site, file)).map(([file]) => file);
      const key = `${site.rel}::${site.name}`;
      if (missing.length === 0 || key in PARTIAL_BUSTS) continue;
      offenders.push(
        `${key} — writes ${[...destroyed].join(", ")} → never busts ${missing.join(", ")}`,
      );
    }
    expect(checked, "no write with a bust was found at all").toBeGreaterThan(20);
    expect(
      offenders,
      "a write changes a row a second cache embeds and never drops that cache (#935's shape). " +
        "Bust it, or add a PARTIAL_BUSTS row with the reason:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 RULE C — inside a module that busts the page cache, every write busts it", () => {
    // The shape a model-join cannot see, because the page cache declares no
    // models: it is keyed by what its assembler READ. #958 is this rule, and so
    // were four more nobody had reported.
    const offenders: string[] = [];
    let checked = 0;
    const byFile = new Map<string, Site[]>();
    for (const site of SITES) {
      if (!inLayer(site.rel, "services")) continue;
      (byFile.get(site.rel) ?? byFile.set(site.rel, []).get(site.rel)!).push(site);
    }
    const population = new Set<string>();
    for (const [rel, blocks] of byFile) {
      if (!blocks.some((b) => PAGE_BUST.test(b.source))) continue;
      population.add(rel);
      // Delegation counts: a function whose whole job is to call the one that
      // busts is covered by it. Fixpoint, because the chain can be two deep.
      // Read on the call graph (#1309), so `.remove(` on a set is not a call to
      // the module's `remove`, nor `.update(` a repository write.
      const covered = new Set(blocks.filter((b) => PAGE_BUST.test(b.source)).map((b) => b.node));
      for (let changed = true; changed;) {
        changed = false;
        for (const b of blocks) {
          if (covered.has(b.node)) continue;
          if ([...(CALLEES.get(b.node) ?? [])].some((callee) => covered.has(callee))) {
            covered.add(b.node);
            changed = true;
          }
        }
      }
      for (const block of blocks) {
        if (covered.has(block.node) || !/^[a-z]/.test(block.name)) continue;
        if (![...(CALLEES.get(block.node) ?? [])].some((callee) => WRITERS.has(callee))) continue;
        checked += 1;
        const key = `${rel}::${block.name}`;
        if (key in SILENT_OF_PAGE) continue;
        offenders.push(key);
      }
    }
    expect(checked, "no silent write was examined at all").toBeGreaterThan(5);
    // The kernel's writers are in it: they bust the kernel's inputs through the
    // index rather than through content (#1319), and a name this rule does not
    // know would take both files out of it with nothing failing.
    const unseen = [
      "src/services/media/media.service.ts",
      "src/services/settings/settings.service.ts",
    ].filter((writer) => !population.has(writer));
    expect(unseen, "these bust the page cache, and this rule does not see them").toEqual([]);
    expect(
      offenders,
      "a module busts the composed-page cache somewhere and this write does not. Bust it, or " +
        "add a SILENT_OF_PAGE row saying what the page does not carry:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("no exemption row is stale", () => {
    // A row that no longer names a site is worse than no row: it reads as a
    // reviewed exemption for something that has moved.
    const names = new Set(SITES.map((site) => `${site.rel}::${site.name}`));
    const stale = [
      ...Object.keys(SILENT_WRITES),
      ...Object.keys(PARTIAL_BUSTS),
      ...Object.keys(SILENT_OF_PAGE),
    ].filter((key) => !names.has(key));
    expect(stale, "an exemption names a function that no longer exists").toEqual([]);
  });
});
