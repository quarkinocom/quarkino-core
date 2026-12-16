import { unitsExport } from "../../services/export/definitions/units.export.js";
import { unitsImport } from "../../services/import/definitions/units.import.js";
import type { Contributions } from "../contributions.js";
import { couponsBulkActions } from "../../services/admin-bulk/coupons.bulk.js";
import { customerGroupBulkActions } from "../../services/admin-bulk/customer-groups.bulk.js";
import { labelBulkActionsOn } from "../../services/admin-bulk/labels.bulk.js";
import { ordersBulkActions } from "../../services/admin-bulk/orders.bulk.js";
import { commerceNavGroup } from "../../services/admin-nav/commerce.nav.js";
import { couponsSearchProvider } from "../../services/admin-search/coupons.search.js";
import { ordersSearchProvider } from "../../services/admin-search/orders.search.js";
import { commerceWidgets } from "../../services/dashboard/widgets/commerce.widgets.js";
import { salesWidgets } from "../../services/dashboard/widgets/sales.widgets.js";
import { customersExport } from "../../services/export/definitions/customers.export.js";
import { orderLinesExport, ordersExport } from "../../services/export/definitions/orders.export.js";
import { pricesExport } from "../../services/export/definitions/prices.export.js";
import { stockMovementsExport } from "../../services/export/definitions/stock-movements.export.js";
import { customersImport } from "../../services/import/definitions/customers.import.js";
import { pricesImport } from "../../services/import/definitions/prices.import.js";
import { stockMovementsImport } from "../../services/import/definitions/stock-movements.import.js";
import { shopCatalogReports } from "../../services/reports/definitions/catalog.reports.js";
import { commerceReports } from "../../services/reports/definitions/commerce.reports.js";
import { marginReports } from "../../services/reports/definitions/margin.reports.js";
import { membershipReports } from "../../services/reports/definitions/membership.reports.js";
import { peopleReports } from "../../services/reports/definitions/people.reports.js";
import { returnsReports } from "../../services/reports/definitions/returns.reports.js";
import { taxReports } from "../../services/reports/definitions/tax.report.js";

/**
 * Commerce's part of the back office (M72 T72.2): orders, coupons, prices,
 * stock and customers. The customer export and the people reports read orders,
 * and a customer group is a commercial segment, so they are commerce's too.
 */
export const COMMERCE_BACK_OFFICE = {
  navGroups: [commerceNavGroup],
  adminSearch: [ordersSearchProvider, couponsSearchProvider],
  bulkActions: [
    ...customerGroupBulkActions,
    ...ordersBulkActions,
    ...couponsBulkActions,
    ...labelBulkActionsOn("orders"),
  ],
  dashboardWidgets: [...salesWidgets, ...commerceWidgets],
  reports: [
    ...taxReports,
    ...commerceReports,
    ...shopCatalogReports,
    ...peopleReports,
    ...returnsReports,
    ...membershipReports,
    ...marginReports,
  ],
  exporters: [
    pricesExport,
    customersExport,
    ordersExport,
    orderLinesExport,
    stockMovementsExport,
    unitsExport,
  ],
  importers: [pricesImport, customersImport, stockMovementsImport, unitsImport],
} satisfies Contributions;
