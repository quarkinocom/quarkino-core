import { CONTENT_MERGE_STEPS } from "./account-merge.js";
import {
  COLLECTION_CHANGED,
  ENTRY_DELETED,
  ENTRY_PUBLISHED,
  ENTRY_UNPUBLISHED,
  ENTRY_UPDATED,
  MENU_CHANGED,
  TAXONOMY_CHANGED,
  TERM_CHANGED,
} from "./public/events.js";
import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { contentFilters } from "../../services/content/filters/content.filters.js";
import {
  entriesContributor,
  staticRoutesContributor,
  taxonomyContributor,
} from "../../services/seo/sitemap/contributors.js";
import { entryEvents } from "../../services/notifications/events/content.events.js";
import { ENTRY_BEFORE_PUBLISH } from "./public/filter-points.js";
import { ENTRY_AFTER_SAVE, ENTRY_OFFERS_READ, ENTRY_VARIANTS_READ } from "./public/entry-points.js";
import { SEARCH_PROVIDERS, SEARCH_RUN } from "./public/search.js";
import { postgresSearch } from "../../services/search/search.service.js";
import { redirectsAndBrokenLinks } from "../../services/seo/not-found.decorator.js";
import { shortLinkKeysKept } from "../../services/seo/short-link.service.js";
import { sitemapFollowsTheAddress } from "../../services/seo/sitemap/address.js";
import { termAddressesFollowTheSetting } from "../../services/seo/address-rules.js";
import { visitsFollowTheSignIn } from "../../services/content/sign-in.decorator.js";
import { CONTENT_TRANSLATABLES } from "../../services/content/content.translatables.js";
import { CONTENT_RECIPE_DEFS, CONTENT_RECIPE_KINDS } from "../../services/content/recipe-kinds.js";
import { CONTENT_RECIPE_RECORDS } from "../../services/content/recipe-records.js";

/**
 * Content's domain registries (M72 T72.3): what happens to entries, what a
 * content list is filtered by, and what the sitemap lists: content mounts
 * `/seo`. And where a module may refuse a publication (M76 T76.4), answer the
 * search, or wrap the call to its engine (M76 T76.6), and the one kernel call
 * content wraps itself: a changed storefront address rebuilds its sitemap.
 */
export const CONTENT_DOMAIN = {
  notificationEvents: [...entryEvents],
  contentFilters: [...contentFilters],
  sitemap: [staticRoutesContributor, entriesContributor, taxonomyContributor],
  // M72 T72.5: the capabilities menus and taxonomy, which only its routes check.
  // M76 T76.2 (#1288): and the content family, specs and translation review,
  // since every route guarded on them is content's.
  capabilities: capabilitiesNamed([
    "content:manage",
    "content:read",
    "content:author",
    "content:report",
    "specs:manage",
    "translation_review:manage",
    "menus:manage",
    "taxonomy:manage",
  ]),
  filterPoints: [ENTRY_BEFORE_PUBLISH],
  domainEvents: [
    ENTRY_PUBLISHED,
    ENTRY_UNPUBLISHED,
    ENTRY_DELETED,
    ENTRY_UPDATED,
    COLLECTION_CHANGED,
    TAXONOMY_CHANGED,
    TERM_CHANGED,
    MENU_CHANGED,
  ],
  strategySlots: [SEARCH_PROVIDERS],
  strategies: [postgresSearch],
  decoratables: [SEARCH_RUN, ENTRY_AFTER_SAVE, ENTRY_VARIANTS_READ, ENTRY_OFFERS_READ],
  // M76 T76.2: a moved page is redirected, and a broken link collected, where
  // the kernel would answer 404; and (#1319) the stored sitemap is rebuilt when
  // the instance's storefront address changes, which the kernel's settings
  // write no longer names; and a sign-in takes the visitor's earlier reads
  // with it, which the sign-in controller no longer names.
  decorators: [
    redirectsAndBrokenLinks,
    sitemapFollowsTheAddress,
    termAddressesFollowTheSetting,
    visitsFollowTheSignIn,
  ],
  // M76 T76.2: an organisation's short links cascade away with it; their keys
  // stay claimed, so no printed code is left free for the next claimant.
  organizationDeleteSteps: [shortLinkKeysKept],
  // M76 T76.2 (#1318): its types' copy, translatable in the mapping store, and
  // its entries, translated as whole rows.
  translatables: CONTENT_TRANSLATABLES,
  // M81 T81.12: what a merge of two accounts does to the rows of this module
  // that exist once per person.
  accountMergeSteps: CONTENT_MERGE_STEPS,
  // M76 D76.9: a recipe's fields, types, entries, menus, taxonomies and spec
  // sheets; the vocabulary they and their dependants' kinds share; and how a
  // recipe's rows of content's models are taken back, whichever kind wrote them.
  recipeSchemaDefs: CONTENT_RECIPE_DEFS,
  recipeStepKinds: CONTENT_RECIPE_KINDS,
  recipeRecords: CONTENT_RECIPE_RECORDS,
} satisfies Contributions;
