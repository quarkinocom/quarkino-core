import { settingsSearchProvider } from "../../services/admin-search/settings.search.js";
import type { Contributions } from "../contributions.js";
import { accountBulkActions } from "../../services/admin-bulk/users.bulk.js";
import { labelBulkActionsOn } from "../../services/admin-bulk/labels.bulk.js";
import { mediaBulkActions } from "../../services/admin-bulk/media.bulk.js";
import { kernelNavGroups, kernelNavItems } from "../../services/admin-nav/nav-items.js";
import { mediaSearchProvider } from "../../services/admin-search/media.search.js";
import { usersSearchProvider } from "../../services/admin-search/users.search.js";
import { i18nWidgets } from "../../services/dashboard/widgets/i18n.widgets.js";
import { securityWidgets } from "../../services/dashboard/widgets/security.widgets.js";
import { systemWidgets } from "../../services/dashboard/widgets/system.widgets.js";
import { usersWidgets } from "../../services/dashboard/widgets/users.widgets.js";
import { auditLogsExport } from "../../services/export/definitions/audit-logs.export.js";
import { divisionsExport } from "../../services/export/definitions/divisions.export.js";
import { peopleExport } from "../../services/export/definitions/people.export.js";
import { divisionsImport } from "../../services/import/definitions/divisions.import.js";
import { notificationReports } from "../../services/reports/definitions/notification.reports.js";
import { KERNEL_WIDGET_CATEGORIES } from "../../services/dashboard/widgets/categories.js";
import {
  KERNEL_REPORT_CATEGORIES,
  KERNEL_REPORT_DATASETS,
} from "../../services/reports/vocabulary.js";

/**
 * The kernel's part of the back office (M72 T72.2): accounts, media, security,
 * languages, notifications and the instance itself. Present with every module
 * disabled, so nothing here may read a module's data.
 */
export const KERNEL_BACK_OFFICE = {
  navGroups: kernelNavGroups,
  navItems: kernelNavItems,
  adminSearch: [settingsSearchProvider, usersSearchProvider, mediaSearchProvider],
  bulkActions: [...accountBulkActions, ...mediaBulkActions, ...labelBulkActionsOn("users")],
  // M81 T81.19: the headings and the datasets were the kernel's lists, and
  // are contributed as a module's own are, under the names they always had.
  widgetCategories: KERNEL_WIDGET_CATEGORIES,
  dashboardWidgets: [...usersWidgets, ...securityWidgets, ...systemWidgets, ...i18nWidgets],
  reportDatasets: KERNEL_REPORT_DATASETS,
  reportCategories: KERNEL_REPORT_CATEGORIES,
  reports: [...notificationReports],
  exporters: [auditLogsExport, divisionsExport, peopleExport],
  // An operator's own places, from a spreadsheet: the tree is the kernel's.
  importers: [divisionsImport],
} satisfies Contributions;
