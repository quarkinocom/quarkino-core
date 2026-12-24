import { MAX_LIVE_VARIANTS } from "./variant-limits.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import {
  ensureImplicitUnit,
  projectToSisters,
} from "../../repositories/catalog/product-unit.repository.js";
import {
  findContentTypeById,
  resolveFields,
  type ResolvedContentField,
} from "../../modules/content/public/content-types.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { PIECE_UNIT_KEY } from "./constants.js";
import { optionFieldsOf, optionSignature, validateOptionValues } from "./options.js";
import { toUnitView, UNIT_VIEW, type UnitRow, type UnitView } from "./unit-admin.service.js";

/**
 * A product's variants as an operator makes them (M79 T79.3): created, edited,
 * and retired.
 *
 * ## The first variant is the product's own unit
 *
 * A product starts with one unit, minted with it, and that unit carries the
 * product's history: its stock movements, its holds, the order lines that sold
 * it, its waitlist. The first variant an operator creates IS that unit, given
 * its option values (D79.2). Every row that pointed at it still does. Later
 * variants are new units.
 *
 * ## The axes a product varies along
 *
 * A type declares the axes it offers. A product's first variant chooses which
 * of them it uses, and every later one uses exactly that set (D79.1): a hat on
 * a clothing type varies by colour and not by size. The set is read from the
 * product's live variants, so retiring them all is how an operator starts again.
 *
 * ## What the database decides
 *
 * That a combination is one live unit of a product, and a code one live unit of
 * an organisation (T79.2). This service asks neither question before it writes:
 * it writes, and says which rule refused.
 */

/** D79.7: raised by a later decision, not by configuration. */
const MAX_VARIANT_AXES = 3;
export { MAX_LIVE_VARIANTS } from "./variant-limits.js";

interface Dimensions {
  heightMm?: number | null;
  widthMm?: number | null;
  lengthMm?: number | null;
  weightGrams?: number | null;
}

export interface VariantBody extends Dimensions {
  optionValues: Record<string, unknown>;
  code?: string | null;
  position?: number;
  tracksQuantity?: boolean;
}

export interface UnitPatchBody extends Dimensions {
  optionValues?: Record<string, unknown>;
  code?: string | null;
  position?: number;
  tracksQuantity?: boolean;
  saleFrom?: string | null;
  saleTo?: string | null;
}

const DIMENSIONS = ["heightMm", "widthMm", "lengthMm", "weightGrams"] as const;

const codeOf = (code: string | null): string | null => {
  const trimmed = code?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const dimensionsOf = (body: Dimensions): Dimensions =>
  Object.fromEntries(
    DIMENSIONS.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]),
  );

/**
 * The option values of one variant, over the product's own axis set.
 *
 * `fixed` is a live variant of the product, where it has one: its keys are the
 * set. Without one, the set is whichever of the type's axes the body names.
 */
function variantOptionValues(
  raw: unknown,
  axes: readonly ResolvedContentField[],
  fixed: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const given =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? Object.keys(raw) : [];
  const declared = new Set(axes.map((axis) => axis.key));
  let set: readonly string[];
  if (fixed !== undefined) {
    set = Object.keys(fixed);
    // An axis the type offers and this product does not use. Said apart from
    // an undeclared key, because the remedy differs.
    const strays = given.filter((key) => declared.has(key) && !set.includes(key));
    if (strays.length > 0) {
      throw new ValidationError(
        Object.fromEntries(strays.map((key) => [key, "inventory.variant_axis_fixed"])),
      );
    }
  } else {
    set = given.filter((key) => declared.has(key));
    if (given.length === 0) {
      throw new ValidationError({ optionValues: "inventory.variant_needs_option" });
    }
    if (set.length > MAX_VARIANT_AXES) {
      throw new ValidationError(
        { optionValues: "inventory.variant_too_many_axes" },
        { messageKey: "inventory.variant_too_many_axes", params: { max: MAX_VARIANT_AXES } },
      );
    }
  }
  return {
    ...validateOptionValues(
      raw,
      axes.filter((axis) => set.includes(axis.key)),
    ),
  };
}

/**
 * Which of the two identity rules refused the write, as the caller's 409.
 *
 * Both rules are partial unique indexes, matched by their NAMES first. Prisma 7.10's driver
 * adapter reports a partial index by its name alone, with no columns, so a match on the column
 * `option_signature` stopped seeing the combination rule and a duplicate variant answered 500.
 * The column needles stay for the shape that lists columns.
 */
