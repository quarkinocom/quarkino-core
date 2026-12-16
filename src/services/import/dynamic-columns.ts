import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { permissionGranted } from "../authz/catalog.js";
import type { TinySchema } from "../../utils/tiny-schema.js";
import { applyFilterSchema } from "../export/filters.js";
import { availableColumns } from "../export/gate.js";
import { getExporter } from "../export/registry.js";
import type { ExportScope } from "../export/types.js";
import { importColumnsFrom, type ResolvedImporter } from "./define.js";

/**
 * Columns an importer only has once its parameters are known (M57 T57.4a).
 *
 * ## The gap this closes
 *
 * An importer derives its columns from its paired exporter, and that derivation
 * read `exporter.columns` — the STATIC list. An exporter whose columns depend on
 * data declares `dynamicColumns` separately, and `export/gate.ts` is the only
 * place that ever read it. So three exporters carried columns their importers
 * could not see: a customer's instance-defined profile fields, a form's own
 * fields, and a content type's fields.
 *
 * The symptom was not an error. `parse-file.ts` puts a header it does not
 * recognise into `extraColumns` and carries on, so exporting customers and
 * importing the same file straight back reported success and silently dropped
 * every profile answer in it. A round trip that loses data while reporting
 * success is the failure this engine was built to make impossible.
 *
 * ## Why this is engine and not one importer's problem
 *
 * Two of the three definitions need it, which is what separates a capability
 * from a special case. Solving it inside `entries.import.ts` would leave
 * `customers.import.ts` with the same hole and a different-shaped patch, and
 * the next definition with a choice of two precedents.
 *
 * ## The shape: a resolved importer, not a column list
 *
 * `resolveImportColumns` returns another {@link ResolvedImporter} rather than an
 * array, so every consumer — the parser, the template, the failure report, the
 * catalogue — keeps taking exactly what it already took. Nothing downstream
 * learns that a column can be late. An importer whose exporter declares no
 * dynamic columns is returned UNCHANGED, by identity, which is why
 * `import-prices.test.ts` needed no edit.
 */

/**
 * The parameters this importer accepts, as a schema in their own right.
 *
 * Narrowed from the exporter's `filterSchema` to the declared keys, keeping a
 * key's declared type and its required-ness. `additionalProperties: false` is
 * restated rather than inherited: this schema is a different, smaller promise
 * than the exporter's, and the narrowing is the promise.
 */
export function importParamsSchema(importer: ResolvedImporter): TinySchema {
  const exporter = getExporter(importer.exporterKey);
  const source = exporter?.filterSchema;
  const declared = new Set(importer.columnParams);
  const properties = Object.fromEntries(
    Object.entries(source?.properties ?? {}).filter(([key]) => declared.has(key)),
  );
  return {
    type: "object",
    additionalProperties: false,
    properties,
    required: (source?.required ?? []).filter((key) => declared.has(key)),
  };
}

/**
 * The parameters a request supplied, validated — or a 400 naming the offender.
 *
 * 🔒 Declared keys ONLY, and this is the security half of the task. The
 * parameters travel to `dynamicColumns`, which is a definition's own code
 * reading the database, on the one endpoint in this codebase that writes
 * production data from a file a human uploaded. An undeclared key reaching that
 * hook would be an unvalidated input in the worst available place, so it is
 * refused here by the exporter's own declaration rather than trimmed — a
 * trimmed parameter leaves the caller believing it applied.
 */
export function resolveImportParams(
  importer: ResolvedImporter,
  supplied: Record<string, unknown>,
): Record<string, unknown> {
  return applyFilterSchema(importParamsSchema(importer), supplied);
}

/**
 * This importer, with the columns its parameters imply.
 *
 * The dynamic set is validated by `assertExportColumns` inside
 * `availableColumns` — the same guard the export runs, so a dynamic column with
 * no `source` cannot reach the personal-data gate from this side either — and
 * then by `importColumnsFrom`, the same guard `defineImporter` runs at boot.
 * Two guards, both of them already the authority for their own question.
 */
export async function resolveImportColumns(
  importer: ResolvedImporter,
  params: Record<string, unknown>,
  scope: ExportScope,
  grants: Iterable<string>,
): Promise<ResolvedImporter> {
  const exporter = getExporter(importer.exporterKey);
  if (!exporter) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  if (!exporter.dynamicColumns) return withholdColumns(importer, grants);

  const columns = importColumnsFrom(importer, await availableColumns(exporter, params, scope));
  return withholdColumns(
    Object.freeze({
      ...importer,
      columns: Object.freeze(columns),
      writableColumns: Object.freeze(columns.filter((column) => !column.readOnly)),
    }),
    grants,
  );
}

/**
 * This importer as one caller may use it: without the columns gated on a
 * permission they do not hold (#758).
 *
 * The export gate's rule, from the other side. A column an operator may not
 * take out is one they may not put back — the cost of stock is the case that
 * exists — so it is neither REQUIRED of their file nor accepted in it. It is
 * kept on `withheldColumns` so the parser can say "you may not write this"
 * about a file that carries it, rather than ignoring the header.
 *
 * Returned UNCHANGED, by identity, when nothing is gated — the same promise
 * `resolveImportColumns` makes for an importer with no dynamic columns.
 */
export function withholdColumns(
  importer: ResolvedImporter,
  grants: Iterable<string>,
): ResolvedImporter {
  const held = [...grants];
  const withheld = importer.columns.filter(
    (column) => column.permission !== undefined && !permissionGranted(held, column.permission),
  );
  if (withheld.length === 0) return importer;
  const columns = importer.columns.filter((column) => !withheld.includes(column));
  return Object.freeze({
    ...importer,
    columns: Object.freeze(columns),
    writableColumns: Object.freeze(columns.filter((column) => !column.readOnly)),
    withheldColumns: Object.freeze(withheld),
  });
}

/**
 * A `params` envelope as it arrived on the wire, as an object.
 *
 * One JSON object in one declared parameter, on both the upload and the
 * template route, because the set of valid KEYS is per importer and no route
 * schema can express that — the same reasoning `export.schemas.ts` writes for
 * `filters: { additionalProperties: true }`. The route promises an object; the
 * importer's own narrowed schema decides what may be in it.
 *
 * Malformed text is a 400 rather than an empty object: `params=` with a typo in
 * it would otherwise resolve the DEFAULT column set and produce a template for
 * the wrong content type, which the operator would fill in.
 */
export function parseParamsEnvelope(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined || raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestError({ messageKey: "transfer.import.params_malformed" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BadRequestError({ messageKey: "transfer.import.params_malformed" });
  }
  return parsed as Record<string, unknown>;
}
