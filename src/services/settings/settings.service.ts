import { PAYMENT_LINK_PATH_KEY, paymentLinkPathProblem } from "./payment-link-path.js";
import { TERM_PATH_PATTERN_KEY, termPathPatternProblem } from "./term-path-setting.js";
import { refusingStale, versionRead } from "../../utils/stale-write.js";
import type { SettingOverride } from "../../models/settings/setting.mappers.js";
import {
  AUTH_PASSWORD_MAX_LENGTH_KEY,
  AUTH_PASSWORD_MIN_LENGTH_KEY,
  AUTH_SESSION_IDLE_DAYS_KEY,
  AUTH_SESSION_MAX_DAYS_KEY,
  otpSettingProblem,
  passwordLengthSettingProblem,
  sessionSettingProblem,
} from "./auth-settings.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { type CapabilitySet } from "../authz/capabilities.js";
import type { SettingType } from "../../generated/prisma/enums.js";
import {
  createSetting,
  deleteSetting,
  findSetting,
  listPublicSettings,
  findSettingsByKeys,
  listSettingsPage,
  updateSetting,
} from "../../repositories/settings/setting.repository.js";
import { findAssetsByIds } from "../../repositories/media/asset.repository.js";
import { findAssetNameableBy } from "../organization/instance-references.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { pictureUrl } from "../../models/media/media-view.js";
import { toSettingDTO, withOverride } from "../../models/settings/setting.mappers.js";
import { isOverridable } from "./setting-overrides.js";
import { isPubliclyReadable, publiclyReadableKeys } from "./public-settings.js";
import { isEncryptedAtRest, isSecretSetting, mayClearSecret } from "./secret-settings.js";
import { encryptSecret, isSecretEnvelope } from "../../lib/crypto/secret-box.js";
import { bustSettingGroupCaches, invalidateSetting } from "./setting-invalidation.js";
import type { OrganizationContext } from "./setting-resolution.js";
import {
  deleteOverride,
  findOverrides,
  upsertOverride,
  writeOverrideAt,
} from "../../repositories/settings/organization-setting.repository.js";
import { validateSettingValue } from "./setting-value.js";
import { CLIENT_VERSIONS_KEY, parseClientVersions } from "../clients/client-versions.js";
import { canAccessGroup, deniedGroups } from "./setting-groups.js";
import { settingSpecs } from "./setting-specs.js";
import {
  DEFAULT_ACTIVE_LOCALES,
  getDefaultLocale,
  I18N_ACTIVE_LOCALES_KEY,
  I18N_DEFAULT_LOCALE_KEY,
} from "../i18n/locale-settings.js";
import { localePairProblem } from "../i18n/locale-rules.js";
import { isKnownLocale } from "../../i18n/locales.js";
import { loadEntityTranslations, type EntityTranslations } from "../i18n/translation-store.js";
import { resolveField, resolveOptionLabels } from "../../i18n/translatable.js";
import {
  codeLabel,
  codeOptionLabel,
  declaredGroups,
  groupHeading,
  isCodeWordFor,
} from "./labels.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type {
  SettingConfig,
  SettingDTO,
  SettingValue,
} from "../../models/settings/setting.types.js";
import type {} from "../../generated/prisma/enums.js";
import { pageMeta } from "../../utils/pagination.js";
import { settingListContract } from "../../models/settings/setting.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { assertSurfaceAllows } from "../fields/guard.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { patchedValue } from "../../utils/patch.js";

/**
 * The admin settings surface — the CRUD behind `/admin/settings` (M26).
 *
 * ## Deliberately NOT on the overlay reader (T62.1, #674)
 *
 * Every reader in this directory resolves through `resolveSettingValue`; this
 * module reads the registry rows directly, and must. It is not a reader of
 * VALUES, it is the surface that ADMINISTERS them: it needs the row itself —
 * `group`, `type`, `config`, `isPublic` — to gate access, validate a write and
 * build the DTO, and none of that is a resolved value.
 *
 * It applies the same classification all the same, and on the same side.
 * `overridesFor` filters through `isOverridable` before serving an override,
 * so a key moved BACK to instance-only stops being served here exactly as it
 * stops being served by `resolveSettingValue` — the DTO carries the override
 * as an annotation on the instance row rather than in place of it, which is
 * what the panel needs to show both.
 */

export interface CreateSettingBody {
  key: string;
  group: string;
  label: string;
  type: SettingType;
  value?: unknown;
  config?: SettingConfig | null;
  isPublic?: boolean;
  sortOrder?: number;
}

export interface UpdateSettingBody {
  /** The version the change is based on (#95). */
  version?: string;
  group?: string;
  label?: string;
  type?: SettingType;
  value?: unknown;
  config?: SettingConfig | null;
  isPublic?: boolean;
  sortOrder?: number;
}

