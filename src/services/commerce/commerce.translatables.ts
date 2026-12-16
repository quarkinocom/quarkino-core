import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineTranslatable } from "../i18n/translatable-define.js";

/**
 * Commerce's translatable types (M29, M76 T76.2 #1318): the copy a customer
 * reads beside a price, a coupon, a delivery option or an order. Each is
 * guarded by the capability that owns its CRUD, so translating a name never
 * widens who can touch it.
 *
 * 🔴 NOT here, deliberately (#1101): `shippingZone`, `taxClass`, `taxZone`,
 * `customerGroup` and `priceList`. Each was registered and read by nothing —
 * the translate surface offered it, the write answered 200, and no reader in
 * any locale ever saw the result. Their names are read only by the operators
 * who write them: checkout carries a zone's KEY, an invoice labels tax from the
 * rate's own component labels, and a price carries its list's id. Their stored
 * rows were deleted by migration `20260921120000`, so a type registered again
 * starts from nothing rather than from translations nobody reviewed. Register
 * one again only together with its reader — `translatable-has-a-reader.test.ts`
 * fails otherwise.
 */

const byId = (id: string) => ({ where: { id } });

export const couponTranslatable = defineTranslatable({
  type: "coupon",
  fields: [{ field: "description" }],
  surface: {
    kind: "fields",
    capability: "coupons:manage",
    // findFirst, not findUnique: an id alone is a unique key, and a row from
    // another organisation must come back as "not found" rather than as a row.
    loadOne: (id, organizationId) =>
      prisma.coupon.findFirst({
        where: { id, ...whereForOrg("own_org", organizationId) },
      }),
    loadAll: (organizationId) =>
      prisma.coupon.findMany({ where: whereForOrg("own_org", organizationId) }),
    idOf: (r) => String(r.id),
  },
});

export const shippingMethodTranslatable = defineTranslatable({
  type: "shippingMethod",
  fields: [{ field: "title", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "shipping:manage",
    loadOne: (id) => prisma.shippingMethod.findUnique(byId(id)),
    loadAll: () => prisma.shippingMethod.findMany(),
    idOf: (r) => String(r.id),
  },
});

/**
 * The currency CODE is machine-stable (D1) — only its human name and the glyph
 * a language writes it with are translatable (M29 T29.1): author-facing copy,
 * under `settings:manage` as the currency's own admin is.
 */
export const currencyTranslatable = defineTranslatable({
  type: "currency",
  fields: [
    { field: "name", maxLength: 100 },
    { field: "symbol", maxLength: 8 },
  ],
  surface: {
    kind: "fields",
    capability: "settings:manage",
    loadOne: (code) => prisma.currency.findUnique({ where: { code } }),
    loadAll: () => prisma.currency.findMany(),
    idOf: (r) => String(r.code),
  },
});

/**
 * An order state's name, which a CUSTOMER reads in the `order.state_changed`
 * email (#1101) — `order/workflow/state-label.ts` reads it. A built-in state
 * also carries a `nameKey` (message catalogue); an operator's translation for
 * the exact locale wins over it, and a custom state has only this. A commerce
 * label surface (M29 T29.18d); the other five T29.18d registered left with
 * #1101 — nothing read them.
 */
export const orderStateTranslatable = defineTranslatable({
  type: "orderState",
  fields: [{ field: "name", maxLength: 200 }],
  surface: {
    kind: "fields",
    capability: "orders:manage",
    loadOne: (id) => prisma.orderState.findUnique(byId(id)),
    loadAll: () => prisma.orderState.findMany(),
    idOf: (r) => String(r.id),
  },
});

/**
 * A campaign's BADGE, which a customer reads beside every discounted price
 * (#1118) — `catalog/campaign-badge.ts` reads it, at the edge where the
 * reader's language is known. Only the badge: a campaign's NAME is the
 * operator's own label, and #1101 removed it for having no reader.
 */
export const campaignTranslatable = defineTranslatable({
  type: "campaign",
  fields: [{ field: "badgeLabel", maxLength: 60 }],
  surface: {
    kind: "fields",
    capability: "coupons:manage",
    loadOne: (id) => prisma.campaign.findUnique(byId(id)),
    loadAll: () => prisma.campaign.findMany(),
    idOf: (r) => String(r.id),
  },
});

export const COMMERCE_TRANSLATABLES = [
  couponTranslatable,
  shippingMethodTranslatable,
  currencyTranslatable,
  orderStateTranslatable,
  campaignTranslatable,
];
