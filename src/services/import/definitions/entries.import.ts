import type { Prisma } from "../../../generated/prisma/client.js";
import { buildUrlKey } from "../../../lib/url-key.js";
import { contentValidationContext, validateContentData } from "../../content/field-validation.js";
import {
  COMPARE_AT_FIELD,
  PRICE_FIELD,
  validatePriceAmounts,
} from "../../catalog/price-validation.js";
import type { ResolvedContentField } from "../../../models/content/field.types.js";
import {
  entriesExport,
  FIELD_PREFIX,
  LIST_SEPARATOR,
} from "../../export/definitions/entries.export.js";
import { referenceEdgesFrom } from "../../content/reference.service.js";
import { collectDesiredTermIds, termIdsOwnedByFields } from "../../taxonomy/entry-term.service.js";
import { replaceEdgesForEntry } from "../../../repositories/content/entry-reference.repository.js";
import { holdTaxClass } from "../../../repositories/commerce/tax.repository.js";
import { taxClassIsChoosable } from "../../commerce/tax/tax.service.js";
import { defineImporter } from "../define.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";
import { localeOrDefault } from "../../i18n/locale-settings.js";

/**
 * The content-entry importer (M57 T57.4, #372) — the milestone's spine.
 *
 * This is what lets a second instance be sold. A migration arrives as a
 * spreadsheet of content and it has to land without a developer.
 *
 * ## What it may not do, declared rather than discovered (D57.3)
 *
 * An entry reaches almost every registry in this project, and most of those
 * reaches are ones an uploaded file must not have. The refusals are listed here
 * because a refusal an operator can read is a feature and a refusal they meet
 * one row at a time is a bug report:
 *
 * - **It never creates a content type.** A `typeKey` naming a type the instance
 *   does not have is an error on that row, not an invitation. A file that could
 *   mint types would let a spreadsheet define the shape of the CMS.
 * - **It never invents vocabulary.** A taxonomy cell naming a slug no term has
 *   is an error naming the slug. Terms carry hierarchy, translations and facet
 *   configuration; one created from a misspelling in a spreadsheet is
 *   indistinguishable from one somebody meant.
 * - **It never extends a type's schema.** A header naming a field the type does
 *   not declare lands in `extraColumns` and is not written — the engine's own
 *   behaviour, relied on rather than re-implemented.
 * - **It cannot touch specs, prices or blocks**, because the paired exporter
 *   emits no column for them. This is refusal by absence, which is the strongest
 *   kind available: there is nothing to guard because there is nothing to
 *   accept. The test asserts the column set so that adding one later fails
 *   deliberately.
 * - **It cannot carry an asset.** D57.14 leaves `IMAGE`, `VIDEO`, `GALLERY`,
 *   `ALBUM` and `GROUP` out of the export, so they are absent here too. That
 *   decision was taken for portability — an asset id means nothing in another
 *   instance — and it has a second effect worth naming: this importer can never
 *   write a row that references an `Asset`, so it stays outside the
 *   orphan-report question entirely (M56).
 *
 * ## The identity tuple is read-only
 *
 * `typeKey`, `locale` and `slug` identify the entry, and a writable identity
 * column lets a corrected spreadsheet RENAME records instead of updating them —
 * `prices.import.ts` refuses the same move for a product reference.
 *
 * `urlEncode` is read-only for a sharper reason: it is the public key, unique
 * within a `(type, locale)`, and a file that could set it could collide two
 * entries' public URLs. It is derived by `buildUrlKey` on create and never
 * touched again.
 *
 * `parentSlug` is read-only because moving an entry in the tree is a structural
 * act with cycle rules of its own (`entry-hierarchy.service.ts`). Two rows that
 * are each individually fine can form a cycle between them, and a per-row
 * importer is the wrong shape to see that.
 *
 * ## One validator, not two
 *
 * Every field value goes through `validateContentData` — the same function the
 * entry editor calls — so a row that would fail in the editor fails here with
 * the same message key. The importer's own work is the part that function
 * cannot do: turning the file's human-readable cells (a term's slug, a
 * referenced entry's slug, a joined list) back into the ids and arrays that
 * `Entry.data` actually stores.
 */

/** The statuses an entry can be in. Spelled once, checked against the file. */
const STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;
type EntryStatusValue = (typeof STATUSES)[number];

function isStatus(value: string): value is EntryStatusValue {
  return (STATUSES as readonly string[]).includes(value);
}