/**
 * The page a payment link opens (#348), on the instance's value and on an
 * organisation's own alike. An empty one takes the page away, stored as null.
 */
function assertPaymentLinkPath(key: string, value: SettingValue): void {
  if (key !== PAYMENT_LINK_PATH_KEY || value === null) return;
  const problem = paymentLinkPathProblem(value);
  if (problem) throw new ValidationError({ value: problem }, { messageKey: problem });
}

/**
 * What one setting's value must be beyond its type (M80 T80.12). A value the
 * reader of the setting would ignore is refused where it is written, naming
 * the line, instead of being stored and silently doing nothing.
 */
function assertKeyRule(key: string, value: SettingValue): void {
  // The sign-in code's numbers have bounds (M80 T80.9). A value outside them
  // would be read as the default, which is a setting that looks saved and is not.
  const problem = value === null ? null : otpSettingProblem(key, value);
  if (problem) {
    throw new ValidationError(
      { value: "settings.value_out_of_bounds" },
      { messageKey: "settings.value_out_of_bounds", params: { problem } },
    );
  }
  if (key === TERM_PATH_PATTERN_KEY && value !== null) {
    const problem = termPathPatternProblem(value);
    if (problem) throw new ValidationError({ value: problem }, { messageKey: problem });
  }
  assertPaymentLinkPath(key, value);
  if (key !== CLIENT_VERSIONS_KEY || typeof value !== "string") return;
  const [first] = parseClientVersions(value).problems;
  if (!first) return;
  throw new ValidationError(
    { value: "clients.invalid_versions" },
    {
      messageKey: "clients.invalid_versions",
      params: { line: first.line, problem: first.problem },
    },
  );
}

/**
 * The two session lifetimes are held to their bounds and to each other (M81
 * T81.21): an idle lifetime longer than a non-zero maximum is refused at
 * whichever of the two is being saved. The other one is read from its ROW and
 * not through the cache, so two saves in a row are judged against what the
 * first one wrote.
 */
async function assertSessionLifetimeRule(key: string, value: SettingValue): Promise<void> {
  if (value === null) return;
  if (key !== AUTH_SESSION_IDLE_DAYS_KEY && key !== AUTH_SESSION_MAX_DAYS_KEY) return;
  const otherKey =
    key === AUTH_SESSION_IDLE_DAYS_KEY ? AUTH_SESSION_MAX_DAYS_KEY : AUTH_SESSION_IDLE_DAYS_KEY;
  const problem = sessionSettingProblem(key, value, (await findSetting(otherKey))?.value ?? null);
  if (problem) {
    throw new ValidationError(
      { value: "settings.value_out_of_bounds" },
      { messageKey: "settings.value_out_of_bounds", params: { problem } },
    );
  }
}

/**
 * The instance's languages are a JSON list of known codes that holds the default
 * (F-332). The reader is tolerant and falls back to English alone, so a value it
 * cannot read was stored and silently made a Persian shop English: one comma
 * missing was a 200. Refused where it is written instead. The default is read
 * from its ROW, not the cache, as the session lifetimes read each other.
 */
/** The enabled languages as stored, read as the locale reader reads them. */
async function storedEnabledLocales(): Promise<string[]> {
  const stored = (await findSetting(I18N_ACTIVE_LOCALES_KEY))?.value;
  if (stored === undefined || stored === null) return [...DEFAULT_ACTIVE_LOCALES];
  try {
    const parsed: unknown = typeof stored === "string" ? JSON.parse(stored) : stored;
    return Array.isArray(parsed)
      ? parsed.filter((code): code is string => typeof code === "string")
      : [];
  } catch {
    return [];
  }
}

async function assertLocalesRule(key: string, value: SettingValue): Promise<void> {
  if (value === null) return;
  const refuse = (messageKey: string, params?: Record<string, string>): never => {
    throw new ValidationError({ value: messageKey }, { messageKey, ...(params ? { params } : {}) });
  };
  if (key === I18N_DEFAULT_LOCALE_KEY) {
    // The default is held to the languages that are on (D-012 D), as the
    // language surface holds it: the select's options are every KNOWN language,
    // and a default outside the enabled set was stored with a 200 and then
    // quietly answered as the first enabled one.
    const problem = localePairProblem(await storedEnabledLocales(), String(value));
    if (problem) {
      throw new ValidationError(
        { value: problem.messageKey },
        { messageKey: problem.messageKey, ...(problem.params ? { params: problem.params } : {}) },
      );
    }
    return;
  }
  if (key !== I18N_ACTIVE_LOCALES_KEY) return;
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return refuse("settings.locales_not_a_list");
  }
  if (!Array.isArray(parsed) || parsed.some((code) => typeof code !== "string")) {
    return refuse("settings.locales_not_a_list");
  }
  const codes = parsed as string[];
  if (codes.length === 0) return refuse("settings.locales_empty");
  const unknown = codes.filter((code) => !isKnownLocale(code));
  if (unknown.length > 0) return refuse("settings.locales_unknown", { codes: unknown.join(", ") });
  const stored = (await findSetting(I18N_DEFAULT_LOCALE_KEY))?.value;
  const fallback = typeof stored === "string" && stored !== "" ? stored : codes[0]!;
  if (!codes.includes(fallback))
    return refuse("settings.locales_missing_default", { locale: fallback });
}

