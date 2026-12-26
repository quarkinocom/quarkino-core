import { Prisma } from "../../../generated/prisma/client.js";
import { AppError, ValidationError } from "../../../utils/app-error.js";
import { whereForOrg } from "../../authz/scope.js";
import { moveItem, PIECE_TRANSITION, receiveItem } from "../../inventory/items.js";
import { recordMovement, type RecordMovementInput } from "../../inventory/ledger.js";
import { movementKind, type MovementKind } from "../../inventory/movement-kinds.js";
import {
  MOVEMENT_INCLUDE,
  movementRow,
  stockMovementsExport,
} from "../../export/definitions/stock-movements.export.js";
import { defineImporter } from "../define.js";
import { ImportRowRefusal } from "../row-refusal.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";

/**
 * The stock-movement importer (#758) — how a cost arrives by file.
 *
 * ## It records through the ledger, and only through it
 *
 * Every movement this writes goes through `recordMovement`, the single write
 * point `inventory-single-write-point.test.ts` holds everything else to. That
 * is the issue's 🔴 line and the reason it is a rule rather than a habit: the
 * ledger's refusals — a cost on an outbound movement, a reason filed under the
 * wrong kind, a quantity whose sign contradicts its kind — have to reach an
 * import exactly as they reach an operator. A second writer would have its own
 * copy of each, and the copies would drift.
 *
 * So this file does NOT check a kind, a sign or a reason. It resolves what a
 * file names by handle — a unit's code, a location's key — into the ids the
 * ledger takes, and hands the row over. When the ledger refuses, the row fails
 * with the ledger's OWN key (`inventory.cost_not_on_outbound`, …), on the
 * column the operator has to correct. A serial row is the one exception, and a
 * narrow one: the piece's lifecycle writes the quantity itself, so the file's
 * quantity is checked against it here (see the section on serials below).
 *
 * ## A movement is never changed by a file
 *
 * The ledger is append-only: there is no `updateMovement`, here or anywhere.
 * A row whose id is already recorded is therefore a SKIP when it says what the
 * ledger says — which is what makes a re-import idempotent — and a refusal
 * when it says anything else. A correction is a new movement, and the refusal
 * says so rather than applying an edit the ledger cannot hold.
 *
 * A row with no id is a new movement. A file of new receipts typed by hand has
 * no ids, and applying it twice records it twice; the preview says "create" for
 * every row, which is the operator's warning.
 *
 * ## Blank cost is uncosted, never zero
 *
 * The DoD's sentence and T67.1 AC 6's reasoning: an uncosted movement is
 * excluded from margin and the exclusion is reported, while a zero cost is a
 * margin of 100% — the most flattering possible wrong answer. A blank amount
 * therefore records no cost at all. An amount with no currency is the base
 * currency, which is the ledger's own rule for an operator (D67.2, AC 3a), and
 * a currency or a rate with no amount is refused: it is half a cost, and
 * guessing which half was meant is the mistake.
 *
 * A cost carries the rate it was recorded at. Imported into another instance,
 * that instance's rate table is not the one the cost was converted with, so
 * the file's rate is applied as the cost's own — the same move `items.ts`
 * makes for a received piece — and the base amount comes back exactly.
 *
 * ## A serial-tracked piece moves through its own lifecycle (#1128)
 *
 * A piece's state and the movement that explains it are written in one
 * transaction (`items.ts`): "the piece is gone" and "the ledger says why"
 * cannot come apart. A serial row therefore never reaches `recordMovement`
 * directly. `PIECE_TRANSITION` says what its kind does to the piece:
 *
 * - `stock_in` receives a NEW piece through `receiveItem`, with the row's cost
 *   as its acquisition cost, so the piece and its receipt carry one cost by
 *   construction (T67.2 AC 3);
 * - a kind that moves a piece takes the EXISTING one through `moveItem`, to the
 *   state the kind names;
 * - `adjustment` moves the count and never the piece, so a serial row of it is
 *   refused (`serial_no_transition`). Recorded here it would put the ledger and
 *   the piece out of step, which is the drift this section exists to prevent.
 *   In the instance it came from, a stocktake or a cost correction wrote it,
 *   and that is where it is made again.
 *
 * The lifecycle writes the quantity: one piece, in the kind's direction. A
 * file that says otherwise is refused (`serial_quantity`) rather than quietly
 * recorded as a different number. A piece the unit has never received cannot
 * leave it (`serial_unknown`). A recorded serial row still skips, so the
 * ledger's own export re-imports cleanly.
 *
 * The piece's own columns — its condition, its note — are the piece's record
 * and not the ledger's, so a ledger file does not carry them. A received piece
 * is acquired when its receipt says it arrived.
 */

