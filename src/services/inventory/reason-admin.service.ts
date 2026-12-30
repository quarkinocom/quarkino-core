import { prisma } from "../../database/prisma.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { movementKindMeaning, withReasonLabel } from "./labels.js";
import { isMovementKind, MOVEMENT_KINDS } from "./movement-kinds.js";

/**
 * Managing the reason vocabulary (M38 T38.3a).
 *
 * An operator adds "water damage" beneath `written_off` without a deploy — that
 * is AC3, and it is the whole reason reasons are rows. What they may NOT do is
 * change which kind a reason belongs to, or delete one that movements already
 * name.
 *
 * ## Why a used reason cannot be deleted, only deactivated
 *
 * The ledger is append-only and its rows are the explanation of a stock figure.
 * Deleting the reason a movement points at would leave that movement saying
 * "stock left, for a reason nobody recorded" — which is precisely the state the
 * ledger exists to make impossible. So a reason in use is refused with a keyed
 * 409 (AC4) and `isActive: false` is what takes it out of the picker.
 */

export interface StockReasonBody {
  kind: string;
  key: string;
  name: string;
  sortOrder?: number;
  isActive?: boolean;
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

export interface StockReasonView {
  id: string;
  kind: string;
  key: string;
  /** The stored word, which an edit sends back. */
  name: string;
  /** What a reader is shown: the shipped name in their language, or the operator's own word. */
  label: string;
  labelKey: string | null;
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
}

const SELECT = {
  id: true,
  kind: true,
  key: true,
  name: true,
  isSystem: true,
  isActive: true,
  sortOrder: true,
} as const;

/** The kinds themselves, so the admin can render a picker without a second source. */
export function listMovementKinds(
  locale: string = FALLBACK_LOCALE,
): ({ key: string; sign: string } & ReturnType<typeof movementKindMeaning>)[] {
  return MOVEMENT_KINDS.map((k) => ({
    key: k.key,
    sign: k.sign,
    ...movementKindMeaning(k, locale),
  }));
}

export async function listStockReasonsForAdmin(
  filter: { kind?: string; includeInactive?: boolean } = {},
  locale: string = FALLBACK_LOCALE,
): Promise<{ reasons: StockReasonView[] }> {
  const reasons = await prisma.stockReason.findMany({
    where: {
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.includeInactive ? {} : { isActive: true }),
    },
    orderBy: [{ kind: "asc" }, { sortOrder: "asc" }, { key: "asc" }],
    select: SELECT,
  });
  return { reasons: reasons.map((reason) => withReasonLabel(reason, locale)) };
}

export async function createStockReasonForAdmin(
  body: StockReasonBody,
  locale: string = FALLBACK_LOCALE,
): Promise<StockReasonView> {
  assertKind(body.kind);
  if (!KEY_PATTERN.test(body.key)) {
    throw new ValidationError({ key: "inventory.reason_key_invalid" });
  }
  if (await prisma.stockReason.findUnique({ where: { key: body.key }, select: { id: true } })) {
    throw new ConflictError({ messageKey: "inventory.reason_key_taken" });
  }
  try {
    const created = await prisma.stockReason.create({
      data: {
        kind: body.kind,
        key: body.key,
        name: body.name,
        sortOrder: body.sortOrder ?? 0,
        isActive: body.isActive ?? true,
        // Only the registry mints a system reason; an operator's is theirs.
        isSystem: false,
      },
      select: SELECT,
    });
    return withReasonLabel(created, locale);
  } catch (error) {
    // Of two creates of one key at the same moment the second is the 409 the
    // check above promises, not a 500 (F-474).
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "inventory.reason_key_taken" });
    }
    throw error;
  }
}

export async function updateStockReasonForAdmin(
  id: string,
  body: Partial<StockReasonBody>,
  locale: string = FALLBACK_LOCALE,
): Promise<StockReasonView> {
  const existing = await prisma.stockReason.findUnique({ where: { id }, select: SELECT });
  if (!existing) throw new NotFoundError({ messageKey: "inventory.reason_not_found" });

  // The kind is the reason's identity for every report that groups by it, and
  // movements are already filed under it. Re-filing them retrospectively is not
  // an edit, it is a rewrite of history — so the kind is fixed once written.
  if (body.kind !== undefined && body.kind !== existing.kind) {
    throw new ConflictError({ messageKey: "inventory.reason_kind_immutable" });
  }
  if (body.key !== undefined && body.key !== existing.key) {
    throw new ConflictError({ messageKey: "inventory.reason_key_immutable" });
  }
  // A system reason may be RENAMED — the wording is the operator's — but never
  // switched off, because a write path names it and would fail at checkout.
  if (existing.isSystem && body.isActive === false) {
    throw new ConflictError({ messageKey: "inventory.reason_system_required" });
  }

  const updated = await prisma.stockReason.update({
    where: { id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    },
    select: SELECT,
  });
  return withReasonLabel(updated, locale);
}

export async function deleteStockReasonForAdmin(id: string): Promise<void> {
  const existing = await prisma.stockReason.findUnique({ where: { id }, select: SELECT });
  if (!existing) throw new NotFoundError({ messageKey: "inventory.reason_not_found" });
  if (existing.isSystem) {
    throw new ConflictError({ messageKey: "inventory.reason_system_required" });
  }
  const used = await prisma.stockMovement.count({ where: { reasonId: id } });
  if (used > 0) {
    // Deactivate instead — the movements that name it must keep explaining
    // themselves (AC4).
    throw new ConflictError({ messageKey: "inventory.reason_in_use" });
  }
  try {
    await prisma.stockReason.delete({ where: { id } });
  } catch (error) {
    // A movement that named the reason after the count above (the foreign key
    // refuses), or a delete that got there first: both are answers (F-474).
    if (isRecordNotFound(error)) {
      throw new NotFoundError({ messageKey: "inventory.reason_not_found" });
    }
    if ((error as { code?: unknown } | null)?.code === "P2003") {
      throw new ConflictError({ messageKey: "inventory.reason_in_use" });
    }
    throw error;
  }
}

function assertKind(kind: string): void {
  if (!isMovementKind(kind)) {
    throw new ValidationError({ kind: "inventory.movement_kind_unknown" });
  }
}
