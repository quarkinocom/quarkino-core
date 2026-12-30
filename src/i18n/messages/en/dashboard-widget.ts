/** English catalogue: the dashboard's widget titles, descriptions and headings (#20 D14). */
export const enDashboardWidget: Readonly<Record<string, string>> = {
  "dashboard_widget.delta.previous_period": "vs previous {days}d",
  "dashboard_widget.system_readiness.check.database": "Database",
  "dashboard_widget.system_readiness.check.redis": "Redis",
  "dashboard_widget.i18n_coverage.title": "Translation coverage",
  "dashboard_widget.i18n_coverage.description":
    "Per-locale completeness across translatable content and reference data.",
  "dashboard_widget.security_failed_logins.title": "Failed logins",
  "dashboard_widget.security_failed_logins.description":
    "Failed sign-in attempts over the range, with a per-day trend and delta.",
  "dashboard_widget.security_lockouts.title": "Account lockouts",
  "dashboard_widget.security_lockouts.description":
    "Soft account lockouts triggered over the selected range.",
  "dashboard_widget.system_readiness.title": "System readiness",
  "dashboard_widget.system_readiness.description":
    "Live database + Redis health (the M9 readiness probe).",
  "dashboard_widget.system_notification_failures.title": "Notification failures",
  "dashboard_widget.system_notification_failures.description":
    "Failed (dead-letter) deliveries over the range.",
  "dashboard_widget.system_model_spend.title": "Model spend this month",
  "dashboard_widget.system_model_spend.description":
    "What this instance has spent with its external model provider so far this calendar month.",
  "dashboard_widget.kernel_realtime.title": "Live connections",
  "dashboard_widget.kernel_realtime.description":
    "Open real-time connections (event streams and sockets) across the instance.",
  "dashboard_widget.activity_audit_feed.title": "Recent activity",
  "dashboard_widget.activity_audit_feed.description":
    "The most recent admin actions from the audit log.",
  "dashboard_widget.users_signups.title": "New signups",
  "dashboard_widget.users_signups.description":
    "New customers over the selected range, with a per-day trend and delta.",
  "dashboard_widget.users_count.title": "User count",
  "dashboard_widget.users_count.description":
    "A single user count you can scope to admins, customers, or everyone.",
  "dashboard_widget.users_count.option.role.label": "Accounts",
  "dashboard_widget.users_count.option.role.description": "Which accounts to count.",
  "dashboard_widget.users_count.option.role.value.admin": "Administrators",
  "dashboard_widget.users_count.option.role.value.customer": "Customers",
  "dashboard_widget.users_count.option.role.value.all": "Everyone",
  "dashboard_widget.users_totals.title": "Users at a glance",
  "dashboard_widget.users_totals.description": "Total, active, and admin account counts.",
  "dashboard_widget.users_recent_signups.title": "Recent signups",
  "dashboard_widget.users_recent_signups.description": "The newest customer accounts.",
  "dashboard_widget.security_recent_logins.title": "Recent logins",
  "dashboard_widget.security_recent_logins.description":
    "The most recent sign-in attempts across accounts, with IP, device, and outcome.",
  "dashboard_widget.security_my_account.title": "My account security",
  "dashboard_widget.security_my_account.description": "Your last login, IP, and active sessions.",
  "dashboard_widget.users_totals.item.total": "Total",
  "dashboard_widget.users_totals.item.active": "Active",
  "dashboard_widget.users_totals.item.admins": "Admins",
  "dashboard_widget.category.users": "Users",
  "dashboard_widget.category.security": "Security",
  "dashboard_widget.category.sales": "Sales",
  "dashboard_widget.category.leads": "Leads",
  "dashboard_widget.category.content": "Content",
  "dashboard_widget.category.system": "System",
  "dashboard_widget.category.activity": "Activity",
  "dashboard_widget.category.media": "Media",
  "dashboard_widget.category.coupons": "Coupons",
  "dashboard_widget.category.newsletter": "Newsletter",
  "dashboard_widget.category.taxonomy": "Taxonomy",
  "dashboard_widget.category.shipping": "Shipping",
  "dashboard_widget.category.specs": "Specifications",
  "dashboard_widget.category.cases": "Cases",
  "dashboard_widget.category.ugc": "Comments and reviews",
};
