import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the commerce module's organisation-scoped tables, in the organisation it
 * is asked for (M33 T33.5b; split by owner in M72 T72.7). The leakage matrix
 * (`test/integration/organization-leakage-matrix.test.ts`) reads every unit's
 * kit, composed or not, and fails on a scoped model whose owner's kit has no
 * factory for it.
 */
export const COMMERCE_ROW_FACTORIES: RowFactoryKit = {
  // A shop's wrapping catalogue: an option read by a basket of another
  // organisation would be offered, and charged, where it was never set up.
  GiftPackagingOption: (organizationId) =>
    prisma.giftPackagingOption.create({
      data: { organizationId, key: `box-${uid()}`, name: "Box" },
    }),
  // M48 T48.1a. The plan needs its category first, and the category must be in
  // the SAME organisation — a plan pointing at another tenant's category is
  // refused by the service, so building one here would prove nothing.
  MembershipPlanCategory: (organizationId) =>
    prisma.membershipPlanCategory.create({
      data: { organizationId, key: `cat-${uid()}`, name: "Tier" },
    }),
  MembershipPlan: async (organizationId) => {
    const category = await prisma.membershipPlanCategory.create({
      data: { organizationId, key: `cat-${uid()}`, name: "Tier" },
    });
    return prisma.membershipPlan.create({
      data: {
        organizationId,
        key: `plan-${uid()}`,
        name: "Gold",
        categoryId: category.id,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
      },
    });
  },
  Cart: (organizationId) => prisma.cart.create({ data: { organizationId, token: uid() } }),
  // M38, D38.3 — a place belongs to the organisation whose stock it holds. Its
  // key is unique PER organisation, so both sides can hold the same one, which
  // is what makes the narrowing worth asserting rather than incidental.
  StockLocation: (organizationId) =>
    prisma.stockLocation.create({
      data: { organizationId, key: `loc-${uid()}`, name: "Warehouse" },
    }),
  // M67 T67.6 — a registered warranty. Needs a piece and a paid order, so the
  // factory builds the whole chain inside the organisation it is asked for:
  // a registration that borrowed another tenant's order would make the matrix
  // pass for the wrong reason.
  WarrantyRegistration: async (organizationId) => {
    const unit = await prisma.productUnit.create({
      data: {
        organizationId,
        translationGroupId: `grp-${uid()}`,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    const item = await prisma.inventoryItem.create({
      data: { productUnitId: unit.id, organizationId, serial: `WR-${uid()}` },
    });
    const order = await prisma.order.create({
      data: {
        organizationId,
        orderNumber: `O-${uid()}`,
        email: `buyer-${uid()}@x.com`,
        stateKey: "processing",
        currency: "EUR",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    return prisma.warrantyRegistration.create({
      data: {
        organizationId,
        inventoryItemId: item.id,
        orderId: order.id,
        email: `buyer-${uid()}@x.com`,
        startsAt: new Date("2026-01-01"),
        endsAt: new Date("2027-01-01"),
        months: 12,
      },
    });
  },
  // M67 T67.4 — a count of one organisation's shelf. `StocktakeLine` is
  // via-scoped through this one and therefore has no factory of its own, which
  // is the rule the matrix already applies to `StockMovement`.
  Stocktake: (organizationId) => prisma.stocktake.create({ data: { organizationId } }),
  // M67 T67.1 — the costing method in force. `effectiveFrom` is made unique per
  // call rather than shared: the model's own unique index is
  // (organizationId, effectiveFrom), and two organisations sharing a date is
  // fine, but the matrix builds several rows per run and a fixed date would
  // collide inside one organisation and fail for a reason that has nothing to
  // do with leakage.
  InventoryCostingPolicy: (organizationId) =>
    prisma.inventoryCostingPolicy.create({
      data: {
        organizationId,
        method: "FIFO",
        effectiveFrom: new Date(Date.now() + Math.floor(Math.random() * 1_000_000)),
      },
    }),
  // M38 T38.2a — the item's organisation is a copy of its unit's, so the factory
  // makes both. Both sides can hold the same SERIAL, which is exactly the
  // narrowing worth asserting: per organisation, never globally.
  InventoryItem: async (organizationId) => {
    const unit = await prisma.productUnit.create({
      data: {
        organizationId,
        translationGroupId: `grp-${uid()}`,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    return prisma.inventoryItem.create({
      data: { productUnitId: unit.id, organizationId, serial: "SHARED-SERIAL" },
    });
  },
  // M38 D38.5 — stock carries its own organisation because a translation group
  // is not a table. Both sides can hold a unit of the same GROUP id, which is
  // what makes the narrowing worth asserting.
  ProductUnit: async (organizationId, side) =>
    prisma.productUnit.create({
      data: {
        organizationId,
        translationGroupId: `grp-${uid()}`,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
        isImplicit: side === "A",
      },
    }),
  // #1347 — keyed by translation group like a unit. Both sides hold the same
  // option and value; the group is fresh per call, since the matrix builds more
  // than one row in an organisation and the unique index would refuse a second.
  ProductOptionMedia: (organizationId) =>
    prisma.productOptionMedia.create({
      data: {
        organizationId,
        translationGroupId: `grp-${uid()}`,
        optionKey: "colour",
        value: "black",
      },
    }),
  Coupon: async (organizationId) => {
    const rulebook = await prisma.couponRulebook.create({
      data: { organizationId, name: `RB-${uid()}` },
    });
    return prisma.coupon.create({
      data: {
        organizationId,
        code: `C-${uid()}`.toUpperCase(),
        rules: {},
        rulebookId: rulebook.id,
      },
    });
  },
  CouponRedemption: async (organizationId) => {
    const rulebook = await prisma.couponRulebook.create({
      data: { organizationId, name: `RB-${uid()}` },
    });
    const coupon = await prisma.coupon.create({
      data: {
        organizationId,
        code: `C-${uid()}`.toUpperCase(),
        rules: {},
        rulebookId: rulebook.id,
      },
    });
    const order = await prisma.order.create({
      data: {
        organizationId,
        orderNumber: `LM-${uid()}`,
        email: `lm-${uid()}@example.test`,
        currency: "EUR",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    return prisma.couponRedemption.create({
      data: {
        organizationId,
        couponId: coupon.id,
        rulebookId: rulebook.id,
        orderId: order.id,
      },
    });
  },
  CouponRulebook: (organizationId) =>
    prisma.couponRulebook.create({ data: { organizationId, name: `RB-${uid()}` } }),
  CouponRulebookVersion: async (organizationId) => {
    const rulebook = await prisma.couponRulebook.create({
      data: { organizationId, name: `RB-${uid()}` },
    });
    return prisma.couponRulebookVersion.create({
      data: { organizationId, rulebookId: rulebook.id, version: 1, rules: [] },
    });
  },
  Order: (organizationId) =>
    prisma.order.create({
      data: {
        organizationId,
        orderNumber: `O-${uid()}`,
        email: `o-${uid()}@x.com`,
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    }),
};
