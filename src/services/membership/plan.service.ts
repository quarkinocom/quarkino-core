import { prisma } from "../../database/prisma.js";
import { resolveRecordNames } from "../../modules/content/public/record-names.js";
import type { Viewer } from "../authz/visibility.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { MembershipVolumeType, MembershipTermUnit } from "../../generated/prisma/enums.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { whereForOrg, type OrgScope } from "../authz/scope.js";
import { pageMeta } from "../../utils/pagination.js";
import { planListContract } from "../../models/membership/plan.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { lineKindFor, resolveProductKind } from "../catalog/product-kind.js";
import { unknownEntitlementKeys } from "./entitlement-registry.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Membership plans — what is sold (M48 T48.1a).
 *
 * A plan is a term, an allowance, or both, plus the entitlements it confers and
 * the catalogue product that prices it. Three decisions carry the design, and
 * two of them are the precedent's mistakes refused:
 *
 * **The volume model is an explicit mode.** `volumeType` says which of the
 * three a plan is, and the database refuses a plan whose columns disagree with
 * it (AC1). The precedent stores the same discriminator, and it is the part of
 * it worth following closely — inferring the mode from which columns are null
 * makes every later query ambiguous.
 *
 * **There is no price column.** A plan points at a catalogue entry and that
 * entry's price is resolved by the existing machinery — existing currency,
 * price lists, customer groups, campaigns and tax class (AC5). The precedent
 * gave its subscription order its own currency, its own paid-at and its own
 * coupon discount, and the consequence is that its membership revenue sits
 * outside every report its main pipeline provides. See `schema.prisma`.
 *
 * **The allowance is an integer with a declared unit.** The precedent's is a
 * float. "10" that might be 9.999999, and might be downloads or hours, is a
 * number nobody can interpret two years later (AC4).
 */

export interface MembershipPlanActor {
  id: string;
  /**
   * The organisation this operator is acting in, and the reach their grant
   * gives (M33 T33.5b).
   *
   * Threaded in rather than assumed: a plan is organisation-scoped, and without
   * narrowing an operator in one organisation could read — or re-key — another
   * organisation's plans, and would learn one exists from whether the write was
   * refused.
   */
  organizationId: string;
  orgScope: OrgScope;
  /** Who reads the answer, to name a plan's product (#222). Without one it is not named. */
  viewer?: Viewer;
}

export interface MembershipPlanCategoryInput {
  key?: string;
  name?: string;
  description?: string | null;
}

export interface MembershipPlanInput {
  key?: string;
  name?: string;
  description?: string | null;
  categoryId?: string;
  volumeType?: MembershipVolumeType;
  termUnit?: MembershipTermUnit | null;
  termCount?: number | null;
  quotaAmount?: number | null;
  quotaUnit?: string | null;
  productEntryId?: string | null;
  customerGroupId?: string | null;
  entitlements?: string[];
  visibility?: "PUBLIC" | "INVITE_ONLY";
  active?: boolean;
  graceDays?: number | null;
  /** This plan's first term may be sold at a promotional price (M63 T63.4). */
  trialOffered?: boolean;
}

/** The key an operator refers to a plan or a category by. */
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;

function requireKey(key: string, field: string): string {
  const trimmed = key.trim().toLowerCase();
  if (!KEY_PATTERN.test(trimmed)) {
    throw new ValidationError({ [field]: "membership.key_malformed" });
  }
  return trimmed;
}

/**
 * The columns a volume model requires, and the ones it forbids.
 *
 * Checked here AND by a check constraint in the migration, deliberately. The
 * constraint is what makes the rule true for the seed, an import (M42) and a
 * fixture; this is what makes the refusal a 422 naming the field rather than a
 * database error naming a constraint. Neither one alone is enough: the first
 * cannot produce a good message, the second does not cover the other writers.
 */
