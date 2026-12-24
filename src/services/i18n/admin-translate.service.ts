import { ValidationError, NotFoundError } from "../../utils/app-error.js";
import { assertEnabledLocale, getDefaultLocale, getEnabledLocales } from "./locale-settings.js";
import { loadOneEntityTranslations, writeEntityTranslations } from "./translation-store.js";
import {
  entitySource,
  sourceLabelMap,
  surfacedTypes,
  translatableField,
  translatableFields,
  translatableSurface,
  type SourceRow,
} from "./translatable-registry.js";
import { validateTranslationValue } from "./translate.service.js";
import { hasCapability, type AnyCapability, type CapabilitySet } from "../authz/capabilities.js";
import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import { adminAccess } from "../authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../authz/org-reach.js";
import type { TranslationRowGroup } from "./translatable-define.js";
import type { TranslationTuple } from "../../repositories/i18n/translation.repository.js";

/**
 * The unified, registry-driven admin translation surface (M28 T28.9): ONE read
 * and ONE write for every translatable model, plus the entityType→capability
 * map the controller enforces. A model becomes editable here the moment its
 * owner contributes it to `translatables` with a surface — no new endpoint
 * (M76 T76.2, #1318).
 */

/** The admin capability required for an entityType, or null if nothing composed opens it. */
export function capabilityForEntityType(entityType: string): AnyCapability | null {
  return translatableSurface(entityType)?.capability ?? null;
}

/** A type this operator may translate, as the unified surface opens it. */
export interface TranslatableTypeView {
  entityType: string;
  /** `rows`: a record per language (an entry), written by its own endpoints and not counted here. */
  translatedAs: "fields" | "rows";
  fields: { field: string; kind: "text" | "json-labels" }[];
}

/**
 * The types the caller's capabilities open: the ones the surface's reads and
 * the coverage report answer, and for every other one a 403.
 */
export function listTranslatableTypes(capabilities: CapabilitySet): TranslatableTypeView[] {
  return surfacedTypes()
    .filter(({ surface }) => hasCapability(capabilities, surface.capability))
    .map(({ type, surface, fields }) => ({
      entityType: type,
      translatedAs: surface.kind,
      fields: fields.map(({ field, kind }) => ({ field, kind: kind ?? "text" })),
    }))
    .sort((a, b) => (a.entityType < b.entityType ? -1 : 1));
}

/**
 * A type translated as whole rows (an entry's sisterhood): the record's group
 * as its owner reads it, in the shape every read of this surface answers, with
 * no field; or null for a type translated field by field.
 */
export async function readTranslationRows(
  entityType: string,
  id: string,
  admin: AdminIdentity,
): Promise<(TranslatableEntityView & { sisterhood: TranslationRowGroup }) | null> {
  const surface = translatableSurface(entityType);
  if (surface?.kind !== "rows") return null;
  const [sisterhood, enabledLocales, defaultLocale] = await Promise.all([
    surface.read(id, adminAccess(admin, surface.permission)),
    getEnabledLocales(),
    getDefaultLocale(),
  ]);
  return { entityType, id, enabledLocales, defaultLocale, fields: [], sisterhood };
}

/** Whether a type is translated as whole rows, which this surface does not write. */
export function isTranslatedAsRows(entityType: string): boolean {
  return translatableSurface(entityType)?.kind === "rows";
}

/** One field's source (base) value + its current per-locale translations. */
export interface TranslatableFieldView {
  field: string;
  kind: "text" | "json-labels";
  /** The base value: a string|null for `text`, a `value→label` map for `json-labels`. */
  source: string | null | Record<string, string>;
  /** locale → value (a string for `text`, a `value→label` map for `json-labels`). */
  values: Record<string, string | Record<string, string>>;
}

export interface TranslatableEntityView {
  entityType: string;
  id: string;
  enabledLocales: string[];
  defaultLocale: string;
  fields: TranslatableFieldView[];
}

/** Tolerantly parse a stored `json-labels` value (a JSON string→string map). */
function parseLabelMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

