import type { ContentFieldType, ContentTypeKind } from "../../generated/prisma/enums.js";
import type { ContentFieldConfig } from "./field.types.js";
import type { ContentTypeConfig } from "./content-relations.config.js";
import type { FieldCondition } from "../../services/fields/types.js";
import type { FieldComputation } from "../../services/fields/compute.js";

// ---- content field definitions ----

export interface ContentFieldDTO {
  id: string;
  key: string;
  label: string;
  type: ContentFieldType;
  placeholder: string | null;
  helpText: string | null;
  config: ContentFieldConfig | null;
  /** The set this field follows, or null (F-338). */
  fieldSetKey: string | null;
  requiredByDefault: boolean;
  minLength: number | null;
  maxLength: number | null;
  isActive: boolean;
}

export interface CreateContentFieldBody {
  key: string;
  label: string;
  type: ContentFieldType;
  placeholder?: string | null;
  helpText?: string | null;
  config?: ContentFieldConfig | null;
  /**
   * A named shape to take this field's members from (M58 T58.4, #193).
   *
   * `null` unlinks it and leaves the members it already had — a definition that
   * stops naming a set does not lose its shape, it stops tracking one.
   */
  fieldSetKey?: string | null;
  requiredByDefault?: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  isActive?: boolean;
}

export type UpdateContentFieldBody = Partial<CreateContentFieldBody> & {
  /**
   * Proceed with removing an item field that still holds stored values
   * (M35 T35.2c). Refused without it, and audited with it — removing one is
   * irreversible, and no version history covers a field nobody declares.
   */
  force?: boolean;
};

// ---- content types + field assignments ----

export interface ContentTypeFieldDTO {
  id: string;
  fieldId: string;
  key: string;
  label: string;
  type: ContentFieldType;
  required: boolean;
  sortOrder: number;
  labelOverride: string | null;
  group: string | null;
  /** Shown only while a sibling field agrees (M58 T58.2). Null means always. */
  visibleWhen: FieldCondition | null;
  /** 🔒 The permission required to read this field's value (M58 T58.3). */
  readPermission: string | null;
  /** 🔒 The permission required to change it. */
  writePermission: string | null;
  /** This field's value is derived from its siblings (M58 T58.5). Null: entered. */
  computed: FieldComputation | null;
  config: ContentFieldConfig | null;
  placeholder: string | null;
  helpText: string | null;
  minLength: number | null;
  maxLength: number | null;
}

export interface ContentTypeDTO {
  /** The token a change sends back (#95). */
  version: string;
  id: string;
  key: string;
  name: string;
  kind: ContentTypeKind;
  description: string | null;
  isRoutable: boolean;
  isActive: boolean;
  /** Whether this type's entries participate in the unified public /search (M17). */
  searchable: boolean;
  config: ContentTypeConfig;
  fields: ContentTypeFieldDTO[];
}

export interface CreateContentTypeBody {
  key: string;
  name: string;
  kind: ContentTypeKind;
  description?: string | null;
  isRoutable?: boolean;
  searchable?: boolean;
}

/** `key` and `kind` are intentionally omitted — both are immutable after create. */
export interface UpdateContentTypeBody {
  /** The version the change is based on (#95). */
  version?: string;
  name?: string;
  description?: string | null;
  isRoutable?: boolean;
  isActive?: boolean;
  searchable?: boolean;
  /** Type-level relation settings (M14). `null` clears them. */
  config?: ContentTypeConfig | null;
  /** Whether a changed path pattern leaves one redirect rule behind it (#304). Default true. */
  redirectOldAddresses?: boolean;
}

export interface AttachFieldBody {
  fieldId: string;
  required?: boolean;
  sortOrder?: number;
  labelOverride?: string | null;
  group?: string | null;
  /** Shown only while a sibling field of the same type agrees (M58 T58.2). */
  visibleWhen?: FieldCondition | null;
  /** 🔒 The permission required to read this field's value (M58 T58.3). */
  readPermission?: string | null;
  /** 🔒 The permission required to change it. */
  writePermission?: string | null;
  /** This field's value is derived from its siblings (M58 T58.5). */
  computed?: FieldComputation | null;
}

/** What an attached field may be given in place (#349). What is left out stays; `null` clears. */
export type UpdateAttachedFieldBody = Partial<
  Pick<
    AttachFieldBody,
    "required" | "labelOverride" | "group" | "visibleWhen" | "readPermission" | "writePermission"
  >
>;

export interface ReorderFieldsBody {
  fieldIds: string[];
}