function validateVolumeModel(input: {
  volumeType: MembershipVolumeType;
  termUnit: MembershipTermUnit | null;
  termCount: number | null;
  quotaAmount: number | null;
  quotaUnit: string | null;
}): void {
  const fields: Record<string, string> = {};
  const needsTerm = input.volumeType === "TIME" || input.volumeType === "BOTH";
  const needsQuota = input.volumeType === "QUOTA" || input.volumeType === "BOTH";

  if (needsTerm) {
    if (input.termUnit === null) fields["termUnit"] = "membership.term_required";
    if (input.termCount === null) fields["termCount"] = "membership.term_required";
  } else if (input.termUnit !== null || input.termCount !== null) {
    // Refused rather than ignored. A quota plan carrying a term is a plan whose
    // author believed it would expire, and silently dropping the column is how
    // they find out otherwise from a customer.
    fields["termUnit"] = "membership.term_not_allowed";
  }

  if (needsQuota) {
    if (input.quotaAmount === null) fields["quotaAmount"] = "membership.quota_required";
    // The unit is as required as the amount, for the reason in the file header.
    if (input.quotaUnit === null || input.quotaUnit.trim().length === 0) {
      fields["quotaUnit"] = "membership.quota_unit_required";
    }
  } else if (input.quotaAmount !== null || input.quotaUnit !== null) {
    fields["quotaAmount"] = "membership.quota_not_allowed";
  }

  if (input.termCount !== null && input.termCount <= 0) {
    fields["termCount"] = "membership.term_count_positive";
  }
  if (input.quotaAmount !== null && input.quotaAmount <= 0) {
    fields["quotaAmount"] = "membership.quota_amount_positive";
  }
  if (!Number.isInteger(input.termCount ?? 0))
    fields["termCount"] = "membership.term_count_integer";
  // The allowance is counted in whole units. A fractional one is the
  // precedent's float arriving by another route.
  if (!Number.isInteger(input.quotaAmount ?? 0)) {
    fields["quotaAmount"] = "membership.quota_amount_integer";
  }

  if (Object.keys(fields).length > 0) throw new ValidationError(fields);
}

/**
 * Refuse a plan that confers an entitlement nothing enforces (AC3).
 *
 * The offenders are named rather than the answer being "invalid": an operator
 * who pasted five keys and mistyped one needs to be told which one.
 */
function validateEntitlements(keys: readonly string[]): string[] {
  const unique = [...new Set(keys.map((key) => key.trim()).filter((key) => key.length > 0))];
  const unknown = unknownEntitlementKeys(unique);
  if (unknown.length > 0) {
    throw new ValidationError(
      { entitlements: "membership.entitlement_unknown" },
      { messageKey: "membership.entitlement_unknown", params: { keys: unknown.join(", ") } },
    );
  }
  return unique.sort();
}

// --- categories -------------------------------------------------------------

export async function createPlanCategory(
  actor: MembershipPlanActor,
  input: MembershipPlanCategoryInput,
): Promise<{ category: PlanCategoryView }> {
  const key = requireKey(input.key ?? "", "key");
  const name = (input.name ?? "").trim();
  if (name.length === 0) throw new ValidationError({ name: "membership.name_required" });

  const existing = await prisma.membershipPlanCategory.findUnique({
    where: { organizationId_key: { organizationId: actor.organizationId, key } },
    select: { id: true },
  });
  if (existing) throw new ConflictError({ messageKey: "membership.category_key_exists" });

  const row = await prisma.membershipPlanCategory.create({
    data: {
      organizationId: actor.organizationId,
      key,
      name,
      description: input.description?.trim() || null,
    },
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipPlanCategoryCreated,
    targetType: AuditTargetType.MembershipPlanCategory,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: { key },
  });
  return { category: describeCategory(row) };
}

export async function listPlanCategories(
  actor: MembershipPlanActor,
): Promise<{ categories: PlanCategoryView[] }> {
  const rows = await prisma.membershipPlanCategory.findMany({
    where: whereForOrg(actor.orgScope, actor.organizationId),
    orderBy: [{ key: "asc" }],
  });
  return { categories: rows.map(describeCategory) };
}

/**
 * Remove a category, and answer with the one that was removed (#895, §6.5).
 *
 * 🔴 This returned `{ deleted: true }` into a route declaring
 * `{ type: "object" }`, which fast-json-stringify serialises as `{}` — so the
 * flag never reached a client and the caller was told nothing at all. §6.5
 * settled what a DELETE answers for all three of #895's routes: the entity.
 * For a hard delete that is its LAST state, which is the only state there is
 * to report and is what an operator needs to confirm they removed the right
 * row.
 */
