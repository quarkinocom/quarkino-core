import { QueueName } from "../../lib/queue/queue-names.js";
import {
  DATA_EXPORT_SWEEP_INTERVAL_MS,
  DOMAIN_EVENT_DISPATCH_INTERVAL_MS,
  WEBHOOK_SWEEP_INTERVAL_MS,
  EXCHANGE_RATE_INTERVAL_MS,
  GRANT_EXPIRY_INTERVAL_MS,
  NOTIFICATION_REMINDER_INTERVAL_MS,
  SECURITY_RETENTION_INTERVAL_MS,
  TRANSFER_FILE_SWEEP_INTERVAL_MS,
  UPLOAD_GRANT_SWEEP_INTERVAL_MS,
  ORPHAN_PURGE_INTERVAL_MS,
  STORAGE_RECONCILE_INTERVAL_MS,
  STALE_SCAN_SWEEP_INTERVAL_MS,
  DEFERRED_ERASURE_INTERVAL_MS,
} from "../../config/constants.js";
import {
  scheduleDataExportSweep,
  scheduleDomainEventDispatch,
  scheduleWebhookSweep,
  scheduleExchangeRateRefresh,
  scheduleGrantExpirySweep,
  scheduleNotificationReminders,
  scheduleSecurityRetention,
  scheduleTransferFileSweep,
  scheduleUploadGrantSweep,
  scheduleOrphanPurge,
  scheduleStorageReconcile,
  scheduleStaleScanSweep,
  scheduleDeferredErasureSweep,
} from "../../lib/queue/queues.js";
import { startNotificationDeliveryWorker } from "../../lib/queue/workers/notification-delivery.worker.js";
import { startBroadcastFanOutWorker } from "../../lib/queue/workers/broadcast-fan-out.worker.js";
import { startRevalidationWorker } from "../../lib/queue/workers/content-revalidation.worker.js";
import { startSecurityRetentionWorker } from "../../lib/queue/workers/security-retention.worker.js";
import { startGrantExpiryWorker } from "../../lib/queue/workers/grant-expiry.worker.js";
import { startDataExportWorker } from "../../lib/queue/workers/data-export.worker.js";
import { startMediaRegenerationWorker } from "../../lib/queue/workers/media-regeneration.worker.js";
import { startReportRunWorker } from "../../lib/queue/workers/report-run.worker.js";
import { startNotificationReminderWorker } from "../../lib/queue/workers/notification-reminder.worker.js";
import { startTransferRunWorker } from "../../lib/queue/workers/transfer-run.worker.js";
import { startDeferredErasureWorker } from "../../lib/queue/workers/deferred-erasure.worker.js";
import { startUploadGrantSweepWorker } from "../../lib/queue/workers/upload-grant-sweep.worker.js";
import { startStorageMigrationWorker } from "../../lib/queue/workers/storage-migration.worker.js";
import { startDivisionPackWorker } from "../../lib/queue/workers/division-pack.worker.js";
import { startMediaScanWorker } from "../../lib/queue/workers/media-scan.worker.js";
import { startExchangeRateWorker } from "../../lib/queue/workers/exchange-rate.worker.js";
import { startDomainEventWorker } from "../../lib/queue/workers/domain-event.worker.js";
import { startWebhookWorker } from "../../lib/queue/workers/webhook.worker.js";
import healthRoutes from "../../routes/health/health.routes.js";
import metricsRoutes from "../../routes/health/metrics.routes.js";
import authRoutes from "../../routes/auth/auth.routes.js";
import authConfigRoutes from "../../routes/auth/config.routes.js";
import profileRoutes from "../../routes/account/profile.routes.js";
import preferenceRoutes from "../../routes/account/preferences.routes.js";
import notificationPreferenceRoutes from "../../routes/account/notification-preferences.routes.js";
import emailChangeRoutes from "../../routes/account/email-change.routes.js";
import phoneChangeRoutes from "../../routes/account/phone-change.routes.js";
import identityRoutes from "../../routes/account/identity.routes.js";
import dataExportRoutes from "../../routes/account/data-export.routes.js";
import inboxRoutes from "../../routes/account/inbox.routes.js";
import meOrganizationRoutes from "../../routes/account/me-organizations.routes.js";
import addressRoutes from "../../routes/account/address.routes.js";
import meMediaRoutes from "../../routes/account/me-media.routes.js";
import userPhoneRoutes from "../../routes/account/user-phone.routes.js";
import meSecurityRoutes from "../../routes/auth/me-security.routes.js";
import mediaRoutes from "../../routes/media/media.routes.js";
import mediaUploadRoutes from "../../routes/media/uploads.routes.js";
import settingsRoutes from "../../routes/settings/settings.routes.js";
import configRoutes from "../../routes/settings/config.routes.js";
import realtimeRoutes from "../../routes/realtime/realtime.routes.js";
import referenceRoutes from "../../routes/reference/reference.routes.js";
import notificationTrackingRoutes from "../../routes/notifications/tracking.routes.js";
import notificationOptOutRoutes from "../../routes/notifications/opt-out.routes.js";
import notificationWebhookRoutes from "../../routes/webhooks/notification.routes.js";
import adminAuthRoutes from "../../routes/admin/auth.routes.js";
import adminMeRoutes from "../../routes/admin/me.routes.js";
import adminNavigationRoutes from "../../routes/admin/navigation.routes.js";
import adminSearchRoutes from "../../routes/admin/search.routes.js";
import adminSavedViewRoutes from "../../routes/admin/saved-views.routes.js";
import adminBulkRoutes from "../../routes/admin/bulk.routes.js";
import adminDashboardRoutes from "../../routes/admin/dashboard.routes.js";
import adminDivisionRoutes from "../../routes/admin/divisions.routes.js";
import adminDivisionPackRoutes from "../../routes/admin/division-packs.routes.js";
import adminMediaRoutes from "../../routes/admin/media.routes.js";
import adminMediaUploadRoutes from "../../routes/admin/media-uploads.routes.js";
import adminUploadPolicyRoutes from "../../routes/admin/upload-policies.routes.js";
import adminReportRoutes from "../../routes/admin/reports.routes.js";
import adminReportScheduleRoutes from "../../routes/admin/report-schedules.routes.js";
import adminExportRoutes from "../../routes/admin/exports.routes.js";
import adminExportPresetRoutes from "../../routes/admin/export-presets.routes.js";
import adminExportDestinationRoutes from "../../routes/admin/export-destinations.routes.js";
import adminStorageRoutes from "../../routes/admin/storage.routes.js";
import adminExportScheduleRoutes from "../../routes/admin/export-schedules.routes.js";
import adminImportRoutes from "../../routes/admin/imports.routes.js";
import adminRoleRoutes from "../../routes/admin/roles.routes.js";
import adminOrganizationRoutes from "../../routes/admin/organizations.routes.js";
import adminPermissionRoutes from "../../routes/admin/permissions.routes.js";
import adminImpersonationRoutes from "../../routes/admin/impersonation.routes.js";
import adminUserMergeRoutes from "../../routes/admin/user-merge.routes.js";
import adminUserIdentityRoutes from "../../routes/admin/user-identities.routes.js";
import adminUserSessionRoutes from "../../routes/admin/user-sessions.routes.js";
import adminUserRoutes from "../../routes/admin/users.routes.js";
import adminPeopleRoutes from "../../routes/admin/people.routes.js";
import adminProfileFieldRoutes from "../../routes/admin/profile-fields.routes.js";
import adminFieldMetadataRoutes from "../../routes/admin/field-metadata.routes.js";
import adminSettingsRoutes from "../../routes/admin/settings.routes.js";
import adminFeatureRoutes from "../../routes/admin/features.routes.js";
import adminAuditLogRoutes from "../../routes/admin/audit-logs.routes.js";
import adminSupportVisitRoutes from "../../routes/admin/support-visits.routes.js";
import adminHistoryRoutes from "../../routes/admin/history.routes.js";
import adminTimelineRoutes from "../../routes/admin/timeline.routes.js";
import adminRemarkRoutes from "../../routes/admin/remarks.routes.js";
import adminLabelRoutes from "../../routes/admin/labels.routes.js";
import adminSecurityRoutes from "../../routes/admin/security.routes.js";
import adminServiceClientRoutes from "../../routes/admin/service-clients.routes.js";
import adminDepartmentRoutes from "../../routes/admin/departments.routes.js";
import adminWebhookRoutes from "../../routes/admin/webhooks.routes.js";
import adminRealtimeRoutes from "../../routes/admin/realtime.routes.js";
import adminBroadcastRoutes from "../../routes/admin/broadcasts.routes.js";
import adminPrivacyRoutes from "../../routes/admin/privacy.routes.js";
import adminRetentionRoutes from "../../routes/admin/retention.routes.js";
import adminSystemRoutes from "../../routes/admin/system.routes.js";
import adminNotificationChannelRoutes from "../../routes/admin/notification-channels.routes.js";
import adminNotificationProviderRoutes from "../../routes/admin/notification-providers.routes.js";
import adminNotificationDeliveryRoutes from "../../routes/admin/notification-deliveries.routes.js";
import adminNotificationEventRoutes from "../../routes/admin/notification-events.routes.js";
import adminNotificationReminderRoutes from "../../routes/admin/notification-reminders.routes.js";
import adminNotificationTemplateRoutes from "../../routes/admin/notification-templates.routes.js";
import adminI18nRoutes from "../../routes/admin/i18n.routes.js";
import adminCurrencyRoutes from "../../routes/admin/currencies.routes.js";
import adminDocumentRoutes from "../../routes/admin/documents.routes.js";
import documentRoutes from "../../routes/documents/documents.routes.js";
import meDocumentRoutes from "../../routes/account/me-documents.routes.js";
import { defineKernel } from "../define.js";
import { reportUnavailableChannels } from "../../services/notifications/channels/availability.js";
import { KERNEL_UNIT } from "./unit.js";

