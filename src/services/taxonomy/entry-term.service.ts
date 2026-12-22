import { clearMachineFields } from "../content/machine-origin.service.js";
import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import {
  findEntryById,
  findEntryInOrganization,
} from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import {
  assignTerms,
  findTaxonomyByKey,
  listTermIdsForEntry,
  resolveTermTaxonomyKeys,
  unassignTerms,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import { bustTaxonomy } from "../../lib/cache/taxonomy-cache.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * Reconcile an entry's `EntryTerm` rows from its TAXONOMY-field values — the
 * sibling of `syncEntryReferences`. For each top-level `TAXONOMY` field on the
 * entry's content type, the field's value (a term id or id[]) names the desired
 * terms; each must exist AND belong to the field's `config.taxonomyKey`
 * (otherwise a 422 rejects the write). The join set is then diffed to match.
 */

interface FieldAssignment {
  field: { key: string; type: string; config: unknown };
}

/**
 * Collect the desired term ids from an entry's top-level TAXONOMY fields.
 *
 * Exported for M57 T57.4: the entry importer writes an entry inside the import
 * engine's transaction, and `syncEntryTerms` cannot help it — that function
 * re-reads the entry through the global client, which the preview's rollback
 * would not cover. So the importer reconciles `EntryTerm` on its own connection
 * using THIS function, which is the rule the two of them must agree on. The
 * connection differs; the answer to "which terms does this data name" does not.
 */
export function collectDesiredTermIds(
  fields: FieldAssignment[],
  data: Record<string, unknown>,
): { ids: string[]; byField: { taxonomyKey: string; ids: string[] }[] } {
  const byField: { taxonomyKey: string; ids: string[] }[] = [];
  for (const assignment of fields) {
    if (assignment.field.type !== "TAXONOMY") continue;
    const cfg = (assignment.field.config ?? {}) as { taxonomyKey?: string };
    const taxonomyKey = cfg.taxonomyKey;
    if (!taxonomyKey) continue;
    const raw = data[assignment.field.key];
    const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
    const ids = list.filter((x): x is string => typeof x === "string" && x.length > 0);
    byField.push({ taxonomyKey, ids });
  }
  const ids = [...new Set(byField.flatMap((f) => f.ids))];
  return { ids, byField };
}

/**
 * The assigned terms a TAXONOMY field has a say over: those whose taxonomy one of
 * the type's fields names (F-180).
 *
 * 🔴 A save used to treat EVERY assigned term as the field's to remove, so a term
 * set through `PUT /admin/entries/{id}/terms` (the way for a type with no
 * TAXONOMY field) vanished with the next edit of the title. A field owns its
 * taxonomy and nothing else. Used by the editor's path and by the importer, so
 * the two answer alike.
 */
export async function termIdsOwnedByFields(
  assigned: string[],
  byField: { taxonomyKey: string }[],
): Promise<Set<string>> {
  if (assigned.length === 0 || byField.length === 0) return new Set();
  const named = new Set(byField.map((f) => f.taxonomyKey));
  const taxonomyOf = await resolveTermTaxonomyKeys(assigned);
  return new Set(assigned.filter((id) => named.has(taxonomyOf.get(id) ?? "")));
}

/**
 * Validate the term ids in an entry's data against their TAXONOMY fields BEFORE
 * the entry is persisted — every term must exist and belong to the field's
 * `config.taxonomyKey` (else a 422). Called pre-persist so an invalid term never
 * leaves a half-created entry.
 */
export async function assertEntryDataTermsValid(
  fields: FieldAssignment[],
  data: Record<string, unknown>,
): Promise<void> {
  const { ids, byField } = collectDesiredTermIds(fields, data);
  if (ids.length === 0) return;
  const termTaxonomies = await resolveTermTaxonomyKeys(ids);
  const errors: Record<string, string> = {};
  const fieldParams: Record<string, Record<string, string>> = {};
  for (const { taxonomyKey, ids: fieldIds } of byField) {
    for (const id of fieldIds) {
      const actual = termTaxonomies.get(id);
      if (!actual) errors[id] = "term.not_found";
      else if (actual !== taxonomyKey) {
        errors[id] = "term.of_another_taxonomy";
        fieldParams[id] = { taxonomyKey };
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "term.invalid_terms", fieldParams });
  }
}

/**
 * Bust every taxonomy a change to these assignments can move (#871).
 *
 * 🔴 **The set is derived from what CHANGED, added and removed alike.** The
 * direct setter derived it from the new ids alone, so a removal busted nothing —
 * and a TOTAL removal, which is the case a stale listing hurts most, busted
 * nothing at all: the public category page kept listing a de-categorised entry
 * for up to an hour, with a tree count that did not match the list beneath it.
 *
 * `alsoKeys` is how the field-driven path keeps its own rule: it busts every
 * taxonomy its TAXONOMY fields name, whether or not anything moved in them.
 * Both callers go through here so the two cannot answer differently for the
 * same transition — which is the property `entry-term-bust.test.ts` asserts.
 */
async function bustForTermChanges(changed: string[], alsoKeys: string[] = []): Promise<void> {
  const keys = new Set(alsoKeys);
  const ids = [...new Set(changed)];
  if (ids.length > 0) {
    for (const key of (await resolveTermTaxonomyKeys(ids)).values()) keys.add(key);
  }
  await Promise.all([...keys].map((key) => bustTaxonomy(key)));
}

/**
 * Reconcile the entry's `EntryTerm` rows from its data (call AFTER persist; term
 * membership is pre-validated by `assertEntryDataTermsValid`). Busts every
 * affected taxonomy.
 */
export async function syncEntryTerms(entryId: string): Promise<void> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  if (!entry) return;
  const type = await findContentTypeById(entry.contentTypeId);
  if (!type) return;

  const { ids, byField } = collectDesiredTermIds(
    type.fields,
    (entry.data ?? {}) as Record<string, unknown>,
  );

  const desired = new Set(ids);
  const assigned = await listTermIdsForEntry(entryId);
  const current = new Set(assigned);
  const owned = await termIdsOwnedByFields(assigned, byField);
  const toAdd = [...desired].filter((id) => !current.has(id));
  const toRemove = [...owned].filter((id) => !desired.has(id));
  if (toAdd.length) await assignTerms(entryId, toAdd);
  if (toRemove.length) await unassignTerms(entryId, toRemove);

  // Bust every taxonomy whose facets/pages may have shifted: the ones this
  // entry's fields name, AND the ones the terms that actually moved belong to.
  await bustForTermChanges(
    [...toAdd, ...toRemove],
    byField.map((f) => f.taxonomyKey),
  );
}

