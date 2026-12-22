import {
  groupsOf,
  localiseMetadataInput,
  NO_FIELD_LEVEL_QUERIES,
  toFieldMetadata,
  type ResourceFieldMetadata,
} from "../fields/metadata.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { findAssembledFormByKey } from "../../repositories/spec/spec.repository.js";
import { toResolvedSpecKey } from "../../models/spec/spec.mappers.js";
import { NotFoundError } from "../../utils/app-error.js";
import { FULL_FIELD_ACCESS, unreadableKeys, type FieldAccess } from "../fields/permission.js";
import { computationInputs } from "../fields/compute.js";

/**
 * Content's two surfaces in the one field-metadata shape (M35 T35.3a): a
 * content type's fields and a spec form's keys. Content's since M76 T76.2
 * (#1288), with their routes; the shape, the builder and the kernel's own
 * surfaces are `services/fields/metadata*.ts`.
 */

export async function contentFieldMetadata(
  key: string,
  locale: string,
  /**
   * 🔒 What this reader may do (M58 T58.3 AC 4, #192).
   *
   * The document reports THIS actor's rights and never the permission that
   * would grant them: a field the actor cannot read is simply not in the list,
   * absent identically to one that does not exist, and a field they cannot
   * write comes back `readOnly`. Naming the missing permission would turn the
   * metadata into a map of the permission model — a reader would learn both
   * that the field exists and exactly what to ask for.
   *
   * Defaulted to full access so a system or test caller behaves as it did
   * before, and so the parameter is impossible to pass wrongly by omission on
   * the paths where nothing is restricted.
   */
  access: FieldAccess = FULL_FIELD_ACCESS,
): Promise<ResourceFieldMetadata> {
  const type = await findContentTypeByKey(key);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });

  const resolved = resolveFields(type);
  const defaultLocale = await getDefaultLocale();
  // Zipped with the ROWS, because `resolveFields` returns the shape the engine
  // reads and drops the definition ids the translation store is keyed by.
  const definitionIds = type.fields.map((assignment) => assignment.field.id);
  const bundle = await loadEntityTranslations("contentField", definitionIds);
  const withheld = unreadableKeys(resolved, access);

  // One list, then the tabs it occupies — derived AFTER visibility and
  // permission have removed what this reader does not get (T58.7 AC 5).
  const fields = resolved
    .map((field, index) => ({ field, index }))
    // 🔒 Removed, not marked. A field listed as "you may not read this" tells
    // the reader it exists, which is the thing AC 1 says must not be
    // inferable.
    .filter(({ field }) => !withheld.has(field.key))
    .map(({ field, index }) =>
      toFieldMetadata(
        localiseMetadataInput(
          {
            key: field.key,
            type: field.type,
            label: field.label,
            // F-346: the definition's help text, so the localiser has a value
            // to replace when a translation of `helpText` exists.
            help: type.fields[index]?.field.helpText ?? null,
            required: field.required,
            surface: "content",
            visibleWhen: field.visibleWhen,
            // T58.4 AC 6 — BESIDE the expansion, never instead of it: a panel
            // that knows nothing about field sets renders the group exactly
            // as it always did.
            fieldSet: field.fieldSetKey ?? null,
            computedFrom: field.computed ? computationInputs(field.computed) : null,
            group: field.group,
            // The write right, reported as the flag the contract already has.
            // No new key, and nothing that names a capability.
            readOnly: field.writePermission ? !access.can(field.writePermission) : false,
            config: {
              ...(field.config ?? {}),
              // Columns on a content field, config keys on a registry one — the
              // same move the write adapter makes, so a panel reads one shape.
              ...(field.minLength != null ? { minLength: field.minLength } : {}),
              ...(field.maxLength != null ? { maxLength: field.maxLength } : {}),
            },
          },
          bundle.get(definitionIds[index] ?? "") ?? {},
          locale,
          defaultLocale,
          {
            label: "label",
            help: "helpText",
            itemLabels: "itemLabels",
            // An album or gallery declares `itemFields`; a group declares
            // `subFields`. Both are the same capability, so both relabel.
            itemFieldsKey: field.type === "GROUP" ? "subFields" : "itemFields",
          },
        ),
        NO_FIELD_LEVEL_QUERIES,
      ),
    );
  return {
    surface: "content",
    resource: key,
    fields,
    groups: groupsOf(fields),
  };
}

export async function specFieldMetadata(
  key: string,
  locale: string,
): Promise<ResourceFieldMetadata> {
  const assembled = await findAssembledFormByKey(key, true);
  if (!assembled) throw new NotFoundError({ messageKey: "spec.spec_form_not_found" });

  const keys = assembled.groups.flatMap((group) => group.keys.map(toResolvedSpecKey));
  const defaultLocale = await getDefaultLocale();
  const bundle = await loadEntityTranslations(
    "specKey",
    keys.map((k) => k.id),
  );

  // One list, then the tabs it occupies — derived AFTER visibility and
  // permission have removed what this reader does not get (T58.7 AC 5).
  const fields = keys.map((specKey) =>
    toFieldMetadata(
      localiseMetadataInput(
        {
          key: specKey.key,
          type: specKey.type,
          label: specKey.label,
          help: specKey.config.help ?? null,
          required: Boolean(specKey.config.required),
          surface: "spec",
          config: {
            ...specKey.config,
            // Spec sheets stored bare strings where every other surface stored
            // `{ value, label? }` (D7). One shape reaches the client, as one
            // shape reaches the engine.
            options: specKey.options.map((value) => ({ value })),
          },
        },
        bundle.get(specKey.id) ?? {},
        locale,
        defaultLocale,
      ),
      NO_FIELD_LEVEL_QUERIES,
    ),
  );
  return {
    surface: "spec",
    resource: key,
    fields,
    groups: groupsOf(fields),
  };
}
