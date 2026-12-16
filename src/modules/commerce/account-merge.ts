import {
  defineAccountMergeStep,
  mergeBlocked,
  moveRowsWhereFree,
  type AccountMergeStep,
} from "../kernel/public/accounts.js";

/**
 * Commerce's part of a merge of two accounts (M81 T81.12, D81.10): the rows a
 * single statement cannot re-point, because the survivor may already have one
 * of its own. Everything else of commerce's that is the person's `moves`
 * (`models.ts` says which, and why the rest stays).
 *
 * In each, the survivor's row wins and the absorbed account's is left with
 * it: nothing here deletes a basket, a trial or a profile.
 */

/** One cart per organisation. Where both have one there, the survivor's is the cart. */
const carts = defineAccountMergeStep({
  key: "commerce.carts",
  order: 600,
  async run(tx, context) {
    const { moved, stayed } = await moveRowsWhereFree(
      tx,
      "Cart",
      { column: "userId", unique: [["organizationId"]] },
      context,
    );
    return { cartsMoved: moved, cartsLeft: stayed };
  },
});

/**
 * Memberships. A trial of a plan is used once per person, so the absorbed
 * account's moves only where the survivor has not used that plan's.
 *
 * Two ACTIVE memberships in one plan category cannot belong to one account
 * (`subscriptions_one_active_per_category_idx`), and which of the two a
 * person keeps, with what refund, is not something a merge can decide: it is
 * blocked with the reason `membership_conflict` until one is ended.
 */
const memberships = defineAccountMergeStep({
  key: "commerce.memberships",
  order: 610,
  async run(tx, context) {
    const { fromUserId, intoUserId } = context;
    const active = await tx.subscription.findMany({
      where: { userId: { in: [fromUserId, intoUserId] }, status: "ACTIVE" },
      select: { userId: true, planCategoryId: true },
    });
    const mine = new Set(
      active.filter((row) => row.userId === intoUserId).map((row) => row.planCategoryId),
    );
    if (active.some((row) => row.userId === fromUserId && mine.has(row.planCategoryId))) {
      throw mergeBlocked("membership_conflict");
    }
    const subscriptions = await tx.subscription.updateMany({
      where: { userId: fromUserId },
      data: { userId: intoUserId },
    });
    const trials = await moveRowsWhereFree(
      tx,
      "MembershipTrial",
      { column: "userId", unique: [["planId"]] },
      context,
    );
    return { membershipsMoved: subscriptions.count, trialsMoved: trials.moved };
  },
});

/** One tax profile per account: the survivor's stands, and fills in only where it has none. */
const customerRecords = defineAccountMergeStep({
  key: "commerce.customer_records",
  order: 620,
  async run(tx, context) {
    const { moved } = await moveRowsWhereFree(
      tx,
      "CustomerTaxProfile",
      { column: "userId", unique: [[]] },
      context,
    );
    return { taxProfilesMoved: moved };
  },
});

export const COMMERCE_MERGE_STEPS: readonly AccountMergeStep[] = Object.freeze([
  carts,
  memberships,
  customerRecords,
]);
