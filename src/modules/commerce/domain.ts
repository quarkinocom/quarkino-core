import { heldHere, orderedHere, waitsHere } from "../../services/order/person-relation.js";
import { COMMERCE_MERGE_STEPS } from "./account-merge.js";
import {
  CAMPAIGN_CHANGED,
  CAMPAIGN_ENDED,
  CAMPAIGN_STARTED,
  ORDER_PLACED,
  ORDER_STATE_CHANGED,
  PRICE_CHANGED,
  UNIT_AVAILABILITY_CHANGED,
} from "./public/events.js";
import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { ALL_SALE_PANELS } from "../../services/commerce/sale-rules/panels.js";
import { catalogFilters } from "../../services/content/filters/catalog.filters.js";
import { reminderScanners } from "../../services/notifications/reminders/scanners.js";
import { claimEffects } from "../../services/order/claim/effects.js";
import { orderEffects } from "../../services/order/workflow/effects.js";
import { catalogEvents } from "../../services/notifications/events/catalog.events.js";
import { returnEvents } from "../../services/notifications/events/claim.events.js";
import { commerceEvents } from "../../services/notifications/events/commerce.events.js";
import { inventoryEvents } from "../../services/notifications/events/inventory.events.js";
import { membershipEvents } from "../../services/notifications/events/membership.events.js";
import { paidOrderOpsEvents } from "../../services/notifications/events/ops.events.js";
import { orderEvents } from "../../services/notifications/events/order.events.js";
import { BUILT_IN_LINE_KINDS, LINE_KIND_OPTIONS } from "../../services/catalog/product-kind.js";
import {
  COMMERCE_RECIPE_KINDS,
  COMMERCE_RECIPE_RECORDS,
} from "../../services/commerce/recipe-kinds.js";
import { CART_LINE_VALIDATE, PRICE_ADJUST } from "./public/filter-points.js";
import { LINE_KINDS } from "./public/line-kinds.js";
import { COMMERCE_TRANSLATABLES } from "../../services/commerce/commerce.translatables.js";
import { unitsFollowTheEntry } from "../../services/inventory/entry-availability.decorator.js";
import { offersOnCuratedLists } from "../../services/catalog/entry-offers.decorator.js";
import { variantsOnTheProductPage } from "../../services/catalog/variant-read.js";
import { COMMERCE_WALLET_ENTRY_KINDS } from "../../services/commerce/wallet-entry-kinds.js";
import { conversionFeeFromSaleRules } from "../../services/commerce/wallet-conversion-fee.decorator.js";
import { documentRendersRemoved } from "../../services/invoice/render.service.js";
import { orderPayableKind } from "../../services/order/order-payable-kind.js";
import { ordersOfPerson } from "../../services/order/person-summary.js";
import { commerceOrderStore } from "../../services/order/order-store.js";
import { stockLocationForNewOrganizations } from "../../services/inventory/new-organization.decorator.js";
import { guestOrdersFollowTheAddress } from "../../services/order/guest-orders.decorator.js";
import { ordersTakeUnrecordedGatewayEvents } from "../../services/checkout/stripe-webhook.service.js";

/**
 * Commerce's domain registries (M72 T72.3): orders, money, stock and
 * memberships; the catalogue's filters; sale rules; the reminders it sends; and
 * the guards and effects its order and claim workflows name. And where a module
 * may adjust a price or refuse a cart line (M76 T76.4), and the kinds of line
 * an order carries, which a module may add to (M76 T76.5).
 */
export const COMMERCE_DOMAIN = {
  notificationEvents: [
    ...orderEvents,
    ...paidOrderOpsEvents,
    ...commerceEvents,
    ...inventoryEvents,
    ...catalogEvents,
    ...returnEvents,
    ...membershipEvents,
  ],
  contentFilters: [...catalogFilters],
  salePanels: [...ALL_SALE_PANELS],
  reminderScanners: [...reminderScanners],
  orderEffects: [...orderEffects],
  claimEffects: [...claimEffects],
  // M72 T72.5: the capabilities orders and the desk, money, coupons, shipping, stock, returns and memberships.
  capabilities: capabilitiesNamed([
    "orders:manage",
    "orders:author",
    "orders:report",
    "order_reopen:manage",
    "order_refund_resolve:manage",
    "order_desk:manage",
    "order_desk:author",
    "order_discounts:manage",
    "order_payments:manage",
    "order_unpublished:manage",
    "tax_confirm:manage",
    "coupons:manage",
    "coupon_release:manage",
    "coupon_publish:manage",
    "shipping:manage",
    "inventory_config:manage",
    "inventory_cost:manage",
    "costing_policy:manage",
    "stocktake:manage",
    "stocktake_review:manage",
    "claims:manage",
    "subscriptions:manage",
    "subscriptions:report",
  ]),
  filterPoints: [PRICE_ADJUST, CART_LINE_VALIDATE],
  domainEvents: [
    ORDER_PLACED,
    ORDER_STATE_CHANGED,
    CAMPAIGN_CHANGED,
    CAMPAIGN_STARTED,
    CAMPAIGN_ENDED,
    PRICE_CHANGED,
    UNIT_AVAILABILITY_CHANGED,
  ],
  strategySlots: [LINE_KINDS],
  // M80 T80.3: and the ledger entries an order writes, in the wallet's registry.
  // M81 T81.8: and an order as something that can be paid for, in the payments
  // module's registry of payable kinds.
  // #182 C6: and a buyer's own order, for a module that keeps none (the
  // helpdesk's "contact the seller"), in the kernel's `kernel.references.orders`.
  strategies: [
    ...BUILT_IN_LINE_KINDS,
    ...COMMERCE_WALLET_ENTRY_KINDS,
    orderPayableKind,
    commerceOrderStore,
  ],
  // #1303: the kinds, as the options of the product editor's `product_kind`.
  fieldOptionSources: [LINE_KIND_OPTIONS],
  // M76 T76.2 (#1318): the copy a customer reads beside a price, a coupon, a
  // delivery option or an order, translatable in the mapping store.
  translatables: COMMERCE_TRANSLATABLES,
  // M81 T81.12: what a merge of two accounts does to the rows of this module
  // that exist once per person.
  accountMergeSteps: COMMERCE_MERGE_STEPS,
  // #222: how many orders a person has, and what they spent.
  personSummaries: [ordersOfPerson],
  // Who is an organisation's customer.
  personRelations: [orderedHere, heldHere, waitsHere],
  // B8: a document's rendered pages go before it when a postponed erasure of it
  // is carried out.
  erasureDischargeSteps: [documentRendersRemoved],
  // M79: a product's units follow an availability edited on its entry, and its
  // page carries its variants, neither of which content names.
  // M80 T80.2: what converting between a customer's wallets costs is a sale
  // rule, answered where the wallet module asks.
  // M81 T81.8: and a gateway's event about an order the payment ledger has no
  // attempt for (one that predates the ledger, a refund made at the gateway)
  // is taken by the order workflow, answered where the payments module asks.
  decorators: [
    unitsFollowTheEntry,
    variantsOnTheProductPage,
    offersOnCuratedLists,
    conversionFeeFromSaleRules,
    ordersTakeUnrecordedGatewayEvents,
    guestOrdersFollowTheAddress,
    stockLocationForNewOrganizations,
  ],
  // M76 D76.9: a recipe's product fields, products, shipping and tax, and how
  // a recipe's rows of each are taken back.
  recipeStepKinds: COMMERCE_RECIPE_KINDS,
  recipeRecords: COMMERCE_RECIPE_RECORDS,
} satisfies Contributions;
