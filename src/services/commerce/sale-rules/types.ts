import type { Capability } from "../../authz/capabilities.js";

/**
 * The sale-rule contract (M29 T29.2) — the typed, standardized distillation of
 * Quark's `SaleSettingPanel` (`Modules/Market/Services/SaleSettingPanel.php`).
 *
 * A panel is one module's slice of a content type's selling rules: its title,
 * its fields, their defaults, and the conditions under which it exists at all.
 * The registry both **describes** a panel to the admin UI (so the form is
 * generated, never hand-coded per rule) and **validates** what comes back — one
 * definition, two directions, no drift.
 *
 * Three properties this contract is built for:
 *   - **A new rule is a definition, not a release.** `defineSalePanel(...)` plus
 *     one import; no endpoint, no migration, no admin-panel deploy.
 *   - **A panel can vanish.** Declaring `featureKey` ties the panel's existence
 *     to a feature flag (the wallet section disappears with the wallet module),
 *     and `requiredCapability` hides it from admins who may not touch it —
 *     default-deny, and hiding is always paired with server-side rejection.
 *   - **It stays pure.** No imports that touch the database; every dynamic
 *     option list arrives through the injected {@link SaleOptionsPort}, so the
 *     whole registry is unit-testable and safe to import from a worker.
 */

/** A stored rule value. Lists are string arrays (ids or option values). */
export type SaleValue = string | number | boolean | string[] | null;

/** The dynamic option lists a field can be populated from (resolved by callers). */
export type SaleOptionsSource =
  | "terms"
  | "shippingMethods"
  | "currencies"
  | "taxClasses"
  | "customerGroups"
  | "forms"
  | "orderWorkflows";

export interface SaleFieldOption {
  value: string;
  /** A catalog key for a code-owned option; `label` carries a data-owned one. */
  labelKey?: string;
  label?: string;
}

/** The port that turns an `optionsSource` into concrete options (DB lives here). */
export type SaleOptionsPort = Partial<Record<SaleOptionsSource, SaleFieldOption[]>>;

/**
 * A field is shown/writable only while its controlling field holds `equals` —
 * the nested-checkbox behaviour of the Quark screens, declared as data.
 */
export interface SaleFieldDependency {
  field: string;
  equals: SaleValue;
}

interface SaleFieldBase {
  /** Unique across ALL panels — the stored value bag is flat (as in Quark). */
  key: string;
  labelKey: string;
  hintKey?: string;
  required?: boolean;
  dependsOn?: SaleFieldDependency;
}

export interface SaleBooleanField extends SaleFieldBase {
  type: "boolean";
}
export interface SaleNumberField extends SaleFieldBase {
  type: "number";
  min?: number;
  max?: number;
  /** Reject a fractional value (default: false). */
  integer?: boolean;
}
export interface SalePercentField extends SaleFieldBase {
  type: "percent";
  /** Defaults to 0…100 — override for a rule that allows more. */
  min?: number;
  max?: number;
}
export interface SaleMoneyField extends SaleFieldBase {
  type: "money";
  /** Integer minor units, never a float (see `src/lib/money`). */
  min?: number;
  max?: number;
}
export interface SaleDurationField extends SaleFieldBase {
  type: "duration_hours";
  min?: number;
  max?: number;
}
export interface SaleTextField extends SaleFieldBase {
  type: "text";
  maxLength?: number;
  pattern?: RegExp;
}
export interface SaleSelectField extends SaleFieldBase {
  type: "select";
  options?: SaleFieldOption[];
  optionsSource?: SaleOptionsSource;
}
export interface SaleMultiSelectField extends SaleFieldBase {
  type: "multiselect";
  options?: SaleFieldOption[];
  optionsSource?: SaleOptionsSource;
  maxItems?: number;
}
/** A reference to another record, resolved through the options port. */
export interface SaleRefField extends SaleFieldBase {
  type: "term_ref" | "shipping_method_ref" | "currency_ref" | "tax_class_ref" | "form_ref";
  multiple?: boolean;
  maxItems?: number;
}
/** Display-only copy (Quark's `AlertComponent`) — carries no value. */
export interface SaleAlertField extends SaleFieldBase {
  type: "alert";
}

export type SaleFieldDefinition =
  | SaleBooleanField
  | SaleNumberField
  | SalePercentField
  | SaleMoneyField
  | SaleDurationField
  | SaleTextField
  | SaleSelectField
  | SaleMultiSelectField
  | SaleRefField
  | SaleAlertField;

export interface SalePanelDefinition {
  /** Stable machine key, e.g. "tax", "currencies", "wallet". */
  key: string;
  titleKey: string;
  descriptionKey?: string;
  /** Panel grouping in the admin screen, e.g. "money", "fulfillment". */
  group: string;
  sortOrder?: number;
  /** The feature this panel belongs to; the panel disappears when it is off. */
  featureKey?: string;
  /** Capability required to see/write the panel (default `settings:manage`). */
  requiredCapability?: Capability;
  fields: SaleFieldDefinition[];
  /** The value every field falls back to when nothing is stored. */
  defaults: Record<string, SaleValue>;
  /** Optional canonicalization applied AFTER validation, on write. */
  normalize?: (values: Record<string, SaleValue>) => Record<string, SaleValue>;
  /** Field keys to withhold from a reader that isn't privileged for them. */
  redact?: (ctx: SalePanelContext) => string[];
}

/** Everything panel visibility + descriptor building depends on. */
export interface SalePanelContext {
  /** Whether a feature flag is on (injected — the registry never queries). */
  featureEnabled?: (key: string) => boolean;
  /** Whether the reader holds a capability (absent ⇒ treated as privileged). */
  hasCapability?: (capability: Capability) => boolean;
  /** The current effective values, used to evaluate `dependsOn`. */
  values?: Record<string, SaleValue>;
  /** Resolved dynamic option lists. */
  options?: SaleOptionsPort;
  /** Resolves a catalog key for the reader's locale (identity when absent). */
  translate?: (key: string) => string;
}

/** One field as the admin screen receives it. */
export interface SaleFieldDescriptor {
  key: string;
  type: SaleFieldDefinition["type"];
  label: string;
  labelKey: string;
  hint?: string;
  hintKey?: string;
  required: boolean;
  /** True when a `dependsOn` condition is currently unmet (shown, not writable). */
  disabled: boolean;
  dependsOn?: SaleFieldDependency;
  options?: SaleFieldOption[];
  min?: number;
  max?: number;
  maxLength?: number;
  maxItems?: number;
  integer?: boolean;
}

/** One panel as the admin screen receives it. */
export interface SalePanelDescriptor {
  key: string;
  title: string;
  titleKey: string;
  description?: string;
  descriptionKey?: string;
  group: string;
  sortOrder: number;
  fields: SaleFieldDescriptor[];
}