export function identityRefusal(error: unknown): never {
  if (
    isUniqueViolationOn(error, "product_units_one_live_combination") ||
    isUniqueViolationOn(error, "option_signature")
  ) {
    throw new ConflictError({ messageKey: "inventory.variant_exists" });
  }
  if (
    isUniqueViolationOn(error, "product_units_one_live_code") ||
    isUniqueViolationOn(error, "code")
  ) {
    throw new ConflictError({ messageKey: "inventory.code_taken" });
  }
  throw error;
}

export async function axesOfType(contentTypeId: string): Promise<readonly ResolvedContentField[]> {
  const type = await findContentTypeById(contentTypeId);
  return type ? optionFieldsOf(resolveFields(type)) : [];
}

type Scope = Prisma.ProductUnitWhereInput;

const liveVariants = (
  client: Prisma.TransactionClient | typeof prisma,
  translationGroupId: string,
  scope: Scope,
  except?: string,
) =>
  client.productUnit.findMany({
    where: {
      translationGroupId,
      ...scope,
      retiredAt: null,
      isImplicit: false,
      ...(except !== undefined ? { id: { not: except } } : {}),
    },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: { optionValues: true, position: true },
  });

/** The product a variant is created for, as its caller resolved it in scope. */
export interface VariantProduct {
  id: string;
  contentTypeId: string;
  translationGroupId: string;
  organizationId: string;
}

/**
 * Creates a variant inside the caller's transaction: the rules, the promotion
 * of the product's own unit, and the write. The operator's route and the units
 * import (T79.7) both come through here, so every rule is applied once.
 *
 * `scope` is the caller's organisation narrowing, already applied to `entry`.
 * A combination or a code that is taken is the database's refusal, and reaches
 * the caller as the unique violation it is: see {@link identityRefusal}.
 */
export async function createVariantWithin(
  tx: Prisma.TransactionClient,
  entry: VariantProduct,
  body: VariantBody,
  scope: Scope,
): Promise<{ unit: UnitRow; promoted: boolean }> {
  // One creation at a time per product, so the count below is the one the
  // insert lands on: read-then-insert let two creations at 99 both pass, and the
  // cap is what bounds a product card's `variants[]` in every paged list.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`variants:${entry.translationGroupId}`}))`;
  const live = await liveVariants(tx, entry.translationGroupId, scope);
  const optionValues = variantOptionValues(
    body.optionValues,
    await axesOfType(entry.contentTypeId),
    live[0]?.optionValues as Record<string, unknown> | undefined,
  );
  if (live.length >= MAX_LIVE_VARIANTS) {
    throw new ValidationError(
      { optionValues: "inventory.variant_limit" },
      { messageKey: "inventory.variant_limit", params: { max: MAX_LIVE_VARIANTS } },
    );
  }

  const identity = {
    optionValues: optionValues as Prisma.InputJsonObject,
    optionSignature: optionSignature(optionValues),
    isImplicit: false,
  };
  const given = {
    ...(body.code !== undefined ? { code: codeOf(body.code) } : {}),
    ...(body.tracksQuantity !== undefined ? { tracksQuantity: body.tracksQuantity } : {}),
    ...dimensionsOf(body),
  };

  if (live.length === 0) {
    // The product's own unit, minted now if nothing has used the product yet.
    const own =
      (await tx.productUnit.findFirst({
        where: { translationGroupId: entry.translationGroupId, ...scope, isImplicit: true },
        select: { id: true },
      })) ??
      ((await tx.productUnit.count({
        where: { translationGroupId: entry.translationGroupId, ...scope },
      })) === 0
        ? await ensureImplicitUnit(entry.id, tx)
        : null);
    if (own) {
      // Guarded on `isImplicit`: of two first variants created at once, one
      // promotes the unit and the other is a second variant, below.
      const promoted = await tx.productUnit.updateMany({
        where: { id: own.id, ...scope, isImplicit: true },
        data: {
          ...identity,
          ...given,
          ...(body.position !== undefined ? { position: body.position } : {}),
        },
      });
      if (promoted.count === 1) {
        const unit = await tx.productUnit.findFirstOrThrow({
          where: { id: own.id, ...scope },
          select: UNIT_VIEW,
        });
        return { unit, promoted: true };
      }
      // Lost to another first variant (F-479): its option set is now the product's.
      // Read again, and hold this one to it, or the product ends with a Size variant
      // and a Colour variant that no later one can satisfy.
      const winners = await liveVariants(tx, entry.translationGroupId, scope);
      if (winners.length > 0) {
        const again = variantOptionValues(
          body.optionValues,
          await axesOfType(entry.contentTypeId),
          winners[0]?.optionValues as Record<string, unknown> | undefined,
        );
        identity.optionValues = again as Prisma.InputJsonObject;
        identity.optionSignature = optionSignature(again);
      }
    }
  }
  const last = await tx.productUnit.aggregate({
    where: { translationGroupId: entry.translationGroupId, ...scope },
    _max: { position: true },
  });
  const unitOfMeasure = await tx.unitOfMeasure.findUniqueOrThrow({
    where: { key: PIECE_UNIT_KEY },
    select: { id: true },
  });
  const unit = await tx.productUnit.create({
    data: {
      organizationId: entry.organizationId,
      translationGroupId: entry.translationGroupId,
      unitOfMeasureId: unitOfMeasure.id,
      // Nothing is in stock until stock is recorded for it (T79.4).
      availability: "sold",
      position: body.position ?? (last._max.position ?? -1) + 1,
      ...identity,
      ...given,
    },
    select: UNIT_VIEW,
  });
  return { unit, promoted: false };
}

