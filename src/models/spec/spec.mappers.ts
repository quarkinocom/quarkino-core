import type { SpecForm, SpecGroup, SpecKey } from "../../generated/prisma/client.js";
import type { AssembledSpecForm } from "../../repositories/spec/spec.repository.js";
import type { ResolvedSpecKey, SpecKeyConfig } from "./spec.types.js";

/** Tolerant read of a `SpecKey.options` JSON column → a clean string[]. */
export function readSpecOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

/** Tolerant read of a `SpecKey.config` JSON column → a typed {@link SpecKeyConfig}. */
export function readSpecKeyConfig(value: unknown): SpecKeyConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const out: SpecKeyConfig = {};
  if (typeof v.min === "number") out.min = v.min;
  if (typeof v.max === "number") out.max = v.max;
  if (typeof v.maxLength === "number") out.maxLength = v.maxLength;
  if (typeof v.required === "boolean") out.required = v.required;
  if (typeof v.placeholder === "string") out.placeholder = v.placeholder;
  if (typeof v.help === "string") out.help = v.help;
  // GROUP members (M35 T35.2b, reached in practice by M58 T58.4's field sets).
  //
  // The whitelist above dropped them, so a spec GROUP resolved to a row with no
  // members and validated as an empty item — the declaration existed and the
  // reader did not. Found by the first set applied to a spec key.
  if (Array.isArray(v.subFields)) {
    out.subFields = v.subFields.filter(
      (member): member is NonNullable<SpecKeyConfig["subFields"]>[number] =>
        Boolean(member) && typeof member === "object" && !Array.isArray(member),
    );
  }
  return out;
}

/** A key row resolved (options/config parsed) for validation + rendering. */
export function toResolvedSpecKey(key: SpecKey): ResolvedSpecKey {
  return {
    id: key.id,
    key: key.key,
    label: key.label,
    type: key.type,
    unit: key.unit,
    options: readSpecOptions(key.options),
    config: readSpecKeyConfig(key.config),
  };
}

// --- admin DTOs ------------------------------------------------------------

export interface SpecKeyDTO extends ResolvedSpecKey {
  /** The named shape a GROUP key follows, or null (F-609). */
  fieldSetKey: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface SpecGroupDTO {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  keys: SpecKeyDTO[];
}

export interface SpecFormSummary {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SpecFormDetail extends SpecFormSummary {
  groups: SpecGroupDTO[];
}

/** field → locale → text, as the translations store holds them. */
type TextTranslations = Record<string, Record<string, string>>;

/**
 * What the admin read adds (#135): the translations written for each part.
 * `optionLabels` of a key is locale → option value → label.
 */
export type SpecFormAdminDetail = Omit<SpecFormDetail, "groups"> & {
  translations: TextTranslations;
  groups: (Omit<SpecGroupDTO, "keys"> & {
    translations: TextTranslations;
    keys: (SpecKeyDTO & {
      translations: TextTranslations;
      optionLabels: Record<string, Record<string, string>>;
    })[];
  })[];
};

export function toSpecFormSummary(form: SpecForm): SpecFormSummary {
  return {
    id: form.id,
    key: form.key,
    name: form.name,
    description: form.description,
    isActive: form.isActive,
    createdAt: form.createdAt.toISOString(),
    updatedAt: form.updatedAt.toISOString(),
  };
}

export function toSpecKeyDTO(key: SpecKey): SpecKeyDTO {
  return {
    ...toResolvedSpecKey(key),
    fieldSetKey: key.fieldSetKey,
    sortOrder: key.sortOrder,
    isActive: key.isActive,
  };
}

export function toSpecGroupDTO(group: SpecGroup & { keys: SpecKey[] }): SpecGroupDTO {
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    sortOrder: group.sortOrder,
    isActive: group.isActive,
    keys: group.keys.map(toSpecKeyDTO),
  };
}

/** Assemble a loaded form (groups → keys) into the admin detail DTO. */
export function toSpecFormDetail(form: AssembledSpecForm): SpecFormDetail {
  return { ...toSpecFormSummary(form), groups: form.groups.map(toSpecGroupDTO) };
}