async function loadRow(
  entityType: string,
  id: string,
  organizationId: string,
  capabilities: CapabilitySet,
): Promise<{ row: SourceRow; entityId: string }> {
  const source = entitySource(entityType);
  if (!source) {
    throw new NotFoundError({
      messageKey: "translation.entity_type_not_translatable",
      params: { entityType },
    });
  }
  const row = await source.loadOne(id, organizationId);
  // A row belonging to another organisation comes back null and 404s here —
  // the same answer as an id that does not exist, which is the answer that
  // does not confirm the row is real (M33 T33.5c).
  if (!row || (source.allows && !source.allows(row, capabilities))) {
    throw new NotFoundError({ messageKey: "translation.entity_not_found" });
  }
  return { row, entityId: source.idOf(row) };
}

/** The side-by-side editor payload: every field's source + per-locale values (AC1). */
export async function getTranslatableEntity(
  entityType: string,
  id: string,
  organizationId: string,
  capabilities: CapabilitySet,
): Promise<TranslatableEntityView> {
  const { row, entityId } = await loadRow(entityType, id, organizationId, capabilities);
  const [translations, enabledLocales, defaultLocale] = await Promise.all([
    loadOneEntityTranslations(entityType, entityId),
    getEnabledLocales(),
    getDefaultLocale(),
  ]);

  const fields: TranslatableFieldView[] = translatableFields(entityType).map((spec) => {
    const kind = spec.kind ?? "text";
    const byLocale = translations[spec.field] ?? {};
    if (kind === "json-labels") {
      const values: Record<string, Record<string, string>> = {};
      for (const [loc, raw] of Object.entries(byLocale)) values[loc] = parseLabelMap(raw);
      return {
        field: spec.field,
        kind,
        source: sourceLabelMap(entityType, row, spec.field),
        values,
      };
    }
    const baseVal = row[spec.field];
    return {
      field: spec.field,
      kind,
      source: typeof baseVal === "string" ? baseVal : null,
      values: { ...byLocale },
    };
  });

  return { entityType, id, enabledLocales, defaultLocale, fields };
}

/**
 * Atomically upsert several fields' translations for one locale (AC2). Every
 * field must be registered (else 422); a `json-labels` value may only relabel
 * existing source option values (parity); text length is enforced; the locale
 * must be enabled. All writes land in one transaction, then the cache busts.
 */
export async function writeTranslatableEntity(
  entityType: string,
  id: string,
  locale: string,
  values: Record<string, string | Record<string, string>>,
  admin: AdminIdentity,
): Promise<TranslatableEntityView> {
  const organizationId = admin.organization.id;
  const capabilities = admin.capabilities;
  // A row every organisation shares is the instance's to relabel (F-041): the
  // type's own endpoints refuse a tenant, so this one must too.
  const permission = entitySource(entityType)?.instancePermission;
  if (permission !== undefined) {
    assertSpeaksForTheInstance(
      adminAccess(admin, permission),
      "translation.rows_are_the_instances",
    );
  }
  const { row, entityId } = await loadRow(entityType, id, organizationId, capabilities);
  await assertEnabledLocale(locale, "locale");

  const tuples: TranslationTuple[] = [];
  for (const [field, value] of Object.entries(values)) {
    const spec = translatableField(entityType, field);
    if (!spec) {
      throw new ValidationError(
        { [field]: "translation.field_not_translatable" },
        { messageKey: "translation.field_not_translatable", params: { entityType, field } },
      );
    }
    if ((spec.kind ?? "text") === "json-labels") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ValidationError(
          { [field]: "translation.invalid_labels" },
          { messageKey: "translation.invalid_labels" },
        );
      }
      const allowed = new Set(Object.keys(sourceLabelMap(entityType, row, field)));
      for (const optionValue of Object.keys(value)) {
        if (!allowed.has(optionValue)) {
          throw new ValidationError(
            { [field]: "translation.option_value_unknown" },
            { messageKey: "translation.option_value_unknown", params: { value: optionValue } },
          );
        }
      }
    }
    tuples.push({
      entityType,
      entityId,
      field,
      locale,
      value: validateTranslationValue(spec, value),
    });
  }

  await writeEntityTranslations(entityType, entityId, tuples);
  return getTranslatableEntity(entityType, id, organizationId, capabilities);
}
