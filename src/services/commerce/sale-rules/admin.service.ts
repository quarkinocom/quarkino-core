import type {} from "../../../generated/prisma/enums.js";
import {
  findContentTypeByKey,
  mergeContentTypeSale,
} from "../../../repositories/content/content-type.repository.js";
import { isDeepStrictEqual } from "node:util";
import { readContentTypeConfig } from "../../../models/content/content-relations.config.js";
import { hasCapability, type CapabilitySet } from "../../authz/capabilities.js";
import { getFeatureStates } from "../../features/feature-flags.service.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { bustSaleRulesCache } from "../../../lib/cache/sale-rules-cache.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { loadSaleOptions } from "./options-port.js";
import { forReader, resolveSaleRules, type SaleRuleSource } from "./resolve.js";
import { allSalePanels, describeSalePanels, visibleSalePanels } from "./registry.js";
import { validateSaleValues } from "./validate.js";
import { holdTaxClassFor } from "../tax/tax.service.js";
import type { SalePanelContext, SalePanelDescriptor, SaleValue } from "./types.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../../authz/org-reach.js";

/**
 * The sale rules have no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`.
 */
const SALE_RULES_ARE_THE_INSTANCES = "sale_rules.rules_are_the_instances";

/**
 * The admin sale-rules surface (M29 T29.4) — the screen behind Quark's
 * `عملیات → قوانین فروش`, as a **self-describing** API.
 *
 * One read returns the FORM (which panels exist for this reader, with their
 * fields, constraints and localized labels) together with the current values and
 * where each one came from; one write validates and saves it; one preview shows
 * what a candidate change would do without touching a row. The admin panel
 * renders from the descriptor, so a new rule needs no frontend release.
 *
 * Everything reader-dependent (capabilities, redaction, locale) is applied here,
 * never inside the cached rule bundle — the cache always holds the full truth.
 */

/** What the form says of an option that is not there, for a class deleted since it was checked. */
const taxClassGone = () =>
  new ValidationError(
    { tax_class: "sale_rules.field_invalid_option" },
    { messageKey: "validation.failed" },
  );

export interface SaleRulesActor {
  capabilities: CapabilitySet;
  /** The admin's panel locale — panel titles and labels resolve in it. */
  locale: string;
  /** The acting organisation (M33 T33.5c) — the `forms` option list narrows by it. */
  organizationId: string;
}

export interface SaleRulesView {
  typeKey: string;
  enabled: boolean;
  panels: SalePanelDescriptor[];
  values: Record<string, SaleValue>;
  source: Record<string, SaleRuleSource>;
  /** Optimistic-concurrency token — echo it back on write. */
  updatedAt: string;
}

export interface SaveSaleRulesBody {
  enabled?: boolean;
  values?: Record<string, unknown>;
  /** The `updatedAt` the caller read; a mismatch is a 409. */
  updatedAt?: string;
}

/** One key's before/after in a preview or an audit diff. */
export interface SaleRuleChange {
  key: string;
  panel: string;
  from: SaleValue;
  to: SaleValue;
}

interface SaleRulesState {
  /** Whether products of the type are sold at all. */
  enabled: boolean;
  values: Record<string, SaleValue>;
  source: Record<string, SaleRuleSource>;
}

export interface SaleRulesPreview {
  typeKey: string;
  before: SaleRulesState;
  after: SaleRulesState;
  changes: SaleRuleChange[];
}

/** Load the type or 404 — the sale-rules resource is addressed by type key. */
async function requireType(typeKey: string) {
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });
  return type;
}

/**
 * Build the panel context for a reader: which features are on, what the reader
 * may touch, the current values (so `dependsOn` can be evaluated), the resolved
 * option lists, and the reader's locale for labels.
 */
async function buildContext(
  actor: SaleRulesActor,
  values: Record<string, SaleValue>,
): Promise<SalePanelContext> {
  const featureStates = await getFeatureStates();
  const base: SalePanelContext = {
    featureEnabled: (key) => featureStates[key] === true,
    hasCapability: (capability) => hasCapability(actor.capabilities, capability),
    values,
    translate: (key) => resolveMessage(key, actor.locale, { fallback: key }),
  };
  // Only the panels this reader can actually see need their options loaded.
  return {
    ...base,
    options: await loadSaleOptions(visibleSalePanels(base), actor.organizationId),
  };
}

