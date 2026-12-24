/** English catalogue: the dashboard's widget titles, descriptions and headings (#20 D14). */
export const enCommerceWidgets: Readonly<Record<string, string>> = {
  "commerce_widget.commerce_rules.title": "Commerce rules",
  "commerce_widget.commerce_rules.description":
    "Per shop type: currency, tax behaviour, and misconfiguration warnings.",
  "commerce_widget.commerce_tax_summary.title": "Tax collected",
  "commerce_widget.commerce_tax_summary.description":
    "Net, tax and gross collected over the range, per currency (from order snapshots).",
  "commerce_widget.sales_revenue.title": "Revenue",
  "commerce_widget.sales_revenue.description":
    "Settled revenue over the range (minor units, in the default currency), with a prior-period delta.",
  "commerce_widget.orders_by_status.title": "Orders by status",
  "commerce_widget.orders_by_status.description": "A count of orders in each status.",
  "commerce_widget.sales_timeseries.title": "Revenue trend",
  "commerce_widget.sales_timeseries.description":
    "Settled revenue per day (minor units, in the default currency) over the range.",
  "commerce_widget.orders_recent.title": "Recent orders",
  "commerce_widget.orders_recent.description": "The most recent orders.",
};
