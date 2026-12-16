import type { FieldSurface } from "./types.js";

/**
 * The four enums, mapped onto registry keys (M35 T35.1d).
 *
 * `docs/field-registry.md` §1 is the table; this is the table as code. Every
 * one of the 42 enum values across `ContentFieldType`, `FormFieldType`,
 * `SpecKeyType` and `SettingType` resolves to exactly one of the nineteen keys.
 *
 * It exists now, before the migration that retires the enums (T35.1e), because
 * the allow-list has to be enforced against definitions that still store the
 * old value. T35.1e reads the same map, so the guard and the migration can
 * never disagree about what a value means.
 *
 * Two values are not types. `RADIO` is a `select` drawn as buttons and
 * `CHECKBOX` is a `boolean` drawn as a box, so both map onto the type and carry
 * their name into the definition's `control` instead.
 */
export const LEGACY_TYPE_KEYS: Readonly<Record<string, string>> = {
  RADIO: "select",
  CHECKBOX: "boolean",
};

/** The control an old enum value implied, or null when it implied none. */
export const LEGACY_CONTROLS: Readonly<Record<string, string>> = {
  RADIO: "radio",
  CHECKBOX: "checkbox",
};

/**
 * Where one enum WORD means two different types (`docs/field-registry.md` D14).
 *
 * `SettingType.IMAGE` and `ContentFieldType.IMAGE` are spelled the same and are
 * not the same type. A content image stores `{ assetId, alt }` and resolves the
 * asset inside the engine; a setting stores a bare id in a scalar column and
 * `settings.service.ts` looks the asset up afterwards. That is exactly the
 * `file` type's contract, so that is what a setting's image IS — and saying so
 * keeps the stored value a bare id, which is what T35.1e's "every stored value
 * is unchanged" means in practice.
 */
const SURFACE_TYPE_KEYS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  setting: { IMAGE: "file" },
};

/**
 * A stored enum value as a registry key.
 *
 * Everything else is the same word in lower case — `TEXT` → `text`,
 * `MULTISELECT` → `multiselect` — which is why only the exceptions are listed.
 * A value that is already a registry key passes through unchanged, so this is
 * safe to call on both sides of the migration.
 *
 * `surface` is optional and only matters where the same word means two types.
 * Omitting it gives the type the word means everywhere else, which is what a
 * caller that genuinely does not know the surface should get.
 */
export function toRegistryKey(value: string, surface?: FieldSurface): string {
  const bySurface = surface ? SURFACE_TYPE_KEYS[surface]?.[value] : undefined;
  return bySurface ?? LEGACY_TYPE_KEYS[value] ?? value.toLowerCase();
}

/** The surface a definition belongs to, named where the definition is written. */
export type WriteSurface = FieldSurface;
