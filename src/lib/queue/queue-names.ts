/**
 * Central list of queue names. Import this instead of hardcoding string
 * literals so a typo in a queue name becomes a compile error, not a job
 * that silently vanishes into a queue nothing is listening on.
 *
 * Each value is a Redis key prefix, so it never changes: jobs in flight and
 * installed schedulers live under it (`test/unit/queue-names.test.ts` pins
 * them). Who OWNS a queue is not written here: it is the unit whose manifest
 * starts its worker (`src/modules/<id>/module.ts`, M70 T70.5), listed per module
 * in the generated `docs/modules.md`. A second copy as a comment would be free
 * to disagree with the one the worker actually obeys.
 */
export const QueueName = {
  ReservationRelease: "reservation-release",
  NotificationDelivery: "notification-delivery",
  ContentSchedule: "content-schedule", // M16: sweep due scheduled (un)publishes
  Revalidation: "content-revalidation", // M16: signed webhook to the frontend
  SecurityRetention: "security-retention", // M20: prune old login-attempt rows
  ExchangeRate: "exchange-rate", // M29: refresh display rates from the configured provider
  OrderAutoTransition: "order-auto-transition", // M29: fire timed order transitions
  CommerceOpsAlert: "commerce-ops-alert", // M29: stale-rate + expiring-tax ops alerts
  GrantExpiry: "grant-expiry", // M34 #150: sweep role assignments/memberships past their date
  DataExport: "data-export", // #547: build one person's data export off the request path
  MediaRegeneration: "media-regeneration", // M36 T36.4b: rebuild a policy's renditions in the background
  ReportRun: "report-run", // M43 T43.1d: run a heavy report off the request path
  ContentTranslation: "content-translation", // M45 T45.2c: translate an entry into its missing locales
  NotificationReminder: "notification-reminder", // M41 T41.5a: scan for due reminders and fire them
  ContentEngagement: "content-engagement", // M44: record a read, merge on sign-in, fold the daily series
  TransferRun: "transfer-run", // M42 T42.1a: build an export, or apply an import, off the request path
  SubscriptionLifecycle: "subscription-lifecycle", // M48 T48.3b: move subscriptions into grace and out of it
  OrderCloseSweep: "order-close-sweep", // M50 T50.5b: freeze finished orders into a settled period
  InvoiceRender: "invoice-render", // M62a T62.5: render a legal document to PDF off the request path
  DeferredErasure: "deferred-erasure", // B8: carry out the erasures a retention obligation postponed, once they are due
  UploadGrantSweep: "upload-grant-sweep", // M60 T60.5: remove the objects of uploads nobody confirmed
  MediaScan: "media-scan", // M60 T60.6: ask a virus scanner about an asset's bytes
  LinkCheck: "link-check", // M65 T65.5: check the outbound links in entry bodies, once, on request
  RelatedEntries: "related-entries", // M66 T66.3: recompute "saved this, also saved" off the read path
  DomainEvents: "domain-events", // M76 T76.3: dispatch the outbox, and deliver each event to its handlers
  BroadcastFanOut: "broadcast-fan-out", // M81 T81.17: page a broadcast's audience and enqueue its deliveries
  StorageMigration: "storage-migration", // #158 C: move every stored object between two locations; remove the source's copies on request
  Webhooks: "webhooks", // #1246: send one event to one subscribed URL, signed, and record what it answered
  DivisionPack: "division-pack", // division packs: install, update or uninstall one pack of places
  Helpdesk: "helpdesk", // #182 C3: the helpdesk's jobs; first, republishing messages the append could not publish
} as const;

export type QueueNameValue = (typeof QueueName)[keyof typeof QueueName];
