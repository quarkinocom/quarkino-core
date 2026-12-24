import { prisma } from "../../database/prisma.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import {
  ADMIN_RESOURCES,
  assertResourceAllowed,
  isAdminResource,
} from "../admin/admin-resources.js";
import { assertOwnerReachable, LABEL_OWNER_TYPES } from "./label-owner.js";
import type { OrgReach } from "../authz/org-reach.js";
import { hasCapability, type CapabilitySet } from "../authz/capabilities.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { pageMeta } from "../../utils/pagination.js";
import { labelListContract } from "../../models/labels/label.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { loadEntityTranslations, removeAllEntityTranslations } from "../i18n/translation-store.js";
import { validateTranslationValue, writeTranslation } from "../i18n/translate.service.js";
import { translatableField } from "../i18n/translatable-registry.js";
import { assertEnabledLocale, getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField } from "../../i18n/translatable.js";
import type { Label, Prisma } from "../../generated/prisma/client.js";

/** The translation store's key for a label's name (#133). */
const LABEL_ENTITY = "label";

/**
 * Cross-entity labels (M37 T37.4a).
 *
 * Operators' own operational vocabulary, applied across entity types. The two
 * rules that matter are both about keeping a label from becoming something
 * else: it is never taxonomy (T37.3b's scan enforces that it stays out of
 * customer payloads), and it cannot be stuck on an owner type it was not
 * declared for.
 */

/**
 * How deep a label tree may go.
 *
 * Nesting is useful — "authentication" with "awaiting" and "failed" under it —
 * and unbounded nesting is a tree nobody can render and a recursive read
 * nobody bounded. Two levels is what the precedent's panel actually shows.
 */
export const MAX_LABEL_DEPTH = 2;

export interface LabelActor {
  id: string;
  capabilities: CapabilitySet;
  /**
   * The acting organisation's reach (#1051).
   *
   * On the actor rather than as a parameter of the two functions that need it,
   * because it is a property of who is asking and not of what they asked for —
   * and because the bulk runner builds this actor too, which is the path that
   * applies a mark to forty rows at once.
   */
  reach: OrgReach;
}

