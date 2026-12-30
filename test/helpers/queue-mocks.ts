import { vi } from "vitest";

/**
 * The shared queue and notification doubles (M30 T30.6).
 *
 * Nearly every endpoint test has to neutralise the queue: a handler that
 * enqueues would otherwise reach a real Redis, and one that notifies would
 * reach a real SMTP. Before this helper each file hoisted its own copy, and the
 * copies had drifted — some listed `transactionalEmailQueue`, some
 * `notificationDeliveryQueue`, some both, so a handler that enqueued onto a
 * queue the file had not thought to mock failed for a reason unrelated to the
 * endpoint under test.
 *
 * Usage — the `vi.mock` factory must stay in the test file, because Vitest
 * hoists it above imports and the path is resolved relative to that file:
 *
 * ```ts
 * const queues = vi.hoisted(() => ({ ...makeQueueMocks() }));
 * vi.mock("../../../src/lib/queue/queues.js", () => queues);
 * ```
 *
 * **Do not reach for these when the queue is the thing under test.** The
 * notification job-id bug (BUG-NOTIFY-01) survived a green suite precisely
 * because the queue was mocked everywhere; `notify-real-queue.test.ts` mocks
 * nothing on purpose.
 */

/**
 * Every export of `src/lib/queue/queues.ts`, so no handler can reach an
 * unmocked one. The list is asserted against the real module by
 * `test/endpoint/_meta/conventions.test.ts`, which is the only way it stays
 * true as queues are added — `vi.mock` replaces the module wholesale, so a
 * missing key is `undefined` at the call site rather than a type error.
 *
 * Note that `transactionalEmailQueue`, which several existing files still mock,
 * has not existed for some time. It is harmless there only because those
 * endpoints happen not to enqueue.
 */
export function makeQueueMocks() {
  return {
    reservationReleaseQueue: { add: vi.fn() },
    notificationDeliveryQueue: { add: vi.fn() },
    broadcastFanOutQueue: { add: vi.fn() },
    contentScheduleQueue: { add: vi.fn() },
    revalidationQueue: { add: vi.fn() },
    securityRetentionQueue: { add: vi.fn() },
    exchangeRateQueue: { add: vi.fn() },
    orderAutoTransitionQueue: { add: vi.fn() },
    commerceOpsAlertQueue: { add: vi.fn() },
    grantExpiryQueue: { add: vi.fn() },
    dataExportQueue: { add: vi.fn() },
    reportRunQueue: { add: vi.fn() },
    transferRunQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
    invoiceRenderQueue: { add: vi.fn(), remove: vi.fn(), upsertJobScheduler: vi.fn() },
    mediaRegenerationQueue: { add: vi.fn(), getJobs: vi.fn().mockResolvedValue([]) },
    contentTranslationQueue: { add: vi.fn() },
    notificationReminderQueue: { add: vi.fn() },
    contentEngagementQueue: { add: vi.fn() },
    subscriptionLifecycleQueue: { add: vi.fn() },
    orderCloseSweepQueue: { add: vi.fn() },
    uploadGrantSweepQueue: { add: vi.fn() },
    deferredErasureQueue: { add: vi.fn() },
    mediaScanQueue: { add: vi.fn() },
    linkCheckQueue: { add: vi.fn() },
    relatedEntriesQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
    domainEventQueue: { add: vi.fn(), addBulk: vi.fn(), upsertJobScheduler: vi.fn() },
    webhookQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
    scheduleReservationRelease: vi.fn(),
    scheduleContentSweep: vi.fn(),
    scheduleSecurityRetention: vi.fn(),
    scheduleExchangeRateRefresh: vi.fn(),
    scheduleOrderAutoTransitions: vi.fn(),
    scheduleCommerceOpsAlerts: vi.fn(),
    scheduleInvoiceOverdueSweep: vi.fn(),
    scheduleClaimSlaSweep: vi.fn(),
    schedulePaymentRecheck: vi.fn(),
    scheduleWalletHoldSweep: vi.fn(),
    scheduleWalletReconciliation: vi.fn(),
    scheduleWalletTopUpRefundRecheck: vi.fn(),
    scheduleDomainEventDispatch: vi.fn(),
    scheduleWebhookSweep: vi.fn(),
    scheduleGrantExpirySweep: vi.fn(),
    schedulePriceSampling: vi.fn(),
    scheduleWatchlistAlerts: vi.fn(),
    scheduleWaitlistSweep: vi.fn(),
    scheduleProductRankings: vi.fn(),
    scheduleCampaignEdges: vi.fn(),
    scheduleUnitOffers: vi.fn(),
    scheduleDataExportSweep: vi.fn(),
    scheduleTransferFileSweep: vi.fn(),
    scheduleInvoiceRenderSweep: vi.fn(),
    scheduleNotificationReminders: vi.fn(),
    scheduleContentEngagementSweep: vi.fn(),
    scheduleSubscriptionLifecycle: vi.fn(),
    scheduleOrderCloseSweep: vi.fn(),
    queueNamed: vi.fn(),
    scheduleUploadGrantSweep: vi.fn(),
    scheduleOrphanPurge: vi.fn(),
    scheduleStorageReconcile: vi.fn(),
    scheduleDeferredErasureSweep: vi.fn(),
    scheduleMediaScan: vi.fn(),
    scheduleLinkCheck: vi.fn(),
    scheduleStaleScanSweep: vi.fn(),
    STALE_SCAN_SWEEP_JOB: "requeue-stale",
    ORPHAN_PURGE_JOB: "orphan-purge",
    storageMigrationQueue: { add: vi.fn(), getJob: vi.fn(), upsertJobScheduler: vi.fn() },
    enqueueStorageMigration: vi.fn(),
    divisionPackQueue: { add: vi.fn(), getJob: vi.fn(), upsertJobScheduler: vi.fn() },
    enqueueDivisionPackJob: vi.fn(),
    STORAGE_MIGRATE_JOB: "migrate",
    STORAGE_DELETE_SOURCE_JOB: "delete-source",
    STORAGE_RECONCILE_JOB: "reconcile-writes",
    scheduleRelatedEntries: vi.fn(),
    helpdeskQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
    scheduleHelpdeskRepublish: vi.fn(),
    HELPDESK_REPUBLISH_JOB: "helpdesk.republish",
    HELPDESK_NOTIFY_REQUESTER_JOB: "helpdesk.notify-requester",
    HELPDESK_NOTIFY_TEAM_JOB: "helpdesk.notify-team",
    HELPDESK_NOTIFY_CHAT_JOB: "helpdesk.notify-chat",
    scheduleHelpdeskRouteSweep: vi.fn(),
    scheduleHelpdeskDepartedSweep: vi.fn(),
    scheduleHelpdeskRetention: vi.fn(),
    HELPDESK_RETENTION_JOB: "helpdesk.retention",
    scheduleHelpdeskAutoClose: vi.fn(),
    HELPDESK_AUTO_CLOSE_JOB: "helpdesk.auto-close",
    scheduleHelpdeskPendingAutoSolve: vi.fn(),
    HELPDESK_PENDING_AUTO_SOLVE_JOB: "helpdesk.pending-auto-solve",
    scheduleHelpdeskChatOffline: vi.fn(),
    HELPDESK_CHAT_OFFLINE_JOB: "helpdesk.chat-offline",
    scheduleHelpdeskChatIdle: vi.fn(),
    HELPDESK_CHAT_IDLE_JOB: "helpdesk.chat-idle",
    unscheduleJob: vi.fn(),
  };
}

/** The notification front door, for tests that assert an event was raised. */
export function makeNotifyMock() {
  return { notify: vi.fn() };
}
