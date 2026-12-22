import {
  findContentTypeByKey,
  listContentTypes,
  listTypeKeysOfEntries,
} from "../../../repositories/content/content-type.repository.js";
import { readContentTypeConfig } from "../../../models/content/content-relations.config.js";
import { getFeatureStates } from "../../features/feature-flags.service.js";
import {
  bustSaleRulesCache,
  getCachedSaleRules,
  setCachedSaleRules,
} from "../../../lib/cache/sale-rules-cache.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { LEGACY_DEFAULTS, LEGACY_SETTING_KEYS, legacyRuleKeys } from "./legacy-settings.js";
import { allSalePanels, panelFeatureEnabled, panelPermitted } from "./registry.js";
import type { SalePanelContext, SalePanelDefinition, SaleValue } from "./types.js";
import { resolveSettingValues } from "../../settings/setting-resolution.js";

/**
 * Resolving a content type's sale rules (M29 T29.3).
 *
 * Every rule resolves through a three-level chain, and the level it came from
 * travels with it:
 *
 *   **type rule** (`ContentType.config.sale.values`)
 *     → **legacy setting** (the flat global `commerce` rows that predate M29)
 *       → **default** (the owning panel's, else the code default)
 *
 * That middle level is what makes this migration invisible: an instance that
 * has never opened the Sale Rules screen keeps behaving exactly as it did, and
 * `getReservationConfig()` / `getCheckoutConfig()` moved onto this resolver
 * without a single call-site change (decision D29.6).
 *
 * A rule whose panel's FEATURE is off is absent from the resolved set entirely —
 * a stale cache can never resurrect a disabled module's rule — and the bundle is
 * cached per type, so a cart read costs one lookup, not one per rule.
 */

export type SaleRuleSource = "type" | "setting" | "default";

export interface ResolvedSaleRules {
  /** Whether this content type is a shop type at all. */
  enabled: boolean;
  values: Record<string, SaleValue>;
  /** Where each key's value came from — surfaced in the admin, asserted in tests. */
  source: Record<string, SaleRuleSource>;
}

/** Read a Setting's stored JSON value as a rule value (unsupported shapes → null). */
function settingValue(raw: unknown): SaleValue | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string" || typeof raw === "boolean") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (Array.isArray(raw) && raw.every((v) => typeof v === "string")) return raw;
  return undefined;
}

/** The panels whose feature is currently on, keyed for lookup by field. */
function enabledPanels(
  featureStates: Record<string, boolean>,
  panels: SalePanelDefinition[],
): SalePanelDefinition[] {
  const ctx: SalePanelContext = { featureEnabled: (key) => featureStates[key] === true };
  return panels.filter((panel) => panelFeatureEnabled(panel, ctx));
}

/** Options shared by the resolvers; `panels` is a test seam, never used in app code. */
export interface ResolveOptions {
  panels?: SalePanelDefinition[];
  /**
   * Resolve as though the type held no value for these keys (F-356): what a rule
   * would inherit if its override were taken away. Never cached.
   */
  withoutTypeValues?: readonly string[];
}

/**
 * Resolve every rule that currently exists for a type. Pass no `typeKey` to
 * resolve the instance-wide chain only (legacy setting → default) — which is
 * exactly what the pre-M29 global readers did.
 */
export async function resolveSaleRules(
  typeKey?: string,
  opts: ResolveOptions = {},
): Promise<ResolvedSaleRules> {
  // An injected panel set is a test fixture, so it must never read OR write the
  // shared cache — a fixture bundle under a real type key would poison it.
  const cacheable = opts.panels === undefined && opts.withoutTypeValues === undefined;
  if (typeKey && cacheable) {
    const cached = await getCachedSaleRules(typeKey);
    if (cached) {
      return {
        enabled: cached.enabled,
        values: cached.values as Record<string, SaleValue>,
        source: cached.source,
      };
    }
  }

  const [type, settings, featureStates] = await Promise.all([
    typeKey ? findContentTypeByKey(typeKey) : Promise.resolve(null),
    resolveSettingValues(Object.values(LEGACY_SETTING_KEYS)),
    getFeatureStates(),
  ]);

  const sale = type ? readContentTypeConfig(type.config).sale : undefined;
  const panels = enabledPanels(featureStates, opts.panels ?? allSalePanels());

  // Every key that can resolve today: the live panels' fields, plus the legacy
  // keys whose panel has not landed yet (they still answer, see legacy-settings).
  const keys = new Set<string>([
    ...panels.flatMap((p) => p.fields.filter((f) => f.type !== "alert").map((f) => f.key)),
    ...legacyRuleKeys(),
  ]);

  // 🔴 Where a per-ORGANISATION answer sits in this chain (#731 AC 3).
  //
  // The chain is type rule -> legacy setting -> panel default, and the question
  // the issue raises is where a tenant override belongs relative to the
  // per-content-type rule. The answer is: BELOW the type rule and AT the
  // setting level, because that is what an override IS — a different value for
  // the same key, not a different kind of rule. A type rule is the shop saying
  // "reservations work differently for jewellery"; an override is a tenant
  // saying "our reservations last two hours". The first is more specific about
  // WHAT, the second about WHO, and specific-about-what wins: a content type is
  // instance-wide, so a rule written on one was written by somebody who could
  // see every tenant.
  //
  // That ordering is what `resolveSettingValues` gives for free — it returns the
  // overridden value where there is one, and this loop still consults the type
  // first. So the decision needed no new code. It did need writing down: it was
  // emergent from which level the implementation happened to consult first, and
  // the next person here could have reordered it without noticing they had
  // decided anything.
  //
  // No organisation is passed TODAY, and that is not the default taken by
  // omission — it is that every key in this chain is instance-only, for two
  // separately recorded reasons. Five are in the `commerce` group: one shop,
  // one merchant account, and a per-tenant VAT rule is a different product
  // (2026-08-26). The sixth, `consent_doc_version`, is denied by KEY with a
  // reason of its own — the version is what a recorded consent points at.
  //
  // So passing an organisation here would change nothing today, which is
  // exactly the case the classification is supposed to decide rather than the
  // reader. `sale-rules-instance-only.test.ts` fails if any key in this chain
  // becomes overridable, so the day the premise changes is a red test rather
  // than a silent behaviour change.
  //
  // 🔴 And that day needs BOTH halves at once. `resolveSaleRules` is cached by
  // content type, so an overridable key resolved with no organisation would be
  // computed once and served to every tenant — one organisation's reserve
  // window applied to another's checkout, deterministically, until the cache was
  // busted. Thread the organisation into this call AND into the cache key
  // together; either alone is worse than neither, which is why the guard says
  // so in its failure message.
  const values: Record<string, SaleValue> = {};
  const source: Record<string, SaleRuleSource> = {};
  for (const key of keys) {
    const fromType = opts.withoutTypeValues?.includes(key) ? undefined : sale?.values[key];
    if (fromType !== undefined) {
      values[key] = fromType;
      source[key] = "type";
      continue;
    }
    const legacyKey = LEGACY_SETTING_KEYS[key];
    const fromSetting = legacyKey ? settingValue(settings.get(legacyKey)) : undefined;
    if (fromSetting !== undefined) {
      values[key] = fromSetting;
      source[key] = "setting";
      continue;
    }
    const panelDefault = panels.find((p) => key in p.defaults)?.defaults[key];
    values[key] = panelDefault ?? LEGACY_DEFAULTS[key] ?? null;
    source[key] = "default";
  }

  const resolved: ResolvedSaleRules = { enabled: sale?.enabled === true, values, source };
  if (typeKey && cacheable) await setCachedSaleRules(typeKey, resolved);
  return resolved;
}

