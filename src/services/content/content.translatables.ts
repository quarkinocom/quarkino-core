import { prisma } from "../../database/prisma.js";
import { readSpecOptions } from "../../models/spec/spec.mappers.js";
import { defineTranslatable } from "../i18n/translatable-define.js";
import { getTranslationGroup } from "./entry-translation.service.js";
import { countGroupsWithoutLocale } from "../../repositories/content/entry.repository.js";

/**
 * Content's translatable types (M28, M35, M76 T76.2 #1318): the copy of its
 * content types and fields, taxonomies and terms, and spec sheets, and its
 * entries, which are translated as whole rows. Contributed where content is
 * composed; with content off, the unified surface answers each of them 404.
 */

const byId = (id: string) => ({ where: { id } });

export const contentTypeTranslatable = defineTranslatable({
  type: "contentType",
  fields: [{ field: "name", maxLength: 200 }],
  surface: {
    kind: "fields",
    capability: "content:manage",
    instancePermission: "content_types.edit",
    loadOne: (id) => prisma.contentType.findUnique(byId(id)),
    loadAll: () => prisma.contentType.findMany(),
    idOf: (r) => String(r.id),
  },
});

/**
 * A reusable content field's own copy (M35 T35.2c). `itemLabels` relabels a
 * repeatable field-set's items — an album's `photographer` shown in Persian —
 * without touching the KEY, which addresses every stored value.
 */
export const contentFieldTranslatable = defineTranslatable({
  type: "contentField",
  fields: [
    { field: "label", maxLength: 200 },
    { field: "helpText" },
    { field: "itemLabels", kind: "json-labels" },
  ],
  surface: {
    kind: "fields",
    capability: "content:manage",
    instancePermission: "content_types.edit",
    loadOne: (id) => prisma.contentFieldDefinition.findUnique(byId(id)),
    loadAll: () => prisma.contentFieldDefinition.findMany(),
    idOf: (r) => String(r.id),
    labels: (row, field) => {
      if (field !== "itemLabels") return {};
      const config = row.config as {
        itemFields?: { key: string; label?: string }[];
        subFields?: { key: string; label?: string }[];
      } | null;
      const out: Record<string, string> = {};
      for (const f of config?.itemFields ?? config?.subFields ?? []) out[f.key] = f.label ?? f.key;
      return out;
    },
  },
});

export const taxonomyTranslatable = defineTranslatable({
  type: "taxonomy",
  fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "taxonomy:manage",
    instancePermission: "taxonomy.edit",
    loadOne: (id) => prisma.taxonomy.findUnique(byId(id)),
    loadAll: () => prisma.taxonomy.findMany(),
    idOf: (r) => String(r.id),
  },
});

export const termTranslatable = defineTranslatable({
  type: "term",
  fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "taxonomy:manage",
    instancePermission: "taxonomy.edit",
    loadOne: (id) => prisma.term.findUnique(byId(id)),
    loadAll: () => prisma.term.findMany(),
    idOf: (r) => String(r.id),
  },
});

export const specFormTranslatable = defineTranslatable({
  type: "specForm",
  fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "specs:manage",
    instancePermission: "specs.edit",
    loadOne: (id) => prisma.specForm.findUnique(byId(id)),
    loadAll: () => prisma.specForm.findMany(),
    idOf: (r) => String(r.id),
  },
});

export const specGroupTranslatable = defineTranslatable({
  type: "specGroup",
  fields: [{ field: "name", maxLength: 200 }, { field: "description" }],
  surface: {
    kind: "fields",
    capability: "specs:manage",
    instancePermission: "specs.edit",
    loadOne: (id) => prisma.specGroup.findUnique(byId(id)),
    loadAll: () => prisma.specGroup.findMany(),
    idOf: (r) => String(r.id),
  },
});

export const specKeyTranslatable = defineTranslatable({
  type: "specKey",
  fields: [
    { field: "label", maxLength: 200 },
    { field: "unit", maxLength: 64 },
    { field: "options", kind: "json-labels" },
  ],
  surface: {
    kind: "fields",
    capability: "specs:manage",
    instancePermission: "specs.edit",
    loadOne: (id) => prisma.specKey.findUnique(byId(id)),
    loadAll: () => prisma.specKey.findMany(),
    idOf: (r) => String(r.id),
    // `specKey.options` is a plain value array: each value is its own label.
    labels: (row, field) => {
      if (field !== "options") return {};
      const out: Record<string, string> = {};
      for (const v of readSpecOptions(row.options)) out[v] = v;
      return out;
    },
  },
});

/**
 * An entry's translations are whole rows, one per locale (sisterhood, T28.4),
 * not field maps: the unified surface reads the group for symmetry, under
 * content's authorisation, and refuses to write it, directing the caller to
 * the entry endpoints.
 */
export const entryTranslatable = defineTranslatable({
  type: "entry",
  fields: [],
  surface: {
    kind: "rows",
    capability: "content:manage",
    permission: "content.*.view",
    read: (id, access) => getTranslationGroup(id, access),
    countWithout: (locale) => countGroupsWithoutLocale(locale),
  },
});

export const CONTENT_TRANSLATABLES = [
  contentFieldTranslatable,
  contentTypeTranslatable,
  taxonomyTranslatable,
  termTranslatable,
  specFormTranslatable,
  specGroupTranslatable,
  specKeyTranslatable,
  entryTranslatable,
];
