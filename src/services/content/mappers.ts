import type { ContentFieldDefinition } from "../../generated/prisma/client.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { ContentFieldConfig } from "../../models/content/field.types.js";
import type { ContentFieldDTO, ContentTypeDTO } from "../../models/content/content-admin.types.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { parseFieldCondition } from "../fields/visibility.js";
import { parseComputation } from "../fields/compute.js";

/** The stored `config` JSON is trusted (validated on write) — read it back as-is. */
export function parseConfig(value: unknown): ContentFieldConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

export function toContentFieldDTO(f: ContentFieldDefinition): ContentFieldDTO {
  return {
    id: f.id,
    key: f.key,
    label: f.label,
    type: f.type,
    placeholder: f.placeholder,
    helpText: f.helpText,
    config: parseConfig(f.config),
    fieldSetKey: f.fieldSetKey,
    requiredByDefault: f.requiredByDefault,
    minLength: f.minLength,
    maxLength: f.maxLength,
    isActive: f.isActive,
  };
}

export function toContentTypeDTO(type: ContentTypeWithFields): ContentTypeDTO {
  return {
    id: type.id,
    key: type.key,
    name: type.name,
    kind: type.kind,
    description: type.description,
    isRoutable: type.isRoutable,
    isActive: type.isActive,
    searchable: type.searchable,
    config: readContentTypeConfig(type.config),
    version: type.updatedAt.toISOString(),
    fields: type.fields.map((a) => ({
      id: a.id,
      fieldId: a.fieldId,
      key: a.field.key,
      label: a.labelOverride ?? a.field.label,
      type: a.field.type,
      required: a.required,
      sortOrder: a.sortOrder,
      labelOverride: a.labelOverride,
      group: a.group,
      visibleWhen: parseFieldCondition(a.visibleWhen),
      readPermission: a.readPermission,
      writePermission: a.writePermission,
      computed: parseComputation(a.computed),
      config: parseConfig(a.field.config),
      placeholder: a.field.placeholder,
      helpText: a.field.helpText,
      minLength: a.field.minLength,
      maxLength: a.field.maxLength,
    })),
  };
}
