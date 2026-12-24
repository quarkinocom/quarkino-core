import { QueueName } from "../../lib/queue/queue-names.js";
import {
  CONTENT_ENGAGEMENT_INTERVAL_MS,
  CONTENT_SCHEDULE_INTERVAL_MS,
  RELATED_ENTRIES_INTERVAL_MS,
} from "../../config/constants.js";
import {
  scheduleContentEngagementSweep,
  scheduleContentSweep,
  scheduleRelatedEntries,
} from "../../lib/queue/queues.js";
import { startContentScheduleWorker } from "../../lib/queue/workers/content-schedule.worker.js";
import { startContentEngagementWorker } from "../../lib/queue/workers/content-engagement.worker.js";
import { startLinkCheckWorker } from "../../lib/queue/workers/link-check.worker.js";
import { startRelatedEntriesWorker } from "../../lib/queue/workers/related-entries.worker.js";
import { startContentTranslationWorker } from "../../lib/queue/workers/content-translation.worker.js";
import { SITEMAP_ROUTE_PREFIX } from "../../services/seo/sitemap/paths.js";
import savedSearchRoutes from "../../routes/account/saved-searches.routes.js";
import meOnboardingRoutes from "../../routes/content/me-onboarding.routes.js";
import contentRoutes from "../../routes/content/content.routes.js";
import albumRoutes from "../../routes/content/album.routes.js";
import searchRoutes from "../../routes/search/search.routes.js";
import menuRoutes from "../../routes/menu/menus.routes.js";
import taxonomyRoutes from "../../routes/taxonomy/taxonomies.routes.js";
import publicCollectionRoutes from "../../routes/public/collections.routes.js";
import seoRoutes from "../../routes/seo/seo.routes.js";
import sitemapDocumentRoutes from "../../routes/seo/sitemap-documents.routes.js";
import shortLinkRoutes from "../../routes/seo/short-link.routes.js";
import adminContentFieldRoutes from "../../routes/admin/content-fields.routes.js";
import adminContentTypeRoutes from "../../routes/admin/content-types.routes.js";
import adminContentEntryRoutes from "../../routes/admin/content-entries.routes.js";
import adminContentEntryBlockRoutes from "../../routes/admin/content-entry-blocks.routes.js";
import adminContentEntryLayoutRoutes from "../../routes/admin/content-entry-layout.routes.js";
import adminLayoutTemplateRoutes from "../../routes/admin/layout-templates.routes.js";
import adminCollectionRoutes from "../../routes/admin/collections.routes.js";
import adminAssistRoutes from "../../routes/admin/assist.routes.js";
import adminAutomationProviderRoutes from "../../routes/admin/automation-providers.routes.js";
import adminMenuRoutes from "../../routes/admin/menus.routes.js";
import adminTaxonomyRoutes from "../../routes/admin/taxonomies.routes.js";
import adminTermRoutes from "../../routes/admin/terms.routes.js";
import adminSpecRoutes from "../../routes/admin/spec-forms.routes.js";
import adminLinkRoutes from "../../routes/admin/links.routes.js";
import adminBulkTranslateRoutes from "../../routes/admin/bulk-translate.routes.js";
import adminTranslationReviewRoutes from "../../routes/admin/translation-review.routes.js";
import adminTranslationMemoryRoutes from "../../routes/admin/translation-memory.routes.js";
import adminGlossaryRoutes from "../../routes/admin/glossary.routes.js";
import adminFieldSetRoutes from "../../routes/admin/field-sets.routes.js";
import adminContentFieldMetadataRoutes from "../../routes/admin/content-field-metadata.routes.js";
import type { FastifyInstance } from "fastify";
import { startRedirectHitFlusher } from "../../services/seo/redirect-resolver.js";
import { startShortLinkClickFlusher } from "../../services/seo/short-link-resolver.js";
import { defineModule } from "../define.js";
import { CONTENT_UNIT } from "./unit.js";

