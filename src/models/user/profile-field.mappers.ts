import type { ProfileFieldDefinition } from "../../generated/prisma/client.js";
import type { ProfileFieldDTO } from "./profile-field.types.js";

/** The row as the admin API sees it. Whitelisted, like every other mapper. */
export function toProfileFieldDTO(row: ProfileFieldDefinition): ProfileFieldDTO {
  return {
    id: row.id,
    key: row.key,
    type: row.type,
    label: row.label,
    helpText: row.helpText,
    placeholder: row.placeholder,
    config: (row.config as Record<string, unknown> | null) ?? null,
    isRequired: row.isRequired,
    involvedRoleIds: row.involvedRoleIds,
    requiredRoleIds: row.requiredRoleIds,
    surfaces: row.surfaces,
    isUnique: row.isUnique,
    isSearchable: row.isSearchable,
    groupKey: row.groupKey,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
  };
}