export interface LabelInput {
  key: string;
  name: string;
  colour?: string | null;
  description?: string | null;
  applicableOwnerTypes?: string[];
  sortOrder?: number;
  parentId?: string | null;
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Reject an owner type the admin surface does not know — a label on a typo is a label nobody finds. */
function assertOwnerTypesKnown(types: readonly string[] | undefined): void {
  const unknown = (types ?? []).filter((type) => !isAdminResource(type));
  if (unknown.length > 0) {
    throw new ValidationError({ applicableOwnerTypes: "label.unknown_owner_type" });
  }
}

/**
 * The nesting bound, walked upward from the proposed parent.
 *
 * 🔴 **A depth check, and not a cycle check (#738).** It is enough only
 * because a label's parent is written ONCE — `createLabel` is its sole writer
 * and there is no re-parent path — so the tree can only be built downwards,
 * and a tree built downwards has no cycles to find.
 *
 * The moment a re-parent exists this function does not merely miss the cycle,
 * it ACCEPTS it: moving `A` under its own descendant `D` walks up from `D`,
 * passes `A`, reaches `A`'s current parent and terminates at the root inside
 * the bound. The cycle exists only after the write, and the next walk through
 * it stops on `MAX_LABEL_DEPTH` — reporting `label.too_deep` about a tree
 * whose actual defect is that it has no top.
 *
 * The real check is `isWithinSubtree` in `services/tree/materialized-path.ts`,
 * the prefix test `Term` and `Division` share. `Label` cannot use it: it has
 * `parentId` and no `path`, which is why M54 T54.3 recorded the exclusion
 * rather than quietly extending the module. So a re-parent here is a migration
 * plus a cycle check, not a new endpoint —
 * `test/unit/label-tree-immutability.test.ts` fails first and says so.
 */
async function assertDepth(parentId: string | null | undefined): Promise<void> {
  if (!parentId) return;
  let depth = 1;
  let cursor: string | null = parentId;
  while (cursor) {
    const parent: { parentId: string | null } | null = await prisma.label.findUnique({
      where: { id: cursor },
      select: { parentId: true },
    });
    if (!parent) throw new NotFoundError({ messageKey: "label.parent_not_found" });
    cursor = parent.parentId;
    depth += 1;
    if (depth > MAX_LABEL_DEPTH) {
      throw new ConflictError({
        messageKey: "label.too_deep",
        params: { max: MAX_LABEL_DEPTH },
      });
    }
  }
}

/**
 * Which labels this operator may use (M56 T56.7, #227).
 *
 * An EMPTY operator list means everyone, which is what keeps the feature off
 * until somebody uses it: an instance that has never restricted a label behaves
 * exactly as it did, and no migration made any label invisible.
 *
 * The same fragment narrows the LIST and guards the WRITE, which is the whole
 * of what the precedent this comes from is missing. Quark stores this list and
 * filters the dropdown; it does not check it when a label is applied, so an
 * operator who knows a label's key can still apply it. A filtered dropdown is
 * not a control.
 */
export function usableByOperator(userId: string) {
  return {
    OR: [{ operators: { none: {} } }, { operators: { some: { userId } } }],
  };
}

/**
 * Reading the vocabulary is for anyone who may APPLY a label on some desk
 * (F-298): applying one is gated by the owner's own capability, so the set of
 * capabilities that may list is exactly those of the desks labels go on. A
 * list gated on `content:manage` alone showed an orders-only operator nothing
 * to choose from, on the one screen where they choose.
 */
function assertMayListLabels(capabilities: CapabilitySet): void {
  const holdsADesk = LABEL_OWNER_TYPES.some((resource) =>
    hasCapability(capabilities, ADMIN_RESOURCES[resource]),
  );
  if (!holdsADesk) assertResourceAllowed("entries", capabilities);
}

/**
 * A label as the panel reads it (#133): the stored name, the name in the
 * caller's language, every translation of it, and whether THIS operator may put
 * it on a record.
 */
export interface LabelView extends Label {
  displayName: string;
  translations: Record<string, string>;
  canApply: boolean;
}

/**
 * Which of these labels the operator may apply: one that nobody is restricted to
 * is everybody's, one with a list is for the operators on it (#227). The same
 * rule `assertLabelUsable` enforces on the write, read for a page in one query.
 */
async function applicableAmong(operatorId: string, labelIds: string[]): Promise<Set<string>> {
  if (labelIds.length === 0) return new Set();
  const grants = await prisma.labelOperator.findMany({
    where: { labelId: { in: labelIds } },
    select: { labelId: true, userId: true },
  });
  const restricted = new Set(grants.map((grant) => grant.labelId));
  const mine = new Set(grants.filter((grant) => grant.userId === operatorId).map((g) => g.labelId));
  return new Set(labelIds.filter((id) => !restricted.has(id) || mine.has(id)));
}

async function toLabelViews(
  rows: Label[],
  operatorId: string,
  locale: string,
): Promise<LabelView[]> {
  const ids = rows.map((row) => row.id);
  const [bundle, defaultLocale, usable] = await Promise.all([
    loadEntityTranslations(LABEL_ENTITY, ids),
    getDefaultLocale(),
    applicableAmong(operatorId, ids),
  ]);
  return rows.map((row) => {
    const translations = bundle.get(row.id) ?? {};
    return {
      ...row,
      displayName: resolveField(row.name, translations, "name", locale, defaultLocale),
      translations: translations["name"] ?? {},
      canApply: usable.has(row.id),
    };
  });
}

/**
 * Every label, to anyone who may list them (#133). A label kept for other
 * operators is shown with `canApply: false` rather than hidden: an operator who
 * opens a record carrying a label they may not apply needs to be able to read
 * its name. Hiding it from the list did not protect anything: applying and
 * removing are still refused by `assertLabelUsable`.
 */
export async function listLabels(
  actor: LabelActor,
  query: ListQueryInput & { ownerType?: string } = {},
  locale = "en",
) {
  assertMayListLabels(actor.capabilities);
  // One `where` for the rows and the count, from the contract — a total
  // computed from a different predicate than the rows is #531's leak.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: asked, orderBy, page } = labelListContract.resolve(query, dateContext);
  // A label that names no kind is for every kind, as `assertLabelApplicable` reads it.
  const where: Prisma.LabelWhereInput =
    query.ownerType === undefined
      ? asked
      : {
          AND: [
            asked,
            {
              OR: [
                { applicableOwnerTypes: { isEmpty: true } },
                { applicableOwnerTypes: { has: query.ownerType } },
              ],
            },
          ],
        };
  const [rows, total] = await prisma.$transaction([
    prisma.label.findMany({ where, orderBy, skip: page.skip, take: page.take }),
    prisma.label.count({ where }),
  ]);
  return {
    labels: await toLabelViews(rows, actor.id, locale),
    ownerTypes: LABEL_OWNER_TYPES,
    ...pageMeta(total, page),
  };
}

/**
 * May this operator use this label? Throws naming the label when not.
 *
 * 🔒 Called by the WRITE paths, not only by the read. AC3 of T56.7 is the whole
 * feature: without it this is a filtered dropdown, and the operator who was
 * meant to be restricted is exactly the one who would send the id directly.
 *
 * Refused with 403 rather than 404. The label's existence is not the secret —
 * a restricted label is one somebody else is openly using, and answering
 * "no such label" would send an operator to raise a bug about a label they can
 * see their colleague applying.
 */
async function assertLabelUsable(actor: LabelActor, label: { id: string; key: string }) {
  const restrictions = await prisma.labelOperator.count({ where: { labelId: label.id } });
  if (restrictions === 0) return;
  const held = await prisma.labelOperator.count({
    where: { labelId: label.id, userId: actor.id },
  });
  if (held === 0) {
    throw new ForbiddenError({
      messageKey: "label.not_yours_to_use",
      params: { key: label.key },
    });
  }
}

/**
 * Replace a label's operator list (M56 T56.7 AC7, AC8).
 *
 * The end state rather than an add/remove pair, matching how assignment already
 * works on this surface. An empty array gives the label back to everybody.
 *
 * Gated exactly as editing the label is: deciding who may use a label is
 * deciding what the label IS, and splitting the two would let somebody who may
 * not rename a label decide who may apply it.
 */
export async function setLabelOperators(
  actor: LabelActor,
  labelId: string,
  userIds: readonly string[],
): Promise<string[]> {
  assertResourceAllowed("entries", actor.capabilities);
  const label = await prisma.label.findUnique({
    where: { id: labelId },
    select: { id: true, key: true },
  });
  if (!label) throw new NotFoundError({ messageKey: "label.not_found" });

  const wanted = [...new Set(userIds)];
  if (wanted.length > 0) {
    const found = await prisma.user.findMany({
      where: { id: { in: wanted }, role: "ADMIN" },
      select: { id: true },
    });
    if (found.length !== wanted.length) {
      // Named, not silently dropped. An operator list that quietly lost an id
      // reads as a grant that was made, and the person it was meant for finds
      // out by not being able to work.
      throw new ValidationError({ userIds: "label.unknown_operator" });
    }
  }

  await prisma.$transaction([
    prisma.labelOperator.deleteMany({ where: { labelId: label.id } }),
    prisma.labelOperator.createMany({
      data: wanted.map((userId) => ({ labelId: label.id, userId })),
    }),
  ]);
  // Who may use a label is a GRANT, and grants are recorded. The ids rather
  // than the names: an audit entry is not a place to accumulate a directory.
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.LabelWrite,
    targetType: AuditTargetType.Label,
    targetId: label.id,
    metadata: { key: label.key, operation: "set_operators", operatorIds: wanted },
  });
  return wanted;
}

