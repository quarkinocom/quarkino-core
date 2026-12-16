import {
  groupsOf,
  localiseMetadataInput,
  NO_FIELD_LEVEL_QUERIES,
  toFieldMetadata,
  type FieldMetadataInput,
  type ResourceFieldMetadata,
  type ResourceQueryLayer,
} from "./metadata.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { effectiveProfileFields } from "../user/profile-fields/values.js";
import type { ProfileSurface } from "../user/profile-fields/effective.js";
import type { ProfileFieldDefinition } from "../../generated/prisma/client.js";
import { listSettingsPage } from "../../repositories/settings/setting.repository.js";
import { isOverridable } from "../settings/setting-overrides.js";
import { listActiveProfileFields } from "../../repositories/user/profile-field.repository.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * Every surface's fields, in the one shape (M35 T35.3a).
 *
 * Five emitters, one `toFieldMetadata`. The kernel's two are here, the setting
 * groups and the profile fields; content's (content types, spec forms) and
 * engagement's (forms) are in their modules since M76 T76.2 (#1288), each
 * beside the definitions it reads. Each of them does exactly two things:
 * fetch the definitions its surface already stores, and hand each one to the
 * shared builder. None of them decides what a field IS — if one ever needs to,
 * the shape was not general enough and that is the finding, not a reason to
 * fork it.
 *
 * Per RESOURCE rather than one global document (AC3): an instance with fifty
 * content types would otherwise serve fifty types' fields to render one screen,
 * and the document would grow forever while every reader wanted a slice.
 *
 * Nothing is registered, cached or generated at build time, so a content type
 * created through the API a second ago has metadata now (AC5). That is the same
 * property the permission catalog has for the same reason: content types are
 * DATA.
 */

export async function settingFieldMetadata(
  group: string,
  actingOrganizationId: string | null,
  locale: string,
): Promise<ResourceFieldMetadata> {
  const { rows } = await listSettingsPage({ group, excludeGroups: [] }, { skip: 0, take: 500 });
  if (rows.length === 0) throw new NotFoundError({ messageKey: "settings.setting_not_found" });
  const defaultLocale = await getDefaultLocale();
  // Keyed by the setting's KEY, not its id — that is what the kernel's `setting`
  // translatable type uses (`idOf`), and the store has to be asked the same way
  // it was told.
  const bundle = await loadEntityTranslations(
    "setting",
    rows.map((setting) => setting.key),
  );

  // One list, then the tabs it occupies — derived AFTER visibility and
  // permission have removed what this reader does not get (T58.7 AC 5).
  const fields = rows.map((setting) =>
    toFieldMetadata(
      localiseMetadataInput(
        {
          key: setting.key,
          type: setting.type,
          label: setting.label,
          required: false,
          surface: "setting",
          config: (setting.config as Record<string, unknown> | null) ?? {},
          // Derived, not declared (#153). An organisation may not override
          // every key, and the write path already refuses the ones it may
          // not — so the flag reports a rule that exists rather than
          // asserting a second one.
          readOnly: actingOrganizationId !== null && !isOverridable(setting.key, setting.group),
        },
        bundle.get(setting.key) ?? {},
        locale,
        defaultLocale,
      ),
      NO_FIELD_LEVEL_QUERIES,
    ),
  );
  return {
    surface: "setting",
    resource: group,
    fields,
    groups: groupsOf(fields),
  };
}

/** One definition as a metadata input, before the reader's language is applied. */
function profileInput(definition: ProfileFieldDefinition, required: boolean): FieldMetadataInput {
  return {
    key: definition.key,
    type: definition.type,
    label: definition.label,
    help: definition.helpText,
    required,
    unique: definition.isUnique,
    surface: "profile",
    group: definition.groupKey,
    config: (definition.config as Record<string, unknown> | null) ?? {},
  };
}

/**
 * Localise a set of definitions in one query (M35 T34.5c).
 *
 * `loadEntityTranslations` batches by id, so a form of twenty fields costs one
 * round trip rather than twenty. The fallback itself is `resolveField`'s and is
 * not re-implemented: requested locale → default locale → the stored column.
 */
async function localiseProfile(
  rows: { definition: ProfileFieldDefinition; required: boolean }[],
  locale: string,
): Promise<ResourceFieldMetadata> {
  const defaultLocale = await getDefaultLocale();
  const bundle = await loadEntityTranslations(
    "profileField",
    rows.map((r) => r.definition.id),
  );
  // The one query layer in this file that is not empty (T35.3b). A profile
  // field declared searchable IS matched by `users.search.ts`, which reads the
  // same column — one declaration, read twice, so the flag has nothing to
  // disagree with.
  const query: ResourceQueryLayer = {
    searchKeys: rows.filter((r) => r.definition.isSearchable).map((r) => r.definition.key),
  };
  // One list, then the tabs it occupies — derived AFTER visibility and
  // permission have removed what this reader does not get (T58.7 AC 5).
  const fields = rows.map(({ definition, required }) =>
    toFieldMetadata(
      localiseMetadataInput(
        profileInput(definition, required),
        bundle.get(definition.id) ?? {},
        locale,
        defaultLocale,
      ),
      query,
    ),
  );
  return {
    surface: "profile",
    resource: "profile",
    fields,
    groups: groupsOf(fields),
  };
}

/** Every active profile field — the operator's view of what the instance asks. */
export async function profileFieldMetadata(locale: string): Promise<ResourceFieldMetadata> {
  const definitions = await listActiveProfileFields();
  return localiseProfile(
    definitions.map((definition) => ({ definition, required: definition.isRequired })),
    locale,
  );
}

/**
 * What THIS person is asked, here (M35 T34.5c, the read side T34.5b deferred).
 *
 * The same shape and the same emitter as the operator's view — `required` is
 * the only thing that differs, and it differs because obligation is per-person
 * (T34.5b). A separate shape for "my fields" would be the sixth field system.
 */
export async function effectiveProfileFieldMetadata(
  userId: string,
  surface: ProfileSurface,
  locale: string,
): Promise<ResourceFieldMetadata> {
  const effective = await effectiveProfileFields(userId, surface);
  return localiseProfile(effective, locale);
}