/**
 * The password's minimum length is raised and never lowered (the M81 review's
 * Q5): a value under eight, or over its ceiling, is refused where it is
 * written. The minimum and the maximum are also held to each other, from
 * whichever of the two is being saved, read from the other's ROW as the
 * session lifetimes are: a minimum above the maximum is a policy no password
 * satisfies, and nobody could then set or change one.
 */
async function assertPasswordLengthRule(key: string, value: SettingValue): Promise<void> {
  if (value === null) return;
  if (key !== AUTH_PASSWORD_MIN_LENGTH_KEY && key !== AUTH_PASSWORD_MAX_LENGTH_KEY) return;
  const otherKey =
    key === AUTH_PASSWORD_MIN_LENGTH_KEY
      ? AUTH_PASSWORD_MAX_LENGTH_KEY
      : AUTH_PASSWORD_MIN_LENGTH_KEY;
  const problem = passwordLengthSettingProblem(
    key,
    value,
    (await findSetting(otherKey))?.value ?? null,
  );
  if (problem) {
    throw new ValidationError(
      { value: "settings.value_out_of_bounds" },
      { messageKey: "settings.value_out_of_bounds", params: { problem } },
    );
  }
}

/**
 * Every rule a setting has beyond its type, for each door a value comes in by:
 * the instance's row, made or changed, and an organisation's override (#356).
 * One list, so a rule added to it cannot be missing from one of the doors.
 */
async function assertValueRules(key: string, value: SettingValue): Promise<void> {
  assertKeyRule(key, value);
  await assertSessionLifetimeRule(key, value);
  await assertPasswordLengthRule(key, value);
  await assertLocalesRule(key, value);
}

/**
 * Validate a raw value against its type; IMAGE ids must resolve to a real IMAGE
 * asset that the row's OWNER may name (#1112) — the instance's for an instance
 * row, the organisation's own or the instance's for an override. It read
 * `findAssetById`, so the shop logo could be one company's file.
 */
async function validateValue(
  type: SettingType,
  rawValue: unknown,
  config: SettingConfig | null | undefined,
  /** Whose row this value is written into: the root for the instance row. */
  owner: string,
): Promise<SettingValue> {
  const result = validateSettingValue(type, rawValue, config);
  if (!result.ok)
    throw new ValidationError({ value: result.error }, { messageKey: "validation.failed" });
  if (type === "IMAGE" && typeof result.value === "string") {
    const asset = await findAssetNameableBy(result.value, owner);
    if (!asset || asset.kind !== "IMAGE") {
      throw new ValidationError(
        { value: "settings.image_asset_not_found" },
        { messageKey: "settings.image_asset_not_found" },
      );
    }
  }
  return result.value;
}

/**
 * Localize a setting's `label` (fallback default→base) and, for a SELECT, its
 * config option labels (relabel-only, value preserved) for a locale (M28 T28.8).
 * The setting **value** is never translated (D3) — only display copy.
 */
function localizeSettingDTO(
  dto: SettingDTO,
  translations: EntityTranslations,
  locale: string,
  defaultLocale: string,
): SettingDTO {
  // The instance's own translation in the reader's language first, then the
  // code's word for a label still the spec's (#20 D14), then the rest of the
  // chain: the default language's translation, the stored label.
  const own = translations.label?.[locale]?.trim() ? translations.label[locale] : undefined;
  const code = own === undefined ? codeLabel(dto.key, dto.label, locale) : null;
  const label =
    own ?? code?.label ?? resolveField(dto.label, translations, "label", locale, defaultLocale);
  let config = dto.config;
  if (config?.options && config.options.length > 0) {
    const source: Record<string, string> = {};
    for (const o of config.options) source[o.value] = o.label ?? o.value;
    const ownOptions = resolveOptionLabels(source, translations, "options", locale, locale);
    const localized = resolveOptionLabels(source, translations, "options", locale, defaultLocale);
    config = {
      ...config,
      options: config.options.map((o) => ({
        value: o.value,
        label:
          ownOptions[o.value] !== source[o.value]
            ? ownOptions[o.value]
            : (codeOptionLabel(dto.key, o.value, o.label, locale) ?? localized[o.value]),
      })),
    };
  }
  return { ...dto, label, labelKey: code?.labelKey ?? null, config };
}