/** The operator ids a label is restricted to. Empty means everyone. */
export async function labelOperators(actor: LabelActor, labelId: string): Promise<string[]> {
  assertResourceAllowed("entries", actor.capabilities);
  const label = await prisma.label.findUnique({ where: { id: labelId }, select: { id: true } });
  if (!label) throw new NotFoundError({ messageKey: "label.not_found" });
  const rows = await prisma.labelOperator.findMany({
    where: { labelId: label.id },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  return rows.map((row) => row.userId);
}

export async function createLabel(actor: LabelActor, input: LabelInput) {
  assertResourceAllowed("entries", actor.capabilities);
  if (!KEY_PATTERN.test(input.key)) {
    throw new ValidationError({ key: "label.key_must_be_snake_case" });
  }
  assertOwnerTypesKnown(input.applicableOwnerTypes);
  await assertDepth(input.parentId);
  try {
    const label = await prisma.label.create({
      data: {
        key: input.key,
        name: input.name,
        colour: input.colour ?? null,
        description: input.description ?? null,
        applicableOwnerTypes: input.applicableOwnerTypes ?? [],
        sortOrder: input.sortOrder ?? 0,
        parentId: input.parentId ?? null,
      },
    });
    await recordAudit({
      actorId: actor.id,
      action: AuditAction.LabelWrite,
      targetType: AuditTargetType.Label,
      targetId: label.id,
      metadata: { key: label.key, operation: "create" },
    });
    return label;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "label.key_exists", params: { key: input.key } });
    }
    throw error;
  }
}

