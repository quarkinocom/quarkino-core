import { randomUUID } from "node:crypto";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../database/prisma.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { recordMovement } from "./ledger.js";

/**
 * Stock moves from one location to another (#132).
 *
 * One transaction writes the pair the ledger needs: a movement out of the
 * source and a movement into the destination, filed under the `transfer`
 * reason and citing one document id, so a report can join them. The unit's
 * total does not change, and so neither does its availability.
 *
 * It refuses, as an adjustment does, to take out more than is there: here
 * "there" is the SOURCE LOCATION's balance, which the ledger answers (the
 * unit's cached total is the sum of every location). The unit row is locked
 * while the balance is read, so two transfers out of one location cannot both
 * see the stock the other is taking.
 */

export interface StockTransferBody {
  productUnitId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  note?: string | null;
}

export interface StockTransferResult {
  id: string;
  productUnitId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  balances: { from: number; to: number };
}

export async function transferUnitStock(
  body: StockTransferBody,
  access: AdminAccess,
  actorId: string,
): Promise<StockTransferResult> {
  if (body.fromLocationId === body.toLocationId) {
    throw new ValidationError({ toLocationId: "inventory.transfer_same_location" });
  }
  const scope = whereForOrg(access.orgScope, access.organizationId);
  const unit = await prisma.productUnit.findFirst({
    where: { id: body.productUnitId, ...scope },
    select: { id: true, organizationId: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  // Both ends belong to the unit's own organisation: a location of another
  // one is not found, as a unit of another one is not.
  const found = await prisma.stockLocation.findMany({
    where: {
      id: { in: [body.fromLocationId, body.toLocationId] },
      organizationId: unit.organizationId,
    },
    select: { id: true },
  });
  const known = new Set(found.map((row) => row.id));
  if (!known.has(body.fromLocationId)) {
    throw new NotFoundError({ messageKey: "inventory.location_not_found" });
  }
  if (!known.has(body.toLocationId)) {
    throw new NotFoundError({ messageKey: "inventory.location_not_found" });
  }

  const id = randomUUID();
  const balances = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM product_units WHERE id = ${unit.id} FOR UPDATE`;
    // Read under a lock, so a location is not retired as stock lands in it (#341). Stock may
    // leave a retired one: that is how what a correction put back is moved on.
    const [open] = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM stock_locations
      WHERE id = ${body.toLocationId} AND retired_at IS NULL FOR SHARE`;
    if (!open) throw new ConflictError({ messageKey: "inventory.location_retired" });

    const held = async (stockLocationId: string) =>
      (
        await tx.stockMovement.aggregate({
          where: { productUnitId: unit.id, stockLocationId },
          _sum: { quantity: true },
        })
      )._sum.quantity ?? 0;

    const before = await held(body.fromLocationId);
    if (before < body.quantity) {
      throw new AppError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "That would take stock below nought.",
        {
          fields: { quantity: "inventory.stock_below_zero" },
          units: [{ productUnitId: unit.id, quantity: before - body.quantity }],
        },
        "inventory.stock_below_zero",
      );
    }

    const common = {
      productUnitId: unit.id,
      kind: "adjustment",
      reasonKey: "transfer",
      actorId,
      documentType: "stock_transfer",
      documentId: id,
      note: body.note ?? null,
    };
    await recordMovement(tx, {
      ...common,
      quantity: -body.quantity,
      stockLocationId: body.fromLocationId,
    });
    await recordMovement(tx, {
      ...common,
      quantity: body.quantity,
      stockLocationId: body.toLocationId,
    });
    return { from: await held(body.fromLocationId), to: await held(body.toLocationId) };
  });

  await recordAudit(
    {
      actorId,
      action: AuditAction.StockTransfer,
      targetType: AuditTargetType.ProductUnit,
      targetId: unit.id,
      organizationId: unit.organizationId,
      metadata: {
        transferId: id,
        fromLocationId: body.fromLocationId,
        toLocationId: body.toLocationId,
        quantity: body.quantity,
      },
    },
    logger,
  );

  return {
    id,
    productUnitId: unit.id,
    fromLocationId: body.fromLocationId,
    toLocationId: body.toLocationId,
    quantity: body.quantity,
    balances,
  };
}