/**
 * List settings the acting admin may see. Install-level groups (see
 * `setting-groups.ts`) are filtered OUT for an admin who lacks their capability
 * — the gated keys/values never reach a super-admin's response, not merely
 * hidden in the UI. A DEVELOPER sees every group. Labels/option-labels are
 * localized for the admin's panel locale (M28 T28.8) in one batched load.
 */
export async function listSettingsForAdmin(
  capabilities: CapabilitySet,
  group?: string,
  locale = "en",
  query: ListQueryInput = {},
  organization?: OrganizationContext | null,
) {
  // The visibility filter lives in the QUERY, not after the read: paginating a
  // set that is trimmed afterwards yields short pages and a `total` that counts
  // rows this admin may not know exist (#531).
  const { where, orderBy, page } = settingListContract.resolve(query);
  const { rows, total } = await listSettingsPage(
    { group, excludeGroups: deniedGroups(capabilities) },
    { filter: where, orderBy, skip: page.skip, take: page.take },
  );
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "setting",
      rows.map((r) => r.key),
    ),
    getDefaultLocale(),
  ]);
  // One query for the whole page's overrides, not one per row (#531's lesson).
  const overrides = await overridesFor(
    organization,
    rows.map((r) => r.key),
  );
  // The headings of the groups this admin may open (#20 D14): every group the
  // code declares, then any group of an operator's own on this page.
  const denied = new Set(deniedGroups(capabilities));
  const headings = [...new Set([...declaredGroups(), ...rows.map((r) => r.group)])]
    .filter((g) => !denied.has(g) && (group === undefined || g === group))
    .map((g) => groupHeading(g, locale));
  return {
    groups: headings,
    settings: rows.map((r) => {
      const dto = localizeSettingDTO(
        toSettingDTO(r),
        bundle.get(r.key) ?? {},
        locale,
        defaultLocale,
      );
      return overrides.has(r.key) ? withOverride(dto, overrides.get(r.key)!) : dto;
    }),
    ...pageMeta(total, page),
  };
}

/**
 * The overrides this organisation holds for the keys given, or an empty map at
 * the instance.
 *
 * Filtered by the classification here as well as at the write, because a key
 * moved BACK to instance-only leaves its already-written overrides in the
 * table, and a reader that trusted the write path would go on serving them.
 * Re-classifying stays a code change rather than a data migration.
 */
async function overridesFor(
  organization: OrganizationContext | null | undefined,
  keys: readonly string[],
): Promise<Map<string, SettingOverride>> {
  if (!organization || organization.isRoot || keys.length === 0) return new Map();
  const rows = await findSettingsByKeys([...keys]);
  const allowed = new Set(rows.filter((r) => isOverridable(r.key, r.group)).map((r) => r.key));
  const out = new Map<string, SettingOverride>();
  if (allowed.size === 0) return out;
  for (const row of await findOverrides(organization.id, [...allowed])) {
    if (!allowed.has(row.key)) continue;
    out.set(row.key, {
      value: (row.value ?? null) as SettingValue,
      version: row.updatedAt.toISOString(),
    });
  }
  return out;
}

export async function getSettingForAdmin(
  key: string,
  capabilities: CapabilitySet,
  locale = "en",
  organization?: OrganizationContext | null,
): Promise<SettingDTO> {
  const setting = await findSetting(key);
  // A gated key the caller can't access is a 404, not a 403 — never confirm the
  // existence of an install-level setting to a lower tier.
  if (!setting || !canAccessGroup(capabilities, setting.group)) {
    throw new NotFoundError({ messageKey: "settings.setting_not_found" });
  }
  const [translations, defaultLocale] = await Promise.all([
    loadEntityTranslations("setting", [key]),
    getDefaultLocale(),
  ]);
  const dto = localizeSettingDTO(
    toSettingDTO(setting),
    translations.get(key) ?? {},
    locale,
    defaultLocale,
  );
  const overrides = await overridesFor(organization, [key]);
  return overrides.has(key) ? withOverride(dto, overrides.get(key)!) : dto;
}

/**
 * The group a key of the specification lives in (F-044).
 *
 * A key the kernel declares stays in the group it was declared in. The group
 * decides two things about a setting: the capability that guards it, and
 * whether an organisation may override it (`isOverridable`). Created under
 * `general`, `i18n_active_locales` would be the instance's languages behind
 * `settings:manage` instead of `locales:manage`; moved to an overridable
 * group, an instance-only key would become a tenant's. A key nobody declared
 * is the instance's own, in any group.
 */
function declaredGroupOf(key: string): string | undefined {
  return settingSpecs().find((spec) => spec.key === key)?.group;
}