export async function deletePlanCategory(
  actor: MembershipPlanActor,
  id: string,
): Promise<{ category: PlanCategoryView }> {
  const row = await categoryOrThrow(actor, id);
  // The FK is RESTRICT, so this is the message rather than a 500. A category
  // with plans on it is the one an operator most wants to delete and least
  // should be able to: the one-active-per-category constraint is checked
  // against it.
  const plans = await prisma.membershipPlan.count({
    where: { categoryId: row.id, ...whereForOrg(actor.orgScope, actor.organizationId) },
  });
  if (plans > 0) throw new ConflictError({ messageKey: "membership.category_in_use" });

  await prisma.membershipPlanCategory.delete({ where: { id: row.id } });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipPlanCategoryDeleted,
    targetType: AuditTargetType.MembershipPlanCategory,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: { key: row.key },
  });
  return { category: describeCategory(row) };
}

async function categoryOrThrow(actor: MembershipPlanActor, id: string) {
  const row = await prisma.membershipPlanCategory.findFirst({
    where: { id, ...whereForOrg(actor.orgScope, actor.organizationId) },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.category_not_found" });
  return row;
}

export interface PlanCategoryView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function describeCategory(row: {
  id: string;
  key: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}): PlanCategoryView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// --- plans ------------------------------------------------------------------

export interface PlanView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  categoryId: string;
  categoryKey: string;
  categoryName: string;
  volumeType: MembershipVolumeType;
  termUnit: MembershipTermUnit | null;
  termCount: number | null;
  quotaAmount: number | null;
  quotaUnit: string | null;
  productEntryId: string | null;
  /** The product's title; null with no product, or one the reader is not shown. */
  productTitle: string | null;
  customerGroupId: string | null;
  entitlements: string[];
  visibility: "PUBLIC" | "INVITE_ONLY";
  active: boolean;
  graceDays: number | null;
  trialOffered: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type PlanRow = Prisma.MembershipPlanGetPayload<{
  include: { category: { select: { key: true; name: true } } };
}>;

const PLAN_INCLUDE = { category: { select: { key: true, name: true } } } as const;

/** Plans as staff read them, their products named in one query (#222). */
async function describePlans(
  actor: MembershipPlanActor,
  rows: readonly PlanRow[],
): Promise<PlanView[]> {
  const { viewer } = actor;
  const refs = rows.flatMap((row) =>
    row.productEntryId ? [{ type: "entry" as const, id: row.productEntryId }] : [],
  );
  const nameOf = viewer
    ? await resolveRecordNames(refs, {
        viewer,
        organizationId: actor.organizationId,
        orgScope: actor.orgScope,
      })
    : () => null;
  return rows.map((row) =>
    toPlanView(row, row.productEntryId ? nameOf({ type: "entry", id: row.productEntryId }) : null),
  );
}

async function describePlan(actor: MembershipPlanActor, row: PlanRow): Promise<PlanView> {
  const [plan] = await describePlans(actor, [row]);
  return plan!;
}

function toPlanView(row: PlanRow, productTitle: string | null): PlanView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    categoryId: row.categoryId,
    categoryKey: row.category.key,
    categoryName: row.category.name,
    volumeType: row.volumeType,
    termUnit: row.termUnit,
    termCount: row.termCount,
    quotaAmount: row.quotaAmount,
    quotaUnit: row.quotaUnit,
    productEntryId: row.productEntryId,
    productTitle,
    customerGroupId: row.customerGroupId,
    entitlements: row.entitlements,
    visibility: row.visibility,
    active: row.active,
    graceDays: row.graceDays,
    trialOffered: row.trialOffered,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createPlan(
  actor: MembershipPlanActor,
  input: MembershipPlanInput,
): Promise<{ plan: PlanView }> {
  const key = requireKey(input.key ?? "", "key");
  const name = (input.name ?? "").trim();
  if (name.length === 0) throw new ValidationError({ name: "membership.name_required" });
  if (!input.volumeType)
    throw new ValidationError({ volumeType: "membership.volume_type_required" });

  // The category must be one of THIS organisation's, resolved through the same
  // scope as every other read here — a plan pointing at another tenant's
  // category would put two organisations' subscriptions under one exclusivity
  // rule.
  const category = await categoryOrThrow(actor, input.categoryId ?? "");

  const volume = {
    volumeType: input.volumeType,
    termUnit: input.termUnit ?? null,
    termCount: input.termCount ?? null,
    quotaAmount: input.quotaAmount ?? null,
    quotaUnit: input.quotaUnit?.trim() || null,
  };
  validateVolumeModel(volume);
  const entitlements = validateEntitlements(input.entitlements ?? []);
  await assertProductIsSellable(actor, input.productEntryId ?? null);
  await assertCustomerGroupExists(input.customerGroupId ?? null);

  const existing = await prisma.membershipPlan.findUnique({
    where: { organizationId_key: { organizationId: actor.organizationId, key } },
    select: { id: true },
  });
  if (existing) throw new ConflictError({ messageKey: "membership.plan_key_exists" });

  const row = await prisma.membershipPlan.create({
    data: {
      organizationId: actor.organizationId,
      key,
      name,
      description: input.description?.trim() || null,
      categoryId: category.id,
      ...volume,
      productEntryId: input.productEntryId ?? null,
      customerGroupId: input.customerGroupId ?? null,
      entitlements,
      visibility: input.visibility ?? "PUBLIC",
      active: input.active ?? true,
      graceDays: input.graceDays ?? null,
      trialOffered: input.trialOffered ?? false,
    },
    include: PLAN_INCLUDE,
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipPlanCreated,
    targetType: AuditTargetType.MembershipPlan,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: { key, volumeType: row.volumeType, entitlements: entitlements.length },
  });
  return { plan: await describePlan(actor, row) };
}

/** The columns of a plan whose change is a decision somebody answers for (F-523). */
const AUDITED_PLAN_FIELDS = [
  "key",
  "name",
  "description",
  "categoryId",
  "volumeType",
  "termUnit",
  "termCount",
  "quotaAmount",
  "quotaUnit",
  "entitlements",
  "productEntryId",
  "customerGroupId",
  "visibility",
  "active",
  "graceDays",
  "trialOffered",
] as const;

/**
 * What an edit changed, field by field, from and to (F-523). A change of the
 * price (its product), the term or the benefits is audited by more than the
 * plan's key: "who took this benefit off the plan, and when" is the question
 * asked of an edit months later. Only fields that changed appear.
 */
function planChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of AUDITED_PLAN_FIELDS) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

export async function updatePlan(
  actor: MembershipPlanActor,
  id: string,
  input: MembershipPlanInput,
): Promise<{ plan: PlanView }> {
  const current = await planOrThrow(actor, id);

  const data: Prisma.MembershipPlanUpdateInput = {};
  if (input.key !== undefined) {
    const key = requireKey(input.key, "key");
    if (key !== current.key) {
      const clash = await prisma.membershipPlan.findUnique({
        where: { organizationId_key: { organizationId: current.organizationId, key } },
        select: { id: true },
      });
      if (clash) throw new ConflictError({ messageKey: "membership.plan_key_exists" });
      data.key = key;
    }
  }
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length === 0) throw new ValidationError({ name: "membership.name_required" });
    data.name = name;
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.categoryId !== undefined) {
    const category = await categoryOrThrow(actor, input.categoryId);
    data.category = { connect: { id: category.id } };
  }

  // The volume model is validated as a WHOLE, from the row merged with the
  // patch. Validating only the supplied fields would let a plan be moved from
  // BOTH to TIME while its allowance stayed behind — legal field by field, and
  // a plan the check constraint then refuses with a message nobody can act on.
  const volume = {
    volumeType: input.volumeType ?? current.volumeType,
    termUnit: input.termUnit !== undefined ? input.termUnit : current.termUnit,
    termCount: input.termCount !== undefined ? input.termCount : current.termCount,
    quotaAmount: input.quotaAmount !== undefined ? input.quotaAmount : current.quotaAmount,
    quotaUnit: input.quotaUnit !== undefined ? input.quotaUnit?.trim() || null : current.quotaUnit,
  };
  validateVolumeModel(volume);
  Object.assign(data, volume);

  if (input.entitlements !== undefined)
    data.entitlements = validateEntitlements(input.entitlements);
  if (input.productEntryId !== undefined) {
    await assertProductIsSellable(actor, input.productEntryId);
    data.productEntry = input.productEntryId
      ? { connect: { id: input.productEntryId } }
      : { disconnect: true };
  }
  if (input.customerGroupId !== undefined) {
    await assertCustomerGroupExists(input.customerGroupId);
    data.customerGroup = input.customerGroupId
      ? { connect: { id: input.customerGroupId } }
      : { disconnect: true };
  }
  if (input.visibility !== undefined) data.visibility = input.visibility;
  if (input.active !== undefined) data.active = input.active;
  if (input.graceDays !== undefined) data.graceDays = input.graceDays;
  if (input.trialOffered !== undefined) data.trialOffered = input.trialOffered;

  const row = await prisma.membershipPlan.update({
    where: { id: current.id },
    data,
    include: PLAN_INCLUDE,
  });
  // Editing what a plan CONFERS changes the answer for every subscriber at
  // once, so the whole cache goes rather than one key. Enumerating the holders
  // to bust one key each would be a query whose size is the customer base, and
  // the alternative — leaving them cached — is subscribers holding an
  // entitlement the plan no longer grants for up to a minute.
  if (input.entitlements !== undefined) await bustEntitlements();

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipPlanUpdated,
    targetType: AuditTargetType.MembershipPlan,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: {
      key: row.key,
      changes: planChanges(current, row) as Prisma.InputJsonObject,
    },
  });
  return { plan: await describePlan(actor, row) };
}