/**
 * The same resolution for a single rule — the shape the migrated global readers
 * use. `typeKey` is optional so a caller that has no content type in hand (the
 * pre-M29 global behaviour) still gets the legacy → default chain.
 */
export async function resolveRuleValue(
  fieldKey: string,
  typeKey?: string,
  opts: ResolveOptions = {},
): Promise<{ value: SaleValue; source: SaleRuleSource }> {
  const rules = await resolveSaleRules(typeKey, opts);
  return { value: rules.values[fieldKey] ?? null, source: rules.source[fieldKey] ?? "default" };
}

/**
 * Apply a reader's capabilities to an already-resolved set: a panel the reader
 * may not touch, and any field a panel redacts, are dropped. Kept separate from
 * {@link resolveSaleRules} so the cached bundle is always the full, reader-
 * independent truth.
 */
export function forReader(
  rules: ResolvedSaleRules,
  ctx: SalePanelContext,
  opts: ResolveOptions = {},
): ResolvedSaleRules {
  const hidden = new Set<string>();
  for (const panel of opts.panels ?? allSalePanels()) {
    if (!panelPermitted(panel, ctx)) {
      for (const field of panel.fields) hidden.add(field.key);
      continue;
    }
    for (const key of panel.redact?.(ctx) ?? []) hidden.add(key);
  }
  // F-605: three older rules are read from the global commerce settings and have
  // no panel, so nothing above ever hid them: every reader had their values,
  // whatever the capability. They are the settings' own, so a reader without the
  // right to manage settings does not get them. (Writing them is not offered at
  // all; they change where they always did, in the commerce settings.)
  if (ctx.hasCapability && !ctx.hasCapability("settings:manage")) {
    const owned = new Set(
      (opts.panels ?? allSalePanels()).flatMap((panel) => panel.fields.map((f) => f.key)),
    );
    for (const key of legacyRuleKeys()) if (!owned.has(key)) hidden.add(key);
  }
  if (hidden.size === 0) return rules;

  const values: Record<string, SaleValue> = {};
  const source: Record<string, SaleRuleSource> = {};
  for (const [key, value] of Object.entries(rules.values)) {
    if (hidden.has(key)) continue;
    values[key] = value;
    source[key] = rules.source[key] ?? "default";
  }
  return { enabled: rules.enabled, values, source };
}

/**
 * Guard for a commerce write path: the content type must be a shop type. A
 * non-shop type answers 404 — the sale-rule resource does not exist for it —
 * rather than silently resolving to an empty rule set.
 */
export async function assertSaleEnabled(
  typeKey: string,
  opts: ResolveOptions = {},
): Promise<ResolvedSaleRules> {
  const rules = await resolveSaleRules(typeKey, opts);
  if (!rules.enabled) {
    throw new NotFoundError({ messageKey: "sale_rules.not_enabled", params: { type: typeKey } });
  }
  return rules;
}

/** Drop a type's cached bundle (or every type's) after a write that affects it. */
export function bustSaleRules(typeKey?: string): Promise<void> {
  return bustSaleRulesCache(typeKey);
}

/** The types these entries are of, or every type that sells when none are named. */
export async function saleTypeKeys(of?: { entryIds: string[] }): Promise<string[]> {
  if (of) return listTypeKeysOfEntries(of.entryIds);
  return (await listContentTypes())
    .filter((type) => readContentTypeConfig(type.config).sale?.enabled === true)
    .map((type) => type.key);
}