function assertKeepsDeclaredGroup(key: string, group: string): void {
  const declared = declaredGroupOf(key);
  if (declared === undefined || declared === group) return;
  throw new ValidationError(
    { group: "settings.key_belongs_to_its_group" },
    { messageKey: "settings.key_belongs_to_its_group", params: { group: declared } },
  );
}

export async function createSettingForAdmin(
  body: CreateSettingBody,
  capabilities: CapabilitySet,
  organization?: OrganizationContext | null,
): Promise<SettingDTO> {
  assertActingAtInstance(organization);
  // The declared group's capability too: a caller who may not touch the group
  // a key belongs to is refused for that, before being told it is misfiled.
  const declared = declaredGroupOf(body.key);
  if (
    !canAccessGroup(capabilities, body.group) ||
    (declared !== undefined && !canAccessGroup(capabilities, declared))
  ) {
    throw new ForbiddenError({ messageKey: "settings.you_do_not_have_permission_to" });
  }
  assertKeepsDeclaredGroup(body.key, body.group);
  // AFTER the permission check, deliberately: a 422 naming the type would
  // otherwise answer a caller who may not touch this group at all — the
  // ordering BUG-AUTH-01 settled for the capability gate.
  assertSurfaceAllows("setting", body.type);
  assertMayBePublished(body.key, body.isPublic);
  const validated =
    body.value !== undefined
      ? await validateValue(body.type, body.value, body.config, ROOT_ORGANIZATION_ID)
      : null;
  if (validated !== null) {
    await assertValueRules(body.key, validated);
  }
  const value = validated === null ? null : (storedSettingValue(body.key, validated) ?? null);
  try {
    const setting = await createSetting(body.key, {
      group: body.group,
      label: body.label,
      type: body.type,
      value,
      config: (body.config ?? null) as Prisma.InputJsonValue | null,
      isPublic: body.isPublic,
      sortOrder: body.sortOrder,
    });
    await bustSettingGroupCaches(body.group);
    // A page that read the key while it had no row baked in the fallback, and
    // is filed under the key all the same (#1311).
    await invalidateSetting({ key: body.key, level: "instance", before: null });
    return toSettingDTO(setting);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "settings.a_setting_with_that_key_already" });
    }
    throw error;
  }
}

/**
 * The registry belongs to the INSTANCE (#153).
 *
 * A tenant may answer a setting differently; they may not decide what settings
 * exist, what type one is, or whether it is public. Creating and deleting are
 * refused outright, and the update path below narrows to the value alone.
 */
function assertActingAtInstance(organization?: OrganizationContext | null): void {
  if (organization && !organization.isRoot) {
    throw new ForbiddenError({ messageKey: "settings.only_the_instance_may_define_settings" });
  }
}

/**
 * A secret written through the ordinary settings form is stored as one (#811).
 *
 * 🔴 `ensureDbSecret` reads its column expecting a secret-box envelope, and
 * `PATCH /admin/settings/{key}` validated against the row's registered type —
 * TEXT — and stored exactly what it was given. So an operator editing
 * `content_preview_secret` in a list beside the site title wrote a bare string
 * into a column read as ciphertext, and wedged it: the generate-if-absent
 * branch is guarded on EMPTY, and the value was not empty, it was wrong.
 *
 * Refusing the write was the other option and is worse. An operator sometimes
 * genuinely has to set the preview secret to a value the storefront already
 * holds, and a refusal leaves them editing the database by hand — which is the
 * same act with none of the encryption. Encrypting on the way in keeps the
 * capability and removes the trap.
 *
 * The incoming value is the SECRET, always — never an envelope somebody pasted
 * out of another instance's column. Adopting a pasted envelope would mean
 * accepting a blob this instance's key cannot open on the theory that it might,
 * and the failure would surface later, somewhere else.
 *
 * Keyed on `isEncryptedAtRest`, NOT on `isSecretSetting`: the first pass used
 * the wider predicate and would have encrypted `security_captcha_secret`, which
 * is read back through the ordinary overlay and handed to the CAPTCHA
 * provider verbatim. See the note on the predicate.
 */
function storedSettingValue(
  key: string,
  value: SettingValue | undefined,
  /** The value the row holds now, on an update — see the unchanged-envelope branch. */
  current?: unknown,
): SettingValue | undefined {
  if (value === undefined || !isEncryptedAtRest(key)) return value;
  // An operator-typed secret may be CLEARED — an empty CAPTCHA secret is how a
  // shop turns CAPTCHA off (#1108). A provisioned one may not: empty is the
  // state its generate-if-absent guard reads as "mint one".
  if ((value === null || value === "") && mayClearSecret(key)) return value;
  // The envelope the row ALREADY holds, sent back unchanged — a settings form
  // saved without touching the field. Encrypting it again would store an
  // envelope of an envelope, which opens to a string that is not the secret:
  // for the CAPTCHA key, every protected sign-in rejected by the provider.
  // Byte-identical to what is stored is the only envelope accepted as-is; any
  // other is treated as the secret, as below.
  if (typeof value === "string" && value === current && isSecretEnvelope(value)) return value;
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(
      { value: "settings.a_value_is_required" },
      { messageKey: "settings.a_value_is_required" },
    );
  }
  return encryptSecret(value);
}

