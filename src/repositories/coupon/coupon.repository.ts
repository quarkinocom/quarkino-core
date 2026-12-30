import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { assertRulebookInOrganization, createRulebook } from "./coupon-rulebook.repository.js";
import { ConflictError } from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { deleteIfPresent } from "../../database/claim.js";

/** Codes are matched case-insensitively (stored upper-cased). */
/**
 * What every coupon read carries beside the row (#830).
 *
 * `publishedVersionId` is the one fact that decides whether `Coupon.rules` is
 * read by anything: `resolveRules` falls back to the column ONLY when the
 * rulebook has no published version. Two coupons with identical DTOs behaved
 * differently and nothing in the payload said why, which is what made the bug
 * undiagnosable from this API. It is an `include` rather than a second query so
 * the list does not become N+1 to answer it.
 */
const withRulebook = { rulebook: { select: { publishedVersionId: true, name: true } } } as const;

/**
 * A code, within the organisation whose basket or order it is for (#1076).
 *
 * Codes are unique across the instance, so a bare lookup by code answered for
 * any organisation's promotion: the storefront attached another shop's code to
 * its basket (and judged it under that shop's rules) before dropping it on the
 * next read, and the 200 it answered in the meantime told the caller the code
 * existed. There is no unscoped lookup by code any more — the organisation is
 * part of the question, and a code outside it is simply not found, which is
 * the same answer an unknown code gets.
 */
export function findCouponByCodeInOrganization(code: string, organizationId: string) {
  return prisma.coupon.findFirst({
    where: { code: code.trim().toUpperCase(), ...whereForOrg("own_org", organizationId) },
    include: withRulebook,
  });
}

/**
 * One coupon, within the acting organisation.
 *
 * Narrowed even though the id is unique: a caller must not learn that another
 * organisation's coupon exists by getting a different answer for a real id than
 * for a made-up one. The service turns the `null` into a 404 either way.
 */
export function findCouponById(id: string, organizationId: string) {
  return prisma.coupon.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    include: withRulebook,
  });
}

export async function listCouponsPage({
  skip,
  take,
  filter,
  orderBy,
  organizationId,
}: {
  skip: number;
  take: number;
  /** The list contract's date-range predicate and sort (#544 T544.4). */
  filter?: Prisma.CouponWhereInput;
  orderBy?: Prisma.CouponOrderByWithRelationInput[];
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
}) {
  // The SAME fragment on both, which is the point of building it once: a list
  // narrowed and a total that is not is the leak #531 fixed for settings —
  // the page looks right and the count gives away how many rows exist.
  const where = { ...(filter ?? {}), ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await prisma.$transaction([
    prisma.coupon.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "desc" },
      skip,
      take,
      include: withRulebook,
    }),
    prisma.coupon.count({ where }),
  ]);
  return { rows, total };
}

export interface CreateCouponData {
  /**
   * The acting organisation. REQUIRED, and not defaulted (#826).
   *
   * This was `const organizationId = ROOT_ORGANIZATION_ID;` in the function
   * body — not a parameter with a fallback but a local constant, so no caller
   * could have passed anything else and none of them looked wrong. Every read
   * beside it (`findCouponById`, `listCouponsPage`) has narrowed by the acting
   * organisation since M33 T33.5b, so a coupon minted by a non-root operator
   * answered 201 and then 404 to its own author, while staying live in the
   * cart and editable by the root organisation that did not write it.
   */
  organizationId: string;
  code: string;
  description?: string | null;
  isActive?: boolean;
  rules: Prisma.InputJsonValue;
  /**
   * The rulebook this code is backed by. Omitted, the coupon gets one of its
   * own — see below.
   */
  rulebookId?: string;
}

/**
 * Create a coupon, with a rulebook (M55 T55.4a).
 *
 * A code with no rulebook cannot exist — the column is NOT NULL, deliberately —
 * so a caller that names none gets a rulebook of its own, carrying the same
 * rules, in the SAME transaction. That is what the migration did for every
 * existing coupon, and it keeps "one code, one promotion" available without
 * making every caller think about rulebooks first.
 *
 * A caller that DOES name one has it checked against the acting organisation
 * before anything is written (AC5): a foreign key cannot express "the same
 * organisation as this row", and one shop's promotion deciding another shop's
 * prices is a leak the narrowing elsewhere cannot catch, because both rows are
 * legitimately visible to their own owners.
 */
export function createCoupon(data: CreateCouponData) {
  const { organizationId } = data;
  return prisma.$transaction(async (tx) => {
    let rulebookId = data.rulebookId;
    if (rulebookId === undefined) {
      const rulebook = await createRulebook(
        {
          organizationId,
          name: data.description?.trim() || data.code.trim().toUpperCase(),
          draftRules: data.rules,
        },
        tx,
      );
      rulebookId = rulebook.id;
    } else {
      await assertRulebookInOrganization(rulebookId, organizationId, tx);
    }
    return tx.coupon.create({
      data: {
        organizationId,
        code: data.code.trim().toUpperCase(),
        description: data.description ?? null,
        isActive: data.isActive ?? true,
        rules: data.rules,
        rulebookId,
      },
      include: withRulebook,
    });
  });
}

export interface CreateCouponsOnRulebookInput {
  rulebookId: string;
  organizationId: string;
  /** In the order the operator supplied them — the order a refusal indexes. */
  codes: string[];
  description?: string | null;
  isActive?: boolean;
}

