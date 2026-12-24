import { parseFieldCondition } from "../fields/visibility.js";
import type { FormFieldDefinition } from "../../generated/prisma/client.js";
import type { FormWithFields } from "../../repositories/form/form.repository.js";
import type {
  FormFieldConfig,
  FieldOption,
  FormDTO,
  FormFieldDefinitionDTO,
  PublicFormDTO,
} from "../../models/form/form.types.js";

/** Coerces the stored JSON options into a clean {value,label}[] (or null). */
export function parseOptions(value: unknown): FieldOption[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries: unknown[] = value;
  const options: FieldOption[] = [];
  for (const entry of entries) {
    if (entry && typeof entry === "object" && "value" in entry && "label" in entry) {
      options.push({ value: String(entry.value), label: String(entry.label) });
    }
  }
  return options;
}

export function toFieldDefinitionDTO(f: FormFieldDefinition): FormFieldDefinitionDTO {
  return {
    id: f.id,
    key: f.key,
    label: f.label,
    type: f.type,
    placeholder: f.placeholder,
    helpText: f.helpText,
    options: parseOptions(f.options),
    config: (f.config ?? null) as FormFieldConfig | null,
    requiredByDefault: f.requiredByDefault,
    minLength: f.minLength,
    maxLength: f.maxLength,
    isActive: f.isActive,
  };
}

export function toFormDTO(form: FormWithFields): FormDTO {
  return {
    id: form.id,
    slug: form.slug,
    title: form.title,
    description: form.description,
    status: form.status,
    ackSubject: form.ackSubject,
    ackHeadline: form.ackHeadline,
    ackBody: form.ackBody,
    honeypotKey: form.honeypotKey,
    notifyEmails: form.notifyEmails,
    createdAt: form.createdAt.toISOString(),
    updatedAt: form.updatedAt.toISOString(),
    fields: form.fields.map((a) => ({
      id: a.id,
      fieldId: a.fieldId,
      key: a.field.key,
      label: a.labelOverride ?? a.field.label,
      type: a.field.type,
      required: a.required,
      sortOrder: a.sortOrder,
      labelOverride: a.labelOverride,
      visibleWhen: parseFieldCondition(a.visibleWhen),
      placeholder: a.field.placeholder,
      helpText: a.field.helpText,
      options: parseOptions(a.field.options),
      minLength: a.field.minLength,
      maxLength: a.field.maxLength,
    })),
  };
}

/** Trimmed, frontend-facing shape — no internal ids, no admin-only copy. */
export function toPublicFormDTO(form: FormWithFields): PublicFormDTO {
  return {
    slug: form.slug,
    title: form.title,
    description: form.description,
    honeypotKey: form.honeypotKey,
    fields: form.fields.map((a) => ({
      key: a.field.key,
      label: a.labelOverride ?? a.field.label,
      type: a.field.type,
      required: a.required,
      placeholder: a.field.placeholder,
      helpText: a.field.helpText,
      options: parseOptions(a.field.options),
      minLength: a.field.minLength,
      maxLength: a.field.maxLength,
      sortOrder: a.sortOrder,
      visibleWhen: parseFieldCondition(a.visibleWhen),
    })),
  };
}