/**
 * Publishing a row to anonymous callers is a decision the CODE makes (#810).
 *
 * `isPublic` used to be the whole boundary, and it is an ordinary writable
 * property — so `PATCH /admin/settings/{key} {"isPublic": true}` on an
 * auto-provisioned instance secret put its stored envelope into `GET /settings/`
 * and `GET /config/` for a caller with no cookie. The read is now filtered by
 * the allowlist as well, so this refusal is not what makes the system safe; it
 * is what makes the system HONEST. Without it the panel would accept the write,
 * store `isPublic: true`, show the toggle on, and serve nothing — and an
 * operator would reasonably conclude the public read was broken.
 *
 * Phrased as "this key" rather than "you may not", because it is not about the
 * caller: nobody at any tier may publish a secret, and the reason belongs to
 * the row.
 */
function assertMayBePublished(key: string, isPublic: boolean | undefined): void {
  if (isPublic !== true) return;
  if (isSecretSetting(key)) {
    throw new ValidationError(
      { isPublic: "settings.this_setting_holds_a_secret" },
      { messageKey: "settings.this_setting_holds_a_secret" },
    );
  }
  if (!isPubliclyReadable(key)) {
    throw new ValidationError(
      { isPublic: "settings.this_setting_is_not_on_the_public" },
      { messageKey: "settings.this_setting_is_not_on_the_public" },
    );
  }
}

/** The fields an organisation may not touch — everything except the value. */
const DEFINITION_FIELDS = ["group", "label", "type", "config", "isPublic", "sortOrder"] as const;