export interface LabelUpdate {
  name?: string;
  /** Locale → the label's name in it. */
  translations?: Record<string, { name: string }>;
}

/**
 * Rename a label, and name it in other languages (#133). The key never changes
 * (saved filters point at it), and nothing else about the label is editable
 * here: where it may go and who may use it have their own writes. Audited with
 * the name before and after and the locales written.
 */
export async function updateLabel(
  actor: LabelActor,
  id: string,
  input: LabelUpdate,
  locale = "en",
): Promise<LabelView> {
  assertResourceAllowed("entries", actor.capabilities);
  const existing = await prisma.label.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError({ messageKey: "label.not_found" });

  // Every locale is validated (enabled, length) before anything is written, so
  // a refused translation leaves the name as it was.
  const entries = Object.entries(input.translations ?? {});
  for (const [translationLocale, copy] of entries) {
    await assertEnabledLocale(translationLocale, `translations.${translationLocale}`);
    validateTranslationValue(translatableField(LABEL_ENTITY, "name")!, copy.name);
  }
  const updated =
    input.name === undefined || input.name === existing.name
      ? existing
      : await prisma.label.update({ where: { id }, data: { name: input.name } });
  for (const [translationLocale, copy] of entries) {
    await writeTranslation({
      entityType: LABEL_ENTITY,
      entityId: id,
      field: "name",
      locale: translationLocale,
      value: copy.name,
    });
  }
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.LabelWrite,
    targetType: AuditTargetType.Label,
    targetId: id,
    metadata: {
      key: existing.key,
      operation: "update",
      before: { name: existing.name },
      after: { name: updated.name },
      translatedLocales: entries.map(([translationLocale]) => translationLocale),
    },
  });
  return (await toLabelViews([updated], actor.id, locale))[0]!;
}

export async function deleteLabel(actor: LabelActor, id: string): Promise<void> {
  assertResourceAllowed("entries", actor.capabilities);
  const label = await prisma.label.findUnique({
    where: { id },
    select: { id: true, key: true },
  });
  if (!label) throw new NotFoundError({ messageKey: "label.not_found" });

  // The children go by cascade, and so do the marks on them and on the label
  // itself — an assignment to a label that does not exist is a row nothing can
  // render. Both COUNTS are audited so the act is reviewable afterwards: "this
  // deletion removed 2 labels and 412 marks" is the fact somebody will want,
  // and it cannot be recovered once the rows are gone (F-297). The tree is
  // capped at MAX_LABEL_DEPTH, so the walk is short.
  const tree = [id];
  let level = [id];
  while (level.length > 0) {
    const next = await prisma.label.findMany({
      where: { parentId: { in: level } },
      select: { id: true },
    });
    level = next.map((child) => child.id);
    tree.push(...level);
  }
  const assignmentsRemoved = await prisma.labelAssignment.count({
    where: { labelId: { in: tree } },
  });
  await prisma.label.delete({ where: { id } });
  // The names in other languages go with the label: the store has no foreign key.
  await Promise.all(tree.map((labelId) => removeAllEntityTranslations(LABEL_ENTITY, labelId)));
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.LabelWrite,
    targetType: AuditTargetType.Label,
    targetId: id,
    metadata: {
      key: label.key,
      operation: "delete",
      assignmentsRemoved,
      childrenRemoved: tree.length - 1,
    },
  });
}