/**
 * The kernel's manifest (M70 T70.2, D-002 decision 2). Not a module: it cannot
 * be disabled, and every module may depend on it.
 *
 * One worker sits here although its job looks like content's, because kernel
 * code enqueues it and a kernel must never queue a job that nobody consumes:
 * `content-revalidation` (settings and media changes revalidate the storefront
 * too). `content-translation` was the second until M76 T76.2 (#1288): machine
 * translation of entries is content's, and so are the jobs it queues. Reports,
 * exports and the dashboard are kernel screens that READ commerce and content;
 * T70.8 makes them answer, not fail, when those modules are off.
 *
 * Its route groups are what the app registers (T70.4): the `public` and `me`
 * ones at the root, the `admin` ones inside the `/admin` context. Its workers
 * and schedules are what the worker process runs (T70.5), always, whatever the
 * modules.
 */
export const KERNEL = defineKernel({
  ...KERNEL_UNIT,
  // M81 T81.15: a stored channel whose provider no composed unit declares is
  // said at boot, and the instance starts without it.
  lifecycle: { verify: reportUnavailableChannels },
  routes: [
    { scope: "public", plugin: healthRoutes },
    { scope: "public", plugin: metricsRoutes },
    { scope: "public", prefix: "/auth", plugin: authRoutes },
    { scope: "public", prefix: "/auth", plugin: authConfigRoutes },
    { scope: "me", prefix: "/me", plugin: profileRoutes },
    { scope: "me", prefix: "/me", plugin: preferenceRoutes },
    { scope: "me", prefix: "/me", plugin: notificationPreferenceRoutes },
    { scope: "me", prefix: "/me", plugin: emailChangeRoutes },
    { scope: "me", prefix: "/me", plugin: phoneChangeRoutes },
    { scope: "me", prefix: "/me", plugin: identityRoutes },
    { scope: "me", prefix: "/me", plugin: dataExportRoutes },
    { scope: "me", prefix: "/me", plugin: inboxRoutes },
    { scope: "me", prefix: "/me", plugin: meOrganizationRoutes },
    { scope: "me", prefix: "/me", plugin: meMediaRoutes },
    { scope: "me", prefix: "/me/addresses", plugin: addressRoutes },
    // Contact numbers (M54 T54.1). Beside the address book because it is the
    // same kind of fact — how to reach this person — and deliberately NOT beside
    // the auth routes, where `User.phone` the login identifier lives.
    { scope: "me", prefix: "/me/phones", plugin: userPhoneRoutes },
    { scope: "me", prefix: "/me/security", plugin: meSecurityRoutes },
    { scope: "public", prefix: "/media", plugin: mediaRoutes },
    // Same prefix, its own plugin: the proxy and the in-process upload endpoint
    // belong to different bundles, and a bundle owns route FILES (M60 T60.7).
    { scope: "public", prefix: "/media", plugin: mediaUploadRoutes },
    { scope: "public", prefix: "/settings", plugin: settingsRoutes },
    // M23 white-label bootstrap
    { scope: "public", prefix: "/config", plugin: configRoutes },
    { scope: "public", prefix: "/reference", plugin: referenceRoutes },
    // The real-time layer's transports (M81 T81.3). Off, they are a 404 and
    // every client reads the API instead.
    { scope: "public", prefix: "/realtime", feature: "realtime", plugin: realtimeRoutes },
    { scope: "public", prefix: "/notifications", plugin: notificationTrackingRoutes },
    { scope: "public", prefix: "/notifications", plugin: notificationOptOutRoutes },
    { scope: "public", prefix: "/webhooks", plugin: notificationWebhookRoutes },
    // Auth + identity (login/logout are public; /me is per-route guarded).
    { scope: "admin", prefix: "/auth", plugin: adminAuthRoutes },
    { scope: "admin", plugin: adminMeRoutes },
    // Capability-filtered sidebar (self-filters; no per-route capability guard).
    { scope: "admin", prefix: "/navigation", plugin: adminNavigationRoutes },
    // Global search (providers are capability-gated inside the service).
    { scope: "admin", prefix: "/search", feature: "admin_search", plugin: adminSearchRoutes },
    // Per-admin saved views (resource capability enforced inside the service).
    {
      scope: "admin",
      prefix: "/saved-views",
      feature: "saved_views",
      plugin: adminSavedViewRoutes,
    },
    // Bulk actions (per-action capability enforced inside the service; step-up wall applies).
    { scope: "admin", prefix: "/bulk", feature: "bulk_actions", plugin: adminBulkRoutes },
    // Per-admin dashboard (widgets are capability-filtered inside the service).
    {
      scope: "admin",
      prefix: "/dashboard",
      feature: "dashboard_widgets",
      plugin: adminDashboardRoutes,
    },
    // The place tree (M54 T54.4). Instance reference data, gated on its own
    // `divisions` resource, which `settings:manage` reaches — and the only way the
    // gazetteer ever grows past the three levels the seed lays down.
    { scope: "admin", prefix: "/divisions", plugin: adminDivisionRoutes },
    { scope: "admin", prefix: "/division-packs", plugin: adminDivisionPackRoutes },
    { scope: "admin", prefix: "/media", plugin: adminMediaRoutes },
    // Direct uploads share the prefix and not the file — a capability surface
    // rather than a library one. See `media-uploads.routes.ts`.
    { scope: "admin", prefix: "/media", plugin: adminMediaUploadRoutes },
    // The rules an upload is accepted under (M36 T36.1d). Its own prefix rather
    // than a branch of /media: uploading a file and deciding what any file may be
    // are different rights, gated on `media.config` rather than `media.create`.
    { scope: "admin", prefix: "/upload-policies", plugin: adminUploadPolicyRoutes },
    { scope: "admin", prefix: "/reports", plugin: adminReportRoutes },
    { scope: "admin", prefix: "/report-schedules", plugin: adminReportScheduleRoutes },
    { scope: "admin", prefix: "/exports", plugin: adminExportRoutes },
    { scope: "admin", prefix: "/export-presets", plugin: adminExportPresetRoutes },
    { scope: "admin", prefix: "/export-destinations", plugin: adminExportDestinationRoutes },
    // #158: where files are stored, and the panel's locations.
    { scope: "admin", prefix: "/storage", plugin: adminStorageRoutes },
    { scope: "admin", prefix: "/export-schedules", plugin: adminExportScheduleRoutes },
    { scope: "admin", prefix: "/imports", plugin: adminImportRoutes },
    // Roles, grants and assignment (M33 T33.1c). No prefix: the routes are
    // `/admin/roles*` and `/admin/users/:id/roles`, which belong to two nouns.
    { scope: "admin", plugin: adminRoleRoutes },
    { scope: "admin", plugin: adminOrganizationRoutes },
    { scope: "admin", plugin: adminPermissionRoutes },
    // Declares its own `/users/...` path, so no prefix — it is one route beside
    // the user surface rather than part of it.
    { scope: "admin", plugin: adminImpersonationRoutes },
    // M81 T81.12: one account absorbing another (`/admin/users/:id/absorb`).
    { scope: "admin", plugin: adminUserMergeRoutes },
    { scope: "admin", plugin: adminUserIdentityRoutes },
    { scope: "admin", plugin: adminUserSessionRoutes },
    { scope: "admin", prefix: "/users", plugin: adminUserRoutes },
    // #222: the acting organisation's people.
    { scope: "admin", prefix: "/people", plugin: adminPeopleRoutes },
    // The SHAPE of a person's record, gated on its own resource (M35 T34.5a).
    { scope: "admin", prefix: "/profile-fields", plugin: adminProfileFieldRoutes },
    // What a resource's fields ARE, in one shape (M35 T35.3a).
    { scope: "admin", prefix: "/field-metadata", plugin: adminFieldMetadataRoutes },
    { scope: "admin", prefix: "/settings", plugin: adminSettingsRoutes },
    // M23 white-label toggles
    { scope: "admin", prefix: "/features", plugin: adminFeatureRoutes },
    { scope: "admin", prefix: "/audit-logs", plugin: adminAuditLogRoutes },
    { scope: "admin", prefix: "/support-visits", plugin: adminSupportVisitRoutes },
    // A record's field-level history (M37 T37.1c). One route addressed by target
    // type; the capability is resolved per target type inside the service, so
    // reading an order's history is not implied by reading a content entry's.
    { scope: "admin", prefix: "/history", plugin: adminHistoryRoutes },
    // A record's timeline (M37 T37.2): declared nodes merged with the rows the
    // order and case tables were already recording, which are read rather than
    // migrated.
    { scope: "admin", prefix: "/timeline", plugin: adminTimelineRoutes },
    // Internal notes against a record (M37 T37.3a). Reached through the target,
    // so the capability required is the target's own.
    { scope: "admin", prefix: "/remarks", plugin: adminRemarkRoutes },
    // Cross-entity operational labels (M37 T37.4a). Internal by construction —
    // never taxonomy, and never in a customer payload.
    { scope: "admin", prefix: "/labels", plugin: adminLabelRoutes },
    { scope: "admin", prefix: "/security", plugin: adminSecurityRoutes },
    // M81 T81.13: the callers that are not people, and their keys.
    { scope: "admin", prefix: "/service-clients", plugin: adminServiceClientRoutes },
    // #181: an organisation's teams and who is on them.
    { scope: "admin", prefix: "/departments", plugin: adminDepartmentRoutes },
    // #1246: the URLs subscribed to domain events. 404 while the feature is off.
    { scope: "admin", prefix: "/webhooks", feature: "webhooks", plugin: adminWebhookRoutes },
    // M81 T81.4: what the live connections are doing. Not behind the feature
    // `realtime`: with the layer off this is where an operator reads that it is.
    { scope: "admin", prefix: "/realtime", plugin: adminRealtimeRoutes },
    // M81 T81.17: one message to an audience, as an operator drafts and sends it.
    { scope: "admin", prefix: "/broadcasts", plugin: adminBroadcastRoutes },
    // What may be purged, what purges it, and what the last run took (M37 T37.5b).
    { scope: "admin", prefix: "/retention", plugin: adminRetentionRoutes },
    // The privacy requests an operator can see (#1470 D10), read only.
    { scope: "admin", prefix: "/privacy", plugin: adminPrivacyRoutes },
    { scope: "admin", prefix: "/system", plugin: adminSystemRoutes },
    { scope: "admin", prefix: "/notifications/channels", plugin: adminNotificationChannelRoutes },
    // Which providers each channel kind has, and what each takes (#135).
    { scope: "admin", prefix: "/notifications/providers", plugin: adminNotificationProviderRoutes },
    // The delivery log (#1470 D2): the instance's outbox, read only.
    {
      scope: "admin",
      prefix: "/notifications/deliveries",
      plugin: adminNotificationDeliveryRoutes,
    },
    { scope: "admin", prefix: "/notifications/events", plugin: adminNotificationEventRoutes },
    { scope: "admin", prefix: "/notifications/events", plugin: adminNotificationTemplateRoutes },
    // The scheduled reminders an operator switches and times (#1333).
    {
      scope: "admin",
      prefix: "/notifications/reminders",
      plugin: adminNotificationReminderRoutes,
    },
    // Unified translation surface (M28 T28.9); per-entityType capability enforced
    // inside the handlers, so no single requireCapability preHandler here.
    { scope: "admin", prefix: "/i18n", plugin: adminI18nRoutes },
    // Currencies and their rates (M29 T29.5), the kernel's since M76 T76.2
    // (IDEA-76.4): a change is refused while any known unit's data depends on
    // the currency (`currencyUses`), commerce's included where it is off.
    { scope: "admin", prefix: "/currencies", plugin: adminCurrencyRoutes },
    // Documents a person accepts (M80 T80.15): the panel's versions, the
    // public text, and a person's own standing and acceptance.
    { scope: "admin", prefix: "/documents", plugin: adminDocumentRoutes },
    { scope: "public", prefix: "/documents", plugin: documentRoutes },
    { scope: "me", prefix: "/me", plugin: meDocumentRoutes },
  ],
  workers: [
    { queue: QueueName.NotificationDelivery, start: startNotificationDeliveryWorker },
    // M81 T81.17: pages a broadcast's audience and enqueues its deliveries.
    { queue: QueueName.BroadcastFanOut, start: startBroadcastFanOutWorker },
    { queue: QueueName.Revalidation, start: startRevalidationWorker },
    { queue: QueueName.SecurityRetention, start: startSecurityRetentionWorker },
    { queue: QueueName.GrantExpiry, start: startGrantExpiryWorker },
    { queue: QueueName.DataExport, start: startDataExportWorker },
    { queue: QueueName.MediaRegeneration, start: startMediaRegenerationWorker },
    { queue: QueueName.ReportRun, start: startReportRunWorker },
    { queue: QueueName.NotificationReminder, start: startNotificationReminderWorker },
    { queue: QueueName.TransferRun, start: startTransferRunWorker },
    { queue: QueueName.UploadGrantSweep, start: startUploadGrantSweepWorker },
    { queue: QueueName.StorageMigration, start: startStorageMigrationWorker },
    { queue: QueueName.DivisionPack, start: startDivisionPackWorker },
    { queue: QueueName.DeferredErasure, start: startDeferredErasureWorker },
    { queue: QueueName.MediaScan, start: startMediaScanWorker },
    // M76 T76.2: the exchange-rate refresh, the kernel's with the currencies (IDEA-76.4).
    { queue: QueueName.ExchangeRate, start: startExchangeRateWorker },
    // M76 T76.3: the outbox's dispatch and every handler's deliveries, whichever unit's.
    { queue: QueueName.DomainEvents, start: startDomainEventWorker },
    // #1246: one attempt at one outbound webhook delivery.
    { queue: QueueName.Webhooks, start: startWebhookWorker },
  ],
  schedules: [
    {
      key: "security-retention",
      queue: QueueName.SecurityRetention,
      install: () => scheduleSecurityRetention(SECURITY_RETENTION_INTERVAL_MS),
      alwaysRuns: "every purge job: a table's retention clock runs whatever the switches say.",
    },
    // M60 T60.5 — hourly. A grant expires in fifteen minutes; a daily pass would
    // leave a day of objects nobody wants, paid for by the month.
    {
      key: "upload-grant-sweep",
      queue: QueueName.UploadGrantSweep,
      install: () => scheduleUploadGrantSweep(UPLOAD_GRANT_SWEEP_INTERVAL_MS),
      alwaysRuns:
        "it removes expired upload grants and the objects nobody claimed, which are billed.",
    },
    // #158 G — daily. Off by default: the job runs and returns at once.
    {
      key: "orphan-asset-purge",
      queue: QueueName.UploadGrantSweep,
      install: () => scheduleOrphanPurge(ORPHAN_PURGE_INTERVAL_MS),
      alwaysRuns:
        "it does nothing while media_orphan_purge_enabled is off, and reads that setting on each run.",
    },
    // #178 — hourly. What a race between a writer and a migration left: an
    // object no row names, removed; a copy left at a location its row has left,
    // kept for that source's clearing; a clearing waiting on a write, resumed.
    {
      key: "storage-write-reconcile",
      queue: QueueName.StorageMigration,
      install: () => scheduleStorageReconcile(STORAGE_RECONCILE_INTERVAL_MS),
      alwaysRuns:
        "it removes only objects no row names that this instance's own writers journaled, and finishes source clearings that waited on a write.",
    },
    // F-198 — hourly. A scan whose enqueue failed leaves its asset withheld
    // until something asks for that scan again; this is the something.
    {
      key: "media-scan-requeue",
      queue: QueueName.MediaScan,
      install: () => scheduleStaleScanSweep(STALE_SCAN_SWEEP_INTERVAL_MS),
      alwaysRuns:
        "it queues again the scans that never ran; it does nothing while scanning is off, and an upload whose scan was lost would otherwise stay withheld for ever.",
    },
    {
      key: "deferred-erasure",
      queue: QueueName.DeferredErasure,
      install: () => scheduleDeferredErasureSweep(DEFERRED_ERASURE_INTERVAL_MS),
      alwaysRuns:
        "it carries out the erasures a retention obligation postponed: a legal deadline that passes unexecuted is a breach, not a tidy-up.",
    },
    {
      key: "grant-expiry",
      queue: QueueName.GrantExpiry,
      install: () => scheduleGrantExpirySweep(GRANT_EXPIRY_INTERVAL_MS),
      alwaysRuns: "it ends role grants at their expiry: access that outlives its grant is a fault.",
    },
    {
      key: "data-export-sweep",
      queue: QueueName.DataExport,
      install: () => scheduleDataExportSweep(DATA_EXPORT_SWEEP_INTERVAL_MS),
      alwaysRuns: "it deletes a person's expired data-export bundles on their clock.",
    },
    {
      key: "notification-reminder",
      queue: QueueName.NotificationReminder,
      install: () => scheduleNotificationReminders(NOTIFICATION_REMINDER_INTERVAL_MS),
      alwaysRuns:
        "the notification clock, and notifications are core. A rider on it with a feature of its " +
        "own is gated by that feature (scheduled exports by `scheduled_exports`).",
    },
    {
      key: "transfer-file-sweep",
      queue: QueueName.TransferRun,
      install: () => scheduleTransferFileSweep(TRANSFER_FILE_SWEEP_INTERVAL_MS),
      alwaysRuns: "it deletes expired import and export files on their clock.",
    },
    // M29 T29.5, the kernel's since M76 T76.2 (IDEA-76.4). Commerce's catalogue
    // switch gated it; the kernel has no switch of commerce's to read.
    {
      key: "exchange-rate",
      queue: QueueName.ExchangeRate,
      install: () => scheduleExchangeRateRefresh(EXCHANGE_RATE_INTERVAL_MS),
      alwaysRuns:
        "the rates convert a metered spend for its alerts and a price for display, with or " +
        "without a catalogue; on the default `manual` source a run reads one setting and stops.",
    },
    // M76 T76.3: the outbox is how an event leaves the transaction that
    // stated it. Nothing else delivers one.
    {
      key: "domain-event-dispatch",
      queue: QueueName.DomainEvents,
      install: () => scheduleDomainEventDispatch(DOMAIN_EVENT_DISPATCH_INTERVAL_MS),
      alwaysRuns:
        "it hands committed domain events to their handlers; with it off an event is written and never delivered.",
    },
    // #1246: a webhook delivery whose send never reached the queue is found
    // and sent. A run returns while outbound webhooks are off.
    {
      key: "webhook-sweep",
      queue: QueueName.Webhooks,
      feature: "webhooks",
      install: () => scheduleWebhookSweep(WEBHOOK_SWEEP_INTERVAL_MS),
    },
  ],
});