/** The panel that owns a field key (for diffs and audit detail). */
function panelKeyOf(fieldKey: string): string {
  return allSalePanels().find((p) => p.fields.some((f) => f.key === fieldKey))?.key ?? "unknown";
}

/** GET — the descriptor plus the current values, filtered for this reader. */
export async function getSaleRulesForAdmin(
  typeKey: string,
  actor: SaleRulesActor,
): Promise<SaleRulesView> {
  const type = await requireType(typeKey);
  const resolved = await resolveSaleRules(typeKey);
  const ctx = await buildContext(actor, resolved.values);
  const visible = forReader(resolved, ctx);

  return {
    typeKey,
    enabled: resolved.enabled,
    panels: describeSalePanels(ctx),
    values: visible.values,
    source: visible.source,
    updatedAt: type.updatedAt.toISOString(),
  };
}

/** Flipping a type into (or out of) being a shop is an instance-level act. */
function assertMaySwitch(body: SaveSaleRulesBody, actor: SaleRulesActor): void {
  if (body.enabled !== undefined && !hasCapability(actor.capabilities, "settings:manage")) {
    throw new ForbiddenError({
      messageKey: "sale_rules.panel_forbidden",
      params: { fields: "enabled" },
      terms: { fields: "sale_rules.type_is_a_shop" },
    });
  }
}

/** The switch as a change, or none: it has no panel of its own and is named by its own key (F-043). */
function switchChange(body: SaveSaleRulesBody, was: boolean): SaleRuleChange[] {
  return body.enabled === undefined || body.enabled === was
    ? []
    : [{ key: "enabled", panel: "enabled", from: was, to: body.enabled }];
}

/**
 * PUT — validate, normalize and persist a PARTIAL patch. Only the submitted keys
 * change; every other stored rule (and every other `config` block) survives
 * untouched, so two admins editing different panels never overwrite each other
 * (F-177: the merge happens in the write, under the row's lock).
 */
export async function saveSaleRulesForAdmin(
  typeKey: string,
  body: SaveSaleRulesBody,
  actor: SaleRulesActor,
  reach: OrgReach,
): Promise<{ view: SaleRulesView; changes: SaleRuleChange[]; typeId: string }> {
  assertSpeaksForTheInstance(reach, SALE_RULES_ARE_THE_INSTANCES);
  const type = await requireType(typeKey);

  // Optimistic concurrency: a stale read must not silently clobber a newer save.
  if (body.updatedAt && body.updatedAt !== type.updatedAt.toISOString()) {
    throw new ConflictError({ messageKey: "sale_rules.stale_write" });
  }
  assertMaySwitch(body, actor);

  const resolved = await resolveSaleRules(typeKey);
  const ctx = await buildContext(actor, resolved.values);
  // An operator who may write no panel and may not switch the type is refused
  // here, before the row is touched (#181 O2). Every rule is guarded by its
  // panel, but an empty save still rewrote the row: an `ADMIN` with no role at
  // all could move `updatedAt` under every editor's token, and leave an audit
  // entry, on the strength of the account flag alone.
  if (
    !hasCapability(actor.capabilities, "settings:manage") &&
    visibleSalePanels(ctx).length === 0
  ) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }

  const patch = body.values
    ? validateSaleValues({ values: body.values, current: resolved.values, ctx })
    : {};

  const config = readContentTypeConfig(type.config);
  const stored = config.sale ?? { enabled: false, values: {} };

  // F-356: a `null` in the patch takes the type's own value away; what the rule
  // then inherits is what the change says it becomes.
  const unset = Object.keys(patch).filter((key) => patch[key] === null);
  const inherited = unset.length
    ? await resolveSaleRules(typeKey, { withoutTypeValues: unset })
    : null;
  const toOf = (key: string, value: SaleValue): SaleValue =>
    value === null ? (inherited?.values[key] ?? null) : value;
  const changes: SaleRuleChange[] = Object.entries(patch)
    // F-604: lists are compared by what they hold, not by identity, so a list
    // sent back unchanged is not a change (nor an audit row's claim of one).
    .filter(([key, value]) =>
      value === null
        ? resolved.source[key] === "type" &&
          !isDeepStrictEqual(resolved.values[key], toOf(key, value))
        : !isDeepStrictEqual(resolved.values[key], value),
    )
    .map(([key, value]) => ({
      key,
      panel: panelKeyOf(key),
      from: resolved.values[key] ?? null,
      to: toOf(key, value),
    }));
  // Switching the type into or out of being a shop is the largest change this
  // endpoint makes, so it is in the audit diff and the alert like any value.
  changes.unshift(...switchChange(body, stored.enabled));

  // Only the `sale` section is written, merged into what the row holds now and
  // under the row's lock, with the token judged there too (F-177): a config save
  // that landed since the read above is neither lost nor undone.
  const updated = await mergeContentTypeSale(
    type.id,
    {
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      values: Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null)),
      unset,
      ...(body.updatedAt ? { expectedUpdatedAt: body.updatedAt } : {}),
    },
    // The class is a key no foreign key guards, so the write holds it (#356).
    (tx) => holdTaxClassFor(tx, patch.tax_class, taxClassGone),
  );
  if (updated === "stale") throw new ConflictError({ messageKey: "sale_rules.stale_write" });
  if (updated === null) throw new NotFoundError({ messageKey: "content.type_not_found" });
  await bustSaleRulesCache(updated.key);

  return { view: await getSaleRulesForAdmin(typeKey, actor), changes, typeId: updated.id };
}

