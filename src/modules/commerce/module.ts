import { QueueName } from "../../lib/queue/queue-names.js";
import {
  CAMPAIGN_EDGES_INTERVAL_MS,
  CLAIM_SLA_INTERVAL_MS,
  INVOICE_OVERDUE_INTERVAL_MS,
  COMMERCE_OPS_ALERT_INTERVAL_MS,
  INVOICE_RENDER_SWEEP_INTERVAL_MS,
  ORDER_AUTO_TRANSITION_INTERVAL_MS,
  ORDER_CLOSE_SWEEP_INTERVAL_MS,
  PRICE_SAMPLE_INTERVAL_MS,
  PRODUCT_RANKINGS_INTERVAL_MS,
  RESERVATION_RELEASE_INTERVAL_MS,
  SUBSCRIPTION_LIFECYCLE_INTERVAL_MS,
  UNIT_OFFERS_INTERVAL_MS,
  WAITLIST_SWEEP_INTERVAL_MS,
  WATCHLIST_ALERT_INTERVAL_MS,
} from "../../config/constants.js";
import {
  scheduleCampaignEdges,
  scheduleClaimSlaSweep,
  scheduleCommerceOpsAlerts,
  scheduleInvoiceOverdueSweep,
  scheduleInvoiceRenderSweep,
  scheduleOrderAutoTransitions,
  scheduleOrderCloseSweep,
  schedulePriceSampling,
  scheduleProductRankings,
  scheduleReservationRelease,
  scheduleSubscriptionLifecycle,
  scheduleUnitOffers,
  scheduleWaitlistSweep,
  scheduleWatchlistAlerts,
} from "../../lib/queue/queues.js";
import { startReservationReleaseWorker } from "../../lib/queue/workers/reservation-release.worker.js";
import { startOrderAutoTransitionWorker } from "../../lib/queue/workers/order-auto-transition.worker.js";
import { startCommerceOpsAlertWorker } from "../../lib/queue/workers/commerce-ops-alert.worker.js";
import { startInvoiceRenderWorker } from "../../lib/queue/workers/invoice-render.worker.js";
import { startSubscriptionLifecycleWorker } from "../../lib/queue/workers/subscription-lifecycle.worker.js";
import { startOrderCloseSweepWorker } from "../../lib/queue/workers/order-close-sweep.worker.js";
import { COMMERCE_REMINDER_JOBS } from "../../lib/queue/workers/commerce-reminder.jobs.js";
import meMembershipRoutes from "../../routes/account/me-memberships.routes.js";
import meWaitlistRoutes from "../../routes/account/me-waitlist.routes.js";
import meDownloadRoutes from "../../routes/account/me-downloads.routes.js";
import taxProfileRoutes from "../../routes/account/tax-profile.routes.js";
import { myOrderRoutes, orderLookupRoutes } from "../../routes/order/order.routes.js";
import { myOrderClaimRoutes, myClaimRoutes } from "../../routes/order/claim.routes.js";
import catalogRoutes from "../../routes/catalog/catalog.routes.js";
import serialVerificationRoutes from "../../routes/inventory/verification.routes.js";
import catalogCollectionRoutes from "../../routes/catalog/catalog-collections.routes.js";
import catalogSuggestRoutes from "../../routes/catalog/catalog-suggest.routes.js";
import publicMembershipPlanRoutes from "../../routes/membership/public-plans.routes.js";
import cartRoutes from "../../routes/cart/cart.routes.js";
import shippingRoutes from "../../routes/shipping/shipping.routes.js";
import checkoutRoutes from "../../routes/checkout/checkout.routes.js";
import carrierWebhookRoutes from "../../routes/webhooks/carrier.routes.js";
import adminSaleRulesRoutes from "../../routes/admin/sale-rules.routes.js";
import adminTaxRoutes from "../../routes/admin/tax.routes.js";
import adminCustomerTaxRoutes from "../../routes/admin/customer-tax.routes.js";
import adminCustomerGroupRoutes from "../../routes/admin/customer-groups.routes.js";
import adminCustomerMembershipRoutes from "../../routes/admin/customer-memberships.routes.js";
import adminInventoryRoutes from "../../routes/admin/inventory.routes.js";
import adminStocktakeRoutes from "../../routes/admin/stocktakes.routes.js";
import adminClaimRoutes from "../../routes/admin/claims.routes.js";
import adminRefundAttemptRoutes from "../../routes/admin/refund-attempts.routes.js";
import adminEntryPriceRoutes from "../../routes/admin/entry-prices.routes.js";
import adminFiscalDocumentRoutes from "../../routes/admin/fiscal-documents.routes.js";
import adminOrderRoutes from "../../routes/admin/orders.routes.js";
import adminReservationRoutes from "../../routes/admin/reservations.routes.js";
import adminOrderWorkflowRoutes from "../../routes/admin/order-workflow.routes.js";
import adminShippingRoutes from "../../routes/admin/shipping.routes.js";
import adminGiftPackagingRoutes from "../../routes/admin/gift-packaging.routes.js";
import adminCouponRoutes from "../../routes/admin/coupons.routes.js";
import adminCouponRulebookRoutes from "../../routes/admin/coupon-rulebooks.routes.js";
import adminCampaignRoutes from "../../routes/admin/campaigns.routes.js";
import adminMembershipRoutes from "../../routes/admin/memberships.routes.js";
import adminMembershipPlanRoutes from "../../routes/admin/membership-plans.routes.js";
import { defineModule } from "../define.js";
import { COMMERCE_UNIT } from "./unit.js";
import { assertStoredWorkflowKeys } from "../../services/order/workflow/stored-keys.js";

