import { prisma } from "../../database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { ConflictError, ValidationError } from "../../utils/app-error.js";
import { CostingMethod } from "../../generated/prisma/enums.js";

/**
 * Which costing method is in force, and when (M67 T67.1, D67.1 + D67.1a, #247).
 *
 * ## Why this module exists at all
 *
 * Buy the same product at 100 and at 120, sell one. **FIFO says 100, weighted
 * average says 110.** Both are correct, they give different margins, different
 * stock valuations and different tax positions — and neither #247 nor #400
 * mentions the choice. A COGS implementation with no declared method is not an
 * approximation; it is an arbitrary number that will be reconciled against an
 * accountant's and lose.
 *
 * So the method is stored, and **this is the only module that reads it.**
 * T67.1 AC 1 says so in as many words, and the reason is not tidiness: a method
 * resolved in two places will eventually BE two methods, and the report that
 * disagrees with the valuation is the version of that bug nobody can see.
 *
 * ## The shape, and why it is a series rather than a setting
 *
 * D67.1 asked for an instance setting with a per-organisation override; D67.1a
 * then said a change carries an effective date. A `Setting` row holds one value
 * and no history, so it cannot answer "what was the method in March" — and that
 * question is the whole of D67.1a. Together the two decisions describe an
 * effective-dated series, which is `ExchangeRate`'s shape exactly: the answer
 * for an instant is the newest row with `effectiveFrom <= that instant`.
 *
 * The instance/override semantics are preserved whole:
 *
 *   - the **root organisation's** row is the instance's policy (root IS the
 *     instance — T33.4b), and
 *   - any other organisation's row overrides it **for that organisation only**,
 *     falling back to root when it has none.
 *
 * Same direction `setting-resolution.ts` narrows in, so a missing override
 * means "the instance's answer" and never "no answer".
 *
 * ## The danger is not which method. It is switching it in month six.
 *
 * Every margin already reported was computed under the old one. Recompute and
 * figures that may have gone to a tax authority change; do not recompute and
 * the series has two bases — which is precisely what `EntryVisitDaily`'s
 * comment warns about, *"a series whose basis changed halfway is a series
 * nobody can compare across the change."* In most jurisdictions it is an
 * accounting-policy change requiring disclosure, not a preference.
 *
 * Hence: history keeps its own answer, and a report whose window spans a change
 * must say so. {@link methodsInWindow} is what lets it.
 */

/** The closed set, in one place. An operator selects; they never invent. */
export const COSTING_METHODS = [CostingMethod.WEIGHTED_AVERAGE, CostingMethod.FIFO] as const;

/** The instance's answer before anybody decides anything (D67.1). */
export const DEFAULT_COSTING_METHOD: CostingMethod = CostingMethod.WEIGHTED_AVERAGE;

export function isCostingMethod(value: unknown): value is CostingMethod {
  return typeof value === "string" && (COSTING_METHODS as readonly string[]).includes(value);
}

/** One stretch of time and the method that governs it. */
export interface CostingPeriod {
  method: CostingMethod;
  /** Inclusive. The epoch for the first period, so every movement has an answer. */
  from: Date;
  /** Exclusive; null on the period still running. */
  until: Date | null;
}

const organizationChain = (organizationId?: string | null): string[] =>
  !organizationId || organizationId === ROOT_ORGANIZATION_ID
    ? [ROOT_ORGANIZATION_ID]
    : [organizationId, ROOT_ORGANIZATION_ID];

/**
 * The method in force for an organisation at an instant.
 *
 * The organisation's own series wins **entirely** when it has any row at or
 * before the instant: a tenant that has declared a policy is not half-governed
 * by the instance's later change. When it has none, the instance's series
 * answers.
 */
