import { composedDerived } from "../../../modules/composed.js";
import { CAPABILITIES, type Capability } from "../../authz/capabilities.js";
import { isValidDefault } from "./field-value.js";
import { ALL_SALE_PANELS } from "./panels.js";
import { conditionMet } from "../../fields/visibility.js";
import type {
  SaleFieldDefinition,
  SaleFieldDescriptor,
  SaleFieldOption,
  SalePanelContext,
  SalePanelDefinition,
  SalePanelDescriptor,
  SaleValue,
} from "./types.js";

/**
 * The sale-rule panel registry (M29 T29.2). Panels self-register through an
 * explicit import barrel (no filesystem scan — deterministic, like
 * `features/registry.ts`), and five load-time guards turn a mistake into a boot
 * failure instead of a request-time surprise:
 *
 *   1. no duplicate panel key;
 *   2. no duplicate FIELD key across panels — the stored value bag is flat, as
 *      it is in Quark, so a collision would silently overwrite another module's
 *      rule;
 *   3. `featureKey` names a registered feature and `requiredCapability` a real
 *      capability;
 *   4. every writable field has a type-checking default;
 *   5. every `dependsOn` points at a field that actually exists.
 *
 * Nothing here touches the database. Dynamic option lists arrive through the
 * caller's options port, so this module is importable from a worker or a test
 * with no connection at all.
 */

const KEY_RE = /^[a-z][a-z0-9_]*$/;

/** The default capability a panel is guarded by when it declares none. */
export const DEFAULT_SALE_CAPABILITY: Capability = "settings:manage";

export interface SaleRegistry {
  panels: SalePanelDefinition[];
  byKey: Map<string, SalePanelDefinition>;
  /** field key → the panel that owns it. */
  fieldOwner: Map<string, SalePanelDefinition>;
  /** field key → its definition. */
  fields: Map<string, SaleFieldDefinition>;
}

const CAPABILITY_SET: ReadonlySet<string> = new Set<string>(CAPABILITIES);

function fail(message: string): never {
  throw new Error(message);
}

/** Build + validate a registry from arbitrary definitions (fails fast). */
export function buildSaleRegistry(
  panels: readonly SalePanelDefinition[],
  featureExists: (key: string) => boolean,
): SaleRegistry {
  const byKey = new Map<string, SalePanelDefinition>();
  const fieldOwner = new Map<string, SalePanelDefinition>();
  const fields = new Map<string, SaleFieldDefinition>();

  for (const panel of panels) {
    if (!KEY_RE.test(panel.key)) fail(`Invalid sale panel key: "${panel.key}"`);
    if (byKey.has(panel.key)) fail(`Duplicate sale panel key registered: "${panel.key}"`);
    if (panel.featureKey && !featureExists(panel.featureKey)) {
      fail(`Sale panel "${panel.key}" depends on an unknown feature: "${panel.featureKey}"`);
    }
    if (panel.requiredCapability && !CAPABILITY_SET.has(panel.requiredCapability)) {
      fail(
        `Sale panel "${panel.key}" requires an unknown capability: "${panel.requiredCapability}"`,
      );
    }
    byKey.set(panel.key, panel);

    for (const field of panel.fields) {
      if (!KEY_RE.test(field.key)) {
        fail(`Invalid sale field key "${field.key}" in panel "${panel.key}"`);
      }
      const owner = fieldOwner.get(field.key);
      if (owner) {
        fail(
          `Duplicate sale field key "${field.key}" registered by panels "${owner.key}" and "${panel.key}"`,
        );
      }
      fieldOwner.set(field.key, panel);
      fields.set(field.key, field);

      if (field.type !== "alert") {
        const fallback = panel.defaults[field.key];
        if (fallback === undefined) {
          fail(`Sale field "${field.key}" in panel "${panel.key}" has no default`);
        }
        if (!isValidDefault(field, fallback)) {
          fail(`Sale field "${field.key}" in panel "${panel.key}" has an invalid default`);
        }
      }
    }
  }

  // Dependencies resolve only once every field is known (a panel may depend on
  // a field declared later in the barrel).
  for (const [key, field] of fields) {
    if (field.dependsOn && !fields.has(field.dependsOn.field)) {
      fail(`Sale field "${key}" depends on an unknown field: "${field.dependsOn.field}"`);
    }
  }

  return { panels: [...byKey.values()], byKey, fieldOwner, fields };
}

/**
 * The panels composed where this runs (M72 T72.3): commerce contributes every
 * panel the core has, and a module may add its own; where nothing was
 * composed, every panel the core has. Built, and checked, once per composition.
 */
const active = composedDerived("salePanels", ALL_SALE_PANELS, (panels) =>
  // A panel's feature is checked where the panel is composed, against the
  // features of the units composed with it (`salePanels` in
  // `src/modules/composition.ts`): the registry keeps no list of the features
  // to check it against here (M76 D76.4).
  buildSaleRegistry(panels, () => true),
);

