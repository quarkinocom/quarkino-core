/** A profile field definition as the admin API returns it (M35 T34.5a). */
export interface ProfileFieldDTO {
  id: string;
  key: string;
  /** A registry key — `text`, `date`, `select` — never a legacy enum value. */
  type: string;
  label: string;
  helpText: string | null;
  placeholder: string | null;
  config: Record<string, unknown> | null;
  isRequired: boolean;
  /** Which roles SEE it. Empty means everyone. */
  involvedRoleIds: string[];
  /** Which roles must ANSWER it, beyond `isRequired`. */
  requiredRoleIds: string[];
  /** Where it appears — `profile`, `operator`. Empty means everywhere. */
  surfaces: string[];
  isUnique: boolean;
  isSearchable: boolean;
  groupKey: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  /** Live accounts that answered it. On the reads only, not on a write's answer. */
  answerCount?: number;
}

export interface CreateProfileFieldBody {
  key: string;
  type: string;
  label: string;
  helpText?: string | null;
  placeholder?: string | null;
  config?: Record<string, unknown> | null;
  isRequired?: boolean;
  /** Which roles SEE it. Empty means everyone. */
  involvedRoleIds?: string[];
  /** Which roles must ANSWER it, beyond `isRequired`. */
  requiredRoleIds?: string[];
  /** Where it appears — `profile`, `operator`. Empty means everywhere. */
  surfaces?: string[];
  isUnique?: boolean;
  isSearchable?: boolean;
  groupKey?: string | null;
  sortOrder?: number;
}

/**
 * `key` is absent on purpose. It is the address of every stored answer, so
 * renaming it orphans them all — the honest way to change a key is a new
 * definition and a decision about the old values.
 */
export interface UpdateProfileFieldBody {
  type?: string;
  label?: string;
  helpText?: string | null;
  placeholder?: string | null;
  config?: Record<string, unknown> | null;
  isRequired?: boolean;
  /** Which roles SEE it. Empty means everyone. */
  involvedRoleIds?: string[];
  /** Which roles must ANSWER it, beyond `isRequired`. */
  requiredRoleIds?: string[];
  /** Where it appears — `profile`, `operator`. Empty means everywhere. */
  surfaces?: string[];
  isUnique?: boolean;
  isSearchable?: boolean;
  groupKey?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}