export async function updateSettingForAdmin(
  key: string,
  sent: UpdateSettingBody,
  capabilities: CapabilitySet,
  organization?: OrganizationContext | null,
  operation: "UPDATE" | "RESTORE" = "UPDATE",
): Promise<SettingDTO> {
  // A label that is the code's own word, in any language, is the label a panel
  // read and sent back, not one an operator set (#20 D14): written, it would put
  // the Persian word in the row for every reader, and an organisation's write
  // would be refused for touching a definition field it never changed.
  const { label: sentLabel, ...rest } = sent;
  const body: UpdateSettingBody =
    sentLabel !== undefined && !isCodeWordFor(key, sentLabel) ? sent : rest;
  const existing = await findSetting(key);
  if (!existing) throw new NotFoundError({ messageKey: "settings.setting_not_found" });

  // Acting inside an organisation, this writes the OVERLAY rather than the
  // instance row — which is the whole feature, and also the reason it has to be
  // decided here rather than in the route: a service caller acting for a tenant
  // must not be able to reach the instance's row by another door.
  if (organization && !organization.isRoot) {
    if (!canAccessGroup(capabilities, existing.group)) {
      throw new ForbiddenError({ messageKey: "settings.you_do_not_have_permission_to" });
    }
    if (DEFINITION_FIELDS.some((field) => body[field] !== undefined)) {
      throw new ForbiddenError({ messageKey: "settings.only_the_instance_may_define_settings" });
    }
    if (!isOverridable(key, existing.group)) {
      throw new ForbiddenError({ messageKey: "settings.this_setting_belongs_to_the_instance" });
    }
    if (body.value === undefined) {
      throw new ValidationError(
        { value: "settings.a_value_is_required" },
        { messageKey: "settings.a_value_is_required" },
      );
    }
    const overrideValue = await validateValue(
      existing.type,
      body.value,
      (existing.config ?? null) as SettingConfig | null,
      organization.id,
    );
    await assertValueRules(key, overrideValue);
    const expected = versionRead(body.version);
    const override = await refusingStale(
      expected
        ? writeOverrideAt(organization.id, key, overrideValue, expected, existing.updatedAt)
        : upsertOverride(organization.id, key, overrideValue),
    );
    // The same busts the instance-level branch does below, and BOTH were
    // missing on the override paths (found by W8.4's census — the root #935 and
    // #958 are two sightings of). An override changes the EFFECTIVE value a
    // composed page baked in and the value the locale and sale-rule caches
    // resolved, so the staleness is exactly what an instance-level edit leaves.
    //
    // 🔴 This branch RETURNS EARLY, which is why a function-level reading of
    // "does this write bust something" saw the calls below and called it
    // covered. A branch is not a function.
    await bustSettingGroupCaches(existing.group);
    await invalidateSetting({ key, level: "organization" });
    return withOverride(toSettingDTO(existing), {
      value: overrideValue,
      version: override.updatedAt.toISOString(),
    });
  }

  // Writing into an install-level group is an authorization error (403), not a
  // 404 — the group names are static/known; only the values are sensitive, and
  // those are never returned here.
  if (!canAccessGroup(capabilities, existing.group)) {
    throw new ForbiddenError({ messageKey: "settings.you_do_not_have_permission_to" });
  }
  // Re-grouping into a gated group requires that group's capability too, so a
  // lower tier can't smuggle a key into an install-level group.
  if (body.group !== undefined && !canAccessGroup(capabilities, body.group)) {
    throw new ForbiddenError({ messageKey: "settings.you_do_not_have_permission_to" });
  }
  if (body.group !== undefined) assertKeepsDeclaredGroup(key, body.group);
  if (body.group !== undefined && body.group !== existing.group && operation === "UPDATE") {
    // The group decides who may write the key and whether a company may
    // override it, so moving one is a change of owner and not an edit (F-330).
    // A RESTORE puts back what the row held, which may be another group.
    throw new ValidationError(
      { group: "settings.group_cannot_change" },
      { messageKey: "settings.group_cannot_change" },
    );
  }

  assertMayBePublished(key, body.isPublic);

  // Re-validate the value against the effective type + config (post-update).
  const effectiveType = body.type ?? existing.type;
  // The value is validated against the config this write LEAVES BEHIND, so an
  // explicit `config: null` has to clear it here too (#819) — otherwise a value
  // is accepted against a config that will not exist a line later.
  const effectiveConfig = patchedValue(body.config, existing.config as SettingConfig | null);
  // A new type is held to what creation holds a type to (F-331).
  if (body.type !== undefined && body.type !== existing.type) {
    assertSurfaceAllows("setting", body.type);
  }
  // A new type or config leaves the stored value behind it: it is checked
  // against the pair this write leaves, so a text value cannot sit under a
  // NUMBER or an option the config no longer lists (F-331). A secret's stored
  // value is an envelope and is not a value of its type.
  if (
    body.value === undefined &&
    (body.type !== undefined || body.config !== undefined) &&
    existing.value !== null &&
    !isEncryptedAtRest(key)
  ) {
    await validateValue(effectiveType, existing.value, effectiveConfig, ROOT_ORGANIZATION_ID);
  }
  let value: SettingValue | undefined;
  if (body.value !== undefined) {
    const validated = await validateValue(
      effectiveType,
      body.value,
      effectiveConfig,
      ROOT_ORGANIZATION_ID,
    );
    await assertValueRules(key, validated);
    value = storedSettingValue(key, validated, existing.value);
  }

  const setting = await refusingStale(
    updateSetting(
      key,
      {
        ...(body.group !== undefined ? { group: body.group } : {}),
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(body.config !== undefined
          ? { config: (body.config ?? null) as Prisma.InputJsonValue | null }
          : {}),
        ...(body.isPublic !== undefined ? { isPublic: body.isPublic } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
      },
      operation,
      versionRead(body.version),
    ),
  );
  await bustSettingGroupCaches(existing.group, body.group);
  // A setting can be BAKED INTO a composed page — the SEO defaults are the
  // obvious ones — and a page holding a default title nobody uses any more is
  // the classic "stale and nobody can explain why" (M46 T46.3b). Busting by the
  // setting's key reaches exactly the pages that read it, and no others. And
  // what a module wraps around that: the storefront address is baked into the
  // stored sitemap, which content rebuilds (#1146, M76 T76.2 #1319).
  await invalidateSetting({ key, level: "instance", before: existing.value });
  return toSettingDTO(setting);
}

/**
 * Put recorded values of a setting back (M37 T37.1d, F-035).
 *
 * A restore is an edit of the setting, so it is asked everything an edit is:
 * the group's own right, for the group it is in and the one it goes back to;
 * whether the key may be published; the value's rules against the type and
 * config the setting has NOW. It used to write the row directly behind
 * `settings:manage`, so a super admin the settings screen refuses the
 * `instance` group put old values of it back, and a restore of `isPublic`
 * could publish a secret again.
 *
 * The instance's row only: an organisation's operator answers a setting with
 * an override, which has no history of its own to restore from.
 *
 * Each value comes back as text, and is read by the setting's type: `"5"` in a
 * text setting is the text 5, in a number setting the number. A value the
 * setting's rules refuse today is a conflict with what the setting has become,
 * not a malformed request: 409 `history.value_no_longer_valid`.
 */
export async function restoreSettingForAdmin(
  key: string,
  recorded: readonly { field: string; text: string | null }[],
  capabilities: CapabilitySet,
  organization?: OrganizationContext | null,
): Promise<SettingDTO> {
  if (organization && !organization.isRoot) {
    throw new ForbiddenError({ messageKey: "history.restore_belongs_to_the_instance" });
  }
  const existing = await findSetting(key);
  if (!existing) throw new NotFoundError({ messageKey: "history.target_not_found" });

  const body: UpdateSettingBody = {};
  for (const { field, text } of recorded) {
    switch (field) {
      case "value":
        body.value = readRecordedValue(existing.type, text);
        break;
      case "group":
      case "label":
        if (text !== null) body[field] = text;
        break;
      case "isPublic":
        body.isPublic = text === "true";
        break;
      default:
        throw new ConflictError({ messageKey: "history.field_not_in_batch", params: { field } });
    }
  }
  try {
    return await updateSettingForAdmin(key, body, capabilities, null, "RESTORE");
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new ConflictError({ messageKey: "history.value_no_longer_valid" });
    }
    throw error;
  }
}