/** Text for a column, treating blank and absent as the same empty string. */
function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

/** True when the column carried no value at all — D57.13's "not supplied". */
function absent(values: Record<string, ImportValue>, key: string): boolean {
  const value = values[key];
  return value === null || value === undefined || String(value).trim() === "";
}

/** A joined list cell, back to its items. The exporter's `LIST_SEPARATOR`. */
function listCell(raw: string): string[] {
  return raw
    .split(LIST_SEPARATOR.trim())
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/** The content type this row names, with its fields, or null. */
async function typeFor(typeKey: string, tx: Prisma.TransactionClient) {
  if (!typeKey) return null;
  return tx.contentType.findUnique({
    where: { key: typeKey },
    select: {
      id: true,
      key: true,
      fields: {
        orderBy: [{ sortOrder: "asc" }],
        select: {
          required: true,
          labelOverride: true,
          field: {
            select: {
              key: true,
              label: true,
              type: true,
              config: true,
              minLength: true,
              maxLength: true,
            },
          },
        },
      },
    },
  });
}

type LoadedType = NonNullable<Awaited<ReturnType<typeof typeFor>>>;

/** The type's fields in the shape the shared validator takes. */
function fieldsOf(type: LoadedType): ResolvedContentField[] {
  return type.fields.map((assignment) => ({
    key: assignment.field.key,
    label: assignment.labelOverride ?? assignment.field.label,
    type: assignment.field.type,
    required: assignment.required,
    minLength: assignment.field.minLength,
    maxLength: assignment.field.maxLength,
    config: (assignment.field.config ?? {}) as Record<string, unknown>,
  }));
}

/**
 * Find the entry this row names — and the third case is the whole point.
 *
 * A row naming a slug that exists in ANOTHER organisation comes back "not
 * found" from a narrowed query, and an importer reading that as `none` creates
 * a second entry: a successful-looking import that quietly forked somebody
 * else's content. So the lookup runs twice — once unnarrowed to learn that the
 * entry exists, once narrowed to learn whether this operator may write it — and
 * the difference between the two answers IS `out_of_scope`.
 */
async function findEntry(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const type = await typeFor(text(values, "typeKey"), context.tx);
  if (!type) return { kind: "none" };

  const slug = text(values, "slug");
  const locale = await localeOrDefault(text(values, "locale"));
  if (!slug) return { kind: "none" };

  const found = await context.tx.entry.findFirst({
    where: { contentTypeId: type.id, locale, slug, deletedAt: null },
    select: { id: true },
  });
  if (!found) return { kind: "none" };

  const writable = await context.tx.entry.findFirst({
    where: { id: found.id, ...context.scope.where },
    select: { id: true },
  });
  return writable ? { kind: "matched", id: writable.id } : { kind: "out_of_scope" };
}

/** One field column's cell, turned into the value `Entry.data` stores. */
interface FieldResolution {
  data: Record<string, unknown>;
  errors: ImportCellError[];
}

/**
 * The file's cells as stored values — slugs back into ids, lists back into arrays.
 *
 * This is the half `validateContentData` cannot do. The export renders a term
 * as its slug and a reference as the target's slug precisely so an operator can
 * read and edit them; storing them means resolving each back, and a slug that
 * resolves to nothing is an error naming the slug rather than a silently
 * dropped value.
 *
 * 🔒 The reference lookup is NARROWED. Without that, a file could point one
 * organisation's entry at another's by naming its slug — a reference that reads
 * as ordinary in the admin and leaks a title, a URL and an existence.
 */
async function resolveFieldValues(
  values: Record<string, ImportValue>,
  fields: ResolvedContentField[],
  context: ImportRunContext,
): Promise<FieldResolution> {
  const data: Record<string, unknown> = {};
  const errors: ImportCellError[] = [];

  for (const field of fields) {
    const column = `${FIELD_PREFIX}${field.key}`;
    if (absent(values, column)) continue;
    const raw = text(values, column);

    if (field.type === "TAXONOMY") {
      const taxonomyKey = (field.config as { taxonomyKey?: string }).taxonomyKey;
      const slugs = listCell(raw);
      const terms = await context.tx.term.findMany({
        where: { slug: { in: slugs }, ...(taxonomyKey ? { taxonomy: { key: taxonomyKey } } : {}) },
        select: { id: true, slug: true },
      });
      const bySlug = new Map(terms.map((term) => [term.slug, term.id]));
      const missing = slugs.filter((slug) => !bySlug.has(slug));
      if (missing.length > 0) {
        // Named, not counted. An operator correcting a hundred-row file needs
        // to know WHICH slug is wrong, and D57.3 is the reason it is an error
        // rather than a term this import quietly creates.
        errors.push({
          column,
          key: "transfer.import.entry.unknown_term",
          value: missing.join(", "),
        });
        continue;
      }
      data[field.key] = slugs.map((slug) => bySlug.get(slug)!);
      continue;
    }

    if (field.type === "REFERENCE") {
      if (raw === "") {
        data[field.key] = null;
        continue;
      }
      const target = await context.tx.entry.findFirst({
        where: { slug: raw, deletedAt: null, ...context.scope.where },
        select: { id: true },
      });
      if (!target) {
        errors.push({ column, key: "transfer.import.entry.unknown_reference", value: raw });
        continue;
      }
      data[field.key] = target.id;
      continue;
    }

    if (field.type === "MULTISELECT") {
      data[field.key] = listCell(raw);
      continue;
    }

    // Everything else was already coerced to its declared type by `coerce.ts`,
    // which read the column type the exporter declared for this field. Passing
    // the coerced value through rather than the text is what keeps a number a
    // number and a boolean a boolean.
    data[field.key] = values[`${FIELD_PREFIX}${field.key}`] ?? null;
  }

  return { data, errors };
}

/** The key a product pins its tax class under (M29 T29.6). */
const TAX_CLASS_FIELD = "tax_class";

/** Everything this row would change, decided once and used by both phases. */
interface RowPlan {
  type: LoadedType;
  /** The validated, merged `Entry.data`. */
  data: Record<string, unknown>;
  title: string | undefined;
  sortOrder: number | undefined;
}

/**
 * Decide the row, or say why it cannot be — the same work for validate and apply.
 *
 * Run twice per row, once in `validateRow` for the errors and once in `apply`
 * for the values. Two calls, one function: a plan built by one rule and applied
 * from another is the failure that looks most like success, which this
 * milestone has already met once in `customers.import.ts`.
 */
async function planRow(
  values: Record<string, ImportValue>,
  existing: { id: string } | null,
  context: ImportRunContext,
): Promise<{ plan: RowPlan | null; errors: ImportCellError[] }> {
  const errors: ImportCellError[] = [];

  const typeKey = text(values, "typeKey");
  const type = await typeFor(typeKey, context.tx);
  if (!type) {
    // D57.3's first refusal, and the one an operator meets most: a misspelled
    // type key. The importer never creates a content type.
    return {
      plan: null,
      errors: [{ column: "typeKey", key: "transfer.import.entry.unknown_type", value: typeKey }],
    };
  }

  if (!absent(values, "status") && !isStatus(text(values, "status").toUpperCase())) {
    errors.push({
      column: "status",
      key: "transfer.import.entry.unknown_status",
      value: text(values, "status"),
    });
  }

  const fields = fieldsOf(type);
  const resolved = await resolveFieldValues(values, fields, context);
  errors.push(...resolved.errors);
  if (errors.length > 0) return { plan: null, errors };

  // The narrowing is spread AT the read site, not inherited from the fact that
  // `findEntry` already proved this id is in scope. That proof is two hops away
  // and `organization-scope-reads.test.ts` cannot verify it — M53's Rule B, and
  // the registry caught this file exactly as it caught the entry EXPORTER one
  // task ago. Adding it costs nothing and makes the guarantee local.
  const stored = existing
    ? (((
        await context.tx.entry.findFirst({
          where: { id: existing.id, ...context.scope.where },
          select: { data: true },
        })
      )?.data ?? {}) as Record<string, unknown>)
    : {};

  // Merged, never replaced: a file carrying five of a type's twenty fields is
  // an edit to those five, not a declaration that the other fifteen are empty.
  const merged = { ...stored, ...resolved.data };
  const outcome = await validateContentData(
    fields,
    merged,
    contentValidationContext(context.scope.organizationId),
  );
  if (Object.keys(outcome.errors).length > 0) {
    // The entry editor's own message keys, unchanged (AC13). A second
    // vocabulary for the same failure is how an operator comes to believe the
    // import is stricter than the editor.
    for (const [key, message] of Object.entries(outcome.errors)) {
      errors.push({
        column: `${FIELD_PREFIX}${key}`,
        key: message,
        value: text(values, `${FIELD_PREFIX}${key}`),
      });
    }
    return { plan: null, errors };
  }
  // The editor's price rule too, for the reason above (#1130). The editor
  // refuses a price that is not whole, non-negative cents on ANY entry that
  // carries the key (`assertEntryPriceFieldsValid`, M29 T29.9); this importer
  // did not, and the row it wrote was one the price indexes could not read.
  const priceErrors = validatePriceAmounts(
    outcome.values[PRICE_FIELD],
    outcome.values[COMPARE_AT_FIELD],
    { amount: PRICE_FIELD, compareAt: COMPARE_AT_FIELD },
  );
  if (Object.keys(priceErrors).length > 0) {
    for (const [key, message] of Object.entries(priceErrors)) {
      errors.push({
        column: `${FIELD_PREFIX}${key}`,
        key: message,
        value: text(values, `${FIELD_PREFIX}${key}`),
      });
    }
    return { plan: null, errors };
  }
  // And the editor's tax class rule (#356): a class that is there, and is not
  // retired unless the entry already names it. Read under the lock a delete of
  // the class waits for, held until the rows are committed.
  const taxClass = outcome.values[TAX_CLASS_FIELD];
  if (typeof taxClass === "string" && taxClass !== "" && taxClass !== stored[TAX_CLASS_FIELD]) {
    const problem = !(await holdTaxClass(context.tx, taxClass))
      ? "tax.class_not_found"
      : (await taxClassIsChoosable(taxClass))
        ? null
        : "tax.class_inactive";
    if (problem) {
      const column = `${FIELD_PREFIX}${TAX_CLASS_FIELD}`;
      return { plan: null, errors: [{ column, key: problem, value: taxClass }] };
    }
  }

  return {
    plan: {
      type,
      data: outcome.values,
      ...(absent(values, "title") ? {} : { title: text(values, "title") }),
      ...(absent(values, "sortOrder") ? {} : { sortOrder: Number(values.sortOrder) }),
    } as RowPlan,
    errors: [],
  };
}

/**
 * Bring `EntryTerm` and `EntryReference` into line with the row just written.
 *
 * ## Why this is not `syncEntryTerms` / `syncEntryReferences`
 *
 * Both of those re-read the entry through the GLOBAL prisma client and write
 * through it. The import engine applies every row inside `context.tx`, and the
 * PREVIEW applies the same rows inside a transaction that is unconditionally
 * rolled back — so either function called from here would write real join rows
 * during a preview that promised to write nothing, and would not see the entry
 * this transaction has just created.
 *
 * `replaceEdgesForEntry` makes it unavoidable rather than merely awkward: it
 * opens its OWN `prisma.$transaction([...])`, which is a second connection.
 *
 * So the connection differs and **the rule does not**. `collectDesiredTermIds`
 * and `referenceEdgesFrom` are the two pure functions that decide what the join
 * tables should contain, and they are the same ones the editor's path uses —
 * exported for this caller rather than restated in it. A second answer to
 * "which terms does this entry have" is how an entry comes to show different
 * terms depending on which screen wrote it.
 */
async function reconcileRelations(
  entryId: string,
  type: LoadedType,
  data: Record<string, unknown>,
  context: ImportRunContext,
): Promise<void> {
  const { ids, byField } = collectDesiredTermIds(type.fields, data);
  const desired = new Set(ids);
  const current = new Set(
    (await context.tx.entryTerm.findMany({ where: { entryId }, select: { termId: true } })).map(
      (row) => row.termId,
    ),
  );

  const toAdd = [...desired].filter((id) => !current.has(id));
  // Only the terms a TAXONOMY field has a say over (F-180): a term set by hand stays.
  const owned = await termIdsOwnedByFields([...current], byField);
  const toRemove = [...owned].filter((id) => !desired.has(id));
  if (toAdd.length > 0) {
    await context.tx.entryTerm.createMany({
      data: toAdd.map((termId) => ({ entryId, termId })),
      skipDuplicates: true,
    });
  }
  if (toRemove.length > 0) {
    await context.tx.entryTerm.deleteMany({ where: { entryId, termId: { in: toRemove } } });
  }

  // The client is threaded ALL THE WAY DOWN. A helper called without it here
  // would type-check, pass every test that does not look at persistence, and
  // write outside the rollback — which is this file's own lesson wearing a
  // different hat.
  await replaceEdgesForEntry(entryId, referenceEdgesFrom(fieldsOf(type), data), context.tx);
}

export const entriesImport = defineImporter(
  {
    key: "content.entries",
    label: "Content entries",
    labelKey: "content_transfer.import.content_entries.label",
    description:
      "Entries of ONE content type, matched on type, locale and slug. The identity tuple and the " +
      "public URL key are read-only, and so are the status and the publish date (publish in the panel); the type's own fields are writable, with taxonomy and " +
      "reference cells carrying slugs rather than ids. It never creates a content type, a term or " +
      "a field, and it cannot reach specs, prices, blocks or assets — the paired export emits no " +
      "column for any of them.",
    descriptionKey: "content_transfer.import.content_entries.description",
    exporterKey: "content.entries",
    // A WRITE permission, never the exporter's read one: being allowed to take a
    // file of entries out is not being allowed to put one back.
    permission: "content_types.edit",
    model: "Entry",
    // `status` and `publishedAt` too (F-077): publishing is `content_types.publish`'s
    // act and passes the type's publishing steps, and a file under
    // `content_types.edit` wrote the state straight to the row. The panel's
    // publish, one entry or many, is the way to change them.
    readOnly: ["typeKey", "slug", "locale", "urlEncode", "parentSlug", "status", "publishedAt"],
    // An entry's columns are its type's, so the column set cannot be resolved
    // without knowing which type (T57.4a).
    columnParams: ["typeKey"],
    match: { columns: ["typeKey", "locale", "slug"], find: findEntry },

    validateRow: async (values, context) => {
      const match = await findEntry(values, context);
      const existing = match.kind === "matched" ? { id: match.id } : null;
      return (await planRow(values, existing, context)).errors;
    },

    apply: async (values, existing, context) => {
      const { plan } = await planRow(values, existing, context);
      // `validateRow` ran first and returned no errors, so a null plan here is
      // impossible rather than merely unlikely. Refusing loudly beats writing a
      // row from a plan that does not exist.
      if (!plan) throw new Error("entries.import: apply reached a row that did not validate");

      if (existing) {
        const current = await context.tx.entry.findFirstOrThrow({
          // Narrowed here too, for the reason `planRow` gives above.
          where: { id: existing.id, ...context.scope.where },
          select: { title: true, status: true, publishedAt: true, sortOrder: true, data: true },
        });

        const changes: Prisma.EntryUpdateInput = {};
        if (plan.title !== undefined && plan.title !== current.title) changes.title = plan.title;
        if (plan.sortOrder !== undefined && plan.sortOrder !== current.sortOrder) {
          changes.sortOrder = plan.sortOrder;
        }
        if (JSON.stringify(plan.data) !== JSON.stringify(current.data ?? {})) {
          changes.data = plan.data as Prisma.InputJsonValue;
        }

        // A row that changes nothing is a SKIP, not an update writing the same
        // bytes back. `Entry` is history-tracked, so the noise would be durable —
        // and AC1 asks that an unmodified export re-import to zero changes.
        if (Object.keys(changes).length === 0) {
          return { action: "skip", recordId: existing.id, model: "Entry" };
        }

        await context.tx.entry.update({ where: { id: existing.id }, data: changes });
        await reconcileRelations(existing.id, plan.type, plan.data, context);
        return { action: "update", recordId: existing.id, model: "Entry" };
      }

      const title = plan.title ?? text(values, "slug");
      const created = await context.tx.entry.create({
        data: {
          contentTypeId: plan.type.id,
          slug: text(values, "slug"),
          locale: await localeOrDefault(text(values, "locale")),
          title,
          data: plan.data as Prisma.InputJsonValue,
          organizationId: context.scope.organizationId,
          // Derived, never carried in from the file (AC7). `urlEncode` is unique
          // within a `(type, locale)`, so a file that could set it could collide
          // two entries' public URLs — and the collision would surface as a
          // constraint violation on whichever row happened to be second.
          urlEncode: buildUrlKey(title),
          // A new entry is a draft, whatever the file says (F-077).
          ...(plan.sortOrder === undefined ? {} : { sortOrder: plan.sortOrder }),
          // `translationGroupId` is left to its default, which mints a fresh cuid
          // — a singleton group, which is exactly what an imported entry with no
          // stated sisters is. Linking translations is the editor's act.
        },
      });
      await reconcileRelations(created.id, plan.type, plan.data, context);
      return { action: "create", recordId: created.id, model: "Entry" };
    },
  },
  entriesExport,
);
