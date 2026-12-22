import { prisma } from "../../database/prisma.js";
import { defineTranslatable, optionLabelMap } from "./translatable-define.js";
import { canAccessGroup } from "../settings/setting-groups.js";

/**
 * The kernel's translatable types (M28, M76 T76.2 #1318): the copy of the
 * tables the kernel owns. Each module contributes its own beside these.
 */

const byId = (id: string) => ({ where: { id } });

/**
 * What an instance asks its people (M35 T34.5a). The KEY is the address of
 * every stored answer and is machine-stable; only the copy a person reads —
 * the label, the help text and a choice field's option labels — is
 * translatable. Translating a key or an option VALUE would change what is
 * stored, which is a different act from changing what it is called.
 *
 * Gated on `settings:manage`, matching who may DECLARE a profile field
 * (T34.5a): renaming the question every person is asked is the same act as
 * choosing it, in another language.
 */
export const profileFieldTranslatable = defineTranslatable({
  type: "profileField",
  fields: [
    { field: "label", maxLength: 200 },
    { field: "helpText" },
    { field: "options", kind: "json-labels" },
  ],
  surface: {
    kind: "fields",
    capability: "settings:manage",
    loadOne: (id) => prisma.profileFieldDefinition.findUnique(byId(id)),
    loadAll: () => prisma.profileFieldDefinition.findMany(),
    idOf: (r) => String(r.id),
    // A setting and a profile field store the same `{ value, label }` shape in
    // `config.options`, so they read the same way.
    labels: (row, field) =>
      field === "options"
        ? optionLabelMap((row.config as { options?: unknown } | null)?.options)
        : {},
  },
});

/** A setting's label, and a SELECT setting's option labels (T28.8). Keyed by the setting's KEY. */
export const settingTranslatable = defineTranslatable({
  type: "setting",
  fields: [
    { field: "label", maxLength: 200 },
    { field: "options", kind: "json-labels" },
  ],
  surface: {
    kind: "fields",
    capability: "settings:manage",
    instancePermission: "settings.edit",
    loadOne: (key) => prisma.setting.findUnique({ where: { key } }),
    loadAll: () => prisma.setting.findMany(),
    idOf: (r) => String(r.key),
    allows: (row, capabilities) => canAccessGroup(capabilities, String(row.group)),
    labels: (row, field) =>
      field === "options"
        ? optionLabelMap((row.config as { options?: unknown } | null)?.options)
        : {},
  },
});

/**
 * A place's name in each locale (M54 T54.2 AC 6). This registration is what
 * makes `nameEn`/`nameFa` columns unnecessary — Quark carried exactly those
 * two and a third language would have been a migration plus every reader.
 * Only `name`: a division has no description, and coordinates and ISO codes
 * mean the same thing in every language. Written through the division admin
 * service, not the unified surface.
 */
export const divisionTranslatable = defineTranslatable({
  type: "division",
  fields: [{ field: "name", maxLength: 200 }],
});

/**
 * The rules an upload is accepted under (M36 T36.1a). The KEY is what every
 * field configuration points at and is machine-stable; the `name` and the
 * `description` are what an operator reads when choosing between policies in a
 * picker, so they are the translatable half. The LIMITS are numbers and mean
 * the same thing in every language. Written through the policy admin service,
 * not the unified surface.
 */
export const uploadPolicyTranslatable = defineTranslatable({
  type: "uploadPolicy",
  fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
});

/**
 * An operator's label (#133): the KEY is what saved filters point at and never
 * changes; the name is what the chip says, and is what a team working in more
 * than one language reads. Written through the label service's rename, read by
 * the label list and the labels on a record.
 */
export const labelTranslatable = defineTranslatable({
  type: "label",
  fields: [{ field: "name", maxLength: 200 }],
});

export const KERNEL_TRANSLATABLES = [
  profileFieldTranslatable,
  settingTranslatable,
  divisionTranslatable,
  uploadPolicyTranslatable,
  labelTranslatable,
];
