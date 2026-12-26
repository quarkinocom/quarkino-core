import type { SettingType } from "../../generated/prisma/enums.js";

/** A choice for a SELECT setting. */
export interface SettingOption {
  value: string;
  label?: string;
}

/** Per-type extras stored alongside a setting field. */
export interface SettingConfig {
  options?: SettingOption[]; // SELECT
  maxLength?: number; // TEXT / TEXTAREA
  minLength?: number; // TEXT / TEXTAREA
  min?: number; // NUMBER
  max?: number; // NUMBER
  integer?: boolean; // NUMBER
  accept?: string[]; // IMAGE (advisory)
}

/** The scalar value a setting can hold (IMAGE stores an asset id string). */
export type SettingValue = string | number | boolean | null;

/** Admin-facing setting DTO (raw value; the public view resolves IMAGE → URL). */
export interface SettingDTO {
  key: string;
  group: string;
  label: string;
  /**
   * The message `label` was answered from (#20 D14), or null: a setting of the
   * operator's, a label they rewrote, or their own translation. Set on a read.
   */
  labelKey?: string | null;
  type: SettingType;
  /**
   * The value as the ACTING context sees it: an organisation's override, or the
   * instance's. Absent for a secret, which is written here and never read (#349).
   */
  value?: SettingValue;
  /** The value is credential material: `isSet` says whether there is one. */
  isSecret: boolean;
  /** Of a secret only: whether a value is stored. */
  isSet?: boolean;
  /** Of a secret only: whether an empty value may be written, which switches off what it serves. */
  clearable?: boolean;
  config: SettingConfig | null;
  isPublic: boolean;
  sortOrder: number;
  /** Whether an organisation may answer this key differently at all (#153). */
  overridable: boolean;
  /**
   * Whether `isPublic` can be switched on for this key at all (#1107): named on
   * the public allow-list and not a secret (#810). An affordance for the panel,
   * like `overridable` — the service still refuses the write — and it says only
   * whether the key MAY be public, never anything about its value.
   */
  publishable: boolean;
  /**
   * The acting organisation has answered this key. Always false at the
   * instance, where there is nothing to override.
   */
  overridden: boolean;
  /** Of the answer shown, to send back with a change (#95). */
  version: string;
  /**
   * What the instance says, beside what the tenant says. Reported always, so a
   * panel can show "the instance says X" next to the override without a second
   * request — and so clearing one is a visible act rather than a guess.
   */
  instanceValue?: SettingValue;
}