/**
 * Mint N codes behind ONE promotion, all or none (M55 T55.4d AC3).
 *
 * Fifty influencer codes with identical terms is the case rulebooks exist for,
 * and the thing an operator must be able to trust is that a batch either
 * happened or did not. A partial batch is the worst outcome available: the
 * operator cannot tell which codes are live without reading all fifty, and
 * re-running it collides with the half that succeeded.
 *
 * So the codes are written **one at a time inside one transaction**, rather
 * than with `createMany`. `createMany` would be one round trip, and its unique
 * violation names the constraint rather than the row — leaving the refusal
 * unable to say WHICH of fifty codes was taken, which is the only fact the
 * operator needs. The loop costs N statements in one transaction and buys an
 * index.
 *
 * Duplicates WITHIN the batch are caught before anything is written, because
 * the database would report the second one as a collision with the first and
 * the operator would go looking for a code somebody else owns.
 */
export async function createCouponsOnRulebook(input: CreateCouponsOnRulebookInput) {
  const normalized = input.codes.map((code) => code.trim().toUpperCase());
  const seen = new Map<string, number>();
  for (const [index, code] of normalized.entries()) {
    const first = seen.get(code);
    if (first !== undefined) {
      throw new ConflictError({
        messageKey: "coupon.bulk_code_duplicated",
        params: { code, index: index + 1, first: first + 1 },
      });
    }
    seen.set(code, index);
  }

  return prisma.$transaction(async (tx) => {
    await assertRulebookInOrganization(input.rulebookId, input.organizationId, tx);
    const created = [];
    for (const [index, code] of normalized.entries()) {
      try {
        created.push(
          await tx.coupon.create({
            data: {
              organizationId: input.organizationId,
              code,
              description: input.description ?? null,
              isActive: input.isActive ?? true,
              // The retained column, kept empty: these codes read their rules
              // from the rulebook's published version and nothing else.
              rules: [],
              rulebookId: input.rulebookId,
            },
            include: withRulebook,
          }),
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError({
            messageKey: "coupon.bulk_code_exists",
            params: { code, index: index + 1 },
          });
        }
        throw error;
      }
    }
    return created;
  });
}

export interface UpdateCouponData {
  code?: string;
  description?: string | null;
  isActive?: boolean;
  rules?: Prisma.InputJsonValue;
  /** Move the code to a different rulebook. Checked, like the create path. */
  rulebookId?: string;
}

export async function updateCoupon(id: string, organizationId: string, data: UpdateCouponData) {
  if (data.rulebookId !== undefined) {
    // The second hard-coded root in this file, and a guard rather than a write
    // (#826). Against the constant it refused an operator their OWN rulebook
    // and accepted root's — exactly inverted. The caller has already resolved
    // the coupon through `findCouponById(id, organizationId)`, so this is the
    // destination's half of the same question.
    await assertRulebookInOrganization(data.rulebookId, organizationId);
  }
  const write = (client: Prisma.TransactionClient) =>
    client.coupon.update({
      where: { id },
      data: {
        ...(data.code !== undefined ? { code: data.code.trim().toUpperCase() } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.rules !== undefined ? { rules: data.rules } : {}),
        ...(data.rulebookId !== undefined ? { rulebookId: data.rulebookId } : {}),
      },
      include: withRulebook,
    });
  if (data.rules === undefined) return write(prisma);
  // The rules of a code nothing has published are the rulebook's draft too: a publish after the edit
  // would otherwise freeze the OLD rules (F-486). One transaction, so the two never disagree.
  return prisma.$transaction(async (tx) => {
    const coupon = await write(tx);
    await tx.couponRulebook.updateMany({
      where: { id: coupon.rulebookId, publishedVersionId: null },
      data: { draftRules: data.rules as Prisma.InputJsonValue },
    });
    return coupon;
  });
}

/**
 * Delete the coupon if it is there, and say whether it was (#842).
 *
 * Narrowed by the organisation in the same statement, which the caller's
 * now-deleted pre-check was doing sequentially. A narrowing that lives in the
 * `where` cannot be skipped by a caller that forgets it.
 */
export function deleteCoupon(id: string, organizationId: string): Promise<boolean> {
  return deleteIfPresent(prisma.coupon, { id, organizationId });
}

/** Bumps the global redemption counter (called when an order with the code is paid). */
/**
 * Counts a redemption. Takes an optional transaction client so the order
 * workflow can run it inside the same transaction as the state change (M29
 * T29.13) — a settlement that rolls back must not leave a coupon counted.
 */
export function incrementCouponUsageByCode(
  code: string,
  organizationId: string,
  client?: Prisma.TransactionClient,
) {
  return (client ?? prisma).coupon.updateMany({
    // The order's organisation beside the code (#1076): a code is only ever
    // redeemed in its own organisation now, and the counter says so rather
    // than relying on it.
    where: { code: code.trim().toUpperCase(), organizationId },
    data: { timesUsed: { increment: 1 } },
  });
}

/**
 * Gives a redemption back, floored at zero (M50 T50.6, #284).
 *
 * `timesUsed` is a DISPLAY counter — the gates derive both the global and the
 * per-customer count from paid orders carrying the code — so this keeps the
 * shown figure honest rather than restoring an entitlement. The entitlement is
 * restored by the order no longer carrying the code, which happens in the same
 * transaction.
 *
 * Floored, and in SQL rather than by reading first: `GREATEST(times_used - 1,
 * 0)` cannot go negative under a concurrent decrement, where a read-then-write
 * can. The counter already drifts — it is not decremented anywhere else and
 * nothing gates on it — so a negative would be a number nobody could explain.
 */
export function decrementCouponUsageByCode(
  code: string,
  organizationId: string,
  client?: Prisma.TransactionClient,
) {
  return (client ?? prisma).$executeRaw`
    UPDATE "coupons"
       SET "times_used" = GREATEST("times_used" - 1, 0)
     WHERE "code" = ${code.trim().toUpperCase()}
       AND "organization_id" = ${organizationId}`;
}
