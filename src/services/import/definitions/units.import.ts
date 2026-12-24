import { unitsExport } from "../../export/definitions/units.export.js";
import { isUniqueViolationOn } from "../../../database/unique-violation.js";
import { ValidationError } from "../../../utils/app-error.js";
import { PRODUCT_TYPE_KEY } from "../../catalog/product-type-key.js";
import { optionSignature } from "../../inventory/options.js";
import { createVariantWithin } from "../../inventory/variant-admin.service.js";
import { defineImporter } from "../define.js";
import { ImportRowRefusal } from "../row-refusal.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";

/**
 * A catalogue's variants, loaded from a file (M79 T79.7).
 *
 * A row is a variant: its product, its code, and the combination it is. It is
 * matched by its code within its product, which is #1292's rule for a unit: a
 * code names one unit of a product, and says nothing about another's.
 *
 * ## One service
 *
 * A new variant is created by the service the operator's route uses
 * (`createVariantWithin`), in the row's own transaction. The product's option
 * set, the bounds, the promotion of a product's own unit by its first variant:
 * each is one rule in one place, and a file cannot make what a form cannot.
 *
 * ## What a file changes on a variant that exists
 *
 * Its position and whether its quantity is counted. Its combination is what an
 * order line that names it says somebody bought, so a file does not rewrite it:
 * a row whose `options` differ from the variant its code names is refused, and
 * the operator edits that one variant where the rule can be explained.
 *
 * ## A retired row
 *
 * An export includes retired variants, marked, and an export read back
 * unmodified must write nothing. So a row marked `retired` is matched to the
 * retired variant it describes and left as it is. A file neither retires a
 * variant nor brings one back: a `retired` row that matches nothing is refused,
 * since creating it would put on sale what the file says is not sold.
 */

function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

/** `colour=black; size=m` as an object; `null` for a cell that is not that. */
function parseOptions(cell: string): Record<string, string> | null {
  if (cell === "") return {};
  const out: Record<string, string> = {};
  for (const part of cell.split(";")) {
    const pair = part.trim();
    if (pair === "") continue;
    const at = pair.indexOf("=");
    const key = at < 1 ? "" : pair.slice(0, at).trim();
    const value = at < 1 ? "" : pair.slice(at + 1).trim();
    if (key === "" || value === "" || key in out) return null;
    out[key] = value;
  }
  return out;
}

const organizationOf = (context: ImportRunContext): { organizationId?: string } => {
  const { organizationId } = context.scope.where as { organizationId?: string };
  return organizationId === undefined ? {} : { organizationId };
};

/** The product a row names, whatever organisation it is in. */
const productOf = (context: ImportRunContext, reference: string) =>
  context.tx.entry.findFirst({
    where: { slug: reference, deletedAt: null, contentType: { key: PRODUCT_TYPE_KEY } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, organizationId: true, contentTypeId: true, translationGroupId: true },
  });

async function findUnit(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const entry = await productOf(context, text(values, "reference"));
  if (!entry) return { kind: "none" };
  const scope = organizationOf(context);
  if (scope.organizationId && entry.organizationId !== scope.organizationId) {
    return { kind: "out_of_scope" };
  }
  const code = text(values, "code");
  if (code === "") return { kind: "none" };
  // A row is a variant on sale unless it says otherwise. A retired variant
  // freed its code, so an unmarked row with that code is a new variant; a row
  // marked retired is the retired one, the latest where a code was reused.
  const unit = await context.tx.productUnit.findFirst({
    where: {
      translationGroupId: entry.translationGroupId,
      ...scope,
      code,
      isImplicit: false,
      retiredAt: values.retired === true ? { not: null } : null,
    },
    orderBy: [{ retiredAt: "desc" }, { id: "asc" }],
    select: { id: true },
  });
  return unit ? { kind: "matched", id: unit.id } : { kind: "none" };
}