/**
 * The product an operator names, in their own organisation, or the 404 an
 * unknown one is. The check that stands in front of everything a variant's
 * creation reaches: the unit it promotes, and that unit's first stock movement.
 */
export async function productInOrganization(
  entryId: string,
  access: AdminAccess,
): Promise<VariantProduct> {
  const entry = await prisma.entry.findFirst({
    where: {
      id: entryId,
      deletedAt: null,
      contentType: { key: PRODUCT_TYPE_KEY },
      ...whereForOrg(access.orgScope, access.organizationId),
    },
    select: { id: true, contentTypeId: true, translationGroupId: true, organizationId: true },
  });
  if (!entry) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  return entry;
}

/** Creates a variant of the product an entry is; the first one promotes the product's own unit. */
export async function createVariant(
  entryId: string,
  body: VariantBody,
  access: AdminAccess,
  actorId: string,
): Promise<{ unit: UnitView }> {
  const scope = whereForOrg(access.orgScope, access.organizationId);
  const entry = await productInOrganization(entryId, access);

  const created = await prisma
    .$transaction((tx) => createVariantWithin(tx, entry, body, scope))
    .catch(identityRefusal);

  await recordAudit({
    actorId,
    action: AuditAction.ProductUnitCreate,
    targetType: AuditTargetType.ProductUnit,
    targetId: created.unit.id,
    organizationId: entry.organizationId,
    metadata: {
      optionValues: created.unit.optionValues as Prisma.InputJsonObject,
      code: created.unit.code,
      promoted: created.promoted,
    },
  });
  return { unit: toUnitView(created.unit) };
}

function parseDay(value: string | null, field: string): Date | null {
  if (value === null) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ValidationError({ [field]: "field.invalid" });
  }
  return date;
}

