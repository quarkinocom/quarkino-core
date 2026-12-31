import { allExporters, mayExport } from "../export/registry.js";
import { allImporters, mayImport } from "../import/registry.js";
import { allReports, reportsForGrants } from "../reports/registry.js";
import { failedNotificationsBadge } from "./badges.js";
import { defineNavGroup, defineNavItem } from "./define.js";
import type { NavGroupDefinition, NavItemPlacement } from "./types.js";

/**
 * The kernel's sections of the admin sidebar (M21 T21.1): the overview, people
 * and the system, present with every module disabled. Each item names
 * the permission its screen's first read asks for (#1465 A2), so the menu an
 * admin sees is exactly the surface they may reach, a read-only role's too. `path` values are panel
 * SPA routes, not backend paths.
 *
 * A module's section is its own (`content.nav.ts`, `commerce.nav.ts`,
 * `engagement.nav.ts`), contributed by its manifest with the badges it counts
 * (M76 T76.2): the kernel lists no module's items.
 */
export const kernelNavGroups: NavGroupDefinition[] = [
  defineNavGroup({
    key: "overview",
    label: "Overview",
    labelKey: "nav.group.overview",
    icon: "layout-dashboard",
    order: 10,
    items: [
      {
        key: "overview.dashboard",
        label: "Dashboard",
        labelKey: "nav.item.overview_dashboard",
        icon: "gauge",
        path: "/",
        capability: null,
      },
    ],
  }),

  defineNavGroup({
    key: "people",
    label: "People",
    labelKey: "nav.group.people",
    icon: "users",
    order: 50,
    items: [
      {
        key: "people.users",
        label: "Users",
        labelKey: "nav.item.people_users",
        icon: "users",
        path: "/people/users",
        creates: "POST /admin/users",
        capability: null,
        permission: "users.list",
        instanceOnly: "users.list",
        creatable: true,
        createPermission: "users.create",
      },
      // #222: the acting organisation's own people, in every organisation.
      {
        key: "people.people",
        label: "People",
        labelKey: "nav.item.people_people",
        icon: "users",
        path: "/people/people",
        capability: null,
        permission: "users.list",
      },
      {
        key: "people.roles",
        label: "Roles",
        labelKey: "nav.item.people_roles",
        icon: "shield-check",
        path: "/people/roles",
        creates: "POST /admin/roles",
        capability: null,
        permission: "roles.list",
        creatable: true,
        createPermission: "roles.create",
        order: 20,
      },
      {
        key: "people.organizations",
        label: "Organisations",
        labelKey: "nav.item.people_organizations",
        icon: "building",
        path: "/people/organizations",
        creates: "POST /admin/organizations",
        changes: "PATCH /admin/organizations/{id}",
        capability: null,
        permission: "organizations.list",
        creatable: true,
        createPermission: "organizations.create",
        order: 30,
      },
      {
        key: "people.profile_fields",
        label: "Profile fields",
        labelKey: "nav.item.people_profile_fields",
        icon: "id-card",
        path: "/people/profile-fields",
        changes: "POST /admin/profile-fields",
        capability: null,
        permission: "profile_fields.list",
        order: 40,
      },
    ],
  }),

  defineNavGroup({
    key: "data",
    label: "Data",
    labelKey: "nav.group.data",
    icon: "database",
    order: 55,
    items: [
      {
        key: "data.reports",
        label: "Reports",
        labelKey: "nav.item.data_reports",
        icon: "bar-chart",
        path: "/data/reports",
        capability: null,
        visibleTo: ({ grants }) => reportsForGrants(allReports(), grants).length > 0,
        order: 10,
      },
      {
        key: "data.exports",
        label: "Exports",
        labelKey: "nav.item.data_exports",
        icon: "download",
        path: "/data/exports",
        capability: null,
        visibleTo: (access) => allExporters().some((each) => mayExport(access, each)),
        order: 20,
      },
      {
        key: "data.imports",
        label: "Imports",
        labelKey: "nav.item.data_imports",
        icon: "upload",
        path: "/data/imports",
        capability: null,
        visibleTo: (access) => allImporters().some((each) => mayImport(access, each)),
        order: 30,
      },
      {
        key: "data.export_destinations",
        label: "Export destinations",
        labelKey: "nav.item.data_export_destinations",
        icon: "cloud",
        path: "/data/export-destinations",
        changes: "POST /admin/export-destinations",
        capability: null,
        permission: "export_destinations.list",
        order: 40,
      },
    ],
  }),

  defineNavGroup({
    key: "system",
    label: "System",
    labelKey: "nav.group.system",
    icon: "settings",
    order: 60,
    items: [
      {
        key: "system.settings",
        label: "Settings",
        labelKey: "nav.item.system_settings",
        icon: "settings",
        path: "/system/settings",
        changes: "PATCH /admin/settings/{key}",
        capability: null,
        permission: "settings.list",
        order: 10,
      },
      {
        key: "system.notifications",
        label: "Notifications",
        labelKey: "nav.item.system_notifications",
        icon: "bell",
        path: "/system/notifications",
        changes: "PATCH /admin/notifications/events/{key}",
        capability: null,
        permission: "notifications.list",
        badge: failedNotificationsBadge,
        order: 20,
      },
      {
        key: "system.security",
        label: "Security",
        labelKey: "nav.item.system_security",
        icon: "shield",
        path: "/system/security",
        capability: null,
        permission: "security.list",
        instanceOnly: "security.list",
        order: 30,
      },
      {
        key: "system.documents",
        label: "Documents",
        labelKey: "nav.item.system_documents",
        icon: "file-check",
        path: "/system/documents",
        changes: "POST /admin/documents",
        capability: null,
        permission: "terms_documents.list",
        order: 35,
      },
      {
        key: "system.audit",
        label: "Audit log",
        labelKey: "nav.item.system_audit",
        icon: "history",
        path: "/system/audit",
        capability: null,
        permission: "audit.list",
        order: 40,
      },
      {
        key: "system.features",
        label: "Features",
        labelKey: "nav.item.system_features",
        icon: "toggle",
        path: "/system/features",
        changes: "PATCH /admin/features/{key}",
        capability: null,
        permission: "features.list",
        order: 12,
      },
      {
        key: "system.currencies",
        label: "Currencies",
        labelKey: "nav.item.system_currencies",
        icon: "coins",
        path: "/system/currencies",
        changes: "POST /admin/currencies",
        capability: null,
        permission: "currencies.list",
        order: 14,
      },
      // The model vendors translation, suggestions and image descriptions work through.
      {
        key: "system.assistant",
        label: "AI providers",
        labelKey: "nav.item.system_assistant",
        icon: "sparkles",
        path: "/system/assistant",
        changes: "POST /admin/automation/providers",
        capability: null,
        permission: "settings.list",
        instanceOnly: "settings.list",
        order: 15,
      },
      {
        key: "system.divisions",
        label: "Countries and provinces",
        labelKey: "nav.item.system_divisions",
        icon: "map",
        path: "/system/divisions",
        changes: "POST /admin/divisions",
        capability: null,
        permission: "divisions.list",
        order: 16,
      },
      {
        key: "system.upload_policies",
        label: "Upload policies",
        labelKey: "nav.item.system_upload_policies",
        icon: "upload",
        path: "/system/upload-policies",
        changes: "POST /admin/upload-policies",
        capability: null,
        permission: "media.list",
        order: 18,
      },
      // #158: where files are stored, the panel's locations and their migration.
      {
        key: "system.storage",
        label: "Storage",
        labelKey: "nav.item.system_storage",
        icon: "database",
        path: "/system/storage",
        instanceOnly: "storage.view",
        capability: null,
        permission: "storage.view",
        order: 19,
      },
      {
        key: "system.service_clients",
        label: "Service clients",
        labelKey: "nav.item.system_service_clients",
        icon: "key",
        path: "/system/service-clients",
        capability: null,
        permission: "service_clients.list",
        instanceOnly: "service_clients.list",
        order: 42,
      },
      {
        key: "system.webhooks",
        feature: "webhooks",
        label: "Webhooks",
        labelKey: "nav.item.system_webhooks",
        icon: "webhook",
        path: "/system/webhooks",
        instanceOnly: "webhooks.list",
        capability: null,
        permission: "webhooks.list",
        order: 44,
      },
      {
        key: "system.retention",
        label: "Data retention",
        labelKey: "nav.item.system_retention",
        icon: "archive",
        path: "/system/retention",
        capability: "settings:manage",
        instanceOnly: "settings:manage",
        order: 46,
      },
      {
        key: "system.realtime",
        label: "Live connections",
        labelKey: "nav.item.system_realtime",
        icon: "activity",
        path: "/system/realtime",
        capability: null,
        permission: "realtime.view",
        instanceOnly: "realtime.view",
        order: 48,
      },
      // Developer/owner tier only (M26). Gated by `instance:manage`, so the
      // capability filter hides it from a super-admin automatically. This is the
      // home for install-level/instance settings and (from M27) language
      // activation.
      {
        key: "system.instance",
        label: "Instance",
        labelKey: "nav.item.system_instance",
        icon: "settings",
        path: "/system/instance",
        capability: "instance:manage",
        instanceOnly: "instance:manage",
        order: 50,
      },
      // The instance's languages (D-012 D): developer tier, like the instance.
      {
        key: "system.languages",
        label: "Languages",
        labelKey: "nav.item.system_languages",
        icon: "languages",
        path: "/system/languages",
        instanceOnly: "locales:manage",
        capability: "locales:manage",
        order: 52,
      },
      // The system's messages, overridden (D-012 C): an operator's job.
      {
        key: "system.messages",
        label: "Messages",
        labelKey: "nav.item.system_messages",
        icon: "message-square",
        path: "/system/messages",
        instanceOnly: "messages:manage",
        capability: "messages:manage",
        order: 53,
      },
    ],
  }),
];

