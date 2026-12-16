import type { Contributions } from "../contributions.js";
import { caseDocumentsBulkActions } from "../../services/admin-bulk/case-documents.bulk.js";
import { casesBulkActions } from "../../services/admin-bulk/cases.bulk.js";
import { labelBulkActionsOn } from "../../services/admin-bulk/labels.bulk.js";
import { submissionsBulkActions } from "../../services/admin-bulk/submissions.bulk.js";
import { ugcBulkActions } from "../../services/admin-bulk/ugc.bulk.js";
import { engagementNavGroup } from "../../services/admin-nav/engagement.nav.js";
import { casesSearchProvider } from "../../services/admin-search/cases.search.js";
import { submissionsSearchProvider } from "../../services/admin-search/submissions.search.js";
import { ugcSearchProvider } from "../../services/admin-search/ugc.search.js";
import { casesWidgets } from "../../services/dashboard/widgets/cases.widgets.js";
import { leadsWidgets } from "../../services/dashboard/widgets/leads.widgets.js";
import { ugcWidgets } from "../../services/dashboard/widgets/ugc.widgets.js";
import { submissionsExport } from "../../services/export/definitions/submissions.export.js";

/**
 * Engagement's part of the back office (M72 T72.2): form submissions, cases
 * and their documents, and what people post.
 */
export const ENGAGEMENT_BACK_OFFICE = {
  navGroups: [engagementNavGroup],
  adminSearch: [submissionsSearchProvider, casesSearchProvider, ugcSearchProvider],
  bulkActions: [
    ...submissionsBulkActions,
    ...casesBulkActions,
    ...caseDocumentsBulkActions,
    ...ugcBulkActions,
    ...labelBulkActionsOn("cases"),
  ],
  dashboardWidgets: [...leadsWidgets, ...casesWidgets, ...ugcWidgets],
  exporters: [submissionsExport],
} satisfies Contributions;
