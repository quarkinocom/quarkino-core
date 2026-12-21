import { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";

/**
 * Is what is in this basket a membership the buyer can be sold? (F-153, F-161)
 *
 * Asked at the cart's add and again at checkout, before any money:
 *
 * - the product of a plan that is no longer on sale is refused. It used to
 *   settle, grant nothing and flag nothing: paid, with nothing to show;
 * - another plan of the category the buyer already holds is refused, and so are
 *   two plans of one category in the same basket, because only one can be
 *   active. The SAME plan is allowed: buying it again extends the term;
 * - a membership is bought once at a time: its line has quantity 1.
 *
 * Costs nothing for a basket with no plan in it: one read of the plans the
 * products price, which is empty.
 */
export async function assertMembershipsPurchasable(input: {
  userId: string | null;
  lines: readonly { productEntryId: string; quantity?: number }[];
}): Promise<void> {
  const entryIds = [...new Set(input.lines.map((l) => l.productEntryId))];
  if (entryIds.length === 0) return;
  const plans = await prisma.membershipPlan.findMany({
    where: { productEntryId: { in: entryIds } },
    select: { id: true, active: true, categoryId: true, productEntryId: true },
  });
  if (plans.length === 0) return;

  if (plans.some((plan) => !plan.active)) {
    throw new ConflictError({ messageKey: "membership.plan_not_on_sale" });
  }
  for (const plan of plans) {
    const bought = input.lines.filter((l) => l.productEntryId === plan.productEntryId);
    if (bought.some((l) => (l.quantity ?? 1) !== 1)) {
      throw new ConflictError({ messageKey: "membership.quantity_must_be_one" });
    }
  }
  const categories = plans.map((plan) => plan.categoryId);
  if (new Set(categories).size !== categories.length) {
    throw new ConflictError({ messageKey: "membership.already_active_in_category" });
  }
  if (!input.userId) return;

  const held = await prisma.subscription.findMany({
    where: { userId: input.userId, status: "ACTIVE", planCategoryId: { in: categories } },
    select: { planId: true, planCategoryId: true },
  });
  for (const subscription of held) {
    const wanted = plans.find((plan) => plan.categoryId === subscription.planCategoryId);
    if (wanted && wanted.id !== subscription.planId) {
      throw new ConflictError({ messageKey: "membership.already_active_in_category" });
    }
  }
}