/**
 * Directly set the term ids assigned to an entry (for content types that don't
 * declare a TAXONOMY field). Every term must exist and belong to a taxonomy that
 * applies to the entry's content type (400 otherwise). Returns the resulting ids.
 */
export async function setEntryTermsDirect(
  entryId: string,
  termIds: string[],
  /**
   * 🔴 The caller, and it is a WRITE (#866).
   *
   * This resolved with `findEntryById(entryId, { viewer: SYSTEM_VIEWER })` —
   * no organisation axis and a viewer that sees restricted rows — so an
   * operator in one organisation could set the term assignments on another
   * organisation's entry by naming its id. The terms themselves were validated
   * (they must exist and their taxonomy must apply to the entry's type); the
   * ENTRY was not, and validating everything except who owns the row is the
   * shape that reads as thorough.
   */
  access: AdminAccess,
): Promise<string[]> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const type = await findContentTypeById(entry.contentTypeId);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });

  const unique = [...new Set(termIds.filter((x) => typeof x === "string" && x.length > 0))];
  const termTaxonomies = await resolveTermTaxonomyKeys(unique);

  for (const id of unique) {
    const key = termTaxonomies.get(id);
    if (!key) throw new BadRequestError({ messageKey: "term.unknown", params: { id } });
    const taxonomy = await findTaxonomyByKey(key);
    const applies =
      taxonomy != null &&
      (taxonomy.contentTypeKeys.length === 0 || taxonomy.contentTypeKeys.includes(type.key));
    if (!applies) {
      throw new BadRequestError({
        messageKey: "term.taxonomy_not_applicable",
        params: { taxonomy: key, type: type.key },
      });
    }
  }

  const current = new Set(await listTermIdsForEntry(entryId));
  const desired = new Set(unique);
  const toAdd = unique.filter((id) => !current.has(id));
  const toRemove = [...current].filter((id) => !desired.has(id));
  if (toAdd.length) await assignTerms(entryId, toAdd);
  if (toRemove.length) await unassignTerms(entryId, toRemove);

  await bustForTermChanges([...toAdd, ...toRemove]);
  // F-337: the assignment of terms is not in `data` either. Changing it is a
  // person's edit of what a machine proposed, so the `terms` mark goes; the
  // assist acceptance writes through here and marks again afterwards.
  if (toAdd.length || toRemove.length) await clearMachineFields(entryId, ["terms"]);
  return unique;
}
