import { prisma } from "../../../database/prisma.js";
import { Prisma } from "../../../generated/prisma/client.js";
import { sqlForOrg } from "../../authz/scope.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow, ExportScope } from "../types.js";
import type { SpreadsheetCell } from "../../../lib/spreadsheet/index.js";

/**
 * The form-submissions export (M42 T42.1g).
 *
 * The FIRST exporter, and it is a migration rather than a new feature:
 * `services/form/csv-export.ts` built this file synchronously, inside the
 * request, with `findAllSubmissionsByForm` loading every row and `toCsv`
 * building the whole document as a string. That is fine at its current scale
 * and is exactly the shape this milestone exists to remove — it has no bound,
 * so a form that grows past the request timeout stops working with no warning
 * and no way back.
 *
 * ## Identical to the old file, under two named deviations
 *
 * The columns, their order, their labels and every cell reproduce the old
 * implementation exactly, asserted against a fixture captured from it BEFORE
 * anything moved (`test/fixtures/exports/form-submissions.csv`). Including the
 * things nobody would have chosen: contact columns first, then one column per
 * form field in `sortOrder`; a multi-value answer joined with `"; "`; an
 * unanswered field as an empty cell; a null contact name as `""`.
 *
 * Two things DO differ, and both are forced by other acceptance criteria rather
 * than chosen here:
 *
 *  - a **UTF-8 BOM**, three bytes at the front. Without it Excel on Windows
 *    read every non-ASCII name in the system code page; for an instance whose
 *    customers are Persian or Italian that is the export being wrong.
 *  - **formula neutralisation** (T42.1b AC3), which in this file lands on the
 *    PHONE column, because a phone number begins with `+`. That is the same fix
 *    rather than collateral damage: Excel already read `+393331199999` as a
 *    formula and evaluated it to the bare number 393331199999, so the old file
 *    was quietly losing the `+` on every row.
 *
 * A security AC beats a compatibility one, so AC1 is met with these two rather
 * than met literally. The test is exact about it: it UN-neutralises every cell
 * of the new file and requires the result to equal the fixture cell for cell,
 * which fails if anything else moved and fails if a guard landed anywhere the
 * fixture had not.
 *
 * ## The columns are dynamic because the form is data
 *
 * A form's fields are rows, not code, so this exporter's column set is not
 * knowable at boot. `dynamicColumns` resolves it from the `formId` filter —
 * validated by the same rules as a static column, including naming a source so
 * `personal-data.ts` can be asked whether it is a person's.
 */

/** The fixed contact columns, in the order the old implementation wrote them. */
const CONTACT_COLUMNS: ExportColumn[] = [
  {
    key: "submittedAt",
    label: "Submitted at",
    labelKey: "engagement_transfer.field.submitted_at",
    type: "text",
    source: { model: "FormSubmission", column: "createdAt" },
  },
  {
    key: "status",
    label: "Status",
    labelKey: "engagement_transfer.field.status",
    type: "text",
    source: { model: "FormSubmission", column: "status" },
  },
  {
    key: "contactName",
    label: "Name",
    labelKey: "engagement_transfer.field.name",
    type: "text",
    source: { model: "FormSubmission", column: "contactName" },
  },
  {
    key: "contactEmail",
    label: "Email",
    labelKey: "engagement_transfer.field.email",
    type: "text",
    source: { model: "FormSubmission", column: "contactEmail" },
  },
  {
    key: "contactPhone",
    label: "Phone",
    labelKey: "engagement_transfer.field.phone",
    type: "text",
    source: { model: "FormSubmission", column: "contactPhone" },
  },
];

/**
 * What the form's own fields contribute, in definition order.
 *
 * Narrowed by the caller's scope, not merely by the form id. Resolving the
 * column set is a READ: without the narrowing, naming another organisation's
 * form id would disclose its field LABELS — a header row describing a form the
 * caller cannot see — even though not one of its submissions could ever reach
 * the file. `findFirst` rather than `findUnique`, because a unique lookup
 * cannot take a second predicate.
 */
async function formFieldColumns(formId: string, scope: ExportScope): Promise<ExportColumn[]> {
  const form = await prisma.form.findFirst({
    where: { id: formId, ...scope.where },
    include: { fields: { include: { field: true } } },
  });
  if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });

  const current = form.fields
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((formField) => ({
      // Prefixed, so a form field keyed `status` cannot collide with the
      // contact column of the same name. The old implementation had the same
      // hazard and simply produced two columns with one header; here a
      // duplicate key is refused at validation, so the prefix is what keeps
      // such a form exportable at all.
      key: `field:${formField.field.key}`,
      label: formField.labelOverride ?? formField.field.label,
      type: "text" as const,
      // Every answer lives in the submission's own frozen `valuesJson`
      // snapshot, so the source is that column — which is why a form field's
      // answer inherits the submission's personal classification rather than
      // being treated as anonymous because the FIELD is not a person.
      source: { model: "FormSubmission", column: "valuesJson" },
    }));

  /*
   * 🔴 #849. The column set used to be exactly this — the form's CURRENT
   * fields — so detaching a field erased every answer anyone had ever given it
   * from the file. The rows were safe and the export was not, and an export is
   * what a regulator or a customer is shown, so the loss was invisible at the
   * moment it happened.
   *
   * §6.16 answer A: the UNION, current first. B (a second "orphaned answers"
   * file) doubles the artefacts an operator has to keep together; C (document
   * the loss) is refused because the issue is `high` precisely for being
   * silent.
   */
  const currentKeys = new Set(form.fields.map((formField) => formField.field.key));
  const historical = (await answeredFieldKeys(formId, scope))
    .filter((row) => row.key !== null && !currentKeys.has(row.key))
    // Codepoint order, not `localeCompare`: AC2 wants the column order to be
    // DETERMINISTIC, and locale collation is a property of the machine.
    .sort((a, b) => (a.key! < b.key! ? -1 : a.key! > b.key! ? 1 : 0))
    .map((row) => ({
      key: `field:${row.key!}`,
      // The label the answer was STORED with, not one looked up from a
      // definition that may itself have been deleted — and it is the more
      // honest name besides: it is what the field was called when somebody
      // answered it.
      label: row.label ?? row.key!,
      type: "text" as const,
      source: { model: "FormSubmission", column: "valuesJson" },
    }));

  return [...current, ...historical];
}

