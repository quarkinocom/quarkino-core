import type { Contributions } from "../contributions.js";
import { entriesBulkActions } from "../../services/admin-bulk/entries.bulk.js";
import { labelBulkActionsOn } from "../../services/admin-bulk/labels.bulk.js";
import { aiProvidersNavItem, contentNavGroup } from "../../services/admin-nav/content.nav.js";
import { entriesSearchProvider } from "../../services/admin-search/entries.search.js";
import { siteFieldsSearchProvider } from "../../services/admin-search/site-fields.search.js";
import { specFormsSearchProvider } from "../../services/admin-search/spec-forms.search.js";
import { taxonomySearchProvider } from "../../services/admin-search/taxonomy.search.js";
import { assistActions } from "../../services/assist/actions.js";
import { contentWidgets } from "../../services/dashboard/widgets/content.widgets.js";
import { entriesExport } from "../../services/export/definitions/entries.export.js";
import { redirectsExport } from "../../services/export/definitions/redirects.export.js";
import { entriesImport } from "../../services/import/definitions/entries.import.js";
import { redirectsImport } from "../../services/import/definitions/redirects.import.js";
import { blockUsageReports } from "../../services/reports/definitions/catalog.reports.js";
import { contentDepthReports } from "../../services/reports/definitions/content-depth.reports.js";
import { linksReports } from "../../services/reports/definitions/links.reports.js";

/**
 * Content's part of the back office (M72 T72.2): entries, taxonomy, specs,
 * links and redirects, and the writing assistant.
 */
export const CONTENT_BACK_OFFICE = {
  navGroups: [contentNavGroup],
  navItems: [aiProvidersNavItem],
  adminSearch: [
    siteFieldsSearchProvider,
    entriesSearchProvider,
    taxonomySearchProvider,
    specFormsSearchProvider,
  ],
  bulkActions: [...entriesBulkActions, ...labelBulkActionsOn("entries")],
  dashboardWidgets: [...contentWidgets],
  reports: [...blockUsageReports, ...contentDepthReports, ...linksReports],
  exporters: [entriesExport, redirectsExport],
  importers: [entriesImport, redirectsImport],
  assistActions: [...assistActions],
} satisfies Contributions;