/**
 * The `commerce` module (M70 T70.2, D70.1). Depends on `content`: a product is
 * a content entry. Membership and downloads are here because they are sold.
 * Price sampling, watchlist alerts and the claim ageing sweep are commerce's
 * schedules on the kernel's reminder queue, which is why a schedule names its
 * queue, and their handlers are commerce's `jobs`, which that queue's worker
 * runs (M76 T76.2).
 */
export const commerceModule = defineModule({
  ...COMMERCE_UNIT,
  routes: [
    // The memberships this account holds (M48 T48.1b). On `/me` for the reason
    // organisations are: holding one is a property of the account.
    { scope: "me", prefix: "/me", plugin: meMembershipRoutes },
    { scope: "me", prefix: "/me", feature: "catalog", plugin: meWaitlistRoutes },
    // The buyer's own library (M62b T62.8). Behind the `checkout` gate for the
    // reason the order routes are: a shop with no checkout has sold nothing.
    { scope: "me", prefix: "/me", feature: "checkout", plugin: meDownloadRoutes },
    { scope: "me", prefix: "/me/tax-profile", plugin: taxProfileRoutes },
    { scope: "me", prefix: "/me/orders", feature: "checkout", plugin: myOrderRoutes },
    // Returns hang off the ORDER they concern, and also stand on their own so a
    // customer can follow one without knowing which order it came from (M40
    // T40.1c). Behind the same `checkout` feature gate: a shop with no checkout
    // has nothing to return.
    { scope: "me", prefix: "/me/orders", feature: "checkout", plugin: myOrderClaimRoutes },
    { scope: "me", prefix: "/me/returns", feature: "checkout", plugin: myClaimRoutes },
    { scope: "public", prefix: "/catalog", feature: "catalog", plugin: catalogRoutes },
    { scope: "public", prefix: "/inventory", feature: "catalog", plugin: serialVerificationRoutes },
    { scope: "public", prefix: "/catalog", feature: "catalog", plugin: catalogCollectionRoutes },
    { scope: "public", prefix: "/catalog", feature: "catalog", plugin: catalogSuggestRoutes },
    // The membership SHELF (#1043, M48 T48.1a AC6). Its own prefix rather than a
    // corner of `/catalog`: a plan is not a product — it is priced by one — and
    // the two answer different questions, which `/membership/plans` keeps
    // separate from `/catalog/products`. Anonymous and cacheable; the route file
    // argues both.
    { scope: "public", prefix: "/membership", plugin: publicMembershipPlanRoutes },
    { scope: "public", prefix: "/cart", feature: "cart", plugin: cartRoutes },
    { scope: "public", prefix: "/shipping", feature: "shipping", plugin: shippingRoutes },
    { scope: "public", prefix: "/checkout", feature: "checkout", plugin: checkoutRoutes },
    // guest order lookup
    { scope: "public", prefix: "/orders", feature: "checkout", plugin: orderLookupRoutes },
    { scope: "public", prefix: "/webhooks", plugin: carrierWebhookRoutes },
    // Sale rules hang off a content type but are guarded per panel, not by the
    // content capability — so they register as their own group (M29 T29.4).
    { scope: "admin", prefix: "/content-types", plugin: adminSaleRulesRoutes },
    { scope: "admin", prefix: "/tax", plugin: adminTaxRoutes },
    // A buyer's VAT id / exemption is PII, so it sits behind `orders:manage`
    // rather than the tax group's `settings:manage` (M29 T29.8).
    { scope: "admin", prefix: "/tax", plugin: adminCustomerTaxRoutes },
    // Customer groups + price lists (M29 T29.10): the segments are shop config
    // (`settings:manage`), putting a person in one is a customer record
    // (`users:manage`), so the guards are per-route inside the group.
    { scope: "admin", prefix: "/commerce", plugin: adminCustomerGroupRoutes },
    // Granting and revoking a membership (M48 T48.1d, #1279), on the customer
    // beside their groups: `subscriptions.process`, not the plans' permission.
    { scope: "admin", prefix: "/commerce", plugin: adminCustomerMembershipRoutes },
    { scope: "admin", prefix: "/inventory", plugin: adminInventoryRoutes },
    { scope: "admin", prefix: "/inventory", plugin: adminStocktakeRoutes },
    { scope: "admin", prefix: "/claims", plugin: adminClaimRoutes },
    { scope: "admin", prefix: "/refund-attempts", plugin: adminRefundAttemptRoutes },
    // Authored per-currency prices hang off the entry (M29 T29.9).
    { scope: "admin", prefix: "/entries", plugin: adminEntryPriceRoutes },
    { scope: "admin", prefix: "/orders", feature: "checkout", plugin: adminOrderRoutes },
    // Invoices and credit notes across orders (#1470 D1), guarded by the orders'
    // own permissions.
    {
      scope: "admin",
      prefix: "/fiscal-documents",
      feature: "checkout",
      plugin: adminFiscalDocumentRoutes,
    },
    {
      scope: "admin",
      prefix: "/reservations",
      feature: "checkout",
      plugin: adminReservationRoutes,
    },
    {
      scope: "admin",
      prefix: "/order-workflow",
      feature: "checkout",
      plugin: adminOrderWorkflowRoutes,
    },
    { scope: "admin", prefix: "/shipping", feature: "shipping", plugin: adminShippingRoutes },
    // The gift wrapping a basket may choose, priced per currency.
    {
      scope: "admin",
      prefix: "/gift-packaging",
      feature: "cart",
      plugin: adminGiftPackagingRoutes,
    },
    { scope: "admin", prefix: "/coupons", feature: "coupons", plugin: adminCouponRoutes },
    // The promotion behind the codes (M55 T55.4c). Its own prefix rather than a
    // sub-path of `/coupons`: a rulebook outlives any one code and T55.4d puts
    // several codes behind one.
    {
      scope: "admin",
      prefix: "/coupon-rulebooks",
      feature: "coupons",
      plugin: adminCouponRulebookRoutes,
    },
    // Scheduled sales are the same commercial decision as a coupon (M29 T29.11).
    { scope: "admin", prefix: "/campaigns", feature: "coupons", plugin: adminCampaignRoutes },
    // What a membership IS, and what it unlocks (M48 T48.1a). Granting one to a
    // named customer is a different power and lives on its own surface.
    { scope: "admin", prefix: "/membership-plans", plugin: adminMembershipPlanRoutes },
    // Every customer's memberships in one list (#1470 D8).
    { scope: "admin", prefix: "/memberships", plugin: adminMembershipRoutes },
  ],
  workers: [
    { queue: QueueName.ReservationRelease, start: startReservationReleaseWorker },
    { queue: QueueName.OrderAutoTransition, start: startOrderAutoTransitionWorker },
    { queue: QueueName.CommerceOpsAlert, start: startCommerceOpsAlertWorker },
    { queue: QueueName.InvoiceRender, start: startInvoiceRenderWorker },
    { queue: QueueName.SubscriptionLifecycle, start: startSubscriptionLifecycleWorker },
    { queue: QueueName.OrderCloseSweep, start: startOrderCloseSweepWorker },
  ],
  // M76 T76.2: its jobs on the kernel's reminder queue, which that queue's
  // worker runs by name.
  jobs: COMMERCE_REMINDER_JOBS,
  schedules: [
    {
      key: "reservation-release",
      queue: QueueName.ReservationRelease,
      install: () => scheduleReservationRelease(RESERVATION_RELEASE_INTERVAL_MS),
      // M72 T72.9: the one sweep checkout's switch does not stop. Its draft
      // orders wait for checkout; the stock their holds keep does not.
      alwaysRuns:
        "a reservation holds stock, and is released on its own clock whatever the switches say, " +
        "or turning the shop off would keep the stock held for good. Expiring draft orders is the " +
        "part that waits for `checkout`.",
    },
    // M48 T48.3b — hourly. A membership boundary is a DATE, and the entitlement
    // resolver already stops at it; the sweep tidies the row and sends the
    // notice rather than enforcing access, so it can afford a slow cadence.
    {
      key: "subscription-lifecycle",
      queue: QueueName.SubscriptionLifecycle,
      install: () => scheduleSubscriptionLifecycle(SUBSCRIPTION_LIFECYCLE_INTERVAL_MS),
      alwaysRuns:
        "a subscription is a contract already made: its renewals, its grace and its end are owed " +
        "whether or not the shop is taking new orders.",
    },
    {
      key: "order-auto-transition",
      queue: QueueName.OrderAutoTransition,
      install: () => scheduleOrderAutoTransitions(ORDER_AUTO_TRANSITION_INTERVAL_MS),
      feature: "checkout",
    },
    // M50 T50.5b — daily. The window is measured in days, so a faster cadence
    // buys nothing, and a close is the hardest action here to undo.
    {
      key: "order-close-sweep",
      queue: QueueName.OrderCloseSweep,
      install: () => scheduleOrderCloseSweep(ORDER_CLOSE_SWEEP_INTERVAL_MS),
      feature: "checkout",
    },
    {
      key: "commerce-ops-alert",
      queue: QueueName.CommerceOpsAlert,
      install: () => scheduleCommerceOpsAlerts(COMMERCE_OPS_ALERT_INTERVAL_MS),
      // Stale exchange rates and expiring tax rates: what the catalogue prices
      // with, so the catalogue's switch and not checkout's.
      feature: "catalog",
    },
    // M55 T55.1b — six-hourly. It rides the reminder queue rather than adding a
    // seventh clock; the cadence is its own because a repeatable job carries one
    // per job name.
    {
      key: "price-sample",
      queue: QueueName.NotificationReminder,
      install: () => schedulePriceSampling(PRICE_SAMPLE_INTERVAL_MS),
      feature: "catalog",
    },
    // #65: hourly, the most the two sales-led sorts may be behind.
    {
      key: "product-rankings",
      queue: QueueName.NotificationReminder,
      install: () => scheduleProductRankings(PRODUCT_RANKINGS_INTERVAL_MS),
      feature: "catalog",
    },
    // #295, D-016 — every minute each: what a shop front that keeps rendered
    // pages is told by webhook and no write can say. With the catalogue off
    // there is no page to rebuild; what moved meanwhile is told when it is back.
    {
      key: "campaign-edges",
      queue: QueueName.NotificationReminder,
      install: () => scheduleCampaignEdges(CAMPAIGN_EDGES_INTERVAL_MS),
      feature: "catalog",
    },
    {
      key: "unit-offers",
      queue: QueueName.NotificationReminder,
      install: () => scheduleUnitOffers(UNIT_OFFERS_INTERVAL_MS),
      feature: "catalog",
    },
    // M55 T55.5 — daily. Close-to-close between days, so a faster cadence would
    // re-read one pair of bars and tell nobody anything new.
    {
      key: "watchlist-alerts",
      queue: QueueName.NotificationReminder,
      install: () => scheduleWatchlistAlerts(WATCHLIST_ALERT_INTERVAL_MS),
      feature: "catalog",
    },
    // M51 T51.8a — the return queue's alarm, on the reminder queue it rode as
    // the kernel scan's rider until M76 T76.2 (#1314).
    {
      key: "claim-sla",
      queue: QueueName.NotificationReminder,
      install: () => scheduleClaimSlaSweep(CLAIM_SLA_INTERVAL_MS),
      alwaysRuns:
        "a return already raised is owed an answer whether or not the shop takes new orders, " +
        "so its ageing alarm runs with checkout off, as it always has.",
    },
    {
      key: "invoice-overdue",
      queue: QueueName.NotificationReminder,
      install: () => scheduleInvoiceOverdueSweep(INVOICE_OVERDUE_INTERVAL_MS),
      alwaysRuns:
        "an invoice already issued on terms falls due whether or not the shop takes new orders.",
    },
    // #1278 — every minute, on the stock clock's queue. How a restock reaches
    // the back-in-stock waitlist.
    {
      key: "waitlist-sweep",
      queue: QueueName.ReservationRelease,
      install: () => scheduleWaitlistSweep(WAITLIST_SWEEP_INTERVAL_MS),
      feature: "catalog",
    },
    {
      key: "invoice-render-sweep",
      queue: QueueName.InvoiceRender,
      install: () => scheduleInvoiceRenderSweep(INVOICE_RENDER_SWEEP_INTERVAL_MS),
      alwaysRuns: "it deletes expired invoice renders on their clock; the documents stay.",
    },
  ],
  // M72 T72.3 AC4: the stored order and claim workflows name only effects, and
  // events, this composition holds; otherwise neither the app nor the worker
  // starts.
  lifecycle: { verify: assertStoredWorkflowKeys },
});