/**
 * M47 T47.1d — redirect hits and short-link clicks accumulate in memory and are
 * written in batches, so a popular moved page does not put a row lock behind
 * every visit. The flushers live in the API rather than the worker because the
 * buffers are this process's own, and the last flush happens on close so an
 * orderly shutdown loses nothing. Kept per app: the suite builds several in one
 * process. Content's since M70 T70.4 (they were two lines in `buildApp`).
 */
const stopFlushers = new WeakMap<FastifyInstance, Array<() => Promise<void>>>();

/**
 * The `content` module (M70 T70.2, D70.1). Not the `content` FEATURE, which is
 * the kernel's: entries are the kernel's data model, and this module owns the
 * engine's routes and jobs (D-002 decision 3 — do not rename either).
 */
export const contentModule = defineModule({
  ...CONTENT_UNIT,
  routes: [
    // M66 T66.4 (#433). Under /me because it is the visitor's own, beside their
    // addresses and downloads rather than under /content — what is saved is a
    // person's question, not a piece of content.
    { scope: "me", prefix: "/me/saved-searches", plugin: savedSearchRoutes },
    // The first-run tour (M62b T62.7), whose steps are content (M76 T76.2). On
    // `/me` because a customer meets it too: an onboarding surface only
    // operators can reach is not onboarding.
    { scope: "me", prefix: "/me", plugin: meOnboardingRoutes },
    { scope: "public", prefix: "/content", plugin: contentRoutes },
    // M18 gated album downloads
    { scope: "public", prefix: "/content", feature: "albums", plugin: albumRoutes },
    { scope: "public", prefix: "/search", feature: "search", plugin: searchRoutes },
    { scope: "public", prefix: "/menus", feature: "menus", plugin: menuRoutes },
    { scope: "public", prefix: "/taxonomies", plugin: taxonomyRoutes },
    // M52 T52.6 — curated editorial rails. Distinct from `/catalog/collections`,
    // which is the product grouping; this one holds entries, terms and people.
    { scope: "public", prefix: "/collections", plugin: publicCollectionRoutes },
    { scope: "public", prefix: "/seo", plugin: seoRoutes },
    // M47 T47.4b/T47.4c — the sitemap DOCUMENTS, served from materialised
    // shards. `/seo/sitemap` above stays as the data endpoint the storefront
    // already reads; both now come from the same contributor registry.
    { scope: "public", prefix: SITEMAP_ROUTE_PREFIX, plugin: sitemapDocumentRoutes },
    // M47 T47.2b — following a short link. A real route rather than the 404
    // seam the redirects use: a short path is something we PUBLISH and expect
    // traffic on, so the router should match it rather than find it after
    // everything else has failed to.
    { scope: "public", prefix: "/s", plugin: shortLinkRoutes },
    { scope: "admin", prefix: "/content-fields", plugin: adminContentFieldRoutes },
    { scope: "admin", prefix: "/content-types", plugin: adminContentTypeRoutes },
    { scope: "admin", prefix: "/entries", plugin: adminContentEntryRoutes },
    { scope: "admin", prefix: "/entries", plugin: adminContentEntryBlockRoutes },
    { scope: "admin", prefix: "/entries", plugin: adminContentEntryLayoutRoutes },
    { scope: "admin", prefix: "/layout-templates", plugin: adminLayoutTemplateRoutes },
    // Curated, ordered sets an editor assembles by hand (M52 T52.3). Beside the
    // layout templates because both answer "what does this surface show", one by
    // shape and the other by contents.
    { scope: "admin", prefix: "/collections", plugin: adminCollectionRoutes },
    // The back-office assist actions (M45 T45.3). A closed set: list, run, accept.
    { scope: "admin", prefix: "/assist", plugin: adminAssistRoutes },
    // Configuring the model vendors translation and assist call, and what their answers
    // cost (F-226, F-261).
    { scope: "admin", prefix: "/automation", plugin: adminAutomationProviderRoutes },
    { scope: "admin", prefix: "/menus", feature: "menus", plugin: adminMenuRoutes },
    { scope: "admin", prefix: "/taxonomies", plugin: adminTaxonomyRoutes },
    { scope: "admin", prefix: "/terms", plugin: adminTermRoutes },
    { scope: "admin", prefix: "/spec-forms", feature: "specs", plugin: adminSpecRoutes },
    // Where URLs go and which ones are broken (M47) — the not-found queue,
    // redirects and short links, which are one operator's job rather than three.
    { scope: "admin", prefix: "/links", plugin: adminLinkRoutes },
    // Machine translation of entries, content's since M76 T76.2 (#1288): the
    // kernel mounted them under its translation surface, and they translate
    // nothing but entries. Bulk translation (M61 T61.6) — estimate before
    // spend, one run over many jobs.
    { scope: "admin", prefix: "/i18n/bulk-translate", plugin: adminBulkTranslateRoutes },
    // Translation review (M61 T61.7) — the queue, the sheet, and the two verbs.
    { scope: "admin", prefix: "/i18n/review", plugin: adminTranslationReviewRoutes },
    // The translation memory's reads (M61 T61.1) and the glossary (M61 T61.2):
    // what machine translation of entries serves from and must preserve, and
    // nothing else reads either. Each its own plugin and tag, so the bundle map
    // claims them apart.
    { scope: "admin", prefix: "/i18n/translation-memory", plugin: adminTranslationMemoryRoutes },
    { scope: "admin", prefix: "/i18n/glossary", plugin: adminGlossaryRoutes },
    // Named, reusable shapes (M58 T58.4), content's since M76 T76.2 (#1288): a
    // set is re-applied to the content fields and spec keys that name it, and
    // refused where entries hold values. The sets themselves stay the kernel's,
    // since an attachment group can bind one.
    { scope: "admin", prefix: "/field-sets", plugin: adminFieldSetRoutes },
    // What a content type's fields and a spec form's keys are (M35 T35.3a),
    // beside the kernel's surfaces at the same prefix (M76 T76.2, #1288). Not
    // gated on `specs`, as it was not when the kernel served it.
    { scope: "admin", prefix: "/field-metadata", plugin: adminContentFieldMetadataRoutes },
  ],
  workers: [
    { queue: QueueName.ContentSchedule, start: startContentScheduleWorker },
    { queue: QueueName.ContentEngagement, start: startContentEngagementWorker },
    { queue: QueueName.LinkCheck, start: startLinkCheckWorker },
    { queue: QueueName.RelatedEntries, start: startRelatedEntriesWorker },
    // The kernel's until M76 T76.2 (#1288): only content's translation jobs,
    // single and bulk, queue it now.
    { queue: QueueName.ContentTranslation, start: startContentTranslationWorker },
  ],
  lifecycle: {
    onReady(app) {
      stopFlushers.set(app, [startRedirectHitFlusher(), startShortLinkClickFlusher()]);
    },
    async onClose(app) {
      for (const stop of stopFlushers.get(app) ?? []) await stop();
      stopFlushers.delete(app);
    },
  },
  schedules: [
    {
      key: "content-schedule",
      queue: QueueName.ContentSchedule,
      install: () => scheduleContentSweep(CONTENT_SCHEDULE_INTERVAL_MS),
      alwaysRuns: "entries publish and unpublish on their dates, and content is core.",
    },
    // M66 T66.3 — daily. The input is what readers have SAVED, which moves on the
    // scale of days; a faster cadence would rewrite the same table with the same
    // rows. Slower would be defensible too — this is the one number here where an
    // hour and a week are both reasonable, and daily is the ordinary answer.
    {
      key: "related-entries",
      queue: QueueName.RelatedEntries,
      install: () => scheduleRelatedEntries(RELATED_ENTRIES_INTERVAL_MS),
      alwaysRuns: "it recomputes related entries, and content is core.",
    },
    {
      key: "content-engagement",
      queue: QueueName.ContentEngagement,
      install: () => scheduleContentEngagementSweep(CONTENT_ENGAGEMENT_INTERVAL_MS),
      alwaysRuns:
        "it folds visits into daily counts and rotates the visitor salt; content is core.",
    },
  ],
});
