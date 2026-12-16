import { prisma } from "./db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";

/**
 * A coupon, with the rulebook every coupon must have (M55 T55.4a).
 *
 * `Coupon.rulebookId` is NOT NULL, so a coupon created straight through Prisma
 * is no longer a coupon the application could produce. `createCoupon` gives a
 * code with no named rulebook one of its own, carrying the same rules; this
 * mirrors that, so a fixture and the real write path build the same shape.
 *
 * The argument is Prisma's own `{ data }` on purpose — the fixtures that call
 * this were `prisma.coupon.create({ data })` and the difference between them
 * and this is meant to be the rulebook and nothing else.
 *
 * Pass `rulebookId` in `data` to put several codes behind ONE promotion, which
 * is the case rulebooks exist for and the one a fixture could not express
 * before.
 */
type CouponData = Omit<Prisma.CouponUncheckedCreateInput, "rulebookId"> & { rulebookId?: string };

async function rulebookFor(coupon: CouponData): Promise<string> {
  if (coupon.rulebookId) return coupon.rulebookId;
  const created = await prisma.couponRulebook.create({
    data: {
      organizationId: coupon.organizationId ?? "org_root",
      name: String(coupon.description ?? coupon.code),
      draftRules: (coupon.rules ?? []) as Prisma.InputJsonValue,
    },
  });
  return created.id;
}

export async function makeCoupon(args: { data: CouponData }) {
  const rulebookId = await rulebookFor(args.data);
  return prisma.coupon.create({ data: { ...args.data, rulebookId } });
}

/** The same, for a fixture that wrote several codes in one `createMany`. */
export async function makeCoupons(args: { data: CouponData[] }) {
  for (const row of args.data) await makeCoupon({ data: row });
}

/** The same, for a fixture that upserted by code. */
export async function upsertCoupon(args: {
  where: { code: string };
  update: Prisma.CouponUncheckedUpdateInput;
  create: CouponData;
}) {
  const existing = await prisma.coupon.findUnique({ where: args.where });
  if (existing) return prisma.coupon.update({ where: args.where, data: args.update });
  return makeCoupon({ data: args.create });
}