/**
 * A recorded value, read by the setting's type. The history renders every
 * value as text (a number as `5`, a string as itself), so the text alone cannot
 * say which it was; the type can.
 */
function readRecordedValue(type: SettingType, text: string | null): unknown {
  if (text === null) return null;
  switch (type) {
    case "NUMBER": {
      const number = Number(text);
      return text.trim() !== "" && Number.isFinite(number) ? number : text;
    }
    case "BOOLEAN":
      return text === "true" ? true : text === "false" ? false : text;
    default:
      return text;
  }
}

export async function deleteSettingForAdmin(
  key: string,
  capabilities: CapabilitySet,
  organization?: OrganizationContext | null,
): Promise<void> {
  assertActingAtInstance(organization);
  const existing = await findSetting(key);
  if (!existing) throw new NotFoundError({ messageKey: "settings.setting_not_found" });
  if (!canAccessGroup(capabilities, existing.group)) {
    throw new ForbiddenError({ messageKey: "settings.you_do_not_have_permission_to" });
  }
  await deleteSetting(key);
  // A deleted `locales` or `commerce` row changes what those caches resolved
  // as much as an edited one does (#1311).
  await bustSettingGroupCaches(existing.group);
  // Deleting the row falls the storefront address back to `PUBLIC_WEB_URL`,
  // which is a change of address like any other.
  await invalidateSetting({ key, level: "instance", before: existing.value });
}

/**
 * The curated public view the storefront reads: only `isPublic` settings,
 * grouped `{ [group]: { [key]: value } }`. IMAGE values resolve to a proxied
 * `/media` URL (never the raw asset id); a missing asset resolves to null.
 */
export async function getPublicSettings(
  baseUrl: string,
): Promise<Record<string, Record<string, SettingValue>>> {
  const rows = await listPublicSettings(publiclyReadableKeys());

  const imageIds = rows
    .filter((r) => r.type === "IMAGE" && typeof r.value === "string")
    .map((r) => r.value as string);
  const assets = imageIds.length ? await findAssetsByIds([...new Set(imageIds)]) : [];
  const urls = new Map(assets.map((asset) => [asset.id, pictureUrl(asset, baseUrl)]));

  const out: Record<string, Record<string, SettingValue>> = {};
  for (const r of rows) {
    const group = (out[r.group] ??= {});
    if (r.type === "IMAGE") {
      const id = typeof r.value === "string" ? r.value : null;
      group[r.key] = (id && urls.get(id)) || null;
    } else {
      group[r.key] = (r.value ?? null) as SettingValue;
    }
  }
  return out;
}

/**
 * Clear an organisation's answer, so the key falls back to the instance's
 * (#153).
 *
 * Its own act rather than "set it to the instance's current value": those two
 * are different, and only one of them keeps following the instance when the
 * instance changes its mind.
 */
export async function clearSettingOverrideForAdmin(
  key: string,
  capabilities: CapabilitySet,
  organization?: OrganizationContext | null,
): Promise<SettingDTO> {
  if (!organization || organization.isRoot) {
    throw new ForbiddenError({ messageKey: "settings.there_is_no_override_at_the_instance" });
  }
  const existing = await findSetting(key);
  if (!existing || !canAccessGroup(capabilities, existing.group)) {
    throw new NotFoundError({ messageKey: "settings.setting_not_found" });
  }
  if (!(await deleteOverride(organization.id, key))) {
    throw new NotFoundError({ messageKey: "settings.this_organization_has_no_override" });
  }
  // Clearing an override changes the effective value back to the instance's, so
  // everything that resolved the override is stale in exactly the way an edit
  // would leave it (found by the census behind #935 · #958).
  await bustSettingGroupCaches(existing.group);
  await invalidateSetting({ key, level: "organization" });
  return toSettingDTO(existing);
}