async function validateUnitRow(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<ImportCellError[]> {
  const errors: ImportCellError[] = [];
  const reference = text(values, "reference");
  if (!(await productOf(context, reference))) {
    errors.push({
      column: "reference",
      key: "transfer.import.unit.unknown_reference",
      value: reference,
    });
  }
  if (text(values, "code") === "") {
    errors.push({ column: "code", key: "transfer.import.unit.code_required", value: "" });
  }
  const cell = text(values, "options");
  const options = parseOptions(cell);
  if (options === null || Object.keys(options).length === 0) {
    errors.push({ column: "options", key: "transfer.import.unit.options_unreadable", value: cell });
  }
  const position = values.position;
  if (
    position !== null &&
    position !== undefined &&
    position !== "" &&
    !(typeof position === "number" && Number.isInteger(position) && position >= 0)
  ) {
    errors.push({
      column: "position",
      key: "transfer.import.unit.position_invalid",
      value: String(position),
    });
  }
  return errors;
}

const flag = (value: ImportValue | undefined): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const whole = (value: ImportValue | undefined): number | undefined =>
  typeof value === "number" ? value : undefined;

export const unitsImport = defineImporter(
  {
    key: "catalog.units",
    label: "Product variants",
    labelKey: "commerce_transfer.import.catalog_units.label",
    description:
      "Create a catalogue's variants from a spreadsheet, or set their position and whether " +
      "their quantity is counted. A row is matched by its code within its product.",
    descriptionKey: "commerce_transfer.import.catalog_units.description",
    exporterKey: "catalog.units",
    permission: "inventory.create",
    model: "ProductUnit",
    readOnly: ["reference", "code", "retired"],
    match: { columns: ["reference", "code"], find: findUnit },
    validateRow: validateUnitRow,

    apply: async (values, existing, context) => {
      const scope = organizationOf(context);
      const options = parseOptions(text(values, "options")) ?? {};
      const tracksQuantity = flag(values.tracksQuantity);
      const position = whole(values.position);

      if (values.retired === true) {
        // The retired variant the row describes, left as it is; or nothing.
        if (existing) return { action: "skip", recordId: existing.id, model: "ProductUnit" };
        throw new ImportRowRefusal([
          {
            column: "retired",
            key: "transfer.import.unit.retired_row",
            value: text(values, "code"),
          },
        ]);
      }
      if (existing) {
        const current = await context.tx.productUnit.findFirstOrThrow({
          where: { id: existing.id, ...scope },
          select: { optionSignature: true, tracksQuantity: true, position: true },
        });
        if (current.optionSignature !== optionSignature(options)) {
          throw new ImportRowRefusal([
            {
              column: "options",
              key: "transfer.import.unit.options_changed",
              value: text(values, "options"),
            },
          ]);
        }
        const data = {
          ...(tracksQuantity !== undefined && tracksQuantity !== current.tracksQuantity
            ? { tracksQuantity }
            : {}),
          ...(position !== undefined && position !== current.position ? { position } : {}),
        };
        if (Object.keys(data).length === 0) {
          return { action: "skip", recordId: existing.id, model: "ProductUnit" };
        }
        await context.tx.productUnit.updateMany({ where: { id: existing.id, ...scope }, data });
        return { action: "update", recordId: existing.id, model: "ProductUnit" };
      }

      const entry = await productOf(context, text(values, "reference"));
      if (!entry || (scope.organizationId && entry.organizationId !== scope.organizationId)) {
        throw new ImportRowRefusal([
          {
            column: "reference",
            key: "transfer.import.unit.unknown_reference",
            value: text(values, "reference"),
          },
        ]);
      }
      // The combination, asked before the write so the refusal can name the
      // variant that holds it: an earlier row of this file, or one already there.
      const holder = await context.tx.productUnit.findFirst({
        where: {
          translationGroupId: entry.translationGroupId,
          ...scope,
          optionSignature: optionSignature(options),
          isImplicit: false,
          retiredAt: null,
        },
        select: { code: true },
      });
      if (holder) {
        throw new ImportRowRefusal([
          {
            column: "options",
            key: "transfer.import.unit.duplicate_combination",
            value: holder.code ?? "",
          },
        ]);
      }
      try {
        const created = await createVariantWithin(
          context.tx,
          entry,
          {
            optionValues: options,
            code: text(values, "code"),
            ...(tracksQuantity !== undefined ? { tracksQuantity } : {}),
            ...(position !== undefined ? { position } : {}),
          },
          scope,
        );
        return {
          // The product's own unit, given its options, is a row that changed.
          action: created.promoted ? "update" : "create",
          recordId: created.unit.id,
          model: "ProductUnit",
        };
      } catch (error) {
        if (error instanceof ValidationError) {
          throw new ImportRowRefusal([
            {
              column: "options",
              key: "transfer.import.unit.options_refused",
              value: text(values, "options"),
            },
          ]);
        }
        if (isUniqueViolationOn(error, "code")) {
          throw new ImportRowRefusal([
            { column: "code", key: "transfer.import.unit.code_taken", value: text(values, "code") },
          ]);
        }
        throw error;
      }
    },
  },
  unitsExport,
);
