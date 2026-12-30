import { ForbiddenError, ValidationError } from "../../../utils/app-error.js";
import { checkFieldValue } from "./field-value.js";
import {
  allSalePanels,
  allowedValuesFor,
  dependencySatisfied,
  panelFeatureEnabled,
  panelPermitted,
} from "./registry.js";
import type { SalePanelContext, SalePanelDefinition, SaleValue } from "./types.js";

/**
 * Validate a sale-rule write (M29 T29.2). The registry is the single allowlist:
 * a key that no panel declares is rejected outright, so the stored value bag can
 * never accumulate junk, and a key whose panel is currently unavailable is
 * rejected too — **hiding a panel is never the only enforcement**.
 *
 * Failure modes, in priority order:
 *   - `403` when the writer lacks the owning panel's capability (a permission
 *     answer must not be leaked as a validation message);
 *   - `422` with `details.fields` for everything else — unknown key, a panel
 *     whose feature is off, a field whose `dependsOn` condition is unmet, or a
 *     value that fails its type/range/option check. Each field's value is a
 *     catalog KEY, localized by the error handler.
 *
 * Nothing is persisted unless every key passes — the caller receives one fully
 * validated (and normalized) patch, never a partial one.
 */

export interface ValidateSaleValuesInput {
  /** The submitted patch (only the keys the admin is changing). */
  values: Record<string, unknown>;
  /** The current effective values — `dependsOn` is evaluated against these. */
  current?: Record<string, SaleValue>;
  ctx?: SalePanelContext;
  /** Registry override; defaults to the globally registered panels. */
  panels?: SalePanelDefinition[];
}

export function validateSaleValues(input: ValidateSaleValuesInput): Record<string, SaleValue> {
  const panels = input.panels ?? allSalePanels();
  const ctx = input.ctx ?? {};
  const current = input.current ?? {};

  const owner = new Map<string, SalePanelDefinition>();
  for (const panel of panels) for (const f of panel.fields) owner.set(f.key, panel);
  const fieldOf = new Map(panels.flatMap((p) => p.fields.map((f) => [f.key, f] as const)));

  // `dependsOn` looks at the state the write WOULD produce, so switching a
  // controlling flag on and setting its dependent field in one request works.
  const effective: Record<string, SaleValue> = {
    ...current,
    // An unset (`null`) leaves what is inherited, so it does not change the state
    // another field depends on here.
    ...(Object.fromEntries(
      Object.entries(input.values).filter(([, value]) => value !== null),
    ) as Record<string, SaleValue>),
  };

  const fieldErrors: Record<string, string> = {};
  const forbidden: string[] = [];

  // F-357: what a panel withholds from this reader on a read it does not let
  // them write either. A reader who cannot see a field would otherwise be able to
  // overwrite it blind, and the write is the way a withheld value is probed.
  const withheld = new Set<string>();
  for (const panel of panels) {
    if (panelPermitted(panel, ctx)) for (const key of panel.redact?.(ctx) ?? []) withheld.add(key);
  }

  for (const [key, value] of Object.entries(input.values)) {
    const field = fieldOf.get(key);
    const panel = owner.get(key);
    if (!field || !panel) {
      fieldErrors[key] = "sale_rules.field_unknown";
      continue;
    }
    if (!panelPermitted(panel, ctx) || withheld.has(key)) {
      forbidden.push(key);
      continue;
    }
    // F-356: `null` is not a value to store but the instruction to take the
    // type's own value away, so the rule is inherited again. Only the right to
    // write the field is judged; there is no value to check.
    if (value === null) {
      if (!panelFeatureEnabled(panel, ctx)) fieldErrors[key] = "sale_rules.panel_unavailable";
      continue;
    }
    if (!panelFeatureEnabled(panel, ctx)) {
      fieldErrors[key] = "sale_rules.panel_unavailable";
      continue;
    }
    if (!dependencySatisfied(field, effective)) {
      fieldErrors[key] = "sale_rules.field_unavailable";
      continue;
    }
    const error = checkFieldValue(field, value, allowedValuesFor(field, ctx));
    if (error) fieldErrors[key] = error;
  }

  if (forbidden.length > 0) {
    throw new ForbiddenError({
      messageKey: "sale_rules.panel_forbidden",
      params: { fields: forbidden.sort().join(", ") },
      terms: { fields: forbidden.map((key) => fieldOf.get(key)?.labelKey ?? key) },
    });
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError(fieldErrors, { messageKey: "validation.failed" });
  }

  // The unsets pass through untouched, as `null`: a normalizer judges values.
  const unset = Object.keys(input.values).filter((key) => input.values[key] === null);
  const setting = Object.fromEntries(
    Object.entries(input.values).filter(([, value]) => value !== null),
  ) as Record<string, SaleValue>;
  return {
    ...normalizeSaleValues(setting, current, panels, owner),
    ...Object.fromEntries(unset.map((key) => [key, null as SaleValue])),
  };
}

/**
 * Run each touched panel's `normalize` over its own slice and collect the
 * result. A panel without `normalize` round-trips its values unchanged, and a
 * normalizer may only affect keys it OWNS — never another panel's.
 */
function normalizeSaleValues(
  values: Record<string, SaleValue>,
  current: Record<string, SaleValue>,
  panels: SalePanelDefinition[],
  owner: Map<string, SalePanelDefinition>,
): Record<string, SaleValue> {
  const touched = new Map<string, Set<string>>();
  for (const key of Object.keys(values)) {
    const panel = owner.get(key);
    if (!panel) continue;
    const keys = touched.get(panel.key) ?? new Set<string>();
    keys.add(key);
    touched.set(panel.key, keys);
  }

  const out: Record<string, SaleValue> = { ...values };
  for (const [panelKey, submittedKeys] of touched) {
    const panel = panels.find((p) => p.key === panelKey);
    if (!panel?.normalize) continue;

    // The normalizer sees the panel's WHOLE state (current + patch), so a rule
    // like "clear the rate when the tax system is off" can act on it.
    const ownKeys = panel.fields.map((f) => f.key);
    const portion: Record<string, SaleValue> = {};
    for (const key of ownKeys) {
      if (key in values) portion[key] = values[key]!;
      else if (key in current) portion[key] = current[key]!;
    }
    const normalized = panel.normalize(portion);
    for (const key of ownKeys) {
      if (!(key in normalized)) continue;
      // Keep the patch minimal: a submitted key, or one the normalizer changed.
      if (submittedKeys.has(key) || normalized[key] !== portion[key]) {
        out[key] = normalized[key]!;
      }
    }
  }
  return out;
}