/**
 * Stable presentation order: group, then declared order, then key.
 *
 * 🚫 **Deliberately NOT retired into M58 T58.7's field groups** (T58.8 AC 4). A
 * sale PANEL is not a tab. A tab is a label and an order over fields that all
 * exist; a panel is one module's slice of a content type's selling rules, and
 * it carries `featureKey`, `requiredCapability` and a `normalize` that may only
 * touch keys it owns — so a panel can VANISH, and a tab cannot.
 *
 * What the shared mechanism cannot express: a group whose existence depends on
 * whether a module is installed. The tie-break here is the same total order
 * T58.7 declares for the same reason (#696, #697), and that convergence is the
 * whole of what the two have in common.
 */
function comparePanels(a: SalePanelDefinition, b: SalePanelDefinition): number {
  return (
    a.group.localeCompare(b.group) ||
    (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
    a.key.localeCompare(b.key)
  );
}

export function allSalePanels(): SalePanelDefinition[] {
  return [...active().panels].sort(comparePanels);
}

export function getSalePanel(key: string): SalePanelDefinition | undefined {
  return active().byKey.get(key);
}

/** The panel that owns a field key (undefined when the key is unregistered). */
export function panelForField(fieldKey: string): SalePanelDefinition | undefined {
  return active().fieldOwner.get(fieldKey);
}

export function saleField(fieldKey: string): SaleFieldDefinition | undefined {
  return active().fields.get(fieldKey);
}

/** Every registered field key — the write allowlist. */
export function saleFieldKeys(): string[] {
  return [...active().fields.keys()];
}

/** The defaults of every panel, merged — the floor of the resolve chain. */
export function defaultSaleValues(panels: SalePanelDefinition[] = active().panels): {
  [key: string]: SaleValue;
} {
  const out: Record<string, SaleValue> = {};
  for (const panel of panels) Object.assign(out, panel.defaults);
  return out;
}

/** Whether the panel's feature is on (absent `featureKey` ⇒ always on). */
export function panelFeatureEnabled(panel: SalePanelDefinition, ctx: SalePanelContext): boolean {
  if (!panel.featureKey) return true;
  return ctx.featureEnabled ? ctx.featureEnabled(panel.featureKey) : true;
}

/**
 * Whether the reader may see/write the panel (absent checker ⇒ privileged).
 *
 * 🚫 **Deliberately NOT retired into M58 T58.3** (T58.8 AC 2 and AC 4), and the
 * reason is that panel-level permission answers a different question.
 *
 * T58.3's is per FIELD, declared on a stored definition, naming a permission
 * string from the catalogue, and enforced by removing a key from a record. A
 * sale panel has none of those parts: its fields are declared in CODE by
 * `defineSalePanel`, so there is no row to carry a permission; and its
 * capability decides whether the panel EXISTS at all, beside `featureKey` — a
 * question about whether a module is installed and switched on, which the field
 * registry has no concept of and should not acquire one.
 *
 * What the shared mechanism cannot express, concretely: "this whole section of
 * the screen is absent because the wallet module is off, and would still be
 * absent for this operator if it were on".
 */
export function panelPermitted(panel: SalePanelDefinition, ctx: SalePanelContext): boolean {
  if (!ctx.hasCapability) return true;
  return ctx.hasCapability(panel.requiredCapability ?? DEFAULT_SALE_CAPABILITY);
}

/** Visible = its feature is on AND the reader holds its capability (default-deny). */
export function visibleSalePanels(
  ctx: SalePanelContext,
  panels: SalePanelDefinition[] = allSalePanels(),
): SalePanelDefinition[] {
  return [...panels]
    .sort(comparePanels)
    .filter((p) => panelFeatureEnabled(p, ctx) && panelPermitted(p, ctx));
}

/**
 * Whether a field's `dependsOn` condition is satisfied by the current values.
 *
 * 🔁 **An adapter now, not an implementation** (M58 T58.8, exit criterion 4).
 *
 * This function WAS conditional visibility in this codebase, and it was
 * conditional visibility for the sale-rules panels alone. M58 T58.2 promoted
 * exactly this rule — the same `{ field, equals }` shape, the same array
 * comparison — into the registry that serves all five surfaces, so keeping the
 * original would have left a second place that knows what a field condition is,
 * which is the condition M35 existed to end.
 *
 * The signature stays because the panel code reads a `SaleFieldDefinition` and
 * has no reason to learn the registry's shape; `SaleFieldDependency` and
 * `FieldCondition` are the same two keys, and `SaleValue` and
 * `FieldConditionValue` are the same union.
 *
 * ⚠️ One answer changed, deliberately: an ABSENT controlling key compared
 * against `equals: null` is now MET, where it used to be unmet. A key missing
 * from the bag and a key explicitly cleared are the same state to whoever reads
 * them, and the shared evaluator says so. It is inert today — no panel declares
 * `equals: null`, which `sale-rules-parity.test.ts` asserts rather than assumes
 * — and it is the answer a panel that declares one should get.
 */
export function dependencySatisfied(
  field: SaleFieldDefinition,
  values: Record<string, SaleValue> | undefined,
): boolean {
  return conditionMet(field.dependsOn, values);
}

/**
 * The option list a field offers (static options, else the injected source).
 *
 * 🚫 **Deliberately NOT retired** (T58.8 AC 4), and recorded as IDEA-58.2 in
 * the milestone rather than smuggled in here. An option source resolves terms,
 * shipping methods and currencies from the DATABASE, and the unified registry
 * is pure — its whole testability rests on performing no I/O, which is why a
 * type that needs a row declares a `needs` resolver and is handed the answer.
 *
 * What the shared mechanism cannot express: a list whose contents are a query.
 * Promoting this needs a port on the registry side and a design of its own; it
 * is the fourth capability of the four M58 named, and the only one left.
 */
export function optionsFor(
  field: SaleFieldDefinition,
  ctx: SalePanelContext,
): SaleFieldOption[] | undefined {
  if ("options" in field && field.options) return field.options;
  const source = "optionsSource" in field ? field.optionsSource : undefined;
  if (source) return ctx.options?.[source];
  switch (field.type) {
    case "term_ref":
      return ctx.options?.terms;
    case "shipping_method_ref":
      return ctx.options?.shippingMethods;
    case "currency_ref":
      return ctx.options?.currencies;
    case "tax_class_ref":
      return ctx.options?.taxClasses;
    case "form_ref":
      return ctx.options?.forms;
    default:
      return undefined;
  }
}

/** The accepted values for a field, or undefined when they can't be resolved. */
export function allowedValuesFor(
  field: SaleFieldDefinition,
  ctx: SalePanelContext,
): ReadonlySet<string> | undefined {
  const options = optionsFor(field, ctx);
  return options ? new Set(options.map((o) => o.value)) : undefined;
}

function describeField(field: SaleFieldDefinition, ctx: SalePanelContext): SaleFieldDescriptor {
  const t = ctx.translate ?? ((k: string) => k);
  const options = optionsFor(field, ctx);
  const descriptor: SaleFieldDescriptor = {
    key: field.key,
    type: field.type,
    label: t(field.labelKey),
    labelKey: field.labelKey,
    required: field.required === true,
    disabled: !dependencySatisfied(field, ctx.values),
  };
  if (field.hintKey) {
    descriptor.hint = t(field.hintKey);
    descriptor.hintKey = field.hintKey;
  }
  if (field.dependsOn) descriptor.dependsOn = field.dependsOn;
  if (options) descriptor.options = options;
  if ("min" in field && field.min !== undefined) descriptor.min = field.min;
  if ("max" in field && field.max !== undefined) descriptor.max = field.max;
  if (field.type === "percent") {
    descriptor.min = field.min ?? 0;
    descriptor.max = field.max ?? 100;
  }
  if ("maxLength" in field && field.maxLength !== undefined) descriptor.maxLength = field.maxLength;
  if ("maxItems" in field && field.maxItems !== undefined) descriptor.maxItems = field.maxItems;
  if ("integer" in field && field.integer !== undefined) descriptor.integer = field.integer;
  return descriptor;
}

/**
 * The self-describing form the admin renders: every visible panel, in a stable
 * order, with redacted fields removed and dependency-gated fields marked
 * disabled. Hiding is presentation only — the write path enforces the same rules.
 */
export function describeSalePanels(
  ctx: SalePanelContext = {},
  panels: SalePanelDefinition[] = allSalePanels(),
): SalePanelDescriptor[] {
  const t = ctx.translate ?? ((k: string) => k);
  return visibleSalePanels(ctx, panels).map((panel) => {
    const hidden = new Set(panel.redact?.(ctx) ?? []);
    const descriptor: SalePanelDescriptor = {
      key: panel.key,
      title: t(panel.titleKey),
      titleKey: panel.titleKey,
      group: panel.group,
      sortOrder: panel.sortOrder ?? 0,
      fields: panel.fields.filter((f) => !hidden.has(f.key)).map((f) => describeField(f, ctx)),
    };
    if (panel.descriptionKey) {
      descriptor.description = t(panel.descriptionKey);
      descriptor.descriptionKey = panel.descriptionKey;
    }
    return descriptor;
  });
}

/** Test seam — build a registry from arbitrary panels to assert the guards. */
export { buildSaleRegistry as buildSaleRegistryForTests };