/**
 * POST /preview — apply candidate values IN MEMORY and return the before/after
 * rule set. Nothing is written: a money mistake gets caught while it is still a
 * proposal. (The money projection lands with the tax engine, T29.7 — the shape
 * of this response is the seam it plugs into.)
 */
export async function previewSaleRulesForAdmin(
  typeKey: string,
  body: SaveSaleRulesBody,
  actor: SaleRulesActor,
): Promise<SaleRulesPreview> {
  const type = await requireType(typeKey);
  // Refused here where the save would be, so a preview never shows what cannot be done (#341).
  assertMaySwitch(body, actor);
  const resolved = await resolveSaleRules(typeKey);
  const ctx = await buildContext(actor, resolved.values);

  // The candidate patch goes through the SAME validation as a real write, so a
  // preview can never suggest a change the save would reject.
  const patch = body.values
    ? validateSaleValues({ values: body.values, current: resolved.values, ctx })
    : {};

  const afterValues: Record<string, SaleValue> = { ...resolved.values };
  const afterSource: Record<string, SaleRuleSource> = { ...resolved.source };
  const wasEnabled = readContentTypeConfig(type.config).sale?.enabled ?? false;
  const changes = switchChange(body, wasEnabled);
  const unset = Object.keys(patch).filter((key) => patch[key] === null);
  const inherited = unset.length
    ? await resolveSaleRules(typeKey, { withoutTypeValues: unset })
    : null;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      // The same answer a save of it would leave (F-356).
      const to = inherited?.values[key] ?? null;
      if (resolved.source[key] === "type" && !isDeepStrictEqual(resolved.values[key], to)) {
        changes.push({ key, panel: panelKeyOf(key), from: resolved.values[key] ?? null, to });
      }
      afterValues[key] = to;
      afterSource[key] = inherited?.source[key] ?? "default";
      continue;
    }
    if (!isDeepStrictEqual(resolved.values[key], value)) {
      changes.push({ key, panel: panelKeyOf(key), from: resolved.values[key] ?? null, to: value });
    }
    afterValues[key] = value;
    afterSource[key] = "type";
  }

  const before = forReader(resolved, ctx);
  const after = forReader(
    { enabled: resolved.enabled, values: afterValues, source: afterSource },
    ctx,
  );
  return {
    typeKey,
    before: { enabled: wasEnabled, values: before.values, source: before.source },
    after: { enabled: body.enabled ?? wasEnabled, values: after.values, source: after.source },
    changes,
  };
}