/**
 * Stick a label on a record.
 *
 * Refused when the label was not declared for that owner type (AC1), and
 * idempotent when it is already there (AC2) — a bulk apply over a selection
 * that already includes some labelled rows is the normal case, not an error.
 */
/**
 * What putting a label on, or taking it off, a record is refused for before the
 * label's own applicability: the owner type, the capability, the owner's reach,
 * the label and who may use it. Returns the label for the write.
 */
async function resolveLabelForChange(
  actor: LabelActor,
  labelKey: string,
  ownerType: string,
  ownerId: string,
) {
  if (!isAdminResource(ownerType)) {
    throw new BadRequestError({
      messageKey: "admin.unknown_resource",
      params: { resource: ownerType },
    });
  }
  assertResourceAllowed(ownerType, actor.capabilities);
  // 🔴 #1051: the owner is loaded BEFORE the mark is written. Without this the
  // `ownerId` is a free string — a label stuck to an id that never existed
  // could never be cleaned up, because a polymorphic owner cannot carry a
  // foreign key, and a label stuck to another organisation's record was an
  // unauthorised annotation nobody would look for. Taking one off resolves the
  // owner the same way: clearing a mark is the more destructive half, since the
  // mark it deletes was a claim somebody made.
  await assertOwnerReachable(ownerType, ownerId, actor.reach);
  const label = await prisma.label.findUnique({ where: { key: labelKey } });
  if (!label) throw new NotFoundError({ messageKey: "label.not_found" });
  // #227 asks which labels an operator may USE, and an operator who may not
  // apply a label should not be able to clear it off a colleague's record
  // either.
  await assertLabelUsable(actor, label);
  return label;
}

/**
 * An empty declaration means "any declared owner type"; a non-empty one is a
 * closed list. Only putting a label on is held to it.
 */
function assertLabelApplicable(
  label: { applicableOwnerTypes: string[] },
  labelKey: string,
  ownerType: string,
): void {
  if (label.applicableOwnerTypes.length > 0 && !label.applicableOwnerTypes.includes(ownerType)) {
    throw new ValidationError(
      { ownerType: "label.not_applicable" },
      { messageKey: "label.not_applicable_to", params: { key: labelKey, ownerType } },
    );
  }
}

/**
 * Every refusal of a label change, without the write (F-296): `assignLabel` and
 * `removeLabel` run the same two functions, so a rehearsal cannot disagree.
 */
export async function checkLabelChange(
  actor: LabelActor,
  labelKey: string,
  ownerType: string,
  ownerId: string,
  change: "apply" | "remove",
): Promise<void> {
  const label = await resolveLabelForChange(actor, labelKey, ownerType, ownerId);
  if (change === "apply") assertLabelApplicable(label, labelKey, ownerType);
}

export async function assignLabel(
  actor: LabelActor,
  labelKey: string,
  ownerType: string,
  ownerId: string,
): Promise<void> {
  const label = await resolveLabelForChange(actor, labelKey, ownerType, ownerId);
  assertLabelApplicable(label, labelKey, ownerType);
  await prisma.labelAssignment.upsert({
    where: { labelId_ownerType_ownerId: { labelId: label.id, ownerType, ownerId } },
    // Idempotent: the same fact stated twice is not a conflict, and the
    // ORIGINAL assigner is who stuck it on.
    update: {},
    create: { labelId: label.id, ownerType, ownerId, assignedById: actor.id },
  });
}

export async function removeLabel(
  actor: LabelActor,
  labelKey: string,
  ownerType: string,
  ownerId: string,
): Promise<void> {
  const label = await resolveLabelForChange(actor, labelKey, ownerType, ownerId);
  // Removing a label that is not there is a no-op, for the same reason applying
  // one twice is: the caller's intent is the END STATE.
  await prisma.labelAssignment.deleteMany({
    where: { labelId: label.id, ownerType, ownerId },
  });
}

/** The labels on one record — the admin detail screen's read. */
export async function labelsFor(ownerType: string, ownerId: string) {
  const rows = await prisma.labelAssignment.findMany({
    where: { ownerType, ownerId },
    include: { label: true },
    orderBy: [{ label: { sortOrder: "asc" } }, { label: { key: "asc" } }],
  });
  return rows.map((row) => ({
    key: row.label.key,
    name: row.label.name,
    colour: row.label.colour,
    assignedAt: row.createdAt.toISOString(),
  }));
}