export interface PlanListQuery extends ListQueryInput {
  categoryId?: string;
  active?: boolean;
}

export async function listPlans(
  actor: MembershipPlanActor,
  filter: PlanListQuery = {},
): Promise<{ plans: PlanView[]; total: number; page: number; pageSize: number }> {
  const dateContext = filter.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: contractWhere, orderBy, page } = planListContract.resolve(filter, dateContext);
  const where: Prisma.MembershipPlanWhereInput = {
    ...contractWhere,
    ...whereForOrg(actor.orgScope, actor.organizationId),
    ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
    ...(filter.active !== undefined ? { active: filter.active } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.membershipPlan.findMany({
      where,
      include: PLAN_INCLUDE,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    // The count describes the SAME set as the page, never the page's own length
    // — a client must never have to infer the total from the array it got.
    prisma.membershipPlan.count({ where }),
  ]);
  return { plans: await describePlans(actor, rows), ...pageMeta(total, page) };
}

export async function getPlan(actor: MembershipPlanActor, id: string): Promise<{ plan: PlanView }> {
  return { plan: await describePlan(actor, await planOrThrow(actor, id)) };
}

/** Remove a plan, answering with the one that was removed (#895, §6.5). */
export async function deletePlan(
  actor: MembershipPlanActor,
  id: string,
): Promise<{ plan: PlanView }> {
  const row = await planOrThrow(actor, id);
  // A plan somebody holds is withdrawn by clearing `active`, never deleted —
  // the FK is RESTRICT, and their subscription has to keep naming what was
  // bought. This turns that into a message instead of a 500.
  const held = await prisma.subscription.count({ where: { planId: row.id } });
  if (held > 0) throw new ConflictError({ messageKey: "membership.plan_in_use" });

  await prisma.membershipPlan.delete({ where: { id: row.id } });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.MembershipPlanDeleted,
    targetType: AuditTargetType.MembershipPlan,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: { key: row.key },
  });
  return { plan: await describePlan(actor, row) };
}

