import type { Prisma } from "../../generated/prisma/client.js";
import {
  createCoupon,
  deleteCoupon,
  findCouponById,
  listCouponsPage,
  updateCoupon,
} from "../../repositories/coupon/coupon.repository.js";
import {
  couponRulesDetails,
  couponRulesSentence,
  couponRulesWords,
  findCouponRulesProblem,
} from "./registry.js";
import { toCouponDTO } from "../../models/coupon/coupon.mappers.js";
import type { CouponDTO } from "../../models/coupon/coupon.types.js";

import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { couponListContract } from "../../models/coupon/coupon.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import { listDateContext } from "../settings/report-settings.js";

export interface CreateCouponBody {
  code: string;
  description?: string | null;
  isActive?: boolean;
  rules: unknown[];
}

export interface UpdateCouponBody {
  code?: string;
  description?: string | null;
  isActive?: boolean;
  rules?: unknown[];
}

function assertValidRules(rules: unknown, stored: readonly unknown[] = []): void {
  const problem = findCouponRulesProblem(rules, stored);
  if (!problem) return;
  throw new BadRequestError({
    message: problem.message,
    says: couponRulesSentence(problem),
    details: couponRulesDetails("rules", problem),
    fieldWords: couponRulesWords("rules", problem),
  });
}

/** The code list's own filter beside the shared ones: one promotion's codes (#222). */
export type CouponListQuery = ListQueryInput & { rulebookId?: string };

export async function listCouponsForAdmin(query: CouponListQuery = {}, organizationId: string) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = couponListContract.resolve(query, dateContext);
  const { rows, total } = await listCouponsPage({
    filter: { ...where, ...(query.rulebookId ? { rulebookId: query.rulebookId } : {}) },
    orderBy,
    skip: page.skip,
    take: page.take,
    organizationId,
  });
  return { coupons: rows.map(toCouponDTO), ...pageMeta(total, page) };
}

export async function getCouponForAdmin(id: string, organizationId: string): Promise<CouponDTO> {
  const coupon = await findCouponById(id, organizationId);
  if (!coupon) throw new NotFoundError({ messageKey: "coupon.not_found" });
  return toCouponDTO(coupon);
}

export async function createCouponForAdmin(
  body: CreateCouponBody,
  organizationId: string,
): Promise<CouponDTO> {
  assertValidRules(body.rules);
  try {
    const coupon = await createCoupon({
      organizationId,
      code: body.code,
      description: body.description ?? null,
      isActive: body.isActive,
      rules: body.rules as Prisma.InputJsonValue,
    });
    return toCouponDTO(coupon);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "coupon.code_exists" });
    throw error;
  }
}

export async function updateCouponForAdmin(
  id: string,
  body: UpdateCouponBody,
  organizationId: string,
): Promise<CouponDTO> {
  const existing = await findCouponById(id, organizationId);
  if (!existing) throw new NotFoundError({ messageKey: "coupon.not_found" });
  if (body.rules !== undefined) {
    // What the coupon holds already is not a new write (#144).
    assertValidRules(body.rules, Array.isArray(existing.rules) ? existing.rules : []);
    /*
     * 🔴 #830, and it was this wave's one `priority::critical`.
     *
     * Once the coupon's rulebook has a published version, `resolveRules` reads
     * the version and NEVER `Coupon.rules` — so this write answered 200, echoed
     * the new rules, and reached nothing. Measured: halving a discount from 50%
     * to 5% left every cart discounted 50%, indefinitely.
     *
     * A 409 naming the rulebook, rather than a silent 200 or a quiet write to
     * the draft: answering 200 while echoing a value that decides nothing is
     * the one option that cannot be right, and editing the draft would change
     * what PATCH means without saying so (a draft still needs publishing, so
     * the operator would leave believing the rate had changed). The refusal is
     * only honest because the DTO now carries `rulebookId` — a refusal that
     * names an endpoint the API never disclosed is a dead end of its own.
     */
    if (existing.rulebook.publishedVersionId !== null) {
      throw new ConflictError({
        messageKey: "coupon.rules_governed_by_rulebook",
        params: { rulebookId: existing.rulebookId, name: existing.rulebook.name },
        details: { rulebookId: existing.rulebookId },
      });
    }
  }

  try {
    const coupon = await updateCoupon(id, organizationId, {
      ...(body.code !== undefined ? { code: body.code } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      ...(body.rules !== undefined ? { rules: body.rules as Prisma.InputJsonValue } : {}),
    });
    return toCouponDTO(coupon);
  } catch (error) {
    // The row can go between the read above and this write (F-487).
    if (isRecordNotFound(error)) throw new NotFoundError({ messageKey: "coupon.not_found" });
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "coupon.code_exists" });
    throw error;
  }
}

/** Whether the delete would find the coupon, read and not written (F-296). */
export async function checkDeleteCoupon(id: string, organizationId: string): Promise<void> {
  if (!(await findCouponById(id, organizationId))) {
    throw new NotFoundError({ messageKey: "coupon.not_found" });
  }
}

export async function deleteCouponForAdmin(id: string, organizationId: string): Promise<void> {
  // 🔴 ONE STATEMENT, not a read and then a write (#842). The pre-check that
  // used to stand here made the 404 correct for a caller who was simply second
  // and wrong for a caller who LOST A RACE: the row vanished between the two
  // statements, `prisma.coupon.delete` threw `P2025`, and the raw Prisma error
  // escaped as a 500. The organisation narrowing moved into the `where` with
  // it, so it is now structural rather than sequential.
  if (!(await deleteCoupon(id, organizationId))) {
    throw new NotFoundError({ messageKey: "coupon.not_found" });
  }
}
