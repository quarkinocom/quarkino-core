import { checkDeleteCoupon, deleteCouponForAdmin } from "../coupon/coupon-admin.service.js";
import { defineBulkAction } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/** Coupon bulk actions. */
export const couponsBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "coupons",
    action: "delete",
    label: "Delete",
    capability: "coupons:manage",
    feature: "coupons",
    check: async (id, _params, ctx) => {
      await checkDeleteCoupon(id, ctx.organizationId);
    },
    run: async (id, _params, ctx) => {
      await deleteCouponForAdmin(id, ctx.organizationId);
    },
  }),
];
