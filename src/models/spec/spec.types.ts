import type { SpecKeyType } from "../../generated/prisma/enums.js";

/** Per-key extras stored on `SpecKey.config` (JSON). All optional. */
export interface SpecKeyConfig {
  min?: number;
  max?: number;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
  help?: string;
  /**
   * GROUP only (M35 T35.2b): the fields each item of this row carries.
   *
   * A spec key with sub-fields stores a LIST of items in the `value` column it
   * already had — "2 kg dry / 2.4 kg with battery" as one row rather than two
   * keys whose relationship lives in the operator's head.
   */
  subFields?: {
    key: string;
    label?: string;
    type: string;
    required?: boolean;
    config?: Record<string, unknown> | null;
    /** A member may carry its own condition (M58 T58.4 AC 8). */
    visibleWhen?: { field: string; equals: unknown } | null;
  }[];
}

/**
 * A spec key resolved for validation/rendering: its `options`/`config` JSON
 * columns parsed into typed shapes. Produced by the mappers, consumed by the
 * value-validation engine (T15.3) and the read/compare services (T15.5/T15.6).
 */
export interface ResolvedSpecKey {
  id: string;
  key: string;
  label: string;
  type: SpecKeyType;
  unit: string | null;
  options: string[];
  config: SpecKeyConfig;
}
