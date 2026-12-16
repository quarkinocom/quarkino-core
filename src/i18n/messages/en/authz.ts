/** English catalog — the permission matrix labels (M33 T33.2d). */
export const enAuthz: Readonly<Record<string, string>> = {
  // One message for two situations on purpose (T33.4b AC2): telling them apart
  // is what lets a single account enumerate the tenant list.
  "authz.organization_unknown_or_not_a_member":
    "Organization not found, or you are not an active member of it.",
  // #560 — naming somebody else in a list filter. Deliberately says what is
  // missing rather than who was named: an operator who is refused should learn
  // which right they lack, and must not learn whether that account exists.
  "authz.supervision_required": "Filtering by another account requires the supervisory permission.",
  "authz.group.content": "Content",
  "authz.group.engagement": "Engagement",
  "authz.group.commerce": "Commerce",
  "authz.group.people": "People",
  "authz.group.system": "System",
  "authz.group.install": "Install",
  "authz.action.view": "View",
  "authz.action.list": "List",
  "authz.action.search": "Search",
  "authz.action.create": "Create",
  "authz.action.edit": "Edit",
  "authz.action.config": "Configure",
  "authz.action.publish": "Publish",
  "authz.action.trash": "Move to trash",
  "authz.action.restore": "Restore",
  "authz.action.destroy": "Delete permanently",
  "authz.action.process": "Process",
  "authz.action.block": "Block",
  "authz.action.report": "Report",
  "authz.action.export": "Export",
  "authz.action.permit": "Grant rights",
  "authz.resource.content_types": "Content types",
  "authz.resource.media": "Media",
  "authz.resource.menus": "Menus",
  "authz.resource.taxonomy": "Taxonomy",
  "authz.resource.specs": "Specifications",
  "authz.resource.forms": "Forms",
  "authz.resource.submissions": "Submissions",
  "authz.resource.newsletter": "Newsletter",
  "authz.resource.cases": "Cases",
  "authz.resource.ugc": "Community content",
  "authz.resource.orders": "Orders",
  "authz.resource.order_workflow": "Order workflow",
  "authz.resource.shipping": "Shipping",
  "authz.resource.coupons": "Coupons",
  "authz.resource.customer_groups": "Customer groups",
  "authz.resource.currencies": "Currencies",
  "authz.resource.tax": "Tax",
  "authz.resource.payment_methods": "Payment methods",
  "authz.resource.users": "Users",
  "authz.resource.roles": "Roles",
  "authz.resource.impersonation": "Sign in as a user",
  "authz.resource.settings": "Settings",
  "authz.resource.saved_views": "Saved views",
  "authz.resource.security": "Security",
  "authz.resource.notifications": "Notifications",
  "authz.resource.features": "Features",
  "authz.resource.audit": "Audit log",
  "authz.resource.instance": "Instance",
  "authz.resource.locales": "Languages",
  // "Why was I denied?" — the reasons the diagnostic can give (#151, M34).
  "authz.denial.granted": "Allowed.",
  "authz.denial.unknown_permission":
    "No such permission. Check the spelling, or the content type may have been removed.",
  "authz.denial.no_admin_identity": "This account is not an administrator.",
  "authz.denial.account_not_active": "This account is deactivated, blocked, or deleted.",
  "authz.denial.not_a_member": "Not an active member of that organization.",
  "authz.denial.no_roles_in_context": "This account holds no role here, so it is granted nothing.",
  "authz.denial.capability_not_in_organization_role":
    "Held on the instance, but the role held inside this organization does not carry it.",
  "authz.denial.developer_tier_not_reachable_by_wildcard":
    "Only an explicit grant reaches an install-tier permission; a wildcard never does.",
  "authz.denial.no_grant_covers": "None of the roles held grants this permission.",
  "authz.denial.grant_expired":
    "This access was granted with an end date, and that date has passed.",
  "authz.administrators_busy":
    "Another change to the administrators is still in progress. Try again in a moment.",
};