/**
 * Every field key this form's submissions have ever answered, with the label it
 * was last stored under.
 *
 * AC6: a DISTINCT query rather than a scan. The column set must not be derived
 * by loading every submission and unioning its keys in memory — the exporter
 * exists because that shape has no bound, and reintroducing it to compute the
 * header would put the bound back exactly where it was removed from.
 *
 * `DISTINCT ON` with the newest submission first is what makes a key that was
 * answered under two different labels — a field renamed, or two removed fields
 * that shared a key — resolve to ONE column under the most recent of them. One
 * key is one column; that is the answer AC3 asks for, and it follows from
 * `valuesJson` being keyed rather than positional.
 */
async function answeredFieldKeys(
  formId: string,
  scope: ExportScope,
): Promise<{ key: string | null; label: string | null }[]> {
  return prisma.$queryRaw<{ key: string | null; label: string | null }[]>`
    SELECT DISTINCT ON (element ->> 'key')
           element ->> 'key'   AS key,
           element ->> 'label' AS label
      FROM "form_submissions" AS s,
           LATERAL jsonb_array_elements(s."values_json") AS element
     WHERE s."form_id" = ${formId}
       AND ${sqlForOrg(scope.orgScope, scope.organizationId, Prisma.raw('s."organization_id"'))}
       AND jsonb_typeof(s."values_json") = 'array'
     ORDER BY element ->> 'key', s."created_at" DESC, s."id" DESC
  `;
}

/**
 * One stored answer, exactly as the old implementation rendered it.
 *
 * `valuesJson` is a JSON blob, so a value can be anything a field type stores.
 * The old code called `String(value)` on it unconditionally, which turns an
 * object into `[object Object]` — so the primitive branches are handled by name
 * and anything else is serialised as JSON rather than stringified into
 * nonsense. No field type in the corpus produces one today; the branch is here
 * because "no field type does that yet" is not a property anybody maintains.
 */
function cellFromValue(value: unknown): SpreadsheetCell {
  if (value === null || value === undefined) return "";
  // `"; "`, not a comma: a comma would need quoting in every multi-value cell
  // and would read as a second column to a human. AC2 pins it.
  if (Array.isArray(value)) return value.map((item) => cellFromValue(item)).join("; ");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

interface StoredValue {
  key: string;
  value: unknown;
}

/** The `formId` this export is for. Required — there is no "all forms" file. */
function formIdFrom(filters: Record<string, unknown>): string {
  const formId = filters.formId;
  if (typeof formId !== "string" || formId.length === 0) {
    throw new NotFoundError({ messageKey: "form.form_not_found" });
  }
  return formId;
}

export const submissionsExport = defineExporter({
  key: "engagement.form_submissions",
  label: "Form submissions",
  labelKey: "engagement_transfer.export.engagement_form_submissions.label",
  description: "Every submission of one form, with a column per field of that form.",
  descriptionKey: "engagement_transfer.export.engagement_form_submissions.description",
  permission: "submissions.export",
  personalColumnPermission: "submissions.personal.export",
  fileStem: "submissions",
  // The grid this exporter is the file version of (T57.8): a saved view may
  // drive an export only of the screen it was saved on.
  savedViewResource: "submissions",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    required: ["formId"],
    properties: {
      formId: {
        type: "string",
        label: "Form",
        labelKey: "engagement_transfer.filter.form.label",
      },
    },
  },
  scope: {
    model: "FormSubmission",
    listPermission: "submissions.list",
    ownerNote:
      "a submission's `user_id` is the person who SUBMITTED it, not an operator who owns it — " +
      "narrowing on it would scope the inbox to whoever happened to fill the form in.",
  },
  columns: CONTACT_COLUMNS,
  dynamicColumns: (filters, scope) => formFieldColumns(formIdFrom(filters), scope),
  // `createdAt` ascending was the old implementation's order and the file's
  // order is part of what "byte-identical" means. It is not unique, so the id
  // is the tie-break that makes the keyset stable — two submissions saved in
  // the same millisecond would otherwise page unpredictably, repeating one row
  // and dropping another.
  cursorField: "id",

  count: (context) =>
    prisma.formSubmission.count({
      where: { formId: formIdFrom(context.filters), ...context.scope.where },
    }),

  page: async (context, after) => {
    const formId = formIdFrom(context.filters);
    const rows = await prisma.formSubmission.findMany({
      where: { formId, ...context.scope.where },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((submission) => {
      const values = (submission.valuesJson ?? []) as unknown as StoredValue[];
      const byKey = new Map(values.map((value) => [value.key, value.value]));
      const row: ExportRow = {
        submittedAt: submission.createdAt.toISOString(),
        status: submission.status,
        contactName: submission.contactName ?? "",
        // Empty for a sender who gave only a phone, as the other optional columns are.
        contactEmail: submission.contactEmail ?? "",
        contactPhone: submission.contactPhone ?? "",
      };
      for (const column of context.columns) {
        if (!column.key.startsWith("field:")) continue;
        row[column.key] = cellFromValue(byKey.get(column.key.slice("field:".length)) ?? null);
      }
      return row;
    });

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});