export async function resolveCostingMethod(
  at: Date,
  organizationId?: string | null,
): Promise<CostingMethod> {
  for (const scope of organizationChain(organizationId)) {
    const row = await prisma.inventoryCostingPolicy.findFirst({
      where: { organizationId: scope, effectiveFrom: { lte: at } },
      orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
      select: { method: true },
    });
    if (row) return row.method;
  }
  // No row anywhere at or before this instant. The seeded root row sits at the
  // epoch, so reaching here means an instant BEFORE 1970 or a database whose
  // seed never ran — and answering with the declared default is the same claim
  // the seed makes, rather than a second one.
  return DEFAULT_COSTING_METHOD;
}

/**
 * Every method governing any part of `[from, to)`, in order.
 *
 * A report calls this and puts the result in its `meta` (AC 1b). One period
 * means one basis and the figure is comparable; two means the window spans a
 * policy change, and a single number covering both — presented as one — is the
 * defect D67.1a exists to prevent.
 *
 * The first period always starts at or before `from`, because the row governing
 * the window's opening instant may have been written years earlier.
 */
export async function methodsInWindow(
  from: Date,
  to: Date,
  organizationId?: string | null,
): Promise<CostingPeriod[]> {
  if (to <= from) {
    throw new ValidationError({ window: "inventory.costing_window_unordered" });
  }
  for (const scope of organizationChain(organizationId)) {
    const opening = await prisma.inventoryCostingPolicy.findFirst({
      where: { organizationId: scope, effectiveFrom: { lte: from } },
      orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
      select: { method: true, effectiveFrom: true },
    });
    const changes = await prisma.inventoryCostingPolicy.findMany({
      where: { organizationId: scope, effectiveFrom: { gt: from, lt: to } },
      orderBy: { effectiveFrom: "asc" },
      select: { method: true, effectiveFrom: true },
    });
    if (!opening && changes.length === 0) continue;

    const marks = [
      ...(opening ? [{ method: opening.method, effectiveFrom: from }] : []),
      ...changes,
    ];
    return marks.map((mark, index) => ({
      method: mark.method,
      from: mark.effectiveFrom,
      until: index + 1 < marks.length ? marks[index + 1]!.effectiveFrom : null,
    }));
  }
  return [{ method: DEFAULT_COSTING_METHOD, from, until: null }];
}

/**
 * Declare a method from a date (AC 1c).
 *
 * Append-only: nothing is edited and nothing is deleted, because this restates
 * every margin figure the organisation will produce from `effectiveFrom` and a
 * silent overwrite would leave no trace of what the old basis was. The caller
 * gates it on `inventory_cost.config` — a permission of its own, separate from
 * ordinary settings writes — and records the audit entry.
 *
 * 🔴 **Backdating past a period somebody has already reported is refused.** Not
 * because the arithmetic cannot do it: because it silently changes a figure
 * that has been read. A change effective from before the newest existing row is
 * a rewrite of history wearing a new row's clothes, and the honest way to make
 * one is to say so out loud — which is what a `ConflictError` naming the
 * standing row does.
 */
export async function declareCostingMethod(input: {
  organizationId: string;
  method: CostingMethod;
  effectiveFrom: Date;
  actorId?: string | null;
  note?: string | null;
}): Promise<{ id: string; method: CostingMethod; effectiveFrom: Date }> {
  if (!isCostingMethod(input.method)) {
    throw new ValidationError({ method: "inventory.costing_method_unknown" });
  }
  const newest = await prisma.inventoryCostingPolicy.findFirst({
    where: { organizationId: input.organizationId },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
    select: { effectiveFrom: true },
  });
  if (newest && input.effectiveFrom <= newest.effectiveFrom) {
    throw new ConflictError({ messageKey: "inventory.costing_method_backdated" });
  }
  const row = await prisma.inventoryCostingPolicy.create({
    data: {
      organizationId: input.organizationId,
      method: input.method,
      effectiveFrom: input.effectiveFrom,
      actorId: input.actorId ?? null,
      note: input.note ?? null,
    },
    select: { id: true, method: true, effectiveFrom: true },
  });
  return row;
}
