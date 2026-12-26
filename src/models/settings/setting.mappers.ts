import { isOverridable } from "../../services/settings/setting-overrides.js";
import { isSecretSetting, mayClearSecret } from "../../services/settings/secret-settings.js";
import { isPubliclyReadable } from "../../services/settings/public-settings.js";
import type { Setting } from "../../generated/prisma/client.js";
import type { SettingConfig, SettingDTO, SettingValue } from "./setting.types.js";

/** Admin-facing DTO for a setting (raw value; the public view resolves IMAGE). */
/**
 * The instance's own view of a setting.
 *
 * `overridden` is false and `value` is the instance's, which is the honest
 * answer when nobody has asked about an organisation. `withOverride` below is
 * what applies a tenant's answer on top.
 */
export function toSettingDTO(s: Setting): SettingDTO {
  const value = (s.value ?? null) as SettingValue;
  return {
    key: s.key,
    group: s.group,
    label: s.label,
    type: s.type,
    ...answeredValue(s.key, value),
    config: (s.config ?? null) as SettingConfig | null,
    isPublic: s.isPublic,
    sortOrder: s.sortOrder,
    overridable: isOverridable(s.key, s.group),
    publishable: isPubliclyReadable(s.key),
    overridden: false,
    version: s.updatedAt.toISOString(),
  };
}

/**
 * What a reader is told of the value. Of a secret, whether there is one (#349):
 * the stored envelope is of no use to a form, which drew it as text, and a
 * secret of before #1108 is stored bare.
 */
function answeredValue(
  key: string,
  value: SettingValue,
): Pick<SettingDTO, "value" | "instanceValue" | "isSecret" | "isSet" | "clearable"> {
  if (!isSecretSetting(key)) return { value, instanceValue: value, isSecret: false };
  return {
    isSecret: true,
    isSet: value !== null && value !== "",
    clearable: mayClearSecret(key),
  };
}

/** An organisation's answer, and the version it was read at. */
export interface SettingOverride {
  value: SettingValue;
  version: string;
}

/**
 * Lay one organisation's answer over the instance's (#153).
 *
 * `instanceValue` is kept rather than replaced: a panel that could not show
 * what the instance says has no way to render "clear this override" as anything
 * other than a leap of faith.
 */
export function withOverride(dto: SettingDTO, override: SettingOverride): SettingDTO {
  const answered = answeredValue(dto.key, override.value);
  return {
    ...dto,
    ...answered,
    ...(dto.isSecret ? {} : { instanceValue: dto.instanceValue }),
    overridden: true,
    version: override.version,
  };
}