/**
 * The kernel's screens that sit in a section it does not own (#1287).
 *
 * The media library is mounted by the kernel and is found under Content, where
 * an editor looks for it; content contributes that section. So the kernel
 * places the item there, and in its own System section on an instance that
 * runs without content, which until this had the library and no link to it.
 * The key is the one it has always had: an admin's pins and order name it.
 */
export const kernelNavItems: NavItemPlacement[] = [
  defineNavItem({
    group: "content",
    fallback: "system",
    item: {
      key: "content.media",
      feature: "media",
      label: "Media",
      labelKey: "nav.item.content_media",
      icon: "image",
      path: "/content/media",
      changes: "PATCH /admin/media/{id}",
      capability: null,
      permission: "media.list",
      order: 50,
    },
  }),
  // Sent to people through the kernel's channels, and looked for beside the
  // other things an operator says to them, where that section is.
  defineNavItem({
    group: "engagement",
    fallback: "system",
    item: {
      key: "system.broadcasts",
      label: "Broadcasts",
      labelKey: "nav.item.system_broadcasts",
      icon: "send",
      path: "/engagement/broadcasts",
      creates: "POST /admin/broadcasts",
      capability: null,
      permission: "broadcasts.list",
      instanceOnly: "broadcasts.list",
      creatable: true,
      createPermission: "broadcasts.create",
      order: 80,
    },
  }),
];