/**
 * The labels on one record as the panel reads them (#133): every label on it,
 * with its name in the caller's language and whether the caller may take it off
 * or put it on. Gated as the writes are: the desk's own capability for the
 * owner type, and the record must be one the caller's organisation reaches.
 * A label kept for other operators is shown, flagged `canApply: false`.
 */
export async function labelsOnRecord(
  actor: LabelActor,
  ownerType: string,
  ownerId: string,
  locale = "en",
) {
  if (!isAdminResource(ownerType)) {
    throw new BadRequestError({
      messageKey: "admin.unknown_resource",
      params: { resource: ownerType },
    });
  }
  assertResourceAllowed(ownerType, actor.capabilities);
  await assertOwnerReachable(ownerType, ownerId, actor.reach);
  const rows = await prisma.labelAssignment.findMany({
    where: { ownerType, ownerId },
    include: { label: true },
    orderBy: [{ label: { sortOrder: "asc" } }, { label: { key: "asc" } }],
  });
  const views = await toLabelViews(
    rows.map((row) => row.label),
    actor.id,
    locale,
  );
  return views.map((view, index) => ({
    key: view.key,
    name: view.name,
    displayName: view.displayName,
    colour: view.colour,
    assignedAt: rows[index]!.createdAt.toISOString(),
    canApply: view.canApply,
  }));
}

/**
 * The ids of the records carrying a label — the filter's half of a list query.
 *
 * Returned as ids rather than joined into each resource's query: the owner
 * types are a mix of models with different scoping, and one indexed lookup here
 * plus an `id IN (...)` in the caller's already-narrowed query keeps the
 * organisation and visibility rules where they already are.
 */
export async function ownerIdsWithLabel(labelKey: string, ownerType: string): Promise<string[]> {
  const rows = await prisma.labelAssignment.findMany({
    where: { ownerType, label: { key: labelKey } },
    select: { ownerId: true },
  });
  return rows.map((row) => row.ownerId);
}

/**
 * The labels on one record as THIS operator may see them (F-230): the same
 * visibility the label list applies, so a label kept for other operators does not
 * show up on a record the operator opens. One query for the record, whatever the
 * number of labels.
 */
export async function labelsVisibleOn(
  operatorId: string,
  ownerType: string,
  ownerId: string,
): Promise<{ key: string; name: string; colour: string | null; assignedAt: string }[]> {
  const rows = await prisma.labelAssignment.findMany({
    where: { ownerType, ownerId, label: usableByOperator(operatorId) },
    include: { label: true },
    orderBy: [{ label: { sortOrder: "asc" } }, { label: { key: "asc" } }],
  });
  return rows.map((row) => ({
    key: row.label.key,
    name: row.label.name,
    colour: row.label.colour,
    assignedAt: row.createdAt.toISOString(),
  }));
}

/**
 * A list query narrowed to the records carrying the label it names (F-230).
 *
 * The ids come from `ownerIdsWithLabel`, and only when the operator may see the
 * label: a label that does not exist or is kept for others yields the empty set,
 * so the filter narrows and never widens, and does not tell the operator the
 * label exists. The ids are handed to the list contract, which ANDs them with
 * the caller's own organisation and visibility rules, so those are unchanged.
 * Whatever `labelledIds` the request carried is dropped first: it is this
 * function's to set.
 */
export async function withLabelFilter<Q extends object>(
  query: Q,
  ownerType: string,
  operatorId: string,
): Promise<Omit<Q, "label"> & { labelledIds?: string[] }> {
  const { label, ...rest } = query as { label?: string; labelledIds?: unknown };
  delete rest.labelledIds;
  if (label === undefined || label === "") return rest as unknown as Omit<Q, "label">;
  const visible = await prisma.label.findFirst({
    where: { key: label, ...usableByOperator(operatorId) },
    select: { key: true },
  });
  const ids = visible ? await ownerIdsWithLabel(visible.key, ownerType) : [];
  return { ...(rest as unknown as Omit<Q, "label">), labelledIds: ids };
}
