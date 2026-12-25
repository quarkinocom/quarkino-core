import { findSetting, findSettingsByKeys } from "../../repositories/settings/setting.repository.js";
import {
  findOverride,
  findOverrides,
  findOverridesOfEveryOrganization,
} from "../../repositories/settings/organization-setting.repository.js";
import { isOverridable } from "./setting-overrides.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import type { SettingValue } from "../../models/settings/setting.types.js";

/**
 * Reading a setting as an organisation sees it (#153, M34).
 *
 * The instance row is the base and the overlay narrows it — the same direction
 * everything else in this codebase narrows in, so the failure mode of a missing
 * override is "the instance's answer", never "no answer".
 *
 * ## The classification is checked on the way OUT, not only on the way in
 *
 * A write refuses a key the instance keeps. So does this. That looks redundant
 * for exactly as long as the classification never changes: the moment a key is
 * moved BACK to instance-only, every override already written for it is still
 * sitting in the table, and a resolver that trusted the write path would go on
 * serving them. Re-classifying is then a code change rather than a data
 * migration — which is precisely the lesson T33.5b paid for.
 *
 * ## Root is the instance
 *
 * An absent organisation, or the root one, resolves to the instance value with
 * no second query. Root IS the instance — that is what T33.4b settled — so
 * looking for an override there would be looking for a row that must never
 * exist.
 *
 * ## Every reader in this directory resolves through here (T62.1, #674)
 *
 * Until M62b, `notification-settings.ts` was the only consumer and the other
 * eleven readers called `findSetting` straight through. That made
 * `setting-overrides.ts` a claim rather than a mechanism: a key was
 * instance-only either because the classification said so or because a reader
 * had never heard of the classification, and nothing distinguished the two.
 *
 * The convention that replaced it is one line long. **Every reader takes an
 * optional trailing `organization?: OrganizationContext | null` and resolves
 * through this module.** The parameter is optional because almost every call
 * site has no organisation in hand and wants the instance's answer — an email
 * template asking for the site name, a nightly sweep reading a window — and
 * those keep working unchanged, taking the `isInstance` early return. A caller
 * that DOES hold an organisation passes it, and gets the tenant's answer
 * wherever the classification allows one.
 *
 * **A reader of more than one key uses `resolveSettingValues`, not a
 * `Promise.all` of single reads.** That is what keeps the overlay from turning
 * one settings read into N per request: the batch is two queries whatever the
 * key count, and several readers here got cheaper on the way in — five
 * `findSetting` calls for the SEO defaults became one, plus one for the
 * overlay.
 *
 * `test/unit/setting-reader-overlay.test.ts` derives the reader list from the
 * filesystem and fails naming any file that goes back to the repository, so
 * neither half of the convention depends on being remembered.
 */

export interface OrganizationContext {
  id: string;
  isRoot: boolean;
}

const isInstance = (organization?: OrganizationContext | null): boolean =>
  !organization || organization.isRoot;

/**
 * The context for a row that carries an organisation id.
 *
 * Most rows do — `organizationId String @default("org_root")` — and they hold
 * an id rather than the resolved organisation. Comparing against the root id is
 * the whole of "is this the instance", and doing it here means no caller has to
 * remember that root and the instance are the same thing.
 */
export function organizationById(id: string | null | undefined): OrganizationContext | null {
  if (!id) return null;
  return { id, isRoot: id === ROOT_ORGANIZATION_ID };
}

/**
 * One setting's value, as this organisation sees it.
 *
 * Returns `undefined` when the key is not in the registry at all, which a
 * caller must be able to tell from a key whose value is `null`.
 */
export async function resolveSettingValue(
  key: string,
  organization?: OrganizationContext | null,
): Promise<SettingValue | undefined> {
  const setting = await findSetting(key);
  if (!setting) return undefined;
  const base = (setting.value ?? null) as SettingValue;
  if (isInstance(organization) || !isOverridable(key, setting.group)) return base;

  const override = await findOverride(organization!.id, key);
  return override ? ((override.value ?? null) as SettingValue) : base;
}

/**
 * Several settings at once, in two queries rather than two per key.
 *
 * Keys absent from the registry are absent from the map, so a caller can tell
 * "no such setting" from "set to null" without a second read.
 */
export async function resolveSettingValues(
  keys: readonly string[],
  organization?: OrganizationContext | null,
): Promise<Map<string, SettingValue>> {
  const rows = await findSettingsByKeys([...keys]);
  const out = new Map<string, SettingValue>(
    rows.map((row) => [row.key, (row.value ?? null) as SettingValue]),
  );
  if (isInstance(organization)) return out;

  const overridable = new Set(
    rows.filter((row) => isOverridable(row.key, row.group)).map((row) => row.key),
  );
  if (overridable.size === 0) return out;

  for (const override of await findOverrides(organization!.id, [...overridable])) {
    // The set was built from the rows, so this cannot introduce a key the
    // registry does not have — an inert row for a deleted setting stays inert.
    if (overridable.has(override.key)) {
      out.set(override.key, (override.value ?? null) as SettingValue);
    }
  }
  return out;
}

/** Several settings as the instance answers them, and as each organisation that answers differently does. */
export interface EveryOrganizationSettings {
  instance: Map<string, SettingValue>;
  /** Only the organisations holding an override the classification allows; the rest read `instance`. */
  organizations: Map<string, Map<string, SettingValue>>;
}

/**
 * Several settings as every organisation sees them, in two queries whatever
 * the number of organisations: for a sweep over all of them, which must not
 * resolve once per organisation. The same rules as {@link resolveSettingValues}:
 * an override counts only for a key the registry has and the classification
 * lets an organisation answer, and never for the root organisation, which is
 * the instance.
 */
export async function resolveSettingValuesOfEveryOrganization(
  keys: readonly string[],
): Promise<EveryOrganizationSettings> {
  const rows = await findSettingsByKeys([...keys]);
  const instance = new Map<string, SettingValue>(
    rows.map((row) => [row.key, (row.value ?? null) as SettingValue]),
  );
  const organizations = new Map<string, Map<string, SettingValue>>();
  const overridable = new Set(
    rows.filter((row) => isOverridable(row.key, row.group)).map((row) => row.key),
  );
  if (overridable.size === 0) return { instance, organizations };

  for (const override of await findOverridesOfEveryOrganization([...overridable])) {
    if (override.organizationId === ROOT_ORGANIZATION_ID || !overridable.has(override.key)) {
      continue;
    }
    let values = organizations.get(override.organizationId);
    if (!values) {
      values = new Map(instance);
      organizations.set(override.organizationId, values);
    }
    values.set(override.key, (override.value ?? null) as SettingValue);
  }
  return { instance, organizations };
}