/**
 * What a SHOPPER is told about a plan (#1043).
 *
 * 🔴 A separate projection, and not a convenience. `listPublicPlans` returned
 * the operator's `PlanView`, and for as long as nothing called it that was
 * invisible — wiring a route to it would have published `entitlements` (the
 * shop's internal permission vocabulary), `customerGroupId` (its segmentation),
 * and `categoryId`/`active`/`visibility` to the world. The function whose job
 * is to serve the public returns the public shape, so the next person to point
 * a route at it cannot publish the operator's.
 *
 * ## What is deliberately absent, and the biggest one is the PRICE
 *
 * `productEntryId` is here and a price is not. A price is not a property of a
 * plan: it is the entry's, resolved against a currency, a customer group and
 * the shop's tax behaviour, and `/catalog` already answers that with the whole
 * context. Answering it a second time here would be two answers to one
 * question, which is the defect shape this wave has found repeatedly. The
 * storefront reads the plan for what it GIVES and the entry for what it COSTS.
 *
 * A plan with `productEntryId: null` is listed and cannot be bought — it exists
 * to be granted. The null says so; filtering it out would change what
 * `listPublicPlans` has always meant by "public".
 */
export interface PublicPlanView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** The category's stable key. The id is internal and is not served. */
  categoryKey: string;
  volumeType: MembershipVolumeType;
  termUnit: MembershipTermUnit | null;
  termCount: number | null;
  quotaAmount: number | null;
  quotaUnit: string | null;
  /** The catalogue entry that prices it, or null for a plan only grantable. */
  productEntryId: string | null;
  /** How long after expiry access survives — a promise made to the customer. */
  graceDays: number | null;
  trialOffered: boolean;
}