async function unitForWrite(
  unitId: string,
  access: AdminAccess,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const unit = await client.productUnit.findFirst({
    where: { id: unitId, ...whereForOrg(access.orgScope, access.organizationId) },
    select: { ...UNIT_VIEW, organizationId: true, translationGroupId: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  if (unit.retiredAt !== null) throw new ConflictError({ messageKey: "inventory.unit_retired" });
  return unit;
}

/**
 * Edits a unit. Its code, position, dimensions, sale window and whether it is
 * counted may always change; its option values only while no cart or order
 * line names it, since the line says which size was bought.
 */
export async function updateUnit(
  unitId: string,
  body: UnitPatchBody,
  access: AdminAccess,
  actorId: string,
): Promise<{ unit: UnitView }> {
  let data: Prisma.ProductUnitUpdateInput = {};
  const { current, unit } = await prisma.$transaction(async (tx) => {
    // The unit's row is held from the check to the write (F-480): a cart or an
    // order line that names it, and a retire, take a lock on the same row, so
    // each is either seen below or waits for this to finish.
    await tx.$queryRaw`SELECT id FROM product_units WHERE id = ${unitId} FOR UPDATE`;
    const current = await unitForWrite(unitId, access, tx);

    let identity: { optionValues: Prisma.InputJsonObject; optionSignature: string } | undefined;
    if (body.optionValues !== undefined) {
      if (current.isImplicit) {
        throw new ValidationError({ optionValues: "inventory.unit_not_a_variant" });
      }
      const [cartLines, orderLines] = await Promise.all([
        tx.cartLine.count({ where: { productUnitId: unitId } }),
        tx.orderLine.count({ where: { productUnitId: unitId } }),
      ]);
      if (cartLines + orderLines > 0) {
        throw new ConflictError({ messageKey: "inventory.variant_in_use" });
      }
      const entry = await tx.entry.findFirst({
        where: {
          translationGroupId: current.translationGroupId,
          ...whereForOrg(access.orgScope, access.organizationId),
        },
        select: { contentTypeId: true },
      });
      const others = await liveVariants(
        tx,
        current.translationGroupId,
        whereForOrg(access.orgScope, access.organizationId),
        unitId,
      );
      const optionValues = variantOptionValues(
        body.optionValues,
        entry ? await axesOfType(entry.contentTypeId) : [],
        others[0]?.optionValues as Record<string, unknown> | undefined,
      );
      identity = {
        optionValues: optionValues as Prisma.InputJsonObject,
        optionSignature: optionSignature(optionValues),
      };
    }

    const saleFrom =
      body.saleFrom !== undefined ? parseDay(body.saleFrom, "saleFrom") : current.saleFrom;
    const saleTo = body.saleTo !== undefined ? parseDay(body.saleTo, "saleTo") : current.saleTo;
    if (saleFrom && saleTo && saleTo.getTime() < saleFrom.getTime()) {
      throw new ValidationError({ saleTo: "inventory.sale_window_inverted" });
    }

    data = {
      ...identity,
      ...(body.code !== undefined ? { code: codeOf(body.code) } : {}),
      ...(body.position !== undefined ? { position: body.position } : {}),
      ...(body.tracksQuantity !== undefined ? { tracksQuantity: body.tracksQuantity } : {}),
      ...(body.saleFrom !== undefined ? { saleFrom } : {}),
      ...(body.saleTo !== undefined ? { saleTo } : {}),
      ...dimensionsOf(body),
    };
    const unit = await tx.productUnit
      .update({ where: { id: unitId }, data, select: UNIT_VIEW })
      .catch(identityRefusal);
    return { current, unit };
  });

  const before = toUnitView(current);
  const after = toUnitView(unit);
  const changed = (Object.keys(data) as (keyof UnitView)[]).filter(
    (key) => key in after && JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  await recordAudit({
    actorId,
    action: AuditAction.ProductUnitWrite,
    targetType: AuditTargetType.ProductUnit,
    targetId: unitId,
    organizationId: current.organizationId,
    metadata: {
      before: Object.fromEntries(
        changed.map((key) => [key, before[key]]),
      ) as Prisma.InputJsonObject,
      after: Object.fromEntries(changed.map((key) => [key, after[key]])) as Prisma.InputJsonObject,
    },
  });
  return { unit: after };
}

/**
 * Retires a variant (D79.5). It stays for the orders, holds and movements that
 * name it, leaves every read a customer makes, and frees its combination and
 * its code. A product's own unit is not retired: taking a product off sale is
 * the product's own status.
 */
export async function retireUnit(
  unitId: string,
  body: { reason: string },
  access: AdminAccess,
  actorId: string,
): Promise<{ unit: UnitView }> {
  const current = await unitForWrite(unitId, access);
  if (current.isImplicit) throw new ConflictError({ messageKey: "inventory.unit_not_a_variant" });

  const unit = await prisma.$transaction(async (tx) => {
    const retired = await tx.productUnit.updateMany({
      where: { id: unitId, retiredAt: null },
      data: { retiredAt: new Date() },
    });
    if (retired.count === 0) throw new ConflictError({ messageKey: "inventory.unit_retired" });
    // The product says what its remaining units say, and "sold" with none left.
    await projectToSisters(tx, current.translationGroupId);
    return tx.productUnit.findFirstOrThrow({
      where: { id: unitId, ...whereForOrg(access.orgScope, access.organizationId) },
      select: UNIT_VIEW,
    });
  });
  await recordAudit({
    actorId,
    action: AuditAction.ProductUnitRetire,
    targetType: AuditTargetType.ProductUnit,
    targetId: unitId,
    organizationId: current.organizationId,
    metadata: {
      reason: body.reason,
      code: current.code,
      optionValues: current.optionValues as Prisma.InputJsonObject,
    },
  });
  return { unit: toUnitView(unit) };
}
