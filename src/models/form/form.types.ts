import type { FormFieldType, FormStatus } from "../../generated/prisma/enums.js";
import type { FieldCondition } from "../../services/fields/types.js";

/** One choice in a SELECT / MULTISELECT / RADIO field. */
export interface FieldOption {
  value: string;
  label: string;
}

// ---- Admin: field definitions ----

/** Per-type extras on a form field definition. A FILE field names its policy. */
export interface FormFieldConfig {
  /** M36 T36.1b — the upload policy governing files placed in this field. */
  uploadPolicyKey?: string;
}

export interface FormFieldDefinitionDTO {
  id: string;
  key: string;
  label: string;
  type: FormFieldType;
  placeholder: string | null;
  helpText: string | null;
  options: FieldOption[] | null;
  config: FormFieldConfig | null;
  requiredByDefault: boolean;
  minLength: number | null;
  maxLength: number | null;
  isActive: boolean;
}

export interface CreateFieldBody {
  key: string;
  label: string;
  type: FormFieldType;
  placeholder?: string | null;
  helpText?: string | null;
  options?: FieldOption[] | null;
  config?: FormFieldConfig | null;
  requiredByDefault?: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  isActive?: boolean;
}

export type UpdateFieldBody = Partial<CreateFieldBody>;

/**
 * The field picker's own dimensions, alongside the baseline list contract (#823).
 *
 * A type alias rather than an interface on purpose: an interface has no implicit
 * index signature, so it cannot be handed to a resolver that takes an open
 * `ListQueryInput`.
 */
export type ListFieldsQuery = {
  type?: FormFieldType;
  isActive?: boolean;
};

// ---- Admin: forms ----

export interface FormFieldAssignmentInput {
  fieldId: string;
  required?: boolean;
  sortOrder?: number;
  labelOverride?: string | null;
  /** Shown only while a sibling field of the same form agrees (M58 T58.2, #188). */
  visibleWhen?: FieldCondition | null;
}

export interface CreateFormBody {
  slug: string;
  title: string;
  description?: string | null;
  status?: FormStatus;
  ackSubject?: string | null;
  ackHeadline?: string | null;
  ackBody?: string | null;
  honeypotKey?: string | null;
  /** Ops addresses to notify when a submission arrives (empty → global fallback). */
  notifyEmails?: string[];
  fields?: FormFieldAssignmentInput[];
}

export type UpdateFormBody = Partial<CreateFormBody>;

/** A field as it appears inside an admin Form DTO (join + definition merged). */
export interface FormFieldDTO {
  id: string; // FormField (assignment) id
  fieldId: string;
  key: string;
  label: string; // labelOverride ?? definition.label
  type: FormFieldType;
  required: boolean;
  sortOrder: number;
  labelOverride: string | null;
  visibleWhen: FieldCondition | null;
  placeholder: string | null;
  helpText: string | null;
  options: FieldOption[] | null;
  minLength: number | null;
  maxLength: number | null;
}

export interface FormDTO {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  status: FormStatus;
  ackSubject: string | null;
  ackHeadline: string | null;
  ackBody: string | null;
  honeypotKey: string | null;
  notifyEmails: string[];
  createdAt: string;
  updatedAt: string;
  fields: FormFieldDTO[];
  /** On the single read only: what the core stores that asks this form. */
  usedBy?: FormUse[];
}

/** One stored configuration that names a form. A setting has a key, and no id or name. */
export interface FormUse {
  kind: "content_type_case" | "helpdesk_intake";
  id: string | null;
  key: string;
  name: string | null;
}

// ---- Public: form definition for the frontend ----

export interface PublicFormFieldDTO {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  placeholder: string | null;
  helpText: string | null;
  options: FieldOption[] | null;
  minLength: number | null;
  maxLength: number | null;
  sortOrder: number;
  /**
   * When this field is shown (M58 T58.2, #188).
   *
   * Public, and deliberately: the browser has to evaluate the same rule the
   * server does, and it can only do that from the same declaration. A form that
   * hid a field by logic of its own would be a second implementation, and the
   * day the two disagreed the visitor would be shown a question whose answer is
   * about to be refused.
   */
  visibleWhen: FieldCondition | null;
}

export interface PublicFormDTO {
  slug: string;
  title: string;
  description: string | null;
  honeypotKey: string | null;
  fields: PublicFormFieldDTO[];
}