/** A cuid, as `@default(cuid())` writes one. Anything else is not an id we issued. */
const MOVEMENT_ID = /^c[a-z0-9]{20,31}$/;

/** A rate as the ledger stores it: a positive decimal, no exponent, no separator. */
const RATE = /^\d+(\.\d+)?$/;

function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

function has(values: Record<string, ImportValue>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

/** An ISO instant, strictly — the exporter writes `toISOString()` and nothing else. */
function instant(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

interface ResolvedRefs {
  productUnitId: string;
  stockLocationId?: string;
}

/**
 * The file's handles, as the ids the ledger takes — or why they are not.
 *
 * Read in the operator's organisation and nowhere else: a code that exists
 * only in another tenant is "unknown", not "belongs to somebody else", which
 * would tell an operator what another tenant stocks (the #533 lesson).
 */
async function resolveRefs(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<{ errors: ImportCellError[]; refs: ResolvedRefs | null }> {
  const errors: ImportCellError[] = [];

  const code = text(values, "productUnit");
  let unit: { id: string; organizationId: string } | null = null;
  if (!code) {
    errors.push({
      column: "productUnit",
      key: "transfer.import.stock_movement.unit_required",
      value: "",
    });
  } else {
    const units = await context.tx.productUnit.findMany({
      where: {
        code,
        ...whereForOrg(context.scope.orgScope, context.scope.organizationId),
      },
      select: { id: true, organizationId: true },
      take: 2,
    });
    if (units.length === 0) {
      errors.push({
        column: "productUnit",
        key: "transfer.import.stock_movement.unknown_unit",
        value: code,
      });
    } else if (units.length > 1) {
      // `ProductUnit.code` is not unique, and picking one of two would move
      // stock on a unit the operator may not have meant.
      errors.push({
        column: "productUnit",
        key: "transfer.import.stock_movement.ambiguous_unit",
        value: code,
      });
    } else {
      unit = units[0]!;
    }
  }

  const locationKey = text(values, "location");
  let stockLocationId: string | undefined;
  if (locationKey && unit) {
    const location = await context.tx.stockLocation.findUnique({
      where: { organizationId_key: { organizationId: unit.organizationId, key: locationKey } },
      select: { id: true, retiredAt: true },
    });
    // A retired one takes no new line (#341).
    if (!location || location.retiredAt !== null) {
      errors.push({
        column: "location",
        key: "transfer.import.stock_movement.unknown_location",
        value: locationKey,
      });
    } else {
      stockLocationId = location.id;
    }
  }

  return {
    errors,
    refs:
      unit && errors.length === 0
        ? { productUnitId: unit.id, ...(stockLocationId ? { stockLocationId } : {}) }
        : null,
  };
}

/** Everything a column type cannot say and the ledger is not asked (see the module note). */
async function validateMovementRow(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<ImportCellError[]> {
  const errors: ImportCellError[] = [];

  const id = text(values, "id");
  if (id && !MOVEMENT_ID.test(id)) {
    errors.push({ column: "id", key: "transfer.import.stock_movement.id_malformed", value: id });
  }

  const occurredAt = text(values, "occurredAt");
  if (occurredAt && !instant(occurredAt)) {
    errors.push({
      column: "occurredAt",
      key: "transfer.import.stock_movement.occurred_at_invalid",
      value: occurredAt,
    });
  }

  if (values.quantity === null || values.quantity === undefined) {
    errors.push({
      column: "quantity",
      key: "transfer.import.stock_movement.quantity_required",
      value: "",
    });
  }

  // Half a cost. Present only when the operator may write costs at all — for
  // anybody else the columns were withheld and cannot be in `values`.
  const amountBlank = values.unitCost === null || values.unitCost === undefined;
  const currency = text(values, "costCurrency");
  const rate = text(values, "costRate");
  if (amountBlank && (currency || rate)) {
    errors.push({
      column: "unitCost",
      key: "transfer.import.stock_movement.cost_amount_missing",
      value: "",
    });
  }
  if (rate && (!RATE.test(rate) || new Prisma.Decimal(rate).lte(0))) {
    errors.push({
      column: "costRate",
      key: "transfer.import.stock_movement.rate_invalid",
      value: rate,
    });
  }

  errors.push(...(await resolveRefs(values, context)).errors);
  return errors;
}

/**
 * The movement this row names, if it is already recorded.
 *
 * Unscoped, then compared — the price importer's reasoning. Looking only in the
 * operator's organisation would answer "not recorded" for another tenant's
 * movement, and "not recorded" is what makes this importer create one with
 * that tenant's id.
 */
async function findMovement(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const id = text(values, "id");
  if (!id) return { kind: "none" };
  const movement = await context.tx.stockMovement.findUnique({
    where: { id },
    select: { id: true, productUnit: { select: { organizationId: true } } },
  });
  if (!movement) return { kind: "none" };
  const { organizationId } = whereForOrg(context.scope.orgScope, context.scope.organizationId);
  if (organizationId !== undefined && movement.productUnit.organizationId !== organizationId) {
    return { kind: "out_of_scope" };
  }
  return { kind: "matched", id: movement.id };
}

/** Where the ledger's own refusals belong in the file, by the field the ledger named. */
const LEDGER_FIELD_COLUMN: Readonly<Record<string, string>> = {
  kind: "kind",
  quantity: "quantity",
  reasonKey: "reason",
  cost: "unitCost",
  amountMinor: "unitCost",
  currencyCode: "costCurrency",
  costCurrencyCode: "costCurrency",
};

/** The same, for the refusals the ledger raises by message key. */
const LEDGER_KEY_COLUMN: Readonly<Record<string, string>> = {
  "inventory.item_cost_disagrees": "unitCost",
  "inventory.no_default_location": "location",
  "inventory.unit_not_found": "productUnit",
  // A serial row's refusals from the piece's lifecycle (#1128): a piece the
  // unit already holds cannot arrive again, and one cannot move to where it is.
  "inventory.serial_taken": "serial",
  "inventory.item_state_unchanged": "kind",
};

/**
 * A refusal from the ledger, as the row's error — with the LEDGER's key.
 *
 * The DoD's second line. Only a keyed application error is translated; anything
 * else — a lost connection, a bug — is not a statement about the operator's
 * row and propagates to the engine's own classification.
 */
function ledgerRefusal(
  error: unknown,
  values: Record<string, ImportValue>,
): ImportRowRefusal | null {
  if (error instanceof ValidationError) {
    return new ImportRowRefusal(
      Object.entries(error.fields).map(([field, key]) => {
        const column = LEDGER_FIELD_COLUMN[field] ?? "";
        return { column, key, value: column ? text(values, column) : "" };
      }),
    );
  }
  if (error instanceof AppError && error.messageKey && error.statusCode < 500) {
    const column = LEDGER_KEY_COLUMN[error.messageKey] ?? "";
    return new ImportRowRefusal([
      { column, key: error.messageKey, value: column ? text(values, column) : "" },
    ]);
  }
  return null;
}

/** The writable columns a recorded movement must agree with to be a skip. */
const COMPARED = [
  "occurredAt",
  "productUnit",
  "location",
  "kind",
  "reason",
  "quantity",
  "serial",
  "documentType",
  "documentId",
  "unitCost",
  "costCurrency",
  "costRate",
  "note",
] as const;

/** Does the file's cell say what the export would have written? */
function sameCell(
  key: (typeof COMPARED)[number],
  cell: ImportValue,
  stored: string | number | null,
): boolean {
  const recorded = stored ?? "";
  const written =
    cell === null || cell === undefined
      ? ""
      : cell instanceof Date
        ? cell.toISOString()
        : typeof cell === "string"
          ? cell.trim()
          : cell;
  if (key === "occurredAt") {
    const date = typeof written === "string" ? instant(written) : null;
    return date !== null && date.toISOString() === recorded;
  }
  if (key === "costRate" && written !== "" && recorded !== "") {
    const text = String(written);
    return RATE.test(text) && new Prisma.Decimal(text).equals(String(recorded));
  }
  if (typeof recorded === "number") return written === recorded;
  return String(written) === recorded;
}

/**
 * A serial row, through the piece's own lifecycle (#1128, see the module note).
 *
 * Returns the id of the movement the lifecycle wrote. The ledger's refusals —
 * a reason under another kind, a cost on stock going out — still come from
 * the ledger, because the lifecycle records through it.
 */
async function movePiece(
  serial: string,
  input: RecordMovementInput,
  context: ImportRunContext,
): Promise<string> {
  const refuse = (column: string, key: string, value: string): never => {
    throw new ImportRowRefusal([{ column, key, value }]);
  };
  const kind = movementKind(input.kind);
  if (!kind) return refuse("kind", "inventory.movement_kind_unknown", input.kind);
  const transition = PIECE_TRANSITION[kind.key as MovementKind];
  if (transition === null) {
    return refuse("serial", "transfer.import.stock_movement.serial_no_transition", serial);
  }
  // One piece, in the kind's direction. The lifecycle writes that quantity
  // whatever the file says, so a file saying anything else is refused rather
  // than recorded as a number it did not state.
  if (input.quantity !== (kind.sign === "out" ? -1 : 1)) {
    return refuse(
      "quantity",
      "transfer.import.stock_movement.serial_quantity",
      String(input.quantity),
    );
  }

  const detail = {
    ...(input.id ? { id: input.id } : {}),
    ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    ...(input.stockLocationId ? { stockLocationId: input.stockLocationId } : {}),
    documentType: input.documentType ?? null,
    documentId: input.documentId ?? null,
  };

  if (transition === "receive") {
    const received = await receiveItem(
      {
        productUnitId: input.productUnitId,
        serial,
        acquiredAt: input.occurredAt ?? null,
        acquisitionCostMinor: input.cost?.amountMinor ?? null,
        acquisitionCurrencyCode: input.cost?.currencyCode ?? null,
        acquisitionRateOverride: input.cost?.rateOverride ?? null,
        actorId: input.actorId ?? null,
        receipt: { ...detail, reasonKey: input.reasonKey, note: input.note ?? null },
      },
      context.tx,
    );
    return received.movementId;
  }

  // On the unit the row names and in the operator's organisation, so a serial
  // of another tenant's is unknown here rather than theirs to move (#533).
  const piece = await context.tx.inventoryItem.findFirst({
    where: {
      productUnitId: input.productUnitId,
      serial,
      ...whereForOrg(context.scope.orgScope, context.scope.organizationId),
    },
    select: { id: true },
  });
  if (!piece) return refuse("serial", "transfer.import.stock_movement.serial_unknown", serial);
  const moved = await moveItem(
    piece.id,
    transition,
    {
      ...detail,
      kind: kind.key,
      reasonKey: input.reasonKey,
      actorId: input.actorId ?? null,
      note: input.note ?? null,
      cost: input.cost ?? null,
    },
    context.tx,
  );
  return moved.movementId;
}

export const stockMovementsImport = defineImporter(
  {
    key: "inventory.stock_movements",
    label: "Stock movements",
    labelKey: "commerce_transfer.import.inventory_stock_movements.label",
    description:
      "Record stock movements from a spreadsheet, with their cost. Every row goes through the " +
      "stock ledger's own checks; a movement already recorded is skipped, never changed.",
    descriptionKey: "commerce_transfer.import.inventory_stock_movements.description",
    exporterKey: "inventory.stock_movements",
    // Recording a movement is creating one. The exporter's permission is a read,
    // and taking the ledger out is not being allowed to write to it.
    permission: "inventory.create",
    model: "StockMovement",
    // The id identifies; the base amount and its currency are what the LEDGER
    // derives from the cost, the currency and the rate, so a file cannot state
    // them — an edited base figure would be a second opinion about arithmetic.
    readOnly: ["id", "unitCostBase", "baseCurrency"],
    match: { columns: ["id"], find: findMovement },
    validateRow: validateMovementRow,

    apply: async (values, existing, context) => {
      if (existing) {
        const recorded = await context.tx.stockMovement.findUniqueOrThrow({
          where: { id: existing.id },
          include: MOVEMENT_INCLUDE,
        });
        const row = movementRow(recorded, "");
        const changed = COMPARED.find(
          (key) =>
            has(values, key) &&
            !sameCell(key, values[key] ?? null, row[key] as string | number | null),
        );
        if (changed === undefined)
          return { action: "skip", recordId: existing.id, model: "StockMovement" };
        // Append-only (see the module note). Refused on the first column that
        // differs, so the operator is told what they changed.
        throw new ImportRowRefusal([
          {
            column: changed,
            key: "transfer.import.stock_movement.recorded",
            value: text(values, changed),
          },
        ]);
      }

      const { errors, refs } = await resolveRefs(values, context);
      if (!refs) throw new ImportRowRefusal(errors);

      const amountBlank = values.unitCost === null || values.unitCost === undefined;
      const occurredAt = text(values, "occurredAt");
      const input: RecordMovementInput = {
        ...(text(values, "id") ? { id: text(values, "id") } : {}),
        productUnitId: refs.productUnitId,
        ...(refs.stockLocationId ? { stockLocationId: refs.stockLocationId } : {}),
        quantity: Number(values.quantity),
        kind: text(values, "kind"),
        reasonKey: text(values, "reason"),
        // Whoever ran the import recorded it. See the exporter's note on `actor`.
        actorId: context.scope.actorId,
        documentType: text(values, "documentType") || null,
        documentId: text(values, "documentId") || null,
        cost: amountBlank
          ? null
          : {
              amountMinor: Number(values.unitCost),
              currencyCode: text(values, "costCurrency") || null,
              rateOverride: text(values, "costRate") || null,
            },
        note: text(values, "note") || null,
        ...(occurredAt ? { occurredAt: instant(occurredAt)! } : {}),
      };

      try {
        const serial = text(values, "serial");
        const recordId = serial
          ? await movePiece(serial, input, context)
          : (await recordMovement(context.tx, input)).id;
        return { action: "create", recordId, model: "StockMovement" };
      } catch (error) {
        throw ledgerRefusal(error, values) ?? error;
      }
    },
  },
  stockMovementsExport,
);