function describePublicPlan(row: PlanRow): PublicPlanView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    categoryKey: row.category.key,
    volumeType: row.volumeType,
    termUnit: row.termUnit,
    termCount: row.termCount,
    quotaAmount: row.quotaAmount,
    quotaUnit: row.quotaUnit,
    productEntryId: row.productEntryId,
    graceDays: row.graceDays,
    trialOffered: row.trialOffered,
  };
}

/**
 * The plans a customer may actually buy (AC6).
 *
 * An invite-only plan is absent here and readable by an operator, which is the
 * whole distinction: it exists, it can be granted (T48.1d), and it is not on
 * the shelf. Filtered in the QUERY rather than after it, so an unlisted plan is
 * never carried into a response somebody could learn its name from.
 */
export async function listPublicPlans(
  organizationId: string,
): Promise<{ plans: PublicPlanView[] }> {
  const rows = await prisma.membershipPlan.findMany({
    where: { organizationId, active: true, visibility: "PUBLIC" },
    include: PLAN_INCLUDE,
    orderBy: [{ key: "asc" }],
  });
  return { plans: rows.map(describePublicPlan) };
}

async function planOrThrow(actor: MembershipPlanActor, id: string): Promise<PlanRow> {
  const row = await prisma.membershipPlan.findFirst({
    where: { id, ...whereForOrg(actor.orgScope, actor.organizationId) },
    include: PLAN_INCLUDE,
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.plan_not_found" });
  return row;
}

/**
 * The product that prices a plan must exist, be this organisation's, and be of
 * a kind that delivers nothing of its own (T48.1c): of the built-in kinds, a
 * `SERVICE` line.
 *
 * The kind matters and is not a formality: a `PHYSICAL` product takes a stock
 * reservation and resolves a shipping method at checkout, so pricing a
 * membership with one would put a subscription behind a parcel that never
 * ships. A `DIGITAL` one would issue download grants beside it. The
 * subscription is what the buyer is sold, so the kind must add nothing
 * (M76 T76.5: asked of the kind rather than of its name).
 */
async function assertProductIsSellable(
  actor: MembershipPlanActor,
  productEntryId: string | null,
): Promise<void> {
  if (!productEntryId) return;
  const entry = await prisma.entry.findFirst({
    where: { id: productEntryId, ...whereForOrg(actor.orgScope, actor.organizationId) },
    select: { id: true, data: true },
  });
  if (!entry) throw new ValidationError({ productEntryId: "membership.product_not_found" });
  const kind = lineKindFor(resolveProductKind(entry.data));
  const deliversNothing =
    kind !== undefined &&
    !kind.requiresShipping &&
    !kind.holdsStock &&
    !kind.deliversDownloads &&
    kind.fulfil === undefined &&
    kind.grants === undefined;
  if (!deliversNothing) {
    throw new ValidationError({ productEntryId: "membership.product_not_a_service" });
  }
}

async function assertCustomerGroupExists(customerGroupId: string | null): Promise<void> {
  if (!customerGroupId) return;
  const group = await prisma.customerGroup.findUnique({
    where: { id: customerGroupId },
    select: { id: true },
  });
  if (!group) throw new ValidationError({ customerGroupId: "membership.customer_group_not_found" });
}
