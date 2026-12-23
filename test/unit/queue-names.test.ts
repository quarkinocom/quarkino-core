import { describe, expect, it } from "vitest";
import { QueueName } from "../../src/lib/queue/queue-names.js";

/**
 * Every queue name is a Redis key prefix (M70 T70.5 AC6). A job already
 * enqueued, and a job scheduler already installed, live under the old string:
 * rename one and the jobs in flight are orphaned, silently, on a queue no
 * worker reads, and a scheduler the worker would remove is never found. So the
 * strings are pinned byte for byte, and a rename is a migration that has to say
 * so here.
 */
describe("QueueName", () => {
  it("keeps every Redis key string as it was", () => {
    expect(QueueName).toEqual({
      ReservationRelease: "reservation-release",
      NotificationDelivery: "notification-delivery",
      ContentSchedule: "content-schedule",
      Revalidation: "content-revalidation",
      SecurityRetention: "security-retention",
      ExchangeRate: "exchange-rate",
      OrderAutoTransition: "order-auto-transition",
      CommerceOpsAlert: "commerce-ops-alert",
      GrantExpiry: "grant-expiry",
      DataExport: "data-export",
      MediaRegeneration: "media-regeneration",
      ReportRun: "report-run",
      ContentTranslation: "content-translation",
      NotificationReminder: "notification-reminder",
      ContentEngagement: "content-engagement",
      TransferRun: "transfer-run",
      SubscriptionLifecycle: "subscription-lifecycle",
      OrderCloseSweep: "order-close-sweep",
      InvoiceRender: "invoice-render",
      DeferredErasure: "deferred-erasure",
      UploadGrantSweep: "upload-grant-sweep",
      StorageMigration: "storage-migration",
      MediaScan: "media-scan",
      LinkCheck: "link-check",
      RelatedEntries: "related-entries",
      DomainEvents: "domain-events",
      BroadcastFanOut: "broadcast-fan-out",
      Webhooks: "webhooks",
      DivisionPack: "division-pack",
      Helpdesk: "helpdesk",
    });
  });

  it("gives every queue a name of its own", () => {
    const names = Object.values(QueueName);
    expect(names).toHaveLength(30);
    expect(new Set(names).size).toBe(names.length);
  });
});
