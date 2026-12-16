import { validateFieldValue } from "../fields/validate.js";
import { fieldMessage } from "../fields/render.js";
import { toRegistryKey } from "../fields/legacy.js";
import type { FieldSpec } from "../fields/types.js";
import type { SettingType } from "../../generated/prisma/enums.js";
import type { SettingConfig, SettingValue } from "../../models/settings/setting.types.js";

/**
 * The settings surface's entry point (M35 T35.1e).
 *
 * An adapter over the field registry. A setting has no `required` — an unset
 * setting is a legitimate state, and every unprovided value writes `null`,
 * including a boolean's (`docs/field-registry.md` D4).
 *
 * `SettingType.IMAGE` resolves to the registry's `file` type, not its `image`
 * one (D14). They are spelled the same and are not the same thing: a content
 * image stores `{ assetId, alt }` and resolves the asset inside the engine,
 * while a setting stores a bare id in a scalar column and `settings.service.ts`
 * looks the asset up afterwards. Mapping it to `file` is what keeps the stored
 * value a bare id.
 */

export type SettingValueResult = { ok: true; value: SettingValue } | { ok: false; error: string };

function toSpec(type: SettingType, config?: SettingConfig | null): FieldSpec {
  return {
    key: "value",
    label: "",
    type: toRegistryKey(type, "setting"),
    required: false,
    config: { ...(config ?? {}) },
    strictness: "coercing",
    onEmpty: "null",
  };
}

export function validateSettingValue(
  type: SettingType,
  raw: unknown,
  config?: SettingConfig | null,
): SettingValueResult {
  const outcome = validateFieldValue(toSpec(type, config), raw);
  if (!outcome.ok) return { ok: false, error: fieldMessage(outcome) };
  // `omit` cannot happen — no setting declares it — but a scalar column has an
  // answer for "nothing", and it is the same one an empty value gets.
  if ("omit" in outcome) return { ok: true, value: null };
  // Every type this surface allows is a scalar or null; the allow-list in
  // `fields/surfaces.ts` is what makes that true rather than hoped for.
  return { ok: true, value: outcome.value as SettingValue };
}
